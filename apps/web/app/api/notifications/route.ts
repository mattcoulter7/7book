import { account, requireOrigin } from "@7book/domain/auth";
import { markNotificationsRead, notificationSnapshot, readNotifications } from "@7book/domain/notifications";

const cursor = (value: unknown): value is string => typeof value === "string" && /^[1-9][0-9]{0,17}$/u.test(value);
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const user = await account(request.headers);
  if (!user) return new Response(null, { status: 401, headers });
  const url = new URL(request.url);
  const before = url.searchParams.get("before");
  if (before !== null && !cursor(before)) return new Response(null, { status: 400, headers });
  if (url.searchParams.get("stream") !== "1") return Response.json(await readNotifications(user.id, before ?? undefined), { headers });
  const encode = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  let previous = "";
  let rounds = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = () => {
        clearInterval(timer);
        request.signal.removeEventListener("abort", stop);
        try { controller.close(); } catch {}
      };
      request.signal.addEventListener("abort", stop, { once: true });
      const poll = async () => {
        if (checking) return;
        if (request.signal.aborted || rounds++ >= 24) { stop(); return; }
        checking = true;
        try {
          if (!(await account(request.headers))) { stop(); return; }
          const data = JSON.stringify(await notificationSnapshot(user.id));
          const packet = data === previous ? ": heartbeat\n\n" : "event: notifications\ndata: " + data + "\n\n";
          previous = data;
          if (!request.signal.aborted) controller.enqueue(encode.encode(packet));
        } catch { stop(); }
        finally { checking = false; }
      };
      timer = setInterval(() => { void poll(); }, 5000);
      void poll();
    },
    cancel() { clearInterval(timer); },
  });
  return new Response(stream, { headers: { ...headers, "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no" } });
}

export async function POST(request: Request) {
  try { requireOrigin(request); } catch { return new Response(null, { status: 403, headers }); }
  const user = await account(request.headers);
  if (!user) return new Response(null, { status: 401, headers });
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return new Response(null, { status: 400, headers });
  if ("id" in body && cursor(body.id)) await markNotificationsRead(user.id, body.id);
  else if ("all" in body && body.all === true) await markNotificationsRead(user.id);
  else return new Response(null, { status: 400, headers });
  return Response.json(await notificationSnapshot(user.id), { headers });
}
