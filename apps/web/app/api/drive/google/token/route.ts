import { id } from "@7book/contracts";
import { requireAccount } from "@7book/domain/auth";
import { readDriveAuthorization } from "@7book/domain/google-drive";

export async function GET(request: Request) {
  const user = await requireAccount(request.headers).catch(() => null);
  const query = new URL(request.url).searchParams;
  const project = id.safeParse(query.get("project")).data;
  const ticket = id.safeParse(query.get("ticket")).data;
  if (!user?.onboarded || !project || !ticket) return new Response(null, { status: 404 });
  const authorization = await readDriveAuthorization(user.id, project, ticket);
  return Response.json(authorization ?? { message: "Your Drive connection expired. Start again from Add photos." },
    { status: authorization ? 200 : 404, headers: { "cache-control": "private, no-store" } });
}
