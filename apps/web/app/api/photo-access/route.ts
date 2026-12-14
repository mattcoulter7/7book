import { z } from "zod";
import { BookError, id, ids } from "@7book/contracts";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { editPhotoAccess, photoAccessAction, photoAccessSettings, readReceivedPhotos } from "@7book/domain/photo-access";

const headers = { "cache-control": "private, no-store" };
function failure(error: unknown) {
  if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status, headers });
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return Response.json({ message: "Check the sharing details and try again." }, { status: 400, headers });
  }
  throw error;
}

export async function GET(request: Request) {
  try {
    const actor = await requireAccount(request.headers);
    if (!actor.onboarded) throw new BookError("PROFILE_REQUIRED", "Complete your profile to view photos.", 403);
    const query = new URL(request.url).searchParams;
    if (query.has("received")) return Response.json(await readReceivedPhotos(actor.id, id.optional().parse(query.get("after") ?? undefined)), { headers });
    const assets = query.getAll("asset");
    return Response.json(await photoAccessSettings(actor.id, assets.length ? ids.parse(assets) : undefined), { headers });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const actor = await requireAccount(request.headers);
    if (!actor.onboarded) throw new BookError("PROFILE_REQUIRED", "Complete your profile before sharing photos.", 403);
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("REQUEST_BODY", "Choose a sharing action.");
    const decoder = new TextDecoder();
    let bytes = 0;
    let body = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 24_000) {
        await reader.cancel();
        throw new BookError("TOO_LARGE", "Choose up to 500 photos to share.", 413);
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    return Response.json(await editPhotoAccess(actor.id, photoAccessAction.parse(JSON.parse(body + decoder.decode()))), { headers });
  } catch (error) { return failure(error); }
}
