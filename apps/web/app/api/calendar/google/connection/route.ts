import { account, origin, requireOrigin } from "@7book/domain/auth";
import { disconnectGoogleCalendar, startGoogleCalendar } from "@7book/domain/google-calendar";

export async function POST(request: Request) {
  try { requireOrigin(request); } catch { return new Response(null, { status: 403 }); }
  const user = await account(request.headers);
  if (!user?.onboarded) return new Response(null, { status: 401 });
  if (!request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return new Response(null, { status: 415 });
  const form = await request.text();
  if (form.length > 512) return new Response(null, { status: 413 });
  const values = new URLSearchParams(form);
  try {
    if (values.get("action") === "disconnect") {
      await disconnectGoogleCalendar(user.id);
      return Response.redirect(new URL("/connected-accounts?calendar=disconnected", origin), 303);
    }
    if (values.get("action") === "connect") return Response.redirect(await startGoogleCalendar(user.id), 303);
  } catch { return Response.redirect(new URL("/connected-accounts?calendar=unavailable", origin), 303); }
  return new Response(null, { status: 400 });
}
