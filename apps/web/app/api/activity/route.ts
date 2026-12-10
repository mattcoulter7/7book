import { setTimeout as delay } from "node:timers/promises";
import { requireAccount } from "@7book/domain/auth";
import { activityCursor, readActivity } from "@7book/domain/activity";
import { id } from "@7book/contracts";

export async function GET(request: Request) {
  const user = await requireAccount(request.headers).catch(() => null);
  if (!user) return new Response(null, { status: 401 });
  const params = new URL(request.url).searchParams;
  const scope = id.safeParse(params.get("project"));
  const project = scope.success ? scope.data : undefined;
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
