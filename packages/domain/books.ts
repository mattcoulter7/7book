import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, readableEditorialVersions, legacyEditorialVersion, legacyRubric, rubric } from "@7book/ai/editorial";
import { BookError, id, revision } from "@7book/contracts";
import { rememberedName } from "@7book/contracts/memory-name";
import type { PhotoTransform } from "@7book/contracts/photo-edit";
import { transaction, type Tx } from "@7book/db";
import { layoutBook, resolutionWarnings } from "../../packages/book/layout";
import { estimateBookPdf, pdfMegabyte } from "../../packages/book/pdf-size";
import { bookFormats, bookSize, isBookSize, type BookSize } from "../../packages/book/formats";
import { fontHashes } from "../../packages/book/fonts";
import { mapRegions } from "../../packages/book/map-source";
import type { AssetGeometry, Story, Scene } from "../../packages/book/types";
import { bookOccurrences } from "../../packages/book/occurrences";
import { lockProject, setBookPickTarget, touchBook, refreshPlaceDayPicks } from "./memories";
import { hosted, takeHostedUsage } from "./credits";
import { memoryEvidence, orderMemories, type MemoryOrder, type MemoryPosition } from "./memory-order";
import { addBookMapArtwork } from "./book-map-artwork";
import { audienceCoverPhotos, bookAudienceOptions } from "./book-audience";
import { effectivePhotoPlacement, placeDayKey, auditPlaceDayMemories } from "./place-day";
import { contextPublicationPending } from "./context-backfill";
import { lockOwnerContext } from "./context-epoch";

type Book = { id: string; owner: string; title: string; revision: number; conversion_draft: boolean; map: boolean; include_cover: boolean; include_closing: boolean; memory_order: MemoryOrder; pdf_limit_mb: number | null;
  photo_fit: "fill" | "fit"; pick_count: number; size: BookSize;
  cover_asset: string | null; cover_focal_x: number; cover_focal_y: number; audience: string[] };
type Selection = AssetGeometry & { memory: string; score: number | null; embedding: boolean; ratingKind: string | null; uncertainty: string | null; pinned: boolean };
const focal = z.number().min(0).max(1);
export const bookAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("size"), revision, size: z.custom<BookSize>(isBookSize) }),
  z.object({ op: z.literal("pdfLimit"), revision, megabytes: z.number().int().min(1).max(10000).nullable() }),
  z.object({ op: z.literal("photo_fit"), revision, fit: z.enum(["fill", "fit"]) }),
  z.object({ op: z.literal("pick_count"), revision, count: z.number().int().min(1).max(7) }),
  z.object({ op: z.literal("map"), revision, enabled: z.boolean() }),
  z.object({ op: z.literal("include_cover"), revision, enabled: z.boolean() }),
  z.object({ op: z.literal("include_closing"), revision, enabled: z.boolean() }),
  z.object({ op: z.literal("audience"), revision, audience: z.array(z.string().min(1).max(160)).max(20) }),
  z.object({ op: z.literal("cover"), revision, asset: id.nullable(), x: focal.default(0.5), y: focal.default(0.5) }),
  z.object({ op: z.literal("export"), revision, request: id, manualReview: z.boolean(), acceptResolution: z.boolean(), expectedCover: id.nullable(),
    expectedPreview: z.string().regex(/^[a-f0-9]{64}$/u).optional() }),
  z.object({ op: z.literal("retryExport"), job: id }),
]);

export function suggestCover<T extends AssetGeometry & { score: number | null; ratingKind?: string | null; uncertainty?: string | null }>(
  photos: T[], heroes: (string | null)[], size: BookSize = "legacy") {
  const { width, height } = bookFormats[size];
  const ratio = width / (height * .8);
  const suitability = (p: T) => Math.min(p.width / p.height / ratio, ratio / (p.width / p.height));
  const rated = photos.filter((photo) => photo.score !== null).sort((a, b) =>
    b.score! - a.score! || suitability(b) - suitability(a));
  return rated[0] ?? photos.find((photo) => photo.id === heroes.find(Boolean)) ?? photos[0];
}

async function loadBook(tx: Tx, viewer: string, project: string, shared: "view" | "edit" | null = null) {
  const { rows: [book] } = await tx.query<Book>(`SELECT id,owner,title,revision,conversion_draft,map,include_cover,include_closing,cover_asset,cover_focal_x,cover_focal_y,memory_order,photo_fit,pick_count,size,audience,pdf_limit_mb
    FROM project p WHERE id=$1 AND NOT historical_archive AND NOT conversion_draft AND ($3::text IS NULL AND owner=$2 OR $3 IS NOT NULL AND NOT p.library_import AND NOT p.conversion_draft AND p.archived_at IS NULL
      AND EXISTS(SELECT 1 FROM project_share s WHERE s.project=p.id AND s.viewer=$2 AND ($3='view' OR s.role='edit'))
      AND EXISTS(SELECT 1 FROM app_profile a WHERE a.id=p.owner AND a.enabled))`, [project, viewer, shared]);
  if (!book) return null;
  book.size = bookSize(book.size);
  const { rows: memories } = await tx.query<MemoryPosition & Pick<Story, "title" | "accent" | "hero" | "note">
    & { title_manual: boolean; revision: number; included: boolean; place_source: string | null; photo_count:number }>(`SELECT
    m.id,m.title,m.title_manual,m.revision,m.included,location,accent,hero,start_date::text,end_date::text,date_confirmed,position,m.latitude,m.longitude,location_confirmed,
    m.place_regions,m.google_place_id,m.place_identity,m.place_id,canonical.source AS place_source,CASE WHEN m.note_printable THEN m.context_note END AS note,
    (SELECT count(*)::int FROM visible_memory_asset ma WHERE ma.memory=m.id) AS photo_count
    FROM memory m LEFT JOIN place canonical ON canonical.id=m.place_id WHERE m.project=$1
    AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)`, [project]);
  const ordered = orderMemories(memories, await memoryEvidence(tx, project), book.memory_order);
  const { rows: selected } = await tx.query<Selection>(`SELECT a.id,a.width,a.height,a.name AS alt,s.memory,s.pinned,
    CASE WHEN a.note_printable THEN a.context_note END AS note,
    ma.focal_x AS "focalX",ma.focal_y AS "focalY",(aa.result->>'score')::int AS score,
    aa.kind AS "ratingKind",aa.result->>'uncertainty' AS uncertainty,
    EXISTS (SELECT 1 FROM asset_embedding ae WHERE ae.asset=a.id AND ae.preprocess_version=$5 AND ae.input_checksum=d.checksum AND ae.space=$6) AS embedding
    FROM selection_item s JOIN memory m ON m.id=s.memory AND m.project=$1 AND m.included AND m.selection_accepted
    JOIN memory_asset ma ON ma.memory=s.memory AND ma.asset=s.asset AND NOT ma.excluded
    JOIN project_asset pa ON pa.project=m.project AND pa.asset=s.asset AND pa.included
    JOIN asset a ON a.id=s.asset AND a.owner=$2 AND a.state='ready' AND a.deleted_at IS NULL
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$5
    LEFT JOIN LATERAL (SELECT result,kind FROM asset_analysis r WHERE r.asset=a.id AND r.input_checksum=d.checksum
      AND ((r.kind=$3 AND r.version=ANY($9::text[])) OR (r.kind=$7 AND r.version=$8))
      ORDER BY (r.version=$4) DESC,(r.kind=$3) DESC,array_position($9::text[],r.version),r.created_at DESC LIMIT 1) aa ON true
    ORDER BY s.memory,s.position`, [project, book.owner, rubric, editorialVersion, lock.preprocessingVersion,
      embeddingSpace, legacyRubric, legacyEditorialVersion, readableEditorialVersions]);
  const grouped = Map.groupBy(selected, (photo) => photo.memory);
  const published = ordered.filter(({ memory }) => memory.included);
  const stories = published.map(({ memory, day, end, location, place, places, destinations, googlePlaceId }) => ({
    id: memory.id, title: (memory.title_manual ? memory.title : location || rememberedName(memory.title)) || day || "Undated memory",
    captionTitle: memory.title_manual ? memory.title : !location ? rememberedName(memory.title) : undefined,
    description: "", note: memory.note,
    chapter: null,
    accent: memory.accent, hero: memory.hero, location,
    dates: day && end && day !== end ? day + " – " + end : day ?? "",
    placeAttribution: memory.place_source === "osm" ? "© OpenStreetMap contributors" : memory.place_source === "overture" ? "Overture Maps Foundation"
      : memory.place_source === "geoapify" ? "© Geoapify · © OpenStreetMap contributors" : undefined,
    coordinates: place, destinations, googlePlaceId, places: memory.location_confirmed && place
      ? [{ ...place, name: memory.location || null, photos: 0 }, ...places].reduce<typeof places>((all, item) => {
        const same = all.find((saved) => Math.abs(saved.latitude - item.latitude) < .0005 &&
          Math.abs(saved.longitude - item.longitude) < .0005 && (!item.name || !saved.name || item.name === saved.name));
        if (same) same.photos += item.photos;
        else all.push({ regions: [], ...item });
        return all;
      }, []) : places,
    photos: grouped.get(memory.id) ?? [], photoFit: book.photo_fit,
  }));
  const photos = stories.flatMap((story) => story.photos);
  const coverPhotos = book.audience.length ? await audienceCoverPhotos(tx, book.owner, project, book.audience)
    : [...photos].sort((left, right) => (right.score ?? -1) - (left.score ?? -1));
  const suggested = suggestCover(coverPhotos, stories.map((memory) => memory.hero), book.size);
  const override = coverPhotos.find((photo) => photo.id === book.cover_asset);
  const cover = book.include_cover ? (override ? { ...override, focalX: book.cover_focal_x, focalY: book.cover_focal_y } : suggested) : undefined;
  const memoryRevisions = Object.fromEntries(published.map(({ memory }) => [memory.id, memory.revision]));
  const visits = ordered.map(({ memory, day, location }) => ({ id: memory.id, placeId: memory.place_id ?? null,
    title: location || rememberedName(memory.title) || day || "Undated memory", day, included: memory.included, photoCount:memory.photo_count }));
  return { book, stories, photos, cover, coverPhotos, memoryRevisions, visits, invalidCover: Boolean(book.include_cover && book.cover_asset && !override) };
}

async function sceneForBook({ book, stories, cover }: NonNullable<Awaited<ReturnType<typeof loadBook>>>, strict: boolean) {
  return layoutBook(book.title, book.revision, stories, book.map, strict, cover, book.map ? await mapRegions() : undefined,
    { cover: book.include_cover, closing: book.include_closing, photoFit: book.photo_fit, size: book.size });
}

/** Read-only, revision-bound size preview using the same print layout as the saved book. */
export async function readBookSizePreview(viewer:string,project:string,size:BookSize,expectedRevision:number,asset?:string,editor=false){
  return transaction(async tx=>{
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data=await loadBook(tx,viewer,project,editor?"edit":null);
    if(!data||data.book.conversion_draft)throw new BookError("BOOK_NOT_FOUND","Book not found.",404);
    if(data.book.revision!==expectedRevision)throw new BookError("PREVIEW_CHANGED","The book changed. Open the current size preview.",409);
    const cover=data.book.cover_asset&&!data.invalidCover?data.cover:data.book.include_cover?suggestCover(data.coverPhotos,data.stories.map(story=>story.hero),size):undefined;
    const scene=await sceneForBook({...data,book:{...data.book,size},cover},false);
    const page=scene.pages.find(page=>page.memory&&page.frames.some(frame=>frame.asset===asset))??scene.pages.find(page=>page.memory&&page.frames.length)??scene.pages[0];
    return {revision:data.book.revision,size,width:scene.width,height:scene.height,page,pages:scene.pages.length,collages:scene.pages.filter(page=>page.frames.length>1).length};
  });
}

export async function readBookOccurrences(owner: string, project: string, editor = false, existingTx?: Tx) {
  if (existingTx) {
    const data = await loadBook(existingTx, owner, project, editor ? "edit" : null);
    return data ? bookOccurrences(await sceneForBook(data, false)) : null;
  }
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project, editor ? "edit" : null);
    return data ? bookOccurrences(await sceneForBook(data, false)) : null;
  });
}

export async function requireFrameOccurrence(tx: Tx, owner: string, project: string, memory: string, page: number, asset: string, other?: string) {
  const data = await loadBook(tx, owner, project);
  const scene = data && await sceneForBook(data, false);
  const sheet = scene?.pages.find((item) => item.number === page && item.memory === memory);
  if (!sheet?.frames.some((frame) => frame.asset === asset) || other && !sheet.frames.some((frame) => frame.asset === other))
    throw new BookError("PREVIEW_CHANGED", "These photos moved to different pages. Open the current preview.", 409);
}

export type ExportRecord = { id: string; state: string; issue: string | null; created_at: Date; expires_at: Date; pdfBytes: number | null; pdfLimitMb: number | null;
  pages: number | null; size: BookSize | null; pageImages: boolean | null; previewHash: string | null; revision: number };
export async function readSharedBook(viewer: string, project: string) {
  const result = await transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {rows:[historical]}=await tx.query<{title:string;revision:number;size:BookSize;prior_scene:Scene|null}>(`SELECT p.title,p.revision,p.size,h.prior_scene
      FROM project_history h JOIN project p ON p.id=h.project JOIN app_profile owner ON owner.id=p.owner AND owner.enabled
      JOIN project_share share ON share.project=p.id AND share.viewer=$2
      WHERE p.id=$1 AND p.archived_at IS NULL AND h.review_required`,[project,viewer]);
    if(historical){
      // Previously approved output may only be shown while all visible frames are still authorized.
      const assets=[...new Set(historical.prior_scene?.pages.flatMap(page=>page.frames.map(frame=>frame.asset))??[])];
      const valid=!assets.length || Boolean((await tx.query(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM unnest($2::uuid[]) AS requested(id)
        WHERE NOT EXISTS(SELECT 1 FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL
          WHERE pa.project=$1 AND pa.included AND pa.asset=requested.id))`,[project,assets])).rowCount);
      const format=bookSize(historical.size), dimensions=bookFormats[format];
      const scene:Scene=historical.prior_scene&&valid?historical.prior_scene:{revision:historical.revision,title:historical.title,style:"7book",width:dimensions.width,height:dimensions.height,pages:[],format};
      return {scene,visits:[],migrationReviewRequired:true};
    }
    const data = await loadBook(tx, viewer, project, "view");
    if (!data) return null;
    const scene = await sceneForBook(data, false);
    const printed = new Set(scene.pages.filter((page) => page.memory && page.frames.length).map((page) => page.memory));
    return { scene, visits: data.visits.filter((visit) => printed.has(visit.id)), migrationReviewRequired:false };
  });
  return result && !result.migrationReviewRequired ? { ...result, scene: await addBookMapArtwork(project, result.scene) } : result;
}

export async function readBook(owner: string, project: string, coverOnly = false, editor = false) {
  if (!editor && !coverOnly) await transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`SELECT m.id FROM memory m JOIN project p ON p.id=m.project
      WHERE p.id=$1 AND p.owner=$2 AND NOT p.historical_archive AND p.archived_at IS NULL AND NOT p.conversion_draft AND m.included AND m.automatic_picks
      AND EXISTS(SELECT 1 FROM memory_asset ma JOIN asset a ON a.id=ma.asset JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset
        WHERE ma.memory=m.id AND NOT ma.excluded AND a.state='ready' AND NOT a.original_missing AND a.deleted_at IS NULL AND pa.included)
      AND NOT EXISTS(SELECT 1 FROM selection_item s JOIN asset a ON a.id=s.asset WHERE s.memory=m.id AND a.state='ready'
        AND NOT a.original_missing AND a.deleted_at IS NULL) ORDER BY m.id`, [project, owner]);
    if (!rows.length) return;
    const locked = await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND NOT historical_archive AND NOT conversion_draft AND archived_at IS NULL FOR UPDATE", [project, owner]);
    if (!locked.rowCount) return;
    for (const { id } of rows) {
      const current = await tx.query("SELECT 1 FROM memory WHERE id=$1 AND automatic_picks AND included FOR UPDATE", [id]);
      if (current.rowCount) await refreshPlaceDayPicks(tx, id);
    }
    await touchBook(tx, project);
  });
  const result = await transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project, editor ? "edit" : null);
    if (!data) return null;
    if (editor) return { ...data, book: { ...data.book, audience: [] },
      scene: await sceneForBook(data, false), issues: [], warnings: [], manual: false, blocked: false, exports: [], previewHash: undefined };
    if (coverOnly) {
      const scene = await sceneForBook({ ...data, book: { ...data.book, map: false, include_closing: false },
        stories: data.book.include_cover ? [] : data.stories.slice(0, 1) }, false);
      return { ...data, scene, issues: [], warnings: [], manual: false, blocked: false, exports: [], previewHash: undefined };
    }
    const preflight = await checkBook(tx, data);
    const { rows: exports } = await tx.query<ExportRecord>(`SELECT e.id,e.state,e.issue,e.created_at,e.expires_at,(e.artifact->>'pages')::int AS pages,
      s.scene->>'format' AS size,s.revision,s.preview_hash AS "previewHash",(e.artifact->>'pageImages')::boolean AS "pageImages",
      (e.artifact->>'pdfBytes')::float8 AS "pdfBytes", (s.scene->>'pdfLimitMb')::int AS "pdfLimitMb"
      FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot
      WHERE e.project=$1 AND e.owner=$2 AND e.expires_at>now() ORDER BY e.created_at DESC LIMIT 15`, [project, owner]);
    return { ...data, ...preflight, pdfEstimate: estimateBookPdf(preflight.scene), exports, audienceOptions: await bookAudienceOptions(tx, owner, project) };
  });
  if (!result || coverOnly) return result;
  const scene = await addBookMapArtwork(project, result.scene, !result.book.conversion_draft);
  if (scene === result.scene) return result;
  return { ...result, scene, pdfEstimate: estimateBookPdf(scene),
    previewHash: result.previewHash ? createHash("sha256").update(JSON.stringify(scene)).digest("hex") : undefined };
}

export async function readReviewWarnings(owner: string, project: string) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project);
    if (!data) return [];
    const memories = new Map(data.photos.map(({ id, memory }) => [id, memory]));
    return resolutionWarnings(await sceneForBook(data, false)).map((warning) => ({ ...warning, memory: memories.get(warning.asset) ?? null }));
  });
}

async function checkBook(tx: Tx, data: NonNullable<Awaited<ReturnType<typeof loadBook>>>, cachedArtwork = false) {
  const { book, stories, invalidCover, photos } = data;
  const { rows: [pending] } = await tx.query<{ unresolved: number; preparing: number; transferring: number }>(`SELECT
    count(*) FILTER (WHERE a.state='ready' AND ma.asset IS NULL)::int AS unresolved,
    count(*) FILTER (WHERE a.state='queued')::int AS preparing,
    (SELECT count(*)::int FROM upload_session u WHERE (u.project=$1 OR EXISTS(SELECT 1 FROM project_source_batch b WHERE b.project=$1 AND b.batch=u.batch))
      AND u.state='transferring' AND u.created_at>now()-interval '7 days') AS transferring
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
    WHERE pa.project=$1 AND pa.included`, [book.id]);
  const issues: string[] = [];
  if (!stories.length) issues.push("This book has no included memories.");
  for (const story of stories) {
    if (!story.photos.length) issues.push(`“${story.title}” has no selected photos.`);
  }
  if (pending.transferring) issues.push("Finish or cancel the active photo transfers before exporting.");
  if (pending.preparing) issues.push(`Still being prepared · ${pending.preparing} ${pending.preparing === 1 ? "photo" : "photos"}`);
  if (book.map && !stories.some((story) => story.coordinates || story.places.length)) issues.push("The memory map has no locations.");
  if (invalidCover) issues.push("The saved cover photo is unavailable. This preview uses the automatic cover.");
  let scene;
  try { scene = await sceneForBook(data, true); }
  catch (error) {
    if (!(error instanceof BookError)) throw error;
    issues.push(error.message + " The export will use the text that fits in the preview.");
    scene = await sceneForBook(data, false);
  }
  if (cachedArtwork) scene = await addBookMapArtwork(book.id, scene, false, tx);
  let coverageBlocked = false;
  {
    coverageBlocked = Boolean(pending.transferring) || !scene.pages.some((page) => page.memory && page.frames.length);
    if (await contextPublicationPending(tx, book.owner, book.id)) {
      issues.push("Updating places. You can download the refreshed book when its places are up to date.");
      coverageBlocked = true;
    }
    const { rows: conflicts } = await tx.query<{ title: string; place_pick_conflict: string }>(`SELECT title,place_pick_conflict FROM memory
      WHERE project=$1 AND included AND place_pick_conflict IS NOT NULL AND EXISTS(SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=memory.id)`, [book.id]);
    for (const memory of conflicts) {
      issues.push(`“${memory.title}” needs a pick review. ${memory.place_pick_conflict}`);
      coverageBlocked = true;
    }
    const placements = await effectivePhotoPlacement(tx, book.owner, book.id);
    const { rows: members } = await tx.query<{ asset: string; memory: string; excluded: boolean; included: boolean; original_missing: boolean; title: string; place_id: string; local_day: string }>(
      `SELECT ma.asset,ma.memory,ma.excluded,m.included,m.title,m.place_id,m.local_day::text,a.original_missing
      FROM memory_asset ma JOIN memory m ON m.id=ma.memory JOIN asset a ON a.id=ma.asset WHERE ma.project=$1`, [book.id]);
    const expected = new Map(placements.filter((row) => row.eligible && row.place_id && row.local_day)
      .map((row) => [row.asset, placeDayKey(row.place_id, row.local_day)]));
    const eligible = members.filter((row) => expected.get(row.asset) === placeDayKey(row.place_id, row.local_day) && row.included && !row.excluded);
    const byMemory = Map.groupBy(eligible, (row) => row.memory);
    for (const [memory, photos] of byMemory) {
      const printable = new Set(photos.filter((photo) => !photo.original_missing).map(({ asset }) => asset));
      if (!printable.size || !scene.pages.some((page) => page.memory === memory && page.frames.some((frame) => printable.has(frame.asset)))) {
        issues.push(`“${photos[0].title}” needs an available photo on its pages.`);
        coverageBlocked = true;
      }
    }
    for (const page of scene.pages.filter((page) => page.memory)) {
      if (page.frames.some((frame) => !byMemory.get(page.memory!)?.some((photo) => photo.asset === frame.asset && !photo.original_missing))) {
        coverageBlocked = true;
        issues.push("A photo on these pages is unavailable or has changed place. Review its memory before exporting.");
      }
    }
    if ((await auditPlaceDayMemories(tx, book.id)).length) {
      issues.push("Some photos are still being added to their place and day. Refresh the book before exporting.");
      coverageBlocked = true;
    }
  }
  return { scene, previewHash: createHash("sha256").update(JSON.stringify(scene)).digest("hex"), issues, warnings: resolutionWarnings(scene),
    omissions: pending.unresolved, blocked: scene.pages.length === 0 || coverageBlocked,
    manual: photos.some((photo) => !photo.embedding || photo.score === null) };
}

export async function editBook(owner: string, project: string, data: z.infer<typeof bookAction>) {
  return transaction(async (tx) => {
    if (data.op === "export") await lockOwnerContext(tx,owner);
    const current = await lockProject(tx, owner, project, data.op !== "export" && data.op !== "retryExport");
    if (data.op === "export") {
      const scope = `book:export:${project}`;
      const { rows: [alias] } = await tx.query<{ result: { job: string; revision: number; previewHash: string } }>(
        "SELECT result FROM idempotency WHERE owner=$1 AND scope=$2 AND key=$3", [owner, scope, data.request]);
      if (alias) {
        if (alias.result.revision !== data.revision || alias.result.previewHash !== data.expectedPreview)
          throw new BookError("PREVIEW_CHANGED", "This export request belongs to an earlier preview.", 409);
        const available = await tx.query("SELECT 1 FROM export_job WHERE id=$1 AND owner=$2 AND project=$3 AND expires_at>now()", [alias.result.job, owner, project]);
        if (!available.rowCount) throw new BookError("EXPORT_UNAVAILABLE", "This earlier export has expired.", 409);
        return alias.result.job;
      }
      const { rows: [previous] } = await tx.query<{ id: string; revision: number; preview_hash: string | null }>(`SELECT e.id,s.revision,s.preview_hash FROM export_job e
        JOIN book_snapshot s ON s.id=e.snapshot WHERE e.project=$1 AND e.owner=$2 AND e.request_key=$3`, [project, owner, data.request]);
      if (previous) {
        if (previous.revision !== data.revision || previous.preview_hash && previous.preview_hash !== data.expectedPreview)
          throw new BookError("PREVIEW_CHANGED", "This export request belongs to an earlier preview.", 409);
        return previous.id;
      }
    }
    if ("revision" in data && current.revision !== data.revision) throw new BookError("REVISION_CONFLICT", "The book changed. Reload the preview and try again.", 409);
    if (data.op === "size") {
      await tx.query("UPDATE project SET size=$2 WHERE id=$1", [project, data.size]);
      await touchBook(tx, project);
      return;
    }
    if (data.op === "pdfLimit") {
      if (current.owner !== owner) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      await tx.query("UPDATE project SET pdf_limit_mb=$2 WHERE id=$1", [project, data.megabytes]);
      await touchBook(tx, project);
      return;
    }
    if (data.op === "photo_fit") {
      await tx.query("UPDATE project SET photo_fit=$2 WHERE id=$1", [project, data.fit]);
      await touchBook(tx, project);
      return;
    }
    if (data.op === "pick_count") {
      await setBookPickTarget(tx, project, data.count);
      await touchBook(tx, project);
      return;
    }
    if (data.op === "map" || data.op === "include_cover" || data.op === "include_closing") {
      await tx.query(`UPDATE project SET ${data.op}=$2 WHERE id=$1`, [project, data.enabled]);
      await touchBook(tx, project);
      return;
    }
    if (data.op === "retryExport") {
      if (hosted) await takeHostedUsage(tx, owner, "export", 20);
      const { rowCount } = await tx.query(`UPDATE export_job SET state='pending',issue=NULL,attempt=0,lease_until=NULL WHERE id=$1 AND owner=$2 AND project=$3
        AND state='failed' AND expires_at>now() AND coalesce(issue,'') NOT LIKE '%size limit%'`, [data.job, owner, project]);
      if (!rowCount) throw new BookError("EXPORT_UNAVAILABLE", "This export cannot be retried.", 409);
      return;
    }
    if (data.op === "audience") {
      if (current.owner !== owner) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      const audience = [...new Set(data.audience)];
      const options = new Set((await bookAudienceOptions(tx, owner, project)).map(({ key }) => key));
      const { rows: [previous] } = await tx.query<Pick<Book, "audience">>("SELECT audience FROM project WHERE id=$1 AND NOT library_import", [project]);
      if (!previous) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      if (audience.some((key) => !options.has(key) && !previous.audience.includes(key))) {
        throw new BookError("AUDIENCE_CHANGED", "Someone in this list is no longer available.", 409);
      }
      await tx.query("UPDATE project SET audience=$2 WHERE id=$1", [project, audience]);
      await touchBook(tx, project);
      return;
    }
    const content = (await loadBook(tx, current.owner, project))!;
    if (data.op === "export" && (content.book.conversion_draft || (await tx.query("SELECT 1 FROM project_history WHERE project=$1 AND review_required",[project])).rowCount)) throw new BookError("CONVERSION_REVIEW", "Review your updated book before exporting.", 409);
    if (data.op === "cover") {
      if (data.asset && !content.coverPhotos.some((photo) => photo.id === data.asset)) {
        throw new BookError("INVALID_COVER", "Choose a photo from the available cover photos.");
      }
      await tx.query("UPDATE project SET cover_asset=$2,cover_focal_x=$3,cover_focal_y=$4 WHERE id=$1", [project, data.asset, data.x, data.y]);
      await touchBook(tx, project);
      return;
    }
    const existing = await tx.query<{ id: string }>("SELECT id FROM export_job WHERE project=$1 AND request_key=$2", [project, data.request]);
    if (existing.rows[0]) return existing.rows[0].id;
    if ((content.cover?.id ?? null) !== data.expectedCover) throw new BookError("COVER_CHANGED", "The cover changed. Review the refreshed cover first.", 409);
    const { issues, warnings, manual, scene, blocked, previewHash } = await checkBook(tx, content, true);
    if (data.expectedPreview !== previewHash) throw new BookError("PREVIEW_CHANGED", "The book preview changed. Review the refreshed pages before exporting.", 409);
    if (blocked) throw new BookError("EXPORT_PREFLIGHT", issues[0] ?? "Include at least one page to export.", 409);
    if ((manual || issues.length) && !data.manualReview) throw new BookError("EXPORT_REVIEW", "Confirm your review of the current preview first.", 409);
    if (warnings.length && !data.acceptResolution) throw new BookError("EXPORT_RESOLUTION", "Review the print-resolution warnings first.", 409);
    const sceneAssets = [...new Set(scene.pages.flatMap(({ frames }) => frames.map(({ asset }) => asset)))];
    const { rows: transforms } = await tx.query<{ id: string; visual_transform: PhotoTransform }>(
      "SELECT id,visual_transform FROM asset WHERE id=ANY($1::uuid[]) AND owner=$2 AND visual_transform IS NOT NULL",
      [sceneAssets, owner]);
    const frozen = { ...scene, fontHashes, preprocessVersion: lock.preprocessingVersion, pdfLimitMb: content.book.pdf_limit_mb,
      pdfLimitBytes: content.book.pdf_limit_mb ? content.book.pdf_limit_mb * pdfMegabyte : null,
      photoTransforms: Object.fromEntries(transforms.map(({ id, visual_transform }) => [id, visual_transform])) };
    const hash = createHash("sha256").update(JSON.stringify(frozen)).digest("hex");
    {
      const { rows: [matching] } = await tx.query<{ id: string }>(`SELECT e.id FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot
        WHERE e.project=$1 AND e.owner=$2 AND s.content_hash=$3 AND e.expires_at>now() AND e.state IN ('pending','running','done')
        ORDER BY e.created_at DESC LIMIT 1`, [project, owner, hash]);
      if (matching) {
        await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,$2,$3,$4)", [owner, `book:export:${project}`, data.request,
          { job: matching.id, revision: data.revision, previewHash }]);
        return matching.id;
      }
    }
    if (hosted) await takeHostedUsage(tx, owner, "export", 20);
    const { rows: [snapshot] } = await tx.query<{ id: string }>(`INSERT INTO book_snapshot(project,owner,revision,content_hash,scene,preview_hash)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (project,content_hash) DO UPDATE SET preview_hash=coalesce(book_snapshot.preview_hash,excluded.preview_hash) RETURNING id`,
    [project, owner, content.book.revision, hash, frozen, previewHash]);
    await tx.query(`INSERT INTO snapshot_asset(snapshot,owner,asset)
      SELECT $1,$2,asset FROM unnest($3::uuid[]) asset ON CONFLICT DO NOTHING`, [snapshot.id, owner, sceneAssets]);
    if (manual) {
      const dependencies = Array.from(Map.groupBy(content.photos, (photo) => photo.memory), ([memory, photos]) => ({
        memory, bypassed: [...(photos.some((photo) => !photo.embedding) ? ["embedding"] : []),
          ...(photos.some((photo) => photo.score === null) ? ["editorial"] : [])],
      })).filter((item) => item.bypassed.length);
      await tx.query(`INSERT INTO manual_review(memory,membership_revision,stack_revision,selection_revision,bypassed,reviewer)
        SELECT m.id,m.membership_revision,m.stack_revision,m.selection_revision,d.bypassed,$3
        FROM memory m JOIN jsonb_to_recordset($2::jsonb) d(memory uuid,bypassed jsonb) ON d.memory=m.id
        WHERE m.project=$1 AND m.included ON CONFLICT DO NOTHING`, [project, JSON.stringify(dependencies), owner]);
    }
    const job = randomUUID();
    await tx.query("INSERT INTO export_job(id,snapshot,project,owner,request_key) VALUES ($1,$2,$3,$4,$5)",
      [job, snapshot.id, project, owner, data.request]);
    return job;
  });
}
