import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { inspectAsset, readAccountGallery, updateGallery } from "@7book/domain/account-gallery";
import { receiveSidecar } from "@7book/domain/metadata";
import { readPersonalPlaces } from "@7book/domain/personal-places";
import { listLibraryRemovals } from "@7book/domain/asset-lifecycle";
import { changePhotoPlacement, placementAction, requirePlacementVersion } from "@7book/domain/photo-placement";
import { createProject, addBatchToBook } from "@7book/domain/projects";
import { removeContextSource } from "@7book/domain/context-source";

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
    const place = z.union([id, z.string().regex(/^[a-f0-9]{64}$/u)]).optional().parse(query.get("place") ?? undefined);
    if (query.has("directory")) {
      const text = (query.get("q") ?? "").trim().toLocaleLowerCase();
      const places = (await readPersonalPlaces(user.id)).filter((item) => text && item.name.toLocaleLowerCase().includes(text)).slice(0, 8);
      return Response.json({ places }, { headers: { "cache-control": "private, no-store" } });
    }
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
    if (input?.op === "removeContext") return Response.json(await removeContextSource(user.id, id.parse(input.source)));
    if (input?.op === "makeBookFromBatch") {
      const data = z.object({ title: z.string().trim().min(1).max(100), batches: z.array(id).min(1).max(100), requestKey: id }).parse(input);
      return Response.json({ project: await createProject(user.id, data) });
    }
    if (input?.op === "attachBatch") {
      const data = z.object({ project: id, batch: id, request: id }).parse(input);
      return Response.json(await addBatchToBook(user.id, data.project, data.batch, data.request));
    }
    const placement = placementAction.safeParse(input);
    if (placement.success) {
      requirePlacementVersion(null, placement.data);
      return Response.json(await changePhotoPlacement(user.id, null, placement.data));
    }
    return Response.json(await updateGallery(user.id, input) ?? { ok: true });
  } catch (error) { return failure(error); }
}
