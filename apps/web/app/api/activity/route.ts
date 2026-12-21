import { setTimeout as delay } from "node:timers/promises";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { activityCursor, readActivity } from "@7book/domain/activity";
import { BookError, id } from "@7book/contracts";
import { cancelActivity } from "@7book/domain/cancel-activity";
import { readUploadReviews } from "@7book/domain/upload-review";
import { z } from "zod";

export async function GET(request: Request) {
  const user = await requireAccount(request.headers).catch(() => null);
  if (!user) return new Response(null, { status: 401 });
  const params = new URL(request.url).searchParams;
  const scope = id.safeParse(params.get("project"));
  const project = scope.success ? scope.data : undefined;
  if (params.get("receipts") === "1") return Response.json(await readUploadReviews(user.id, 0, 25, project, undefined, true), { headers: { "cache-control": "private, no-store" } });
  if (params.get("stream") !== "1") return Response.json(await readActivity(user.id, project), { headers: { "cache-control": "private, no-store" } });
  const resumed = request.headers.get("last-event-id") ?? "0";
  let cursor = /^\d{1,18}$/u.test(resumed) ? resumed : "0";
  const encode = new TextEncoder();
  const stop = new AbortController();
  const signal = AbortSignal.any([request.signal, stop.signal]);
  const stream = new ReadableStream({
    start(controller) {
      void (async () => {
        try {
          const finish = Date.now() + 45_000;
          let initial = true;
          while (!signal.aborted && Date.now() < finish) {
            const next = await activityCursor(user.id, cursor);
            if (next !== cursor || initial) {
              initial = false;
              cursor = next;
              controller.enqueue(encode.encode("id: " + cursor + "\nevent: activity\ndata: " + JSON.stringify(await readActivity(user.id, project)) + "\n\n"));
            } else controller.enqueue(encode.encode(": keepalive\n\n"));
            await delay(2500, undefined, { signal }).catch(() => {});
          }
        } catch {} finally { try { controller.close(); } catch {} }
      })();
    },
    cancel() { stop.abort(); },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "private, no-store", "x-accel-buffering": "no" } });
}

const cancellation = z.union([z.strictObject({ asset: id }), z.strictObject({ project: id, upload: id }),
  z.strictObject({ project: id, batch: id }), z.strictObject({ reassessment: id })]);
export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    const body = request.body?.getReader();
    if (!body) throw new BookError("ACTIVITY_SIZE", "Choose a photo or transfer to cancel.");
    const decoder = new TextDecoder();
    let raw = "", bytes = 0;
    for (;;) {
      const part = await body.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > 400) {
        await body.cancel();
        throw new BookError("ACTIVITY_SIZE", "Choose a photo or transfer to cancel.", 413);
      }
      raw += decoder.decode(part.value, { stream: true });
    }
    const target = cancellation.parse(JSON.parse(raw + decoder.decode()));
    return Response.json({ canceled: await cancelActivity(user.id, target) });
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
    if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ message: "Choose a photo or transfer to cancel." }, { status: 400 });
    throw error;
  }
}
