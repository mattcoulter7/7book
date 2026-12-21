import { requireAccount } from "@7book/domain/auth";
import { finishDriveAuthorization } from "@7book/domain/google-drive";

export async function GET(request: Request) {
  const user = await requireAccount(request.headers).catch(() => null);
  if (!user?.onboarded) return Response.redirect(new URL("/", process.env.APP_ORIGIN), 303);
  const query = new URL(request.url).searchParams;
  const session = await finishDriveAuthorization(user.id, query.get("state") ?? "", query.get("code") ?? "");
  const url = new URL("/imports/drive", process.env.APP_ORIGIN);
  if (session) url.search = new URLSearchParams({ project: session.project, ticket: session.id, ...(session.bookIntent ? { intent: session.bookIntent } : {}) }).toString();
  else url.searchParams.set("notice", "unavailable");
  return new Response(null, { status: 303, headers: { Location: url.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
