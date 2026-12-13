import { z } from "zod";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, legacyEditorialVersion, legacyRubric, ratePhoto, rubric } from "@7book/ai/editorial";
import { BookError, id } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { readBlob } from "@7book/storage";
import { buffer } from "node:stream/consumers";
import { lockIngestionTask, finishIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";
import { hosted } from "./credits";
import { admitPhotoAnalysis, beginHostedAnalysis, failHostedAnalysis, finishHostedAnalysis } from "./hosted-processing";
import { queueAnalysis } from "./analysis-queue";
import { lockOriginal } from "./asset-lifecycle";
import { queueGrouping } from "./memory-grouping";

export { queueAnalysis } from "./analysis-queue";

type Stage = "vision" | "embedding";
const payload = z.object({ asset: id, checksum: z.string().regex(/^[0-9a-f]{64}$/) });
const vectorSchema = z.object({ vector: z.array(z.number()).length(768) }).refine(({ vector }) =>
  Math.abs(Math.hypot(...vector) - 1) < 0.0001);

export async function runPhotoAnalysis(task: IngestionTask, stage: Stage, signal?: AbortSignal) {
  const { asset, checksum } = payload.parse(task.payload);
  const legacy = stage === "vision" && task.input_key.includes(":" + legacyEditorialVersion + ":");
  const kind = legacy ? legacyRubric : rubric;
  const modelVersion = legacy ? legacyEditorialVersion : editorialVersion;
  const { rows: [file] } = await pool.query<{ storage_key: string; cached: boolean }>(`SELECT d.storage_key,
    CASE WHEN $4='vision' THEN EXISTS (SELECT 1 FROM asset_analysis WHERE asset=a.id AND kind=$5 AND version=$6 AND input_checksum=d.checksum)
    ELSE EXISTS (SELECT 1 FROM asset_embedding WHERE asset=a.id AND space=$7 AND preprocess_version=$3 AND input_checksum=d.checksum)
    END AS cached
    FROM asset_derivative d JOIN asset a ON a.id=d.asset
    WHERE a.id=$1 AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND d.purpose='analysis' AND d.checksum=$2 AND d.preprocess_version=$3`,
  [asset, checksum, lock.preprocessingVersion, stage, kind, modelVersion, embeddingSpace]);
  if (!file || file.cached) return transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return;
    if (file) await finishHostedAnalysis(tx, asset, checksum, stage);
    else await failHostedAnalysis(tx, asset, checksum);
    await finishIngestionTask(tx, task);
  });
  if (hosted) {
    const admission = legacy ? "ineligible" : await beginHostedAnalysis(task, asset, checksum);
    if (admission === "paused") return releaseIngestionTask(task, 300, false);
    if (admission === "ineligible") {
      await transaction(async (tx) => {
        if (!await lockIngestionTask(tx, task)) return;
        await failHostedAnalysis(tx, asset, checksum);
        await tx.query(`UPDATE processing_task SET state='failed',error='Photo processing is paused.',
          lease_token=NULL,lease_until=NULL WHERE id=$1`, [task.id]);
      });
      return;
    }
  }
  if (stage === "embedding") {
    const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ original: file.storage_key, prefix: file.storage_key.split("/").slice(0, -1).join("/"), operation: "embedding" }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error("Photo comparison is unavailable.");
    const result = vectorSchema.safeParse(await response.json());
    if (!result.success) throw new Error("Photo comparison returned incomplete data.");
    const { vector } = result.data;
    await transaction(async (tx) => {
      if (!await lockIngestionTask(tx, task)) return;
      await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        VALUES ($1,$2,$3,$4,$5::vector) ON CONFLICT DO NOTHING`, [asset, embeddingSpace, lock.preprocessingVersion, checksum, JSON.stringify(vector)]);
      const { rows: books } = await tx.query<{ project: string }>(`SELECT pa.project FROM project_asset pa JOIN project p ON p.id=pa.project
        WHERE pa.asset=$1 AND pa.included AND NOT p.library_import AND p.archived_at IS NULL`, [asset]);
      for (const book of books) await queueGrouping(tx, book.project, asset);
      await finishHostedAnalysis(tx, asset, checksum, stage);
      await finishIngestionTask(tx, task);
    });
  } else {
    const { assessment, elapsedMs } = await ratePhoto(await buffer(await readBlob(file.storage_key)), legacy, signal).catch((error) => {
      if (error instanceof z.ZodError) throw new Error("Photo assessment returned incomplete data.");
      throw error;
    });
    await transaction(async (tx) => {
      if (!await lockIngestionTask(tx, task)) return;
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [asset, kind, modelVersion, checksum, assessment, elapsedMs]);
      if (!legacy) await finishHostedAnalysis(tx, asset, checksum, stage);
      await finishIngestionTask(tx, task);
    });
  }
}

export async function retryPhoto(owner: string, project: string, asset: string, mode: "retry" | "rate") {
  await transaction(async (tx) => {
    const { rows: [photo] } = await tx.query<{ state: string; sha256: string; checksum: string | null }>(`SELECT a.state,a.sha256,d.checksum
      FROM asset a JOIN project_asset pa ON pa.asset=a.id AND pa.owner=a.owner
      LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$4
      WHERE a.id=$1 AND a.owner=$2 AND pa.project=$3 AND pa.included AND a.deleted_at IS NULL`,
    [asset, owner, project, lock.preprocessingVersion]);
    if (!photo) throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
    await lockOriginal(tx, owner, photo.sha256);
    await tx.query("UPDATE asset SET processing_canceled_at=NULL WHERE owner=$1 AND id=$2", [owner, asset]);
    if (photo.state === "failed" && mode === "retry") {
      const changed = await tx.query(`UPDATE processing_task SET state='pending',attempt=0,error=NULL,available_at=now(),dispatched_at=NULL
        WHERE kind='prepare' AND input_key=$1 AND state IN ('failed','canceled')`, [asset + ":" + lock.preprocessingVersion]);
      if (changed.rowCount) await tx.query("UPDATE asset SET state='queued',issue=NULL WHERE id=$1 AND state='failed'", [asset]);
    }
    if (photo.checksum && photo.state === "ready") {
      if (hosted) {
        const previous = await tx.query("SELECT 1 FROM photo_processing_request WHERE owner=$1 AND asset=$2", [owner, asset]);
        if (!previous.rowCount) throw new BookError("PHOTO_ALREADY_PROCESSED", "This photo is already in your library.", 409);
        await admitPhotoAnalysis(tx, owner, asset, photo.checksum, true);
      } else if (mode === "rate") {
        await queueAnalysis(tx, asset, photo.checksum, "vision", true);
        await queueAnalysis(tx, asset, photo.checksum, "embedding", true);
      } else {
        await tx.query(`UPDATE processing_task SET state='pending',attempt=0,error=NULL,available_at=now(),dispatched_at=NULL
          WHERE state='failed' AND ((kind='vision' AND input_key=$1) OR (kind='embedding' AND input_key=$2))`,
        [`${asset}:${editorialVersion}:${photo.checksum}`, `${asset}:${embeddingSpace}:${photo.checksum}`]);
      }
    }
  });
}
