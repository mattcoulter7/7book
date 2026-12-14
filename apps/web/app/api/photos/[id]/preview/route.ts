import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { findPhotoThumbnail } from "@7book/domain/photos";
import { receivedPhotoKey } from "@7book/domain/photo-access";
import { fileResponse } from "@7book/storage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await account(request.headers);
  const parsed = id.safeParse((await params).id);
  if (!user || !parsed.success) return new Response(null, { status: 404 });
  const key = await findPhotoThumbnail(user.id, parsed.data, "preview") ?? (user.onboarded ? await receivedPhotoKey(user.id, parsed.data, "preview") : undefined);
  if (!key) return new Response(null, { status: 404 });
  return fileResponse(key, "image/jpeg", undefined, false, request).catch(() => new Response(null, { status: 404 }));
}
export const HEAD = GET;
