import { id } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { authorizeDrive } from "@7book/domain/google-drive";

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    if (!user.onboarded) return new Response(null, { status: 403 });
    const project = id.parse((await request.formData()).get("project"));
    return Response.redirect(await authorizeDrive(user.id, project), 303);
  } catch {
    return Response.redirect(new URL("/imports/drive?notice=unavailable", process.env.APP_ORIGIN), 303);
  }
}
