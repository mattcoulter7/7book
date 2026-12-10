import { buffer } from "node:stream/consumers";
import { z } from "zod";
import { comparePhotos, comparisonVersion, editorialVersion, rubric } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { id } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { readBlob } from "@7book/storage";
import { finishIngestionTask, lockIngestionTask, type IngestionTask } from "./task-state";

export async function queueComparisons(tx: Tx, asset: string, score: number, memory: string | null = null) {
  const { rows } = await tx.query<{ memory: string; other: string; project: string }>(`SELECT ma.memory,ma.project,nearby.other
    FROM memory_asset ma JOIN LATERAL (
      SELECT b.asset AS other FROM memory_asset b JOIN asset other ON other.id=b.asset AND other.processing_canceled_at IS NULL
      JOIN asset_analysis r ON r.asset=b.asset AND r.kind=$2 AND r.version=$3
      WHERE b.memory=ma.memory AND b.asset<>ma.asset AND NOT b.excluded
        AND abs((r.result->>'score')::int-$4)<=6
      ORDER BY abs((r.result->>'score')::int-$4),b.asset LIMIT 1
    ) nearby ON true JOIN asset a ON a.id=ma.asset AND a.processing_canceled_at IS NULL
    WHERE ma.asset=$1 AND NOT ma.excluded AND ($5::uuid IS NULL OR ma.memory=$5)
    AND (SELECT count(*) FROM processing_task t WHERE t.kind='suggest' AND t.payload->>'memory'=ma.memory::text) < 4`,
  [asset, rubric, editorialVersion, score, memory]);
  for (const row of rows) {
    const [left, right] = [asset, row.other].sort();
    const key = [row.memory, left, right, comparisonVersion].join(":");
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,max_attempts) VALUES ('suggest',$1,$2,2)
      ON CONFLICT DO NOTHING`, [key, { asset: left, left, right, memory: row.memory, project: row.project }]);
  }
}

export async function queueReadyComparisons(tx: Tx, memory: string, assets: string[]) {
  // Assets reused from the library already have ratings and won't receive another assessment event.
  const { rows } = await tx.query<{ asset: string; score: number }>(`SELECT asset,(result->>'score')::int AS score
    FROM asset_analysis WHERE asset=ANY($1::uuid[]) AND kind=$2 AND version=$3
    ORDER BY score DESC,asset LIMIT 4`, [assets, rubric, editorialVersion]);
  for (const { asset, score } of rows) await queueComparisons(tx, asset, score, memory);
}

export async function runComparison(task: IngestionTask, signal?: AbortSignal) {
  const data = z.object({ left: id, right: id, memory: id, project: id }).parse(task.payload);
  const { rows } = await pool.query<{ asset: string; storage_key: string }>(`SELECT ma.asset,d.storage_key FROM memory_asset ma
    JOIN asset_derivative d ON d.asset=ma.asset AND d.purpose='analysis' AND d.preprocess_version=$4
    WHERE ma.memory=$1 AND ma.project=$2 AND ma.asset=ANY($3::uuid[]) AND NOT ma.excluded ORDER BY ma.asset`,
  [data.memory, data.project, [data.left, data.right], lock.preprocessingVersion]);
  if (rows.length !== 2) return transaction((tx) => finishIngestionTask(tx, task));
  const [left, right] = await Promise.all(rows.map(async (file) => buffer(await readBlob(file.storage_key))));
  const result = await comparePhotos(left, right, parseInt(task.id.slice(-2), 16) % 2 === 0, signal);
  await transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return;
    await tx.query(`INSERT INTO photo_comparison(memory,left_asset,right_asset,version,result)
      SELECT m.id,$2,$3,$4,$5 FROM memory m WHERE m.id=$1 AND m.project=$6 ON CONFLICT DO NOTHING`,
    [data.memory, data.left, data.right, comparisonVersion, result, data.project]);
    await finishIngestionTask(tx, task);
  });
}
