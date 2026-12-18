import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { inspectAsset, readAccountGallery, updateGallery } from "@7book/domain/account-gallery";
import { receiveSidecar } from "@7book/domain/metadata";
import { readPersonalPlaces } from "@7book/domain/personal-places";
import { listLibraryRemovals } from "@7book/domain/asset-lifecycle";

const updateLimit = 220_000;
// Each selected UUID takes 39 bytes in a compact JSON array.
const attachLimit = galleryPhotoLimit * 40 + 512;

function failure(error: unknown) {
  if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) return Response.json({ message: "Check the photo details and try again." }, { status: 400 });
  throw error;
}

export async function GET(request: Request) {
  try {
    const user = await requireAccount(request.headers);
    const query = new URL(request.url).searchParams;
    const asset = id.optional().parse(query.get("asset") ?? undefined);
    const project = id.optional().parse(query.get("project") ?? undefined);
    const place = z.string().regex(/^[a-f0-9]{64}$/u).optional().parse(query.get("place") ?? undefined);
    const placeAssets = place ? (await readPersonalPlaces(user.id)).find((item) => item.id === place)?.assets ?? [] : undefined;
    const result = query.get("removed") === "1" ? await listLibraryRemovals(user.id)
      : asset ? await inspectAsset(user.id, asset, project) : await readAccountGallery(user.id, project, query.get("reuse") === "1", placeAssets);
    return Response.json(result, { headers: { "cache-control": "private, no-store" } });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireAccount(request.headers);
    const reader = request.body?.getReader();
    if (!reader) throw new BookError("REQUEST_BODY", "Choose a photo action.");
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > attachLimit) { await reader.cancel(); throw new BookError("TOO_LARGE", "This photo update is too large.", 413); }
      body += decoder.decode(chunk.value, { stream: true });
    }
    const input = JSON.parse(body + decoder.decode());
    if (size > updateLimit && input?.op !== "attach" && input?.op !== "undoAttach" && input?.op !== "reassess") {
      throw new BookError("TOO_LARGE", "This photo update is too large.", 413);
    }
    if (input?.op === "sidecar") return Response.json(await receiveSidecar(user.id, id.parse(input.project), input));
    return Response.json(await updateGallery(user.id, input) ?? { ok: true });
  } catch (error) { return failure(error); }
}
