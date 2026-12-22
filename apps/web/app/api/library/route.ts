import { z } from "zod";
import { BookError, bookTitle, id } from "@7book/contracts";
import { galleryPageSize, galleryPhotoLimit } from "@7book/contracts/photos";
import { requireAccount, requireOrigin } from "@7book/domain/auth";
import { inspectAsset, readAccountGallery, updateGallery } from "@7book/domain/account-gallery";
import { receiveSidecar } from "@7book/domain/metadata";
import { readPersonalPlaces, readPlaceDirectory } from "@7book/domain/personal-places";
import { listLibraryRemovals } from "@7book/domain/asset-lifecycle";
import { changePhotoPlacement, placementAction, requirePlacementVersion } from "@7book/domain/photo-placement";
import { createProject, addBatchToBook, createBookFromPhotos } from "@7book/domain/projects";
import { approveUploadReview, finishPartialUpload } from "@7book/domain/upload-review";
import { pool } from "@7book/db";
import { requirePhotoUploadScope,photoInUpload } from "@7book/domain/upload-receipt";
import { editPhotoOmission,photoOmissionInput,undoPhotoOmission } from "@7book/domain/photo-omission";
import { readReuseDestinations } from "@7book/domain/photo-reuse";
import { applyGallerySelection, browseGalleryResults, createGallerySelection, galleryBrowseInput, gallerySnapshotAction, gallerySnapshotInput, gallerySelectionMembership, galleryDayInput, toggleGalleryDays, galleryNarrowInput, narrowGallerySelection,resolveGallerySelection } from "@7book/domain/gallery-selection";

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
    const after = id.optional().parse(query.get("after") ?? undefined);
    const batch=id.optional().parse(query.get("batch")??undefined);
    if(batch){
      if(project||query.get("reuse")==="1"||query.get("removed")==="1"||query.has("directory")||query.has("place"))throw new BookError("UPLOAD_SCOPE","Open this upload in All photos.",409);
      await requirePhotoUploadScope(user.id,batch);
      if(asset&&!await photoInUpload(user.id,batch,asset))throw new BookError("PHOTO_NOT_FOUND","Photo not found in this upload.",404);
    }
    const place = z.union([id, z.string().regex(/^[a-f0-9]{64}$/u)]).optional().parse(query.get("place") ?? undefined);
    if (query.has("directory")) {
      const text = (query.get("q") ?? "").trim().toLocaleLowerCase();
      const places = (await readPersonalPlaces(user.id)).filter((item) => text && item.name.toLocaleLowerCase().includes(text)).slice(0, 8);
      return Response.json({ places }, { headers: { "cache-control": "private, no-store" } });
    }
    const placeAssets = place ? (await readPlaceDirectory(user.id)).find((item) => item.id === place)?.assets ?? [] : undefined;
    const result = query.get("removed") === "1" ? await listLibraryRemovals(user.id)
      : asset ? await inspectAsset(user.id, asset, project, !project) : await readAccountGallery(user.id, project, query.get("reuse") === "1", placeAssets, { after, limit: galleryPageSize,batch });
    const selection = id.optional().parse(query.get("selection") ?? undefined);
    if (selection && "photos" in result && Array.isArray(result.photos)) return Response.json({ ...result, selected: await gallerySelectionMembership(user.id, selection, project,
      query.get("reuse") === "1", result.photos.map(({ id }) => id)) }, { headers: { "cache-control": "private, no-store" } });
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
    if(input?.op==="photoOmission")return Response.json(await editPhotoOmission(user.id,photoOmissionInput.parse(input)));
    if(input?.op==="undoPhotoOmission"){
      const data=z.object({project:id,change:id}).parse(input);
      return Response.json(await undoPhotoOmission(user.id,data.project,data.change));
    }
    if(input?.op==="reuseDestinations"){
      const data=z.object({assets:z.array(id).max(galleryPhotoLimit).optional(),token:id.optional(),except:z.array(id).max(5000).default([])}).refine(value=>Boolean(value.token)!==Boolean(value.assets?.length)).parse(input);
      const assets=data.token?(await resolveGallerySelection(user.id,{token:data.token,except:data.except})).assets:data.assets!;
      return Response.json(await readReuseDestinations(user.id,assets));
    }
    if (input?.op === "browseResults") return Response.json(await browseGalleryResults(user.id, galleryBrowseInput.parse(input), request.signal));
    if (input?.op === "selectResults") return Response.json(await createGallerySelection(user.id, gallerySnapshotInput.parse(input), request.signal));
    if (input?.op === "toggleGalleryDays") return Response.json(await toggleGalleryDays(user.id, galleryDayInput.parse(input), request.signal));
    if (input?.op === "narrowGallerySelection") return Response.json(await narrowGallerySelection(user.id, galleryNarrowInput.parse(input)));
    if (input?.op === "snapshotMembership") {
      const data = z.object({ token: id, project: id.optional(), reuse: z.boolean(), assets: z.array(id).max(galleryPhotoLimit) }).parse(input);
      return Response.json({ selected: await gallerySelectionMembership(user.id, data.token, data.project, data.reuse, data.assets) });
    }
    if (typeof input?.op === "string" && input.op.startsWith("snapshot")) return Response.json(await applyGallerySelection(user.id, gallerySnapshotAction.parse(input)));
    if (size > updateLimit && input?.op !== "attach" && input?.op !== "reassess" && input?.op !== "makeBookFromPhotos") {
      throw new BookError("TOO_LARGE", "This photo update is too large.", 413);
    }
    if (input?.op === "sidecar") return Response.json(await receiveSidecar(user.id, id.parse(input.project), input));
    if (input?.op === "finishPartialUpload") return Response.json(await finishPartialUpload(user.id, id.parse(input.batch)));
    if (input?.op === "approveUpload") {
      const data = z.object({ batch: id, project: id, key: z.string().regex(/^[a-f0-9]{64}$/u) }).parse(input);
      const valid = await pool.query(`SELECT 1 FROM import_batch b JOIN project p ON p.id=$3 AND p.owner=b.owner AND p.archived_at IS NULL
        WHERE b.id=$1 AND b.owner=$2 AND (b.project=p.id OR EXISTS(SELECT 1 FROM project_source_batch s WHERE s.project=p.id AND s.batch=b.id)
          OR EXISTS(SELECT 1 FROM book_import_intent i WHERE i.owner=b.owner AND i.request_key=b.book_intent AND i.project=p.id))`,
      [data.batch, user.id, data.project]);
      if (!valid.rowCount) throw new BookError("UPLOAD_NOT_FOUND", "Upload not found in this book.", 404);
      await approveUploadReview(user.id, data.batch, data.key);
      return Response.json({ ok: true });
    }
    if (input?.op === "makeBookFromBatch") {
      const data = z.object({ title: bookTitle, batches: z.array(id).min(1).max(100), requestKey: id }).parse(input);
      return Response.json({ project: await createProject(user.id, data) });
    }
    if (input?.op === "makeBookFromPhotos") {
      const data = z.object({ assets: z.array(id).min(1).max(galleryPhotoLimit), request: id }).parse(input);
      return Response.json({ project: await createBookFromPhotos(user.id, data.assets, data.request) });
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
