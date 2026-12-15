import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

export type TaskUsage = { input: number; output: number; actualCostUsd: number | null };
export const processingUsage = new AsyncLocalStorage<TaskUsage>();

const tokens = z.number().int().nonnegative().max(100_000_000);
const shape = z.object({ prompt_tokens: tokens.optional(), completion_tokens: tokens.optional() });

export function captureTaskUsage(value: unknown, actualCostUsd: number | null) {
  const totals = processingUsage.getStore();
  if (!totals) return;
  const usage = shape.safeParse(value);
  if (usage.success) {
    totals.input += usage.data.prompt_tokens ?? 0;
    totals.output += usage.data.completion_tokens ?? 0;
  }
  if (actualCostUsd !== null) totals.actualCostUsd = (totals.actualCostUsd ?? 0) + actualCostUsd;
}
