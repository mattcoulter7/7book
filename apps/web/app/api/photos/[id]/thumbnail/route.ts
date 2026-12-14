import { BookError, id } from "@7book/contracts";
import { requireAccount } from "@7book/domain/auth";
import { findPhotoThumbnail } from "@7book/domain/photos";
import { receivedPhotoKey } from "@7book/domain/photo-access";
import { fileResponse } from "@7book/storage";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireAccount(request.headers);
    const asset = id.safeParse((await params).id);
    if (!asset.success) return new Response(null, { status: 404 });
    const thumbnail = await findPhotoThumbnail(user.id, asset.data) ?? (user.onboarded ? await receivedPhotoKey(user.id, asset.data, "thumb") : null);
    return thumbnail ? await fileResponse(thumbnail, "image/jpeg", undefined, false, request) : new Response(null, { status: 404 });
  } catch (error) {
    const status = error instanceof BookError ? error.status : (error as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 500;
    return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
  }
}
export const HEAD = GET;
