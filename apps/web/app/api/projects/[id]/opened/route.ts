import { id } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { recordBookOpened } from "@7book/domain/projects";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireAccount(request.headers).catch(() => null);
  if (!user) return new Response(null, { status: 401 });
  try { requireOrigin(request); } catch { return new Response(null, { status: 403 }); }
  const project = id.safeParse((await params).id);
  if (!project.success) return new Response(null, { status: 404 });
  await recordBookOpened(user.id, project.data);
  return new Response(null, { status: 204 });
}
