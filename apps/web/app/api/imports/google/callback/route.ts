import { account, origin } from "@7book/domain/auth";
import { connectGooglePicker } from "@7book/domain/google-picker";

export async function GET(request: Request) {
  const user = await account(request.headers);
  if (!user?.onboarded) return Response.redirect(new URL("/?signin=expired", origin), 303);
  const query = new URL(request.url).searchParams;
  const ticket = await connectGooglePicker(user.id, query.get("code"), query.get("state") ?? "");
  return Response.redirect(new URL(ticket ? "/imports/google?id=" + ticket : "/imports/google?status=unavailable", origin), 303);
}
