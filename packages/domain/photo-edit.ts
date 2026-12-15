import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { embeddingSpace, lock } from "@7book/ai";
import { BookError } from "@7book/contracts";
import { composePhotoEdit, fullCrop, rotationSuggestion, type photoEdit, type PhotoTransform } from "@7book/contracts/photo-edit";
import { pool, transaction, type Tx } from "@7book/db";
import { purgePrivateObject } from "@7book/storage";
import { queueAnalysis } from "./analysis-queue";
import { hosted } from "./credits";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";

const file = z.object({ key: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
  checksum: z.string().regex(/^[0-9a-f]{64}$/u) });
const processed = z.object({ width: z.number().int().positive(), height: z.number().int().positive(),
  derivatives: z.object({ thumb: file, preview: file, analysis: file }) });
const vectorSchema = z.object({ vector: z.array(z.number()).length(768) }).refine(({ vector }) =>
  Math.abs(Math.hypot(...vector) - 1) < .0001);

export async function editPhoto(owner: string, asset: string, input: z.infer<typeof photoEdit> | {
  op: "restoreTransform"; revision: number; transform: PhotoTransform | null;
} | { op: "orient"; revision: number; turn: 90 | 180 | 270; crop: typeof fullCrop },
onEdit?: (tx: Tx, previous: PhotoTransform | null) => Promise<void>): Promise<{ revision: number }> {
  const { rows: [source] } = await pool.query<{ original_key: string; visual_revision: number; visual_transform: PhotoTransform | null }>(
    "SELECT original_key,visual_revision,visual_transform FROM asset WHERE id=$1 AND owner=$2 AND deleted_at IS NULL AND state='ready'",
    [asset, owner]);
  if (!source) throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
  if (input.op === "undoEdit") {
    const { rows: [change] } = await pool.query<{ prior_transform: PhotoTransform | null; next_transform: PhotoTransform | null }>(`SELECT prior_transform,next_transform
      FROM photo_visual_change WHERE id=$1 AND asset=$2 AND kind<>'undo' AND undone_at IS NULL`, [input.change, asset]);
    if (!change || !isDeepStrictEqual(change.next_transform, source.visual_transform)) {
      throw new BookError("UNDO_STALE", "Undo the newer photo edit first.", 409);
    }
    return editPhoto(owner, asset, { op: "restoreTransform", revision: source.visual_revision, transform: change.prior_transform },
      async (tx) => { await tx.query("UPDATE photo_visual_change SET undone_at=now() WHERE id=$1", [input.change]); });
  }
  if (source.visual_revision !== input.revision) throw new BookError("PHOTO_CHANGED", "The photo changed. Reopen it before editing.", 409);
  const transform = input.op === "restoreTransform" ? input.transform : input.op === "restore" ? null
    : composePhotoEdit(source.visual_transform ?? { turn: 0, crop: fullCrop }, input.crop, input.turn);
  const kind = input.op === "orient" ? "automatic_rotation" : input.op === "restoreTransform" ? "undo"
    : input.op === "restore" ? "restore" : !input.turn ? "crop" : isDeepStrictEqual(input.crop, fullCrop) ? "rotation" : "crop_rotation";
  const prefix = `derivatives/${owner}/${asset}/v${lock.preprocessingVersion}/edit-${randomUUID()}`;
  const prepared = ["thumb", "preview", "analysis"].map((purpose) => prefix + "/" + purpose + ".jpg");
  let previous: string[];
  try {
    const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({ original: source.original_key, prefix, operation: "edit", transform }),
    });
    if (!response.ok) throw new BookError("PHOTO_EDIT_FAILED", "Could not apply this edit. The current photo is still available.", 503);
    const result = processed.parse(await response.json());
    const files = Object.entries(result.derivatives);
    if (files.some(([kind, value]) => value.key !== prefix + "/" + kind + ".jpg")) throw new Error("Unexpected photo derivative.");
    let rotatedEmbedding: number[] | undefined;
    if (hosted && input.op === "orient") {
      const embedding = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ original: result.derivatives.analysis.key, prefix, operation: "embedding" }),
      });
      if (!embedding.ok) throw new Error("Rotated photo comparison is unavailable.");
      rotatedEmbedding = vectorSchema.parse(await embedding.json()).vector;
    }
    previous = await transaction(async (tx) => {
      const { rows: books } = await tx.query<{ id: string }>(`SELECT p.id FROM project p JOIN project_asset pa ON pa.project=p.id
        WHERE pa.asset=$1 AND p.owner=$2 AND pa.included ORDER BY p.id FOR UPDATE OF p`, [asset, owner]);
      const { rowCount } = await tx.query(`UPDATE asset SET width=$4,height=$5,visual_transform=$6,visual_revision=visual_revision+1
        WHERE owner=$1 AND id=$2 AND visual_revision=$3 AND state='ready' AND deleted_at IS NULL`,
      [owner, asset, input.revision, result.width, result.height, transform]);
      if (!rowCount) throw new BookError("PHOTO_CHANGED", "The photo changed. Reopen it before editing.", 409);
      await tx.query("INSERT INTO photo_visual_change(asset,revision,kind,prior_transform,next_transform) VALUES ($1,$2,$3,$4,$5)",
        [asset, input.revision + 1, kind, source.visual_transform, transform]);
      const { rows: old } = await tx.query<{ storage_key: string }>(`DELETE FROM asset_derivative WHERE asset=$1 AND preprocess_version=$2
        AND purpose IN ('thumb','preview','analysis','print') RETURNING storage_key`, [asset, lock.preprocessingVersion]);
      for (const [kind, value] of files) {
        await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [asset, kind, lock.preprocessingVersion, value.key, value.width, value.height, value.checksum]);
      }
      const bookIds = books.map(({ id }) => id);
      await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=ANY($1::uuid[])", [bookIds]);
      await tx.query(`UPDATE memory SET refresh_picks_at=now(),revision=revision+1
        WHERE id IN (SELECT memory FROM memory_asset WHERE asset=$1 AND project=ANY($2::uuid[]))`, [asset, bookIds]);
      if (!hosted) {
        if (input.op !== "orient") await queueAnalysis(tx, asset, result.derivatives.analysis.checksum, "vision", true);
        await queueAnalysis(tx, asset, result.derivatives.analysis.checksum, "embedding", true);
      }
      if (rotatedEmbedding) await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        VALUES ($1,$2,$3,$4,$5::vector) ON CONFLICT DO NOTHING`,
      [asset, embeddingSpace, lock.preprocessingVersion, result.derivatives.analysis.checksum, JSON.stringify(rotatedEmbedding)]);
      await onEdit?.(tx, source.visual_transform);
      return old.map(({ storage_key }) => storage_key);
    });
  } catch (error) {
    await Promise.allSettled(prepared.map(purgePrivateObject));
    throw error;
  }
  // Older exports regenerate from the original and their frozen transform.
  await Promise.allSettled(previous.filter((key) => /\/(?:edit-|visual-)/u.test(key)).map(purgePrivateObject));
  return { revision: input.revision + 1 };
}

export async function runAutomaticRotation(task: IngestionTask) {
  const { asset, checksum } = z.object({ asset: z.uuid(), checksum: z.string().min(1) }).parse(task.payload);
  const { rows: [photo] } = await pool.query<{ owner: string; result: { rotation?: unknown } }>(`SELECT a.owner,r.result FROM asset a
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3 AND d.checksum=$2
    JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND input_checksum=d.checksum AND result?'score'
      ORDER BY created_at DESC LIMIT 1) r ON true
    WHERE a.id=$1 AND a.visual_revision=1 AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND NOT a.original_missing`,
  [asset, checksum, lock.preprocessingVersion]);
  const rotation = rotationSuggestion.safeParse(photo?.result.rotation);
  const finish = () => transaction(async (tx) => { if (await lockIngestionTask(tx, task)) await finishIngestionTask(tx, task); });
  if (!photo || !rotation.success || rotation.data.confidence < .85) return finish();
  if (hosted) {
    const { rows: [processing] } = await pool.query<{ ready: boolean; waiting: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM asset_embedding WHERE asset=$1 AND input_checksum=$2 AND space=$3 AND preprocess_version=$4) AS ready,
      EXISTS (SELECT 1 FROM photo_processing_request WHERE asset=$1 AND checksum=$2 AND state IN ('waiting','reserved')) AS waiting`,
    [asset, checksum, embeddingSpace, lock.preprocessingVersion]);
    if (processing.waiting) return releaseIngestionTask(task, 30, false);
    if (!processing.ready) return finish();
  }
  const { turn } = rotation.data;
  const dismissedKeys = [["rotation", turn, checksum], ["rotation", { turn, revision: 1 }]]
    .map((value) => createHash("sha256").update(JSON.stringify(value)).digest("hex"));
  if ((await pool.query("SELECT 1 FROM photo_review_dismissal WHERE asset=$1 AND suggestion=ANY($2::text[]) LIMIT 1",
    [asset, dismissedKeys])).rowCount) return finish();
  try {
    await editPhoto(photo.owner, asset, { op: "orient", revision: 1, turn, crop: fullCrop }, async (tx) => {
      if (!await lockIngestionTask(tx, task)) throw new BookError("ORIENTATION_LEASE", "Rotation is being processed again.", 409);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms,created_at)
        SELECT prior.asset,prior.kind,prior.version,d.checksum,prior.result-'rotation',prior.elapsed_ms,prior.created_at
        FROM asset_analysis prior JOIN asset_derivative d ON d.asset=prior.asset AND d.purpose='analysis' AND d.preprocess_version=$3
        WHERE prior.asset=$1 AND prior.input_checksum=$2 AND prior.result?'score' ON CONFLICT DO NOTHING`,
      [asset, checksum, lock.preprocessingVersion]);
      await finishIngestionTask(tx, task);
    });
  } catch (error) {
    if (error instanceof BookError && ["PHOTO_CHANGED", "PHOTO_NOT_FOUND"].includes(error.code)) await finish();
    else throw error;
  }
}
