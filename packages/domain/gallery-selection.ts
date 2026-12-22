import { z } from "zod";
import { createHash } from "node:crypto";
import { BookError, id } from "@7book/contracts";
import { photoSearch } from "@7book/contracts/photo-search";
import { compareGalleryPhotos, galleryPhotoMatches } from "@7book/contracts/gallery-filter";
import { galleryPageSize, galleryPhotoLimit } from "@7book/contracts/photos";
import { pool, transaction, type Tx } from "@7book/db";
import { readAccountGallery, type GalleryPhoto } from "./account-gallery";
import { readPhotoSearch } from "./photo-search";
import { readPlaceDirectory } from "./personal-places";
import { readBookOccurrences } from "./books";
import { photoRemovalImpact } from "./photo-removal";
import { editLibrary } from "./library";
import { trashLibraryPhotos } from "./asset-lifecycle";
import { reassessPhotos } from "./photo-analysis";
import { applyPlacement, placementAction } from "./photo-placement";
import { createBookFromPhotos } from "./projects";
import { editPhotoOmission } from "./photo-omission";
import { requirePhotoUploadScope } from "./upload-receipt";

export const gallerySnapshotInput = z.object({ batch:id.optional(), project: id.optional(), reuse: z.boolean().optional(), place: z.string().max(64).optional(),
  filter: z.enum(["all", "unpicked", "review", "missing-date", "missing-place", "on-page", "not-on-page", "unplaced", "missing-coordinates", "assessed", "unassessed", "picked", "in-book", "outside-books", "processing", "standouts", "unpicked-standouts"]),
  day: z.union([z.literal(""), z.iso.date()]), membership: z.union([z.literal(""), id]), search: photoSearch.optional(), loaded: z.array(id).max(50000).optional(), only: z.array(id).max(galleryPhotoLimit).optional() });
const selection = z.object({ token: id, except: z.array(id).max(5000).default([]) });
export const galleryDayInput = gallerySnapshotInput.extend({
  groupDays: z.array(z.iso.date().nullable()).min(1).max(2000), prior: selection.optional(),
  current: z.array(id).max(galleryPhotoLimit).default([]), currentVersions: z.record(id, z.string().regex(/^\d+$/u).nullable()).optional(),
  includeGroup: z.boolean().optional(), selectedOnly: z.boolean().optional(),
});
export const galleryNarrowInput = selection.extend({ project: id.optional(), reuse: z.boolean().optional(), keep: z.array(id).min(1).max(galleryPhotoLimit) });
export const gallerySnapshotAction = selection.extend({ op: z.enum(["snapshotImpact", "snapshotAttach", "snapshotRemove", "snapshotTrash", "snapshotReassess", "snapshotPlacement", "snapshotMakeBook","snapshotOmission"]),
  target: id.optional(), request: id.optional(), impactKey: z.string().regex(/^[a-f0-9]{64}$/u).optional(), placement: z.unknown().optional(),excluded:z.boolean().optional(),revision:z.number().int().positive().optional() });

export const galleryBrowseInput = gallerySnapshotInput.omit({ loaded: true }).extend({
  sort: z.enum(["default", "earliest", "latest", "recent", "fewest-people", "most-people", "highest-score", "lowest-score"]),
  after: id.optional(), signature: z.string().regex(/^[a-f0-9]{64}$/u).optional(), selected: selection.optional(), ids: z.array(id).max(galleryPhotoLimit).optional(),
});

async function scanGallery(tx: Tx, owner: string, input: z.infer<typeof gallerySnapshotInput>, signal: AbortSignal, restricted?: string[]) {
  const { project, reuse, search, place, filter, day, membership,batch } = input;
  if(batch&&place)throw new BookError("SELECTION_SCOPE","Choose one photo scope.",409);
  const asOf = (await tx.query<{ now: string }>("SELECT transaction_timestamp()::text AS now")).rows[0].now;
  if (search?.visual || search?.sharedLibrary) throw new BookError("SELECTION_SCOPE", "Choose photos in your own library or book.", 409);
  let assets = search ? (await readPhotoSearch(owner, { ...search, project, reuse,batch, details: false, memory: undefined, sharedLibrary: false }, signal, tx)).ids : restricted;
  if (restricted && search) { const allowed = new Set(restricted); assets = assets?.filter((asset) => allowed.has(asset)); }
  if (place) {
    const allowed = new Set((await readPlaceDirectory(owner, tx)).find((entry) => entry.id === place)?.assets ?? []);
    assets = assets ? assets.filter((asset) => allowed.has(asset)) : [...allowed];
  }
  const pages = project && !reuse && (filter === "on-page" || filter === "not-on-page") ? await readBookOccurrences(owner, project, false, tx) : null;
  const photos: GalleryPhoto[] = [];
  let after: string | undefined;
  let gallery: Awaited<ReturnType<typeof readAccountGallery>>;
  do {
    gallery = await readAccountGallery(owner, project, reuse, assets, { after, limit: 5000, asOf,batch }, tx);
    photos.push(...gallery.photos.filter((photo) => galleryPhotoMatches(photo, filter, day, membership, Boolean(pages?.byAsset[photo.id]?.length))));
    if (photos.length > 50_000) throw new BookError("SELECTION_LIMIT", "Filter to fewer than 50,000 matching photos.", 409);
    after = gallery.next ?? undefined;
  } while (after && !signal.aborted);
  if (signal.aborted) throw new BookError("SELECTION_CHANGED", "Search was interrupted. Try again.", 409);
  return { photos, revision: gallery.revision, batchBooks: gallery.batchBooks };
}

export async function createGallerySelection(owner: string, input: z.infer<typeof gallerySnapshotInput>, signal: AbortSignal) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const { photos, revision } = await scanGallery(tx, owner, input, signal, input.only);
    const selected = photos.map(({ id }) => id);
    const versions = Object.fromEntries(photos.map((photo) => [photo.id, photo.placementRevision ?? null]));
    if (!selected.length) throw new BookError("SELECTION_CHANGED", "There are no available photos in these results.", 409);
    return saveGallerySelection(tx, owner, input, revision, selected, versions);
  });
}

async function saveGallerySelection(tx: Tx, owner: string, input: z.infer<typeof gallerySnapshotInput>, revision: number | null,
  assets: string[], versions: Record<string, string | null>) {
  const { rows: [record] } = await tx.query<{ id: string }>(`INSERT INTO gallery_selection_snapshot(owner,project,reuse,revision,assets,versions)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [owner, input.project ?? null, Boolean(input.reuse), revision, assets, versions]);
  const loaded = new Set(input.loaded ?? []);
  return { token: record.id, count: assets.length, selected: assets.filter((asset) => loaded.has(asset)) };
}

/** Toggle complete matching capture-day groups, including unloaded photos. */
export async function toggleGalleryDays(owner: string, input: z.infer<typeof galleryDayInput>, signal: AbortSignal) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const prior = input.prior ? await resolveGallerySelection(owner, input.prior, tx) : null;
    if (prior && (prior.project !== (input.project ?? null) || prior.reuse !== Boolean(input.reuse)))
      throw new BookError("SELECTION_SCOPE", "Select photos in this view.", 409);
    const current = !prior && input.current.length ? await scanGallery(tx, owner, { ...input,
      filter: "all", day: "", membership: "", search: undefined }, signal, input.current) : null;
    if (current && current.photos.length !== new Set(input.current).size) throw new BookError("SELECTION_CHANGED", "Some selected photos changed.", 409);
    if (current?.photos.some((photo) => !input.currentVersions || !Object.hasOwn(input.currentVersions, photo.id) ||
      input.currentVersions[photo.id] !== (photo.placementRevision ?? null)))
      throw new BookError("PLACEMENT_CHANGED", "Some selected photos have newer changes. Select the updated photos again.", 409);
    if(prior&&input.batch){
      await requirePhotoUploadScope(owner,input.batch,tx);
      const matching=await tx.query(`SELECT count(DISTINCT n.asset)::int AS total FROM imported_photo_name n
        JOIN import_batch b ON b.id=n.batch AND b.owner=$1 WHERE b.id=$2 AND n.asset=ANY($3::uuid[])`,[owner,input.batch,prior.assets]);
      if(matching.rows[0].total!==prior.assets.length)throw new BookError("SELECTION_SCOPE","Select photos in this upload.",409);
    }
    if(prior&&input.place){
      const allowed=new Set((await readPlaceDirectory(owner,tx)).find(entry=>entry.id===input.place)?.assets??[]);
      if(prior.assets.some(asset=>!allowed.has(asset)))throw new BookError("SELECTION_SCOPE","Select photos in this place.",409);
    }
    const selected = new Map<string, string | null>(prior ? prior.assets.map((asset) => [asset, prior.versions[asset] ?? null])
      : (current?.photos ?? []).map((photo) => [photo.id, photo.placementRevision ?? null]));
    let restricted = input.only;
    if (input.selectedOnly) restricted = [...selected.keys()].filter((asset) => !input.only || input.only.includes(asset));
    const { photos, revision } = await scanGallery(tx, owner, input, signal, restricted);
    const days = new Set(input.groupDays);
    const group = photos.filter((photo) => days.has(photo.day));
    if (!group.length) throw new BookError("SELECTION_CHANGED", "These dates no longer have matching photos.", 409);
    const include = input.includeGroup ?? !group.every(({ id }) => selected.has(id));
    for (const photo of group) {
      if (!include) selected.delete(photo.id);
      else if (!selected.has(photo.id)) selected.set(photo.id, photo.placementRevision ?? null);
    }
    if (selected.size > 50_000) throw new BookError("SELECTION_LIMIT", "Select fewer than 50,000 photos at a time.", 409);
    if (!selected.size) return { token: null, count: 0, selected: [] };
    return saveGallerySelection(tx, owner, input, revision, [...selected.keys()], Object.fromEntries(selected));
  });
}

export async function narrowGallerySelection(owner: string, input: z.infer<typeof galleryNarrowInput>) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const record = await resolveGallerySelection(owner, input, tx);
    const keep = [...new Set(input.keep)];
    const selected = new Set(record.assets);
    if (record.project !== (input.project ?? null) || record.reuse !== Boolean(input.reuse) || keep.some((asset) => !selected.has(asset)))
      throw new BookError("SELECTION_SCOPE", "Choose photos in this selection.", 409);
    return saveGallerySelection(tx, owner, { project: input.project, reuse: input.reuse, filter: "all", day: "", membership: "", loaded: keep },
      record.revision, keep, Object.fromEntries(keep.map((asset) => [asset, record.versions[asset] ?? null])));
  });
}

export async function browseGalleryResults(owner: string, input: z.infer<typeof galleryBrowseInput>, signal: AbortSignal) {
  const snapshot = input.selected ? await resolveGallerySelection(owner, input.selected) : null;
  if (snapshot && (snapshot.project !== (input.project ?? null) || snapshot.reuse !== Boolean(input.reuse))) throw new BookError("SELECTION_SCOPE", "Select photos in this view.", 409);
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const scoped = await scanGallery(tx, owner, input, signal, snapshot?.assets ?? input.ids);
    const sort = input.sort === "default" ? input.project ? "earliest" : "latest" : input.sort;
    const ordered = scoped.photos.sort((a,b) => compareGalleryPhotos(a,b,sort) || a.id.localeCompare(b.id));
    const signature = createHash("sha256").update(JSON.stringify(ordered.map(({ id }) => id))).digest("hex");
    const position = input.after ? ordered.findIndex(({ id }) => id === input.after) : -1;
    if (input.after && (position < 0 || signature !== input.signature)) throw new BookError("SELECTION_CHANGED", "The matching photos changed. Open the current results again.", 409);
    const photos = ordered.slice(position + 1, position + 1 + galleryPageSize);
    const truncated = position + 1 + photos.length < ordered.length;
    return { ...scoped, photos, resultIds: ordered.map(({ id }) => id), signature, total: ordered.length, truncated, next: truncated ? photos.at(-1)?.id ?? null : null, uploadReviews: [] };
  });
}

export async function gallerySelectionMembership(owner: string, token: string, project: string | undefined, reuse: boolean, assets: string[]) {
  const { rows: [record] } = await pool.query<{ selected: string[] }>(`SELECT ARRAY(SELECT asset FROM unnest(s.assets) asset WHERE asset=ANY($5::uuid[])) AS selected
    FROM gallery_selection_snapshot s WHERE s.id=$1 AND s.owner=$2 AND s.project IS NOT DISTINCT FROM $3::uuid AND s.reuse=$4 AND s.expires_at>now()`,
  [token, owner, project ?? null, reuse, assets]);
  if (!record) throw new BookError("SELECTION_CHANGED", "Your selection expired. Select the updated results.", 409);
  return record.selected;
}

export async function resolveGallerySelection(owner: string, input: z.infer<typeof selection>, db: Pick<Tx, "query"> = pool) {
  const { rows: [record] } = await db.query<{ project: string | null; reuse: boolean; revision: number | null; assets: string[]; versions: Record<string, string | null> }>(
    "SELECT project,reuse,revision,assets,versions FROM gallery_selection_snapshot WHERE id=$1 AND owner=$2 AND expires_at>now()", [input.token, owner]);
  if (!record) throw new BookError("SELECTION_CHANGED", "Your selection expired. Select the current results again.", 409);
  const omitted = new Set(input.except);
  const assets = record.assets.filter((asset) => !omitted.has(asset));
  if (!assets.length || input.except.some((asset) => !record.assets.includes(asset))) throw new BookError("SELECTION_CHANGED", "Check the selected photos again.", 409);
  if (record.project) {
    const { rows: [project] } = await db.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL", [record.project, owner]);
    if (!project) throw new BookError("SELECTION_CHANGED", "Your book is unavailable. Select the current results.", 409);
  }
  const available = await db.query(`SELECT a.id FROM asset a WHERE a.owner=$1 AND a.id=ANY($2::uuid[]) AND a.deleted_at IS NULL
    AND ($3::uuid IS NULL OR $4=(NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.asset=a.id AND pa.project=$3 AND pa.included)))`, [owner, assets, record.project, record.reuse]);
  if (available.rowCount !== assets.length) throw new BookError("SELECTION_CHANGED", "Some selected photos changed. Select the updated results.", 409);
  return { ...record, assets, scope: record.reuse ? undefined : record.project ?? undefined };
}

export async function applyGallerySelection(owner: string, input: z.infer<typeof gallerySnapshotAction>) {
  const record = await resolveGallerySelection(owner, input);
  const { assets, scope } = record;
  if (input.op === "snapshotImpact" && !record.reuse && (scope ?? undefined) === input.target) return photoRemovalImpact(owner, assets, scope);
  if (input.op === "snapshotAttach" && input.target) return editLibrary(owner, input.target, { op: "attach", assets });
  if (input.op === "snapshotMakeBook" && !record.project && input.request) return { project: await createBookFromPhotos(owner, assets, input.request) };
  if (input.op === "snapshotTrash" && !record.project && !record.reuse) return trashLibraryPhotos(owner, assets, input.impactKey);
  if(input.op==="snapshotOmission"&&scope&&input.target===scope&&input.excluded!==undefined&&input.revision!==undefined&&input.request)
    return editPhotoOmission(owner,{project:scope,assets,revision:input.revision,excluded:input.excluded,request:input.request});
  if (input.op === "snapshotRemove" && scope && input.target === scope) return editLibrary(owner, scope, { op: "remove", assets, impactKey: input.impactKey });
  if (input.op === "snapshotReassess") return reassessPhotos(owner, assets, scope);
  if (input.op === "snapshotPlacement" && !record.reuse && input.placement && typeof input.placement === "object") {
    const action = placementAction.parse({ ...input.placement, assets: assets.slice(0, 1), revision: undefined,
      versions: record.versions });
    if (action.op === "undoPlacement") throw new BookError("SELECTION_SCOPE", "Undo the original photo change.", 409);
    return transaction((tx) => applyPlacement(tx, owner, scope ?? null, { ...action, assets }));
  }
  throw new BookError("SELECTION_SCOPE", "Choose an action for these photos.", 409);
}
