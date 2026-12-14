import { account, origin } from "@7book/domain/auth";
import { connectGoogleCalendar } from "@7book/domain/google-calendar";

export async function GET(request: Request) {
  const user = await account(request.headers);
  if (!user?.onboarded) return Response.redirect(new URL("/?signin=expired", origin), 303);
  const query = new URL(request.url).searchParams;
  const connected = await connectGoogleCalendar(user.id, query.get("code"), query.get("state") ?? "");
  return new Response(null, { status: 303, headers: { "cache-control": "no-store", "referrer-policy": "no-referrer",
    location: new URL(`/connected-accounts?calendar=${connected ? "connected" : "unavailable"}`, origin).href } });
}
