import { stat, rm } from "node:fs/promises";
import { z } from "zod";
import versions from "../../models.lock.json";
import { BookError } from "@7book/contracts";
import { uploadLifetimeMs } from "@7book/contracts/photos";
import { pool, transaction } from "@7book/db";
import { checksum, immutableOriginal, storagePath } from "@7book/storage";
import { updatePhotoExceptions } from "./photos";
import { queueAnalysis } from "./photo-analysis";
import { queueGrouping } from "./memory-grouping";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { directoryName, extractorVersion, reconcileSidecars } from "./metadata";
import { clearPendingPurge, lockOriginal } from "./asset-lifecycle";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";

export const photoStaging = "uploads";

export async function registerPhotoUpload(input: {
  upload: string; project: string; owner: string; batch: string; name: string; bytes: number; relative?: string;
}) {
  await transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["uploads:" + input.owner]);
    const { rows: [quota] } = await tx.query<{ bytes: string }>(`SELECT coalesce((SELECT sum(bytes) FROM asset WHERE owner=$1 AND deleted_at IS NULL),0)
      + coalesce((SELECT sum(bytes) FROM upload_session WHERE owner=$1 AND state='transferring' AND created_at>now()-interval '7 days'),0) AS bytes`, [input.owner]);
    const limit = Number(process.env.PHOTO_QUOTA_BYTES) || 50 * 1024 ** 3;
    if (Number(quota.bytes) + input.bytes > limit) throw new BookError("PHOTO_QUOTA", "Your photo library is full.", 413);
    const { rows: [batch] } = await tx.query<{ id: string }>(`INSERT INTO import_batch(project,owner,client_key)
      SELECT id,owner,$3 FROM project WHERE id=$1 AND owner=$2
      ON CONFLICT (project,client_key) DO UPDATE SET closed_at=NULL RETURNING id`, [input.project, input.owner, input.batch]);
    if (!batch) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    await tx.query(`INSERT INTO upload_session(id,owner,project,batch,name,bytes,relative_dir) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [input.upload, input.owner, input.project, batch.id, input.name, input.bytes, input.relative ? directoryName(input.relative, input.name) : ""]);
    // Persist reconciliation before accepting any bytes. A lost last PATCH still gets processed.
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,available_at)
      VALUES ('complete',$1,$2,now()+interval '30 seconds')`, [input.upload, { upload: input.upload }]);
  });
}

export async function expeditePhotoUpload(upload: string) {
  await pool.query(`UPDATE processing_task SET available_at=now(),dispatched_at=NULL
    WHERE kind='complete' AND input_key=$1 AND state='pending'`, [upload]);
}

async function clearStaging(upload: string) {
  await Promise.all(["", ".json"].map((suffix) => rm(storagePath(`${photoStaging}/${upload}${suffix}`), { force: true })));
}

async function completeUpload(task: IngestionTask, upload: string) {
  const { rows: [session] } = await pool.query<{
    owner: string; project: string; batch: string; name: string; bytes: string; created_at: Date; state: string; relative_dir: string;
  }>(`SELECT owner,project,batch,name,bytes,created_at,state,relative_dir FROM upload_session WHERE id=$1`, [upload]);
  if (!session || session.state !== "transferring") {
    await transaction((tx) => finishIngestionTask(tx, task));
    return;
  }
  const staged = storagePath(`${photoStaging}/${upload}`);
  const size = await stat(staged).then((file) => file.size, (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return 0;
    throw error;
  });
  if (size !== Number(session.bytes)) {
    if (Date.now() - session.created_at.getTime() < uploadLifetimeMs) {
      await releaseIngestionTask(task, 30, false);
      return;
    }
    await clearStaging(upload);
    await transaction(async (tx) => {
      if (!await lockIngestionTask(tx, task)) return;
      await tx.query("UPDATE upload_session SET state='excluded',updated_at=now() WHERE id=$1", [upload]);
      await finishIngestionTask(tx, task);
    });
    return;
  }

  const sha = await checksum(staged);
  await transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return;
    await lockOriginal(tx, session.owner, sha);
    await clearPendingPurge(tx, session.owner, sha);
    const original = await immutableOriginal(session.owner, staged, sha);
    const { rows: [asset] } = await tx.query<{ id: string; state: string }>(`INSERT INTO asset(owner,sha256,original_key,bytes,name)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (owner,sha256) DO UPDATE SET deleted_at=NULL
      RETURNING id,state`, [session.owner, original.sha, original.key, session.bytes, session.name]);
    const { rows: [book] } = await tx.query<{ id: string; timezone: string; timezone_confirmed: boolean; library_import: boolean }>(
      `SELECT id,timezone,timezone_confirmed,library_import FROM project WHERE id=$1 AND owner=$2 FOR UPDATE`, [session.project, session.owner],
    );
    if (!book) {
      await finishIngestionTask(tx, task);
      return;
    }
    await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,$2,$3,$4)
      ON CONFLICT DO NOTHING`, [session.batch, session.relative_dir, session.name, asset.id]);
    if (asset.state === "ready") await reconcileSidecars(tx, session.batch, session.owner, session.relative_dir);
    const attached = await tx.query(`INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)
      ON CONFLICT (project,asset) DO UPDATE SET included=true WHERE NOT project_asset.included`, [book.id, session.owner, asset.id]);
    if (attached.rowCount) {
      await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [book.id]);
    }
    if (asset.state === "queued") {
      await tx.query(`INSERT INTO processing_task(kind,input_key,payload) VALUES ('prepare',$1,$2)
        ON CONFLICT (kind,input_key) DO NOTHING`, [`${asset.id}:${versions.preprocessingVersion}`, { asset: asset.id }]);
    }
    if (asset.state === "ready" && attached.rowCount && !book.library_import) {
      const { rows } = await tx.query<{ asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown> }>(
        `SELECT pa.asset,m.raw,pa.overrides FROM project_asset pa JOIN asset_metadata m ON m.asset=pa.asset
         WHERE pa.project=$1 AND pa.asset=$2`, [book.id, asset.id],
      );
      await updatePhotoExceptions(tx, book, rows);
      await queueGrouping(tx, book.id, asset.id);
    }
    await tx.query("UPDATE upload_session SET state='uploaded',updated_at=now() WHERE id=$1", [upload]);
    await tx.query(`UPDATE import_batch SET closed_at=now() WHERE id=$1 AND NOT EXISTS
      (SELECT 1 FROM upload_session WHERE batch=$1 AND state='transferring')`, [session.batch]);
    await finishIngestionTask(tx, task);
  });
}

const pixels = z.number().int().positive().max(100_000_000);
const derivative = z.object({ key: z.string(), width: pixels, height: pixels, checksum: z.string().regex(/^[0-9a-f]{64}$/) });
const preparation = z.object({
  metadata: z.record(z.string(), z.unknown()), width: pixels, height: pixels,
  mime: z.enum(["image/jpeg", "image/png", "image/webp", "image/heif"]),
  technical: z.record(z.string(), z.unknown()),
  derivatives: z.object({ thumb: derivative, preview: derivative, analysis: derivative }),
});

class UnreadablePhoto extends Error {}

async function preparePhoto(task: IngestionTask, id: string) {
  const { rows: [asset] } = await pool.query<{ owner: string; original_key: string }>(
    `SELECT owner,original_key FROM asset WHERE id=$1 AND state='queued' AND deleted_at IS NULL`, [id],
  );
  if (!asset) {
    await transaction((tx) => finishIngestionTask(tx, task));
    return;
  }
  const prefix = `derivatives/${asset.owner}/${id}/v${versions.preprocessingVersion}`;
  const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ original: asset.original_key, prefix, operation: "prepare" }),
    signal: AbortSignal.timeout(90_000),
  });
  if (response.status === 422) throw new UnreadablePhoto("This file could not be opened as a supported still photo.");
  if (!response.ok) throw new Error("Photo processing is unavailable.");
  const photo = preparation.parse(await response.json());
  const files = Object.entries(photo.derivatives);
  if (files.some(([purpose, file]) => file.key !== `${prefix}/${purpose}.jpg`)) throw new Error("Unexpected photo derivative.");

  await transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return;
    const saved = await tx.query(`UPDATE asset SET state='ready',mime=$2,width=$3,height=$4,issue=NULL
      WHERE id=$1 AND state='queued' AND deleted_at IS NULL`, [id, photo.mime, photo.width, photo.height]);
    if (saved.rowCount) {
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (asset) DO UPDATE SET extractor_version=excluded.extractor_version,raw=excluded.raw,technical=excluded.technical,normalized=excluded.normalized`,
      [id, extractorVersion, photo.metadata, photo.technical, normalizeMetadata(photo.metadata)]);
      const { rows: names } = await tx.query<{ batch: string; directory: string }>(
        "SELECT DISTINCT batch,directory FROM imported_photo_name WHERE asset=$1 ORDER BY batch,directory", [id]);
      for (const name of names) await reconcileSidecars(tx, name.batch, asset.owner, name.directory);
      for (const [purpose, file] of files) {
        await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (asset,purpose,preprocess_version) DO UPDATE SET
          storage_key=excluded.storage_key,width=excluded.width,height=excluded.height,checksum=excluded.checksum`,
        [id, purpose, versions.preprocessingVersion, file.key, file.width, file.height, file.checksum]);
      }
      const { rows: books } = await tx.query<{ id: string }>(
        `SELECT pa.project AS id FROM project_asset pa JOIN project p ON p.id=pa.project
         WHERE pa.asset=$1 AND pa.owner=$2 AND pa.included AND NOT p.library_import ORDER BY pa.project`, [id, asset.owner],
      );
      for (const book of books) await queueGrouping(tx, book.id, id);
      await queueAnalysis(tx, id, photo.derivatives.analysis.checksum, "embedding");
      if (!(await tx.query("SELECT 1 FROM asset_analysis WHERE asset=$1 LIMIT 1", [id])).rowCount) {
        await queueAnalysis(tx, id, photo.derivatives.analysis.checksum, "vision");
      }
    }
    await finishIngestionTask(tx, task);
  });
}

const uploadPayload = z.object({ upload: z.uuid() });
const preparePayload = z.object({ asset: z.uuid() });

export async function runIngestionTask(task: IngestionTask) {
  try {
    if (task.kind === "complete") return await completeUpload(task, uploadPayload.parse(task.payload).upload);
    return await preparePhoto(task, preparePayload.parse(task.payload).asset);
  } catch (error) {
    if (!(error instanceof UnreadablePhoto) && !(error instanceof z.ZodError) && task.attempt < 4) {
      // A fully transferred file stays recoverable when the database or disk is briefly unavailable.
      console.warn("Photo ingestion will retry", task.kind, error instanceof Error ? error.name : "Error");
      await releaseIngestionTask(task, Math.min(60, 5 * Math.max(task.attempt, 1)), true);
      return;
    }
    const issue = error instanceof UnreadablePhoto ? error.message : "7book could not prepare this photo. Try again.";
    await transaction(async (tx) => {
      if (!await lockIngestionTask(tx, task)) return;
      const asset = preparePayload.safeParse(task.payload);
      if (task.kind === "prepare" && asset.success) {
        await tx.query(`UPDATE asset SET state='failed',issue=$2 WHERE id=$1 AND state='queued'`, [asset.data.asset, issue]);
      }
      await tx.query(`UPDATE processing_task SET state='failed',error=$2,lease_token=NULL,lease_until=NULL WHERE id=$1`,
        [task.id, issue]);
    });
  }
}

export async function cleanFinishedUploads() {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM upload_session WHERE state IN ('uploaded','excluded')
    AND updated_at<now()-interval '1 day' ORDER BY updated_at LIMIT 100`);
  for (const { id } of rows) {
    await clearStaging(id);
    await pool.query("DELETE FROM upload_session WHERE id=$1 AND state IN ('uploaded','excluded')", [id]);
  }
}
