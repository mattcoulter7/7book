import { interpret } from "@7book/clustering";
import { normalizeMetadata, type RawMetadata } from "@7book/clustering/metadata";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, readableEditorialVersions, rubric } from "@7book/ai/editorial";
import { photoPageSize, uploadLifetimeMs, type BookPhotos, type PhotoFilter } from "@7book/contracts/photos";
import { pool, transaction, type Tx } from "@7book/db";
import { z } from "zod";
import type { PhotoTransform } from "@7book/contracts/photo-edit";
import { headBlob } from "@7book/storage";
import type { PhotoBook, PhotoMetadata } from "./memory-grouping";
import { usesGeoapify } from "./geoapify";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { effectivePhotoPlacement } from "./place-day";
import { v2Owner } from "./photo-placement";
import { v22UxEnabled } from "./ux-version";

export async function readPhotoMap(owner: string, project?: string, memory?: string, context?: string) {
  const scope = project ?? context ?? null;
  const v2 = scope ? Boolean((await pool.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2", [scope, owner])).rowCount)
    : await v2Owner(pool, owner);
  const limit = v2 && v22UxEnabled(owner) ? 50_000 : galleryPhotoLimit;
  const { rows } = await pool.query<{ id: string; raw: RawMetadata; overrides: RawMetadata | null }>(`SELECT a.id,md.raw,pa.overrides
    FROM asset a JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN project_asset pa ON pa.asset=a.id AND pa.project=coalesce($2,$5::uuid) AND pa.owner=a.owner AND pa.included
    LEFT JOIN project p ON p.id=pa.project AND p.owner=$1 AND p.archived_at IS NULL
    LEFT JOIN memory_asset ma ON ma.asset=a.id AND ma.project=p.id
    WHERE a.owner=$1 AND a.deleted_at IS NULL AND a.state='ready' AND ($2::uuid IS NULL OR p.id IS NOT NULL)
      AND ($3::uuid IS NULL OR ma.memory=$3)
    ORDER BY a.created_at DESC,a.id LIMIT $4`, [owner, project ?? null, memory ?? null, limit + 1, context ?? null]);
  const points: { id: string; latitude: number; longitude: number; label: string }[] = [];
  const venues: { id: string; placeId: string; label: string }[] = [];
  const effective = new Map(v2 ? (await effectivePhotoPlacement(pool, owner, scope, rows.slice(0, limit).map(({ id }) => id))).map((row) => [row.asset, row]) : []);
  for (const { id, raw, overrides } of rows.slice(0, limit)) {
    if (v2) {
      const placement = effective.get(id);
      if (placement?.latitude != null && placement.longitude != null) points.push({ id, latitude: placement.latitude, longitude: placement.longitude, label: placement.label ?? "" });
      else if (placement?.google_place_id && !usesGeoapify()) venues.push({ id, placeId: placement.google_place_id, label: placement.label ?? "" });
      else {
        const evidence = normalizeMetadata({ ...raw, "7book:Corrections": {} });
        if (evidence.place && !evidence.placeConflict) points.push({ id, ...evidence.place, label: "" });
      }
      continue;
    }
    const { place, venuePoint, placeConflict, label, googlePlaceId } = normalizeMetadata(raw, overrides ?? {});
    const pin = venuePoint ?? (!placeConflict ? place : null);
    if (googlePlaceId && !usesGeoapify()) venues.push({ id, placeId: googlePlaceId, label: label ?? "" });
    else if (pin) points.push({ id, ...pin, label: label ?? "" });
  }
  return { points, venues, limited: rows.length > limit, limit };
}

export async function updatePhotoExceptions(tx: Tx, book: PhotoBook, photos: PhotoMetadata[]) {
  if (!photos.length) return;
  if ((await tx.query("SELECT 1 FROM project WHERE id=$1 AND pipeline_version=2", [book.id])).rowCount) return;
  const input = photos.map(({ asset, raw, overrides }) => ({
    asset, reasons: interpret(raw, overrides).reasons,
  }));
  await tx.query(`WITH input AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS item(asset uuid,reasons text[])),
    cleared AS (DELETE FROM clustering_exception e USING input i WHERE e.project=$1 AND e.asset=i.asset
      AND cardinality(i.reasons)=0 AND e.resolution IS NULL AND e.suggestion IS NULL)
    INSERT INTO clustering_exception(project,asset,reasons)
    SELECT $1,asset,reasons FROM input WHERE cardinality(reasons)>0
    ON CONFLICT (project,asset) DO UPDATE SET reasons=excluded.reasons
    WHERE clustering_exception.resolution IS NULL AND clustering_exception.suggestion IS NULL`, [book.id, JSON.stringify(input)]);
}

export async function readBookPhotos(owner: string, project: string, after?: string, filter: PhotoFilter = "all", intent?: string): Promise<(BookPhotos & {
  receipts: Awaited<ReturnType<typeof import("./upload-review").readProjectUploadReceipts>>; credits?: number;
}) | null> {
  const { rows: [book] } = await pool.query("SELECT id FROM project WHERE id=$1 AND owner=$2", [project, owner]);
  if (!book) return null;
  const { rows: [result] } = await pool.query<Omit<BookPhotos, "next" | "transfers">>(`WITH gallery AS (
    SELECT a.id,a.name,a.state,pa.imported_at,(d.asset IS NOT NULL) AS thumbnail,ma.memory,
      coalesce(e.reasons,'{}') AS reasons,
      (CASE WHEN md.asset IS NULL THEN 0 ELSE 15 END + CASE WHEN d.asset IS NULL THEN 0 ELSE 15 END
        + CASE WHEN ae.asset IS NULL THEN 0 ELSE 25 END + CASE WHEN aa.asset IS NULL THEN 0 ELSE 45 END)::int AS progress,
      CASE WHEN a.state='failed' OR hosted.state='waiting' THEN a.issue
        WHEN v.state='failed' OR t.state='failed' THEN 'Photo analysis needs a retry.'
        ELSE NULL END AS issue,
      CASE WHEN hosted.state='waiting' THEN 'processing'
        WHEN a.state='failed' OR v.state='failed' OR t.state='failed' THEN 'failed'
        WHEN a.state='queued' OR v.state IN ('pending','running') OR t.state IN ('pending','running') THEN 'processing'
        WHEN ma.asset IS NULL THEN 'unassigned' ELSE 'ready' END AS status,
      CASE WHEN a.state='queued' THEN 'Reading photo'
        WHEN hosted.state='waiting' THEN 'Waiting for credits'
        WHEN v.state='running' THEN 'Judging photo'
        WHEN t.state='running' THEN 'Comparing photos'
        WHEN v.state='pending' THEN 'Awaiting rating'
        WHEN t.state='pending' THEN 'Awaiting comparison'
        WHEN aa.asset IS NULL THEN 'Not rated yet' ELSE 'Rated' END AS stage
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
    LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='thumb' AND d.preprocess_version=$5
    LEFT JOIN asset_derivative analysis ON analysis.asset=a.id AND analysis.purpose='analysis' AND analysis.preprocess_version=$5
    LEFT JOIN LATERAL (SELECT state FROM processing_task WHERE kind='vision' AND input_key IN (
      SELECT a.id || ':' || version || ':' || analysis.checksum FROM unnest($11::text[]) AS version
    ) ORDER BY (state IN ('pending','running')) DESC,(input_key=a.id || ':' || $6 || ':' || analysis.checksum) DESC,created_at DESC LIMIT 1) v ON true
    LEFT JOIN processing_task t ON t.kind='embedding' AND t.input_key=a.id || ':' || $7 || ':' || analysis.checksum
    LEFT JOIN LATERAL (SELECT ar.asset FROM asset_analysis ar WHERE ar.asset=a.id AND ar.kind=$8
      AND ar.version=ANY($11::text[]) AND ar.input_checksum=analysis.checksum LIMIT 1) aa ON true
    LEFT JOIN asset_embedding ae ON ae.asset=a.id AND ae.space=$7 AND ae.preprocess_version=$5 AND ae.input_checksum=analysis.checksum
    LEFT JOIN photo_processing_request hosted ON hosted.owner=a.owner AND hosted.asset=a.id
      AND hosted.generation=($5::text || ':' || $6 || ':' || $7)
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=a.id
    LEFT JOIN clustering_exception e ON e.project=pa.project AND e.asset=a.id AND e.resolution IS NULL
    WHERE pa.project=$1 AND pa.owner=$2 AND pa.included AND a.deleted_at IS NULL
  ), windowed AS (
    SELECT * FROM gallery WHERE ($9='all' OR status=$9 OR ($9='unassigned' AND state='ready' AND memory IS NULL))
      AND ($3::uuid IS NULL OR (imported_at,id)<(SELECT imported_at,asset FROM project_asset WHERE project=$1 AND owner=$2 AND asset=$3))
    ORDER BY imported_at DESC,id DESC LIMIT $4
  )
  SELECT count(*)::int AS total, count(*) FILTER(WHERE status='ready')::int AS ready,
    count(*) FILTER(WHERE status='processing')::int AS queued, count(*) FILTER(WHERE status='failed')::int AS failed,
    (SELECT count(*)::int FROM upload_session WHERE project=$1 AND owner=$2 AND state='transferring'
      AND created_at>now()-($10::bigint * interval '1 millisecond')) AS transferring,
    coalesce((SELECT jsonb_agg(to_jsonb(w) ORDER BY w.imported_at DESC,w.id DESC) FROM windowed w),'[]') AS photos
  FROM gallery`,
  [project, owner, after ?? null, photoPageSize + 1, lock.preprocessingVersion, editorialVersion, embeddingSpace, rubric, filter, uploadLifetimeMs, readableEditorialVersions]);
  const { rows: transfers } = await pool.query<BookPhotos["transfers"][number]>(`SELECT s.id,s.name,t.state='failed' AS failed
    FROM upload_session s JOIN processing_task t ON t.kind='complete' AND t.input_key=s.id::text
    WHERE s.project=$1 AND s.owner=$2 AND s.state='transferring' AND s.created_at>now()-interval '7 days'
    ORDER BY t.state='failed' DESC,s.created_at DESC LIMIT 12`, [project, owner]);
  const [context, receipts, credits] = await Promise.all([
    import("./context-source").then(({ readContextOverview }) => readContextOverview(owner, project)),
    import("./upload-review").then(({ readProjectUploadReceipts }) => readProjectUploadReceipts(owner, project, intent)),
    import("./credits").then(async ({ hosted, getCreditBalance }) => hosted ? (await getCreditBalance(owner)).available : undefined),
  ]);
  return { ...result, transfers, context, receipts, credits, photos: result.photos.slice(0, photoPageSize),
    next: result.photos.length > photoPageSize ? result.photos[photoPageSize - 1].id : null };
}

export async function findPhotoThumbnail(owner: string, asset: string, purpose = "thumb") {
  const { rows: [thumbnail] } = await pool.query<{ storage_key: string }>(`SELECT d.storage_key
    FROM asset_derivative d JOIN asset a ON a.id=d.asset
    WHERE a.id=$1 AND a.owner=$2 AND a.deleted_at IS NULL AND a.state='ready'
      AND d.purpose=$4 AND d.preprocess_version=$3`, [asset, owner, lock.preprocessingVersion, purpose]);
  return thumbnail?.storage_key;
}

const fullImage = z.object({
  key: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
});

const preparingFullPhotos = new Map<string, Promise<string | undefined>>();
const waitingForFullPhoto: (() => void)[] = [];
let fullPhotoSlots = 0;

export async function findFullPhoto(owner: string, asset: string) {
  const cached = await findPhotoThumbnail(owner, asset, "print");
  if (cached) return cached;
  const key = owner + ":" + asset;
  let pending = preparingFullPhotos.get(key);
  if (!pending) {
    pending = generateFullPhoto(owner, asset).finally(() => preparingFullPhotos.delete(key));
    preparingFullPhotos.set(key, pending);
  }
  return pending;
}

export async function noteOriginalAvailability(owner: string, asset: string) {
  const { rows: [source] } = await pool.query<{ original_key: string }>(
    "SELECT original_key FROM asset WHERE owner=$1 AND id=$2 AND state='ready' AND deleted_at IS NULL", [owner, asset]);
  if (!source) return;
  const missing = !await headBlob(source.original_key);
  await pool.query("UPDATE asset SET original_missing=$3 WHERE owner=$1 AND id=$2 AND original_missing<>$3 AND original_key=$4",
    [owner, asset, missing, source.original_key]);
}

async function generateFullPhoto(owner: string, asset: string) {
  // Reserve database connections and image-service capacity for the rest of the workspace.
  if (fullPhotoSlots >= 2) await new Promise<void>((resolve) => { waitingForFullPhoto.push(resolve); });
  else fullPhotoSlots++;
  try {
    return await transaction(async (tx) => {
      const { rows: [photo] } = await tx.query<{ original_key: string; width: number; height: number; visual_revision: number; visual_transform: PhotoTransform | null }>(`SELECT original_key,width,height,visual_revision,visual_transform FROM asset
        WHERE id=$1 AND owner=$2 AND state='ready' AND deleted_at IS NULL FOR NO KEY UPDATE`, [asset, owner]);
      if (!photo) return;
      const { rows: [existing] } = await tx.query<{ storage_key: string }>(`SELECT storage_key FROM asset_derivative
        WHERE asset=$1 AND purpose='print' AND preprocess_version=$2`, [asset, lock.preprocessingVersion]);
      if (existing) return existing.storage_key;
      const base = `derivatives/${owner}/${asset}/v${lock.preprocessingVersion}`;
      const prefix = photo.visual_transform ? base + "/visual-" + photo.visual_revision : base;
      const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ original: photo.original_key, prefix, operation: "print", transform: photo.visual_transform }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok) throw new Error("Full-size image unavailable");
      const image = fullImage.parse(await response.json());
      if (image.key !== prefix + "/print.jpg" || image.width !== photo.width || image.height !== photo.height) {
        throw new Error("Unexpected full-size image");
      }
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        VALUES ($1,'print',$2,$3,$4,$5,$6)`, [asset, lock.preprocessingVersion, image.key, image.width, image.height, image.checksum]);
      return image.key;
    });
  } finally {
    const next = waitingForFullPhoto.shift();
    if (next) next();
    else fullPhotoSlots--;
  }
}
