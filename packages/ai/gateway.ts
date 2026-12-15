import { z } from "zod";
import { captureTaskUsage } from "./task-usage";
import { OllamaVision } from "./index";

export type TaskAlias = "photo-assessment" | "photo-comparison" | "memory-story" | "photo-context-suggestion";
export class ProviderError extends Error {
  constructor(public status: number, public retryAfter: number | null = null) { super("Photo service unavailable"); }
}

type RequestOptions = { maxTokens?: number; reasoningEffort?: "low" | "medium"; imageDetail?: "low" | "medium" | "high" };

export const isSolRoute = (version?: string) => /^gpt-6\.2-sol(?:-|$)/u.test(version ?? "");

export async function structuredAI<T>(alias: TaskAlias, schema: z.ZodType<T>, prompt: string, images: string[],
  temperature = 0, signal?: AbortSignal, options?: RequestOptions) {
  const proxy = process.env.LITELLM_URL;
  // Standalone fixture and development runs can use the pinned local provider without Compose.
  if (!proxy) {
    const reply = await new OllamaVision().structured(schema, prompt, images, temperature, signal);
    captureTaskUsage(reply.usage, null);
    return reply;
  }
  const key = process.env.LITELLM_KEY;
  if (!key) throw new ProviderError(401);
  const configured = Number(process.env.AI_TIMEOUT_MS ?? process.env.OLLAMA_TIMEOUT_MS ?? 600_000);
  const timeout = AbortSignal.timeout(Number.isFinite(configured) && configured > 0 ? configured : 600_000);
  const jsonSchema = z.toJSONSchema(schema);
  const sol = isSolRoute(alias === "photo-comparison" ? process.env.COMPARISON_ROUTE_VERSION : process.env.ASSESSMENT_ROUTE_VERSION);
  const inference = sol ? { max_completion_tokens: Math.max(768, options?.maxTokens ?? 2200), reasoning_effort: options?.reasoningEffort ?? "low", store: false }
    : { temperature, max_tokens: options?.maxTokens ?? 900, reasoning_effort: options?.reasoningEffort };
  const started = performance.now();
  const response = await fetch(new URL("/v1/chat/completions", proxy), { method: "POST",
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify({
      model: alias, ...inference,
      response_format: { type: "json_schema", json_schema: { name: alias.replaceAll("-", "_"), schema: jsonSchema } },
      messages: [{ role: "user", content: [
        { type: "text", text: prompt + "\nReturn a JSON object using this schema: " + JSON.stringify(jsonSchema) },
        ...images.map((base64) => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + base64,
          detail: options?.imageDetail } })),
      ] }],
    }),
  });
  if (!response.ok) {
    const header = response.headers.get("retry-after");
    const seconds = header ? Number(header) : NaN;
    const retryAfter = Number.isFinite(seconds) ? seconds : header ? (Date.parse(header) - Date.now()) / 1000 : NaN;
    throw new ProviderError(response.status, Number.isFinite(retryAfter) ? Math.max(1, Math.min(3600, Math.ceil(retryAfter))) : null);
  }
  const result = await response.json();
  const charge = response.headers.get("x-litellm-response-cost");
  const parsedCost = charge?.trim() ? Number(charge) : NaN;
  const costUsd = Number.isFinite(parsedCost) && parsedCost >= 0 && parsedCost < 1_000_000 ? parsedCost : null;
  captureTaskUsage(result.usage, costUsd);
  const content = result.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.length > 24_000) throw new Error("Invalid structured result");
  return { costUsd, value: schema.parse(JSON.parse(content)), elapsedMs: Math.round(performance.now() - started),
    model: String(result.model ?? "").slice(0, 200), usage: result.usage };
}
