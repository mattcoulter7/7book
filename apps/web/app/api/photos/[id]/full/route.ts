import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { findFullPhoto, noteOriginalAvailability } from "@7book/domain/photos";
import { receivedPhotoKey } from "@7book/domain/photo-access";
import { fileResponse } from "@7book/storage";

const privateHeaders = { "cache-control": "private, no-store" };

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await account(request.headers);
  const parsed = id.safeParse((await params).id);
  if (!user || !parsed.success) return new Response(null, { status: 404, headers: privateHeaders });
  try {
    const key = await findFullPhoto(user.id, parsed.data) ?? (user.onboarded ? await receivedPhotoKey(user.id, parsed.data, "preview") : undefined);
    if (key) {
      const response = await fileResponse(key, "image/jpeg", undefined, false, request);
      if (response.status !== 404) return response;
    }
    return new Response(null, { status: 404, headers: privateHeaders });
  } catch {
    await noteOriginalAvailability(user.id, parsed.data).catch(() => {});
    return new Response(null, { status: 503, headers: privateHeaders });
  }
}

export const HEAD = GET;
