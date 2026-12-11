import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { sharedPhotoKey } from "@7book/domain/sharing";
import { fileResponse } from "@7book/storage";

export async function GET(request: Request, context: { params: Promise<{ id: string; asset: string }> }) {
  const user = await account(request.headers);
  const params = await context.params;
  const project = id.safeParse(params.id);
  const asset = id.safeParse(params.asset);
  if (!user?.onboarded || !project.success || !asset.success) return new Response(null, { status: 404 });
  const key = await sharedPhotoKey(user.id, project.data, asset.data);
  return key ? fileResponse(key, "image/jpeg", undefined, false, request) : new Response(null, { status: 404 });
}
export const HEAD = GET;
