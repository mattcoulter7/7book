import { id } from "@7book/contracts";
import { account, origin, requireOrigin } from "@7book/domain/auth";
import { startGooglePicker } from "@7book/domain/google-picker";

export async function POST(request: Request) {
  try { requireOrigin(request); } catch { return new Response(null, { status: 403 }); }
  const user = await account(request.headers);
  if (!user?.onboarded) return new Response(null, { status: 401 });
  const form = await request.formData();
  const project = id.safeParse(form.get("project"));
  const intent = id.optional().safeParse(form.get("bookIntent") ?? undefined);
  if (!project.success || !intent.success || form.get("consent") !== "selected-photos") return new Response(null, { status: 400 });
  try { return Response.redirect(await startGooglePicker(user.id, project.data, intent.data), 303); }
  catch { return Response.redirect(new URL("/imports/google?status=unavailable", origin), 303); }
}
