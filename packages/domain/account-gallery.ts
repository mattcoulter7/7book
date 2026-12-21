import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, parseCapture, type RawMetadata } from "@7book/clustering/metadata";
import { BookError, id, ids, revision } from "@7book/contracts";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { savedPlace } from "@7book/contracts/saved-place";
import type { PhotoTransform } from "@7book/contracts/photo-edit";
import { pool, transaction, type Tx } from "@7book/db";
import { lock } from "@7book/ai";
import { editLibrary, undoBookRemoval, undoLibraryAttachment } from "./library";
import { lockProject, touchBook } from "./memories";
import { refreshMetadata, regroupAsset } from "./metadata";
import { queueGrouping } from "./memory-grouping";
import { queueVenueReconciliation } from "./memory-venues";
import { trashLibraryPhotos, undoLibraryRemoval } from "./asset-lifecycle";
import { photoRemovalImpact } from "./photo-removal";
import { reassessPhotos } from "./photo-analysis";
import { editorialVersion } from "@7book/ai/editorial";
import { calendarApplies, memoryEvidence, nearbyCapture, summarizeMemory, type MemoryPosition } from "./memory-order";
import { readUploadReviews } from "./upload-review";
import { readPhotoProcessing } from "./processing-report";
import { applyPlacement, newBookPipelineVersion, placementRequest, v2Owner } from "./photo-placement";
import { effectivePhotoPlacement, reliableCapture } from "./place-day";

export async function libraryImport(owner: string) {
  const { rows: [row] } = await pool.query<{ id: string }>(`INSERT INTO project(owner,title,timezone,library_import)
    SELECT id,'Photo library',timezone,true FROM app_profile WHERE id=$1 AND enabled AND onboarded
    ON CONFLICT (owner) WHERE library_import DO UPDATE SET library_import=true RETURNING id`, [owner]);
  if (!row) throw new BookError("PROFILE_REQUIRED", "Finish setting up your profile.", 403);
  return row.id;
}

export async function existingLibraryImport(owner: string) {
  return (await pool.query<{id:string}>("SELECT id FROM project WHERE owner=$1 AND library_import",[owner])).rows[0]?.id ?? null;
}

type Status = "done" | "running" | "pending" | "retrying" | "failed" | "waiting" | "previous" | "blocked" | "canceled";
export type GalleryUpload = { id: string; at: string; archiveNames: string[]; approved?: boolean };
export type GalleryMemory = { id: string; title: string; project: string };
export type GalleryPhoto = {
  people?: string[];
  peopleCount?: number | null;
  upload?: GalleryUpload | null;
  id: string; day: string | null; thumbnail: boolean; member: string | null; keeper: boolean;
  state: "ready" | "queued" | "failed"; score: number | null; needsDate: boolean; needsPlace: boolean;
  conflict: boolean; projects: string[]; steps: { label: string; state: Status }[];
  width: number | null; height: number | null; place: string; stackSize: number; stack: string | null;
  memories?: GalleryMemory[]; placeGroup?: string; placeId?: string | null; missingPlaceName?: boolean; missingCoordinates?: boolean; placementRevision?: string | null;
};
type GalleryRow = Omit<GalleryPhoto, "day" | "needsDate" | "needsPlace" | "conflict" | "steps" | "place"> & {
  total: number; revision: number | null;
  raw: Record<string, unknown> | null; overrides: Record<string, unknown> | null;
  prepared: boolean; canceled: boolean; rating: string | null; rating_attempt: number | null; embedding: string | null; embedding_attempt: number | null;
  comparison_cached: boolean; rating_cached: boolean; previous_rating: boolean;
};

export async function readAccountGallery(owner: string, project?: string, excludeAttached = false, assets?: string[], window?: { after?: string; limit?: number; asOf?: string }, db: Pick<Tx, "query"> = pool) {
  const limit = window?.limit ?? galleryPhotoLimit;
  const { rows } = await db.query<GalleryRow>(`SELECT p.revision,g.* FROM (SELECT $2::uuid AS id) scope
    LEFT JOIN project p ON p.id=scope.id AND p.owner=$1 AND p.archived_at IS NULL
    LEFT JOIN LATERAL (SELECT a.id,a.state,md.raw,pa.overrides,ma.memory AS member,ma.stack,
    coalesce(thumb.width,a.width) AS width,coalesce(thumb.height,a.height) AS height,count(*) OVER ()::int AS total,
    CASE WHEN ma.memory IS NULL THEN 0 ELSE (SELECT count(*)::int FROM memory_asset peer
      WHERE peer.memory=ma.memory AND peer.stack=ma.stack) END AS "stackSize",
    CASE WHEN $2::uuid IS NULL THEN coalesce(uses.picked,false) ELSE selection.asset IS NOT NULL END AS keeper,md.asset IS NOT NULL AS prepared,
    thumb.asset IS NOT NULL AS thumbnail,a.processing_canceled_at IS NOT NULL AS canceled,
    rating.state AS rating,rating.attempt AS rating_attempt,embedding.state AS embedding,embedding.attempt AS embedding_attempt,
    EXISTS(SELECT 1 FROM asset_embedding b WHERE b.asset=a.id) AS comparison_cached,
    editorial.score IS NOT NULL AS rating_cached, editorial.score,editorial."peopleCount",coalesce(editorial.version<>$6,false) AS previous_rating,
    coalesce(uses.projects,'{}') AS projects, coalesce(uses.memories,'[]'::jsonb) AS memories, source.upload
    FROM asset a LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN project_asset pa ON pa.asset=a.id AND pa.project=$2 AND pa.included
    LEFT JOIN memory_asset ma ON ma.project=$2 AND ma.asset=a.id
    LEFT JOIN selection_item selection ON selection.memory=ma.memory AND selection.asset=a.id
    LEFT JOIN asset_derivative thumb ON thumb.asset=a.id AND thumb.purpose='thumb' AND thumb.preprocess_version=$4
    LEFT JOIN LATERAL (SELECT state,attempt FROM processing_task t WHERE t.kind='vision' AND t.payload->>'asset'=a.id::text
      ORDER BY created_at DESC LIMIT 1) rating ON true
    LEFT JOIN LATERAL (SELECT state,attempt FROM processing_task t WHERE t.kind='embedding' AND t.payload->>'asset'=a.id::text
      ORDER BY created_at DESC LIMIT 1) embedding ON true
    LEFT JOIN LATERAL (SELECT (result->>'score')::int AS score,version,
      CASE WHEN jsonb_typeof(result->'peopleCount')='number' THEN (result->>'peopleCount')::int END AS "peopleCount"
      FROM asset_analysis aa WHERE aa.asset=a.id AND result ? 'score'
      ORDER BY created_at DESC LIMIT 1) editorial ON true
    LEFT JOIN LATERAL (SELECT array_agg(f.project::text ORDER BY p.title,p.id) AS projects,
      bool_or(m.included AND m.selection_accepted AND NOT assignment.excluded AND pick.asset IS NOT NULL) AS picked,
      jsonb_agg(jsonb_build_object('id',m.id,'title',concat_ws(' · ',
        coalesce(CASE WHEN m.title_manual THEN nullif(m.title,'') END,nullif(m.location,''),nullif(m.title,''),'Untitled memory'),
        m.start_date::text),'project',p.id)
        ORDER BY p.title,m.position,m.id) FILTER (WHERE m.id IS NOT NULL) AS memories
      FROM project_asset f JOIN project p ON p.id=f.project AND p.owner=a.owner
      LEFT JOIN memory_asset assignment ON assignment.project=f.project AND assignment.asset=f.asset
        AND ($2::uuid IS NULL OR assignment.project=$2)
      LEFT JOIN memory m ON m.id=assignment.memory AND m.project=f.project
      LEFT JOIN selection_item pick ON pick.memory=m.id AND pick.asset=a.id
      WHERE f.asset=a.id AND f.included AND NOT p.library_import AND p.archived_at IS NULL) uses ON true
    LEFT JOIN LATERAL (SELECT jsonb_build_object('id',b.id,'at',b.created_at,'archiveNames',b.archive_names,
      'approved',EXISTS(SELECT 1 FROM import_approval WHERE batch=b.id)) AS upload
      FROM imported_photo_name origin JOIN import_batch b ON b.id=origin.batch AND b.owner=a.owner
      WHERE origin.asset=a.id AND ($2::uuid IS NULL OR $3)
      ORDER BY b.created_at,b.id LIMIT 1) source ON true
    WHERE a.owner=$1 AND a.deleted_at IS NULL AND ($7::uuid[] IS NULL OR a.id=ANY($7)) AND ($8::uuid IS NULL OR a.id>$8)
      AND ($9::timestamptz IS NULL OR a.created_at<=$9 AND ($2::uuid IS NULL OR $3 OR pa.imported_at<=$9))
      AND ($2::uuid IS NULL OR ($3 AND pa.asset IS NULL) OR (NOT $3 AND pa.asset IS NOT NULL))
    ORDER BY a.id LIMIT $5) g ON true WHERE scope.id IS NULL OR p.id IS NOT NULL`,
  [owner, project ?? null, excludeAttached, lock.preprocessingVersion, limit, editorialVersion, assets ?? null, window?.after ?? null, window?.asOf ?? null]);
  if (!rows.length) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  function step(cached: boolean, state: string | null, attempt: number | null, earlier = false): Status {
    if (state === "blocked") return "blocked";
    if (state === "running") return "running";
    if (state === "pending") return (attempt ?? 0) > 0 ? "retrying" : "pending";
    if (cached) return earlier ? "previous" : "done";
    if (state === "canceled") return "canceled";
    return state === "failed" ? "failed" : "waiting";
  }
  const v2 = project && !excludeAttached ? Boolean((await db.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2", [project, owner])).rowCount)
    : await v2Owner(db, owner);
  const effective = v2 ? new Map((await effectivePhotoPlacement(db, owner, excludeAttached ? null : project ?? null, rows.filter((row) => row.id).map((row) => row.id)))
    .map((row) => [row.asset, row])) : new Map();
  const result: GalleryPhoto[] = rows.filter((row) => row.id).map((row) => {
    const meta = normalizeMetadata(row.raw ?? {}, row.overrides ?? {});
    const placement = effective.get(row.id);
    if (placement) {
      meta.localDate = placement.local_day;
      meta.dateRange = null;
      meta.dateConflict = !placement.local_day && meta.dateConflict && !placement.capture_corrected;
      meta.label = placement.label;
      meta.googlePlaceId = placement.google_place_id;
      meta.placeIdentity = placement.place_id;
      meta.place = placement.latitude != null && placement.longitude != null ? { latitude: placement.latitude, longitude: placement.longitude } : null;
      meta.placeConflict = false;
    }
    return { id: row.id, people: meta.people, peopleCount: row.peopleCount === null && !meta.people.length ? null
      : Math.max(row.peopleCount ?? 0, meta.people.length), upload: row.upload, day: meta.localDate, thumbnail: row.thumbnail, member: row.member, keeper: row.keeper, score: row.score,
      state: row.state, needsDate: !meta.localDate && !meta.dateRange, needsPlace: placement ? !placement.place_id : !meta.place && !meta.label && !meta.googlePlaceId, conflict: meta.dateConflict || meta.placeConflict, projects: row.projects,
      width: row.width, height: row.height, place: meta.label || (meta.googlePlaceId ? "Saved place" : meta.place ? "Camera location available" : ""), stackSize: row.stackSize, stack: row.stack,
      memories: row.memories, placeGroup: meta.placeConflict ? undefined : meta.label || undefined, placeId: placement?.place_id,
      placementRevision: placement ? project && !excludeAttached ? placement.book_revision : placement.library_revision : undefined,
      missingPlaceName: !meta.label && !meta.googlePlaceId, missingCoordinates: !meta.place,
      steps: [
        { label: "Making a preview", state: row.thumbnail ? "done" : row.canceled ? "canceled" : row.state === "failed" ? "failed" : "pending" },
        { label: "Finding dates and places", state: row.prepared ? "done" : row.canceled ? "canceled" : row.state === "failed" ? "failed" : "pending" },
        { label: "Looking at photos", state: step(row.rating_cached, row.canceled ? "canceled" : row.rating, row.rating_attempt, row.previous_rating) },
        { label: "Finding similar shots", state: step(row.comparison_cached, row.canceled ? "canceled" : row.embedding, row.embedding_attempt) },
      ] };
  });
  result.sort((a, b) => (b.day ?? "").localeCompare(a.day ?? "") || a.id.localeCompare(b.id));
  const remaining = rows[0].total ?? 0;
  const total = window?.after ? (await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM asset a LEFT JOIN project_asset pa ON pa.asset=a.id AND pa.project=$2 AND pa.included
    WHERE a.owner=$1 AND a.deleted_at IS NULL AND ($4::uuid[] IS NULL OR a.id=ANY($4))
      AND ($5::timestamptz IS NULL OR a.created_at<=$5 AND ($2::uuid IS NULL OR $3 OR pa.imported_at<=$5))
      AND ($2::uuid IS NULL OR ($3 AND pa.asset IS NULL) OR (NOT $3 AND pa.asset IS NOT NULL))`, [owner, project ?? null, excludeAttached, assets ?? null, window?.asOf ?? null])).rows[0].total : remaining;
  return { photos: result, total, revision: rows[0].revision, pipelineVersion: v2 ? 2 : 1,
    batchBooks: !project && await newBookPipelineVersion(db, owner) === 2, truncated: remaining > result.length,
    next: remaining > result.length ? rows.filter((row) => row.id).at(-1)?.id ?? null : null,
    uploadReviews: db === pool && !project && !assets && !window?.after ? await readUploadReviews(owner) : [] };
}

export async function inspectAsset(owner: string, asset: string, project?: string, appearances = false) {
  const { rows: [row] } = await pool.query<{ name: string; width: number | null; height: number | null;
    raw: Record<string, unknown>; rating: Record<string, unknown> | null; projects: { id: string; title: string }[];
    state: string; context_note: string; context_revision: number; note_printable: boolean; overrides: Record<string, unknown> | null;
    visual_revision: number; visual_transform: PhotoTransform | null; memory: { id: string; title: string } | null }>(`SELECT
      a.name,a.width,a.height,a.state,a.context_note,a.context_revision,a.note_printable,a.visual_revision,a.visual_transform,m.raw,r.result AS rating,scope.overrides,
      (SELECT jsonb_build_object('id',mem.id,'title',mem.title) FROM visible_memory_asset item JOIN memory mem ON mem.id=item.memory
       JOIN project book ON book.id=item.project AND book.owner=$1 AND book.archived_at IS NULL
       WHERE item.project=scope.project AND item.asset=a.id) AS memory,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'title',p.title)) FROM project_asset pa JOIN project p ON p.id=pa.project
        WHERE pa.asset=a.id AND pa.included AND p.owner=$1 AND NOT p.library_import AND p.archived_at IS NULL),'[]') AS projects
    FROM asset a LEFT JOIN asset_metadata m ON m.asset=a.id
    LEFT JOIN project_asset scope ON scope.project=$3 AND scope.asset=a.id AND scope.owner=$1 AND scope.included
    LEFT JOIN asset_derivative analysis ON analysis.asset=a.id AND analysis.purpose='analysis' AND analysis.preprocess_version=$4
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND input_checksum=analysis.checksum AND result ? 'score'
      ORDER BY created_at DESC LIMIT 1) r ON true
    WHERE a.owner=$1 AND a.id=$2 AND a.deleted_at IS NULL
      AND ($3::uuid IS NULL OR scope.asset IS NOT NULL AND EXISTS(SELECT 1 FROM project p WHERE p.id=$3 AND p.owner=$1 AND p.archived_at IS NULL))`, [owner, asset, project ?? null, lock.preprocessingVersion]);
  if (!row) throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
  const { raw, overrides, ...rest } = row;
  const metadata = normalizeMetadata(raw ?? {}, overrides ?? {});
  const v2 = project ? Boolean((await pool.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2", [project, owner])).rowCount)
    : await v2Owner(pool, owner);
  const placement = v2 ? (await effectivePhotoPlacement(pool, owner, project ?? null, [asset]))[0] : null;
  if (placement) {
    metadata.localDate = placement.local_day;
    metadata.localDateTime = placement.local_time;
    metadata.instant = placement.instant;
    metadata.dateRange = null;
    metadata.dateConflict = !placement.local_day && metadata.dateConflict && !placement.capture_corrected;
    if (placement.capture_corrected) metadata.dateSource = "Your correction";
    metadata.label = placement.label;
    metadata.googlePlaceId = placement.google_place_id;
    metadata.placeIdentity = placement.place_id;
    metadata.venuePoint = placement.latitude != null && placement.longitude != null ? { latitude: placement.latitude, longitude: placement.longitude } : null;
    metadata.place = metadata.venuePoint;
    metadata.placeConflict = false;
    metadata.placeSource = placement.mode === "manual" ? "Your correction" : placement.mode === "automatic" ? "Automatic placement" : "";
  }
  const nearby = !v2 && project && !metadata.place && !metadata.label && !metadata.googlePlaceId && metadata.placeSource !== "Your correction"
    ? await transaction(async (tx) => {
      const { rows: [memory] } = await tx.query<MemoryPosition & { grouping: string | null; siblings: number }>(`SELECT
        m.id,m.position,m.start_date::text,m.end_date::text,m.date_confirmed,m.grouping,
        m.location,m.location_confirmed,m.latitude,m.longitude,
        (SELECT count(*)::int FROM memory_asset other WHERE other.memory=m.id AND other.asset<>$1) AS siblings
        FROM memory m JOIN memory_asset ma ON ma.memory=m.id AND ma.asset=$1
        JOIN project p ON p.id=m.project WHERE m.project=$2 AND p.owner=$3 AND p.archived_at IS NULL`, [asset, project, owner]);
      if (!memory || memory.grouping === "theme") return null;
      const peers = (await memoryEvidence(tx, project, memory.id, undefined, true, asset)).get(memory.id) ?? [];
      const recent = peers.filter((peer) => nearbyCapture(metadata, peer));
      const context = summarizeMemory({ ...memory, location: memory.location_confirmed ? memory.location : "" }, recent);
      const place = memory.location_confirmed ? recent.length === memory.siblings ? context.place : null : context.nearbyLocation;
      return place ? { ...place, placeLabel: context.location } : null;
    }) : null;
  const calendar = !v2 && calendarApplies(raw ?? {}, overrides ?? {}, metadata)
    ? (await pool.query<{ name: string; latitude: number | null; longitude: number | null; state: string; lookup_source: "personal" | "geoapify" | null }>(`SELECT name,latitude,longitude,state,lookup_source
      FROM google_calendar_photo_place WHERE owner=$1 AND asset=$2 AND state IN ('matched','suggested')`, [owner, asset])).rows[0] ?? null : null;
  const { rows: history } = await pool.query<{ id: string; kind: string; scope: "photo" | "details"; created_at: Date; undone: boolean;
    can_undo: boolean; automatic: boolean; title: string | null; value: Record<string, unknown> | null }>(`SELECT * FROM (
    SELECT v.id,v.kind,'photo' AS scope,v.created_at,v.undone_at IS NOT NULL AS undone,
      v.kind<>'undo' AND v.undone_at IS NULL AND v.next_transform IS NOT DISTINCT FROM a.visual_transform AS can_undo,
      v.kind='automatic_rotation' AS automatic,NULL::text AS title,v.next_transform AS value
    FROM photo_visual_change v JOIN asset a ON a.id=v.asset WHERE v.asset=$2 AND a.owner=$1
    UNION ALL
    SELECT c.id,CASE WHEN item.before->'day' IS DISTINCT FROM item.after->'day' OR
      item.before->'capture' IS DISTINCT FROM item.after->'capture' OR item.before->'dateRange' IS DISTINCT FROM item.after->'dateRange'
      THEN 'date' ELSE 'place' END,'details',c.created_at,c.undone_at IS NOT NULL OR $2=ANY(c.undone_assets),
      c.undone_at IS NULL AND NOT $2=ANY(c.undone_assets) AND NOT EXISTS (
        SELECT 1 FROM jsonb_object_keys(item.before||item.after) AS fields(key)
        WHERE item.before->fields.key IS DISTINCT FROM item.after->fields.key
          AND (CASE WHEN c.project IS NULL THEN md.corrections ELSE pa.overrides END)->fields.key IS DISTINCT FROM item.after->fields.key
      ),c.automatic,p.title,item.after
    FROM photo_metadata_change c LEFT JOIN project p ON p.id=c.project
    CROSS JOIN LATERAL jsonb_to_recordset(c.photos) item(asset uuid,before jsonb,after jsonb)
    LEFT JOIN asset_metadata md ON md.asset=item.asset
    LEFT JOIN project_asset pa ON pa.project=c.project AND pa.asset=item.asset AND pa.included
    WHERE c.owner=$1 AND c.photos @> jsonb_build_array(jsonb_build_object('asset',$2::uuid)) AND item.asset=$2
      AND (c.project IS NULL OR c.project=$3 OR $3 IS NULL AND p.archived_at IS NULL)
    UNION ALL
    SELECT c.id,CASE WHEN c.request->>'op'='correctCapture' OR
      (item.before_value->>'capture_day',coalesce((item.before_value->>'capture_override')::boolean,false)) IS DISTINCT FROM
      (item.after_value->>'capture_day',coalesce((item.after_value->>'capture_override')::boolean,false)) THEN 'date' ELSE 'place' END,
      'details',c.created_at,c.undone_at IS NOT NULL,c.undone_at IS NULL AND d.revision=item.after_revision AND c.actor=$1,
      c.source='automatic',p.title,item.after_value||jsonb_build_object('placeLabel',saved.label)
    FROM place_change c JOIN place_change_item item ON item.change_id=c.id AND item.asset=$2
    LEFT JOIN project p ON p.id=c.project
    LEFT JOIN photo_place_decision d ON d.asset=item.asset AND d.owner=c.owner AND d.project IS NOT DISTINCT FROM c.project
    LEFT JOIN place saved ON saved.id=(item.after_value->>'place_id')::uuid AND saved.owner=c.owner
    WHERE c.owner=$1 AND (c.project IS NULL OR c.project=$3 OR $3 IS NULL AND p.archived_at IS NULL)
    ) h ORDER BY created_at DESC,id LIMIT 40`, [owner, asset, project ?? null]);
  const bookAppearances = [];
  if (appearances && !project && v2) {
    const { readBookOccurrences } = await import("./books");
    for (let start = 0; start < rest.projects.length; start += 4) bookAppearances.push(...await Promise.all(rest.projects.slice(start, start + 4).map(async (book) => ({
      ...book, occurrences: (await readBookOccurrences(owner, book.id))?.byAsset[asset] ?? [],
    }))));
  }
  return { ...rest, metadata, placement, bookAppearances, cameraPoint: v2 ? reliableCapture(raw ?? {}).point : null, nearby, calendar: calendar && { ...calendar,
    distanceMeters: metadata.place && calendar.latitude !== null && calendar.longitude !== null
      ? Math.round(distanceKm(metadata.place, { latitude: calendar.latitude, longitude: calendar.longitude }) * 1000) : null },
    history, processing: await readPhotoProcessing(owner, asset) };
}

const dateRange = z.object({ start: z.iso.date(), end: z.iso.date() }).refine(({ start, end }) => start < end);
const attachIds = z.array(id).min(1).max(galleryPhotoLimit);
export const galleryAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("note"), asset: id, revision, text: z.string().max(2600) }),
  z.object({ op: z.literal("attach"), project: id, assets: attachIds }),
  z.object({ op: z.literal("remove"), project: id, assets: ids, impactKey: z.string().regex(/^[a-f0-9]{64}$/u).optional() }),
  z.object({ op: z.literal("undoAttach"), project: id, assets: attachIds, revision: z.number().int().positive() }),
  z.object({ op: z.literal("undoAttachment"), project: id, change: id }),
  z.object({ op: z.literal("undoBookRemoval"), project: id, change: id }),
  z.object({ op: z.literal("undoCorrection"), change: id, project: id.optional(), asset: id.optional() }),
  z.object({ op: z.literal("trash"), assets: ids, impactKey: z.string().regex(/^[a-f0-9]{64}$/u).optional() }),
  z.object({ op: z.literal("removalImpact"), assets: ids, project: id.optional() }),
  z.object({ op: z.literal("undoTrash"), change: id }),
  z.object({ op: z.literal("reassess"), project: id.optional(), assets: attachIds }),
  z.object({ op: z.literal("correct"), project: id.optional(), assets: ids, fromReference: z.boolean().optional(), resolvePin: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional(), fields: z.object({
    day: z.iso.date().optional(), dateRange: dateRange.optional(), placeLabel: z.string().trim().max(100).optional(),
    capture: z.string().max(40).refine((value) => Boolean(parseCapture(value, "Your correction")?.wall)).optional(),
    googlePlaceId: z.string().min(1).max(512).nullable().optional(),
    canonicalPlaceId: id.optional(),
    placeDetails: savedPlace.optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(), longitude: z.number().min(-180).max(180).nullable().optional(),
  }).refine((value) => [value.day, value.dateRange, value.capture].filter(Boolean).length <= 1 && Object.keys(value).length > 0
    && (value.latitude === undefined) === (value.longitude === undefined)
    && (value.latitude === null) === (value.longitude === null)) }),
]);

type Correction = Record<string, unknown>;
type PhotoChange = { asset: string; before: Correction; after: Correction };
type CorrectPhotos = Extract<z.infer<typeof galleryAction>, { op: "correct" }>;

async function lockPhotoCorrections(tx: Tx, owner: string, assets: string[], project: string | null) {
  if (project) await lockProject(tx, owner, project);
  const { rows } = project
    ? await tx.query<{ asset: string; value: Correction; inherited_identity?: string | null }>(`SELECT pa.asset,pa.overrides AS value,
        md.corrections->>'placeIdentity' AS inherited_identity FROM project_asset pa
        JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.state='ready' AND a.deleted_at IS NULL
        LEFT JOIN asset_metadata md ON md.asset=a.id
        WHERE pa.project=$3 AND pa.owner=$1 AND pa.included AND pa.asset=ANY($2::uuid[]) ORDER BY pa.asset FOR UPDATE OF pa`, [owner, assets, project])
    : await tx.query<{ asset: string; value: Correction; inherited_identity?: string | null }>(`SELECT a.id AS asset,md.corrections AS value FROM asset a JOIN asset_metadata md ON md.asset=a.id
        WHERE a.owner=$1 AND a.id=ANY($2::uuid[]) AND a.state='ready' AND a.deleted_at IS NULL ORDER BY a.id FOR UPDATE OF a,md`, [owner, assets]);
  if (rows.length !== assets.length) throw new BookError("PHOTO_UNAVAILABLE", "Some photos are still being prepared or were removed.", 409);
  return rows;
}

async function writePhotoCorrections(tx: Tx, owner: string, project: string | null, photos: PhotoChange[], undo = false) {
  for (const { asset, before, after } of photos) {
    const fields = undo ? before : after;
    if (project) {
      await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2", [project, asset, fields]);
      await queueGrouping(tx, project, asset);
    } else {
      await refreshMetadata(tx, asset, {}, fields);
      await regroupAsset(tx, asset, owner);
    }
  }
  if (project) {
    await queueVenueReconciliation(tx, project);
    await touchBook(tx, project);
  }
}

export async function correctPhotos(tx: Tx, owner: string, data: CorrectPhotos, evidence?: "reference", suggestion?: { type: string; automatic: boolean }) {
  const project = data.project ?? null;
  const v2 = project ? Boolean((await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2", [project, owner])).rowCount)
    : await v2Owner(tx, owner);
  if (v2) throw new BookError("BOOK_VERSION", "Refresh these photos to use the current place and date controls.", 409);
  const affected = new Set(data.assets);
  if (data.resolvePin && data.assets.length === 1 && (data.fields.placeLabel || data.fields.googlePlaceId)) {
    if (project) await lockProject(tx, owner, project);
    else await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["photo-pin:" + owner]);
    const { rows } = await tx.query<{ asset: string; raw: RawMetadata; overrides: RawMetadata }>(`
      SELECT a.id AS asset,md.raw,coalesce(pa.overrides,'{}') AS overrides
      FROM asset a JOIN asset_metadata md ON md.asset=a.id
      LEFT JOIN project_asset pa ON pa.asset=a.id AND pa.project=$2 AND pa.included
      WHERE a.owner=$1 AND a.deleted_at IS NULL AND a.state='ready' AND ($2::uuid IS NULL OR pa.asset IS NOT NULL)`, [owner, project]);
    const photos = rows.map((row) => ({ asset: row.asset, detail: normalizeMetadata(row.raw, row.overrides) }));
    const origin = photos.find(({ asset }) => asset === data.assets[0])?.detail;
    const pin = data.resolvePin;
    const unchanged = origin?.place && !origin.placeConflict && distanceKm(origin.place, pin) < .00015;
    if (!unchanged) throw new BookError("PLACE_CHANGED", "This photo’s pin changed. Reopen the map before resolving it.", 409);
    for (const { asset, detail } of photos) {
      if (detail.place && !detail.placeConflict && !detail.googlePlaceId && !detail.label
        && detail.placeSource !== "Your correction" && distanceKm(detail.place, pin) < .00015) affected.add(asset);
    }
  }
  const assets = [...affected].sort();
  const current = await lockPhotoCorrections(tx, owner, assets, project);
  const { day, dateRange, capture, ...place } = data.fields;
  const placeFields = Object.keys(place).length ? { ...place, placeEvidence: evidence || data.fromReference ? "reference" : "confirmed" } : {};
  const applied = day || dateRange || capture ? { ...placeFields, capture: capture ?? null, day: day ?? null, dateRange: dateRange ?? null } : placeFields;
  const photos = current.map(({ asset, value, inherited_identity }) => {
    const after: Correction = { ...value, ...applied };
    if (Object.keys(place).length) {
      if (!place.placeDetails) delete after.placeDetails;
      if (value.placeIdentity || inherited_identity) after.placeIdentity = null;
      if (suggestion?.automatic) after.automaticPlaceSource = suggestion.type;
      else delete after.automaticPlaceSource;
    }
    return { asset, before: value, after };
  });
  await writePhotoCorrections(tx, owner, project, photos);
  const { rows: [record] } = await tx.query<{ id: string }>("INSERT INTO photo_metadata_change(owner,project,photos,suggestion_type,automatic) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [owner, project, JSON.stringify(photos), suggestion?.type ?? null, suggestion?.automatic ?? false]);
  return { change: record.id, affected: assets.length };
}

export async function updateGallery(owner: string, raw: unknown) {
  const data = galleryAction.parse(raw);
  if (data.op === "reassess") return reassessPhotos(owner, data.assets, data.project);
  if (data.op === "note") {
    return transaction(async (tx) => {
      await tx.query(`SELECT p.id FROM project p JOIN project_asset pa ON pa.project=p.id
        WHERE pa.asset=$1 AND pa.owner=$2 AND pa.included ORDER BY p.id FOR UPDATE OF p`, [data.asset, owner]);
      const { rows: [note] } = await tx.query<{ revision: number; note_printable: boolean }>(`UPDATE asset
        SET context_note=$4,note_printable=btrim($4)<>'',context_revision=context_revision+1
        WHERE id=$1 AND owner=$2 AND deleted_at IS NULL AND context_revision=$3 RETURNING context_revision AS revision,note_printable`,
      [data.asset, owner, data.revision, data.text]);
      if (!note) throw new BookError("NOTE_CHANGED", "This photo is unavailable or its note changed. Your draft is still here.", 409);
      await tx.query(`UPDATE project p SET revision=revision+1,updated_at=now() FROM project_asset pa
        WHERE pa.project=p.id AND pa.asset=$1 AND pa.owner=$2 AND pa.included AND NOT p.library_import`, [data.asset, owner]);
      return note;
    });
  }
  if (data.op === "trash") return trashLibraryPhotos(owner, data.assets, data.impactKey);
  if (data.op === "removalImpact") return photoRemovalImpact(owner, data.assets, data.project);
  if (data.op === "undoTrash") return undoLibraryRemoval(owner, data.change);
  if (data.op === "undoAttachment") return undoLibraryAttachment(owner, data.project, data.change);
  if (data.op === "undoBookRemoval") return undoBookRemoval(owner, data.project, data.change);
  if (data.op === "undoCorrection") {
    return transaction(async (tx) => {
      if (data.project) await lockProject(tx, owner, data.project);
      return undoPhotoCorrection(tx, owner, data.change, data.project, data.asset);
    });
  }
  if (data.op === "undoAttach") {
    await transaction(async (tx) => {
      const current = await lockProject(tx, owner, data.project);
      if (current.conversion_draft) throw new BookError("CONVERSION_REVIEW", "Review the existing photos before activating this conversion.", 409);
      if (current.pipeline_version === 2) throw new BookError("UNDO_STALE", "Refresh the book and use the original attachment’s Undo.", 409);
      if (current.revision !== data.revision) throw new BookError("UNDO_STALE", "The book has newer changes. Review the photos before removing them.", 409);
      if ((await tx.query("SELECT 1 FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[]) LIMIT 1", [data.project, data.assets])).rowCount) {
        throw new BookError("UNDO_STALE", "These photos already belong to a memory.", 409);
      }
      await tx.query("UPDATE project_asset SET included=false WHERE project=$1 AND owner=$2 AND asset=ANY($3::uuid[])",
        [data.project, owner, data.assets]);
      await touchBook(tx, data.project);
    });
    return;
  }
  if (data.op !== "correct") {
    return editLibrary(owner, data.project, data.op === "remove" ? { op: data.op, assets: data.assets, impactKey: data.impactKey } : { op: data.op, assets: data.assets });
  }
  return transaction((tx) => correctPhotos(tx, owner, data));
}


export async function undoPhotoCorrection(tx: Tx, owner: string, change: string, project?: string, assetOnly?: string, automatic = false) {
  const { rows: [placement] } = await tx.query<{ project: string | null }>("SELECT project FROM place_change WHERE id=$1 AND owner=$2 AND actor=$2", [change, owner]);
  if (placement) {
    if (automatic || project && project !== placement.project) throw new BookError("UNDO_STALE", "This photo edit can no longer be undone.", 409);
    await applyPlacement(tx, owner, placement.project, { op: "undoPlacement", change, request: placementRequest() });
    return { undone: true };
  }
  const { rows: [record] } = await tx.query<{ project: string | null; photos: PhotoChange[]; undone_assets: string[] }>(`SELECT project,photos,undone_assets
    FROM photo_metadata_change WHERE id=$1 AND owner=$2 AND undone_at IS NULL AND ($3::uuid IS NULL OR project=$3) FOR UPDATE`,
  [change, owner, project ?? null]);
  if (!record) throw new BookError("UNDO_STALE", "This photo edit can no longer be undone.", 409);
  const changes = record.photos.filter(({ asset }) => (!assetOnly || assetOnly === asset) && !record.undone_assets.includes(asset));
  if (!changes.length) throw new BookError("UNDO_STALE", "This photo edit can no longer be undone.", 409);
  const current = automatic
    ? (await tx.query<{ asset: string; value: Correction }>(`SELECT pa.asset,pa.overrides AS value FROM project_asset pa
      JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL AND a.state='ready'
      WHERE pa.project=$1 AND pa.owner=$2 AND pa.included AND pa.asset=ANY($3::uuid[]) ORDER BY pa.asset FOR UPDATE OF pa`,
    [record.project, owner, changes.map(({ asset }) => asset)])).rows
    : await lockPhotoCorrections(tx, owner, changes.map(({ asset }) => asset), record.project);
  const protectedFields = automatic ? (await tx.query<{ asset: string; field: string }>(`
    SELECT item.asset,field FROM photo_metadata_change prior JOIN photo_metadata_change later
      ON later.project=prior.project AND later.owner=prior.owner AND later.created_at>=prior.created_at
      AND NOT later.automatic AND later.undone_at IS NULL
    CROSS JOIN LATERAL jsonb_to_recordset(later.photos) item(asset uuid,before jsonb,after jsonb)
    CROSS JOIN LATERAL jsonb_object_keys(item.before||item.after) field
    WHERE prior.id=$1 AND NOT item.asset=ANY(later.undone_assets)
      AND (item.before->field IS DISTINCT FROM item.after->field OR
        later.suggestion_type IN ('gps','calendar','place','text','similar','version','memory') AND field=ANY(ARRAY['latitude','longitude','placeLabel','placeDetails','placeEvidence','googlePlaceId','placeIdentity','automaticPlaceSource'])
        OR later.suggestion_type='date' AND field=ANY(ARRAY['day','capture','dateRange']))`, [change])).rows : [];
  const protectedByAsset = Map.groupBy(protectedFields, ({ asset }) => asset);
  const values = new Map(current.map(({ asset, value }) => [asset, value]));
  const restored = changes.filter(({ asset }) => values.has(asset)).map(({ asset, before, after }) => {
    const value = values.get(asset)!;
    const snapshot = { ...value };
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (isDeepStrictEqual(before[field], after[field])) continue;
      if (automatic && (protectedByAsset.get(asset)?.some((item) => item.field === field)
        || !isDeepStrictEqual(after[field], value[field]))) continue;
      if (!isDeepStrictEqual(after[field], value[field])) {
        throw new BookError("UNDO_STALE", "These photo details have a newer correction.", 409);
      }
      if (field in before) snapshot[field] = before[field];
      else delete snapshot[field];
    }
    return { asset, before: snapshot, after };
  });
  await writePhotoCorrections(tx, owner, record.project, restored, true);
  await tx.query(`UPDATE photo_metadata_change SET undone_assets=undone_assets||$2::uuid[],
    undone_at=CASE WHEN cardinality(undone_assets||$2::uuid[])=jsonb_array_length(photos) THEN now() END WHERE id=$1`,
  [change, changes.map(({ asset }) => asset)]);
  return { undone: true };
}
