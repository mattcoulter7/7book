import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, previousEditorialVersion } from "@7book/ai/editorial";
import { pool, transaction, type Tx } from "@7book/db";
import { hosted, lockBilling, reserveCredit, settleCredit } from "./credits";
import { queueAnalysis } from "./analysis-queue";
import { lockIngestionTask, type IngestionTask } from "./task-state";
import { notify } from "./notifications";
import { lockOriginal } from "./asset-lifecycle";

type Stage = "vision" | "embedding";
// Preserve existing photo-credit grants and reservations across rubric prompt updates.
export const analysisGeneration = [lock.preprocessingVersion, previousEditorialVersion, embeddingSpace].join(":");

export async function admitPhotoAnalysis(tx: Tx, owner: string, asset: string, checksum: string, retry = false) {
  await lockBilling(tx, owner);
  if (!(await tx.query("SELECT 1 FROM asset WHERE id=$1 AND owner=$2 AND processing_canceled_at IS NULL AND deleted_at IS NULL",
    [asset, owner])).rowCount) return;
  const { rows: [request] } = await tx.query<{ state: string; vision_done: boolean; embedding_done: boolean }>(
    "SELECT state,vision_done,embedding_done FROM photo_processing_request WHERE owner=$1 AND asset=$2 AND generation=$3",
    [owner, asset, analysisGeneration]);
  if (request && (request.state === "reserved" || request.state === "consumed" || request.state === "failed" && !retry)) return;
  const reservation = await reserveCredit(tx, owner);
  await tx.query(`INSERT INTO photo_processing_request(owner,asset,generation,checksum,state,reservation) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT(owner,asset,generation) DO UPDATE SET state=excluded.state,reservation=excluded.reservation`,
  [owner, asset, analysisGeneration, checksum, reservation ? "reserved" : "waiting", reservation]);
  await tx.query("UPDATE asset SET issue=$2 WHERE id=$1", [asset, reservation ? null : "Waiting for available photo credits."]);
  if (!reservation && !request) {
    const month = new Date().toISOString().slice(0, 7);
    await notify(tx, owner, "credits_waiting", "credits-waiting:" + month);
  }
  if (reservation) {
    if (!request?.embedding_done) await queueAnalysis(tx, asset, checksum, "embedding", true);
    if (!request?.vision_done) await queueAnalysis(tx, asset, checksum, "vision", true);
  }
}

export async function resumeWaitingPhotoAnalysis() {
  if (!hosted) return;
  const { rows } = await pool.query<{ owner: string; asset: string; checksum: string }>(`SELECT DISTINCT ON (r.owner)
    r.owner,r.asset,r.checksum FROM photo_processing_request r JOIN asset a ON a.id=r.asset AND a.owner=r.owner
      JOIN billing_account b ON b.owner=r.owner
    WHERE r.state='waiting' AND r.generation=$1 AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
      AND NOT b.frozen AND b.inactive_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_data_request q WHERE q.owner=r.owner AND q.kind='close' AND q.state='requested')
      AND EXISTS (SELECT 1 FROM credit_lot l WHERE l.owner=r.owner AND l.available>0
        AND l.effective_at<=now() AND (l.expires_at IS NULL OR l.expires_at>now()))
    ORDER BY r.owner,r.created_at LIMIT 100`, [analysisGeneration]);
  for (const row of rows) {
    for (let i = 0; i < 10; i++) {
      const progressed = await transaction(async (tx) => {
        const { rows: [photo] } = await tx.query<{ asset: string; checksum: string; sha256: string }>(`SELECT r.asset,r.checksum,a.sha256
          FROM photo_processing_request r JOIN asset a ON a.id=r.asset AND a.owner=r.owner
          WHERE r.owner=$1 AND r.generation=$2 AND r.state='waiting' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
          ORDER BY r.created_at LIMIT 1`,
        [row.owner, analysisGeneration]);
        if (!photo) return false;
        await lockOriginal(tx, row.owner, photo.sha256);
        await admitPhotoAnalysis(tx, row.owner, photo.asset, photo.checksum);
        return Boolean((await tx.query(`SELECT 1 FROM photo_processing_request
          WHERE owner=$1 AND asset=$2 AND generation=$3 AND state='reserved'`, [row.owner, photo.asset, analysisGeneration])).rowCount);
      });
      if (!progressed) break;
    }
  }
}

export async function resumeFailedPhotoAnalysis() {
  const { rows } = await pool.query<{ id: string; owner: string; asset: string; sha256: string; checksum: string }>(`SELECT
    t.id,r.owner,r.asset,a.sha256,r.checksum FROM processing_task t
    JOIN asset a ON a.id=CASE WHEN pg_input_is_valid(t.payload->>'asset','uuid') THEN (t.payload->>'asset')::uuid END
      AND a.state='ready' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$2
    JOIN photo_processing_request r ON r.asset=a.id AND r.owner=a.owner AND r.generation=$1 AND r.checksum=d.checksum
    WHERE t.state='failed' AND t.error IN ('This work needs attention.','The work could not finish.','Photo processing is paused.')
    AND r.state IN ('failed','reserved') AND (
      (t.kind='vision' AND NOT r.vision_done AND t.input_key IN (a.id::text||':'||$3||':'||d.checksum,a.id::text||':'||$5||':'||d.checksum))
      OR (t.kind='embedding' AND NOT r.embedding_done AND t.input_key=a.id::text||':'||$4||':'||d.checksum)
    ) ORDER BY t.available_at,t.id LIMIT 100`, [analysisGeneration, lock.preprocessingVersion, editorialVersion, embeddingSpace, previousEditorialVersion]);
  for (const row of rows) {
    await transaction(async (tx) => {
      await lockOriginal(tx, row.owner, row.sha256);
      const { rows: [task] } = await tx.query<{ kind: Stage }>(`SELECT t.kind FROM processing_task t JOIN asset a ON a.id=$2
        WHERE t.id=$1 AND t.state='failed' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
        FOR UPDATE OF t`, [row.id, row.asset]);
      if (!task) return;
      await lockBilling(tx, row.owner);
      const { rows: [request] } = await tx.query<{ state: string }>(`SELECT state FROM photo_processing_request
        WHERE owner=$1 AND asset=$2 AND generation=$3 AND checksum=$4`, [row.owner, row.asset, analysisGeneration, row.checksum]);
      if (request?.state === "reserved") await queueAnalysis(tx, row.asset, row.checksum, task.kind, true);
      if (request?.state === "failed") await admitPhotoAnalysis(tx, row.owner, row.asset, row.checksum, true);
    });
  }
}

export async function beginHostedAnalysis(task: IngestionTask, asset: string, checksum: string, reassess = false) {
  return transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return "ineligible";
    const { rows: [row] } = await tx.query<{ owner: string }>(`SELECT r.owner FROM photo_processing_request r
      JOIN asset a ON a.id=r.asset AND a.owner=r.owner WHERE r.asset=$1 AND a.deleted_at IS NULL AND
        (NOT $4 AND r.generation=$2 AND r.checksum=$3 AND r.state='reserved' OR $4 AND r.state='consumed') LIMIT 1`,
    [asset, analysisGeneration, checksum, reassess]);
    if (!row) return "ineligible";
    const account = await lockBilling(tx, row.owner);
    if (account.frozen || account.inactive_at || (await tx.query(`SELECT 1 FROM account_data_request
      WHERE owner=$1 AND kind='close' AND state='requested'`, [row.owner])).rowCount) return "paused";
    const maximum = Number(process.env.HOSTED_MAX_ANALYSIS_ATTEMPTS_PER_DAY);
    if (!Number.isSafeInteger(maximum) || maximum < 1) return "paused";
    if (task.kind === "suggest") {
      const account = await tx.query(`SELECT 1 FROM processing_task t
        JOIN billing_account b ON b.owner=t.owner AND NOT b.frozen AND b.inactive_at IS NULL
        WHERE t.id=$1 AND NOT EXISTS (
          SELECT 1 FROM account_data_request q WHERE q.owner=t.owner AND q.kind='close' AND q.state='requested'
        )`, [task.id]);
      if (!account.rowCount) return false;
    }
    const { rowCount } = await tx.query(`INSERT INTO provider_usage_daily(day,kind,count) VALUES ((now() AT TIME ZONE 'UTC')::date,$1,1)
      ON CONFLICT(day,kind) DO UPDATE SET count=provider_usage_daily.count+1 WHERE provider_usage_daily.count<$2 RETURNING count`,
    [task.kind, maximum]);
    return rowCount ? "admitted" : "paused";
  });
}

export async function takeHostedProviderBudget(task: IngestionTask) {
  if (!hosted) return true;
  const maximum = Number(process.env.HOSTED_MAX_EDITORIAL_ATTEMPTS_PER_DAY);
  if (!Number.isSafeInteger(maximum) || maximum < 1) return false;
  return transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return false;
    const { rowCount } = await tx.query(`INSERT INTO provider_usage_daily(day,kind,count) VALUES ((now() AT TIME ZONE 'UTC')::date,$1,1)
      ON CONFLICT(day,kind) DO UPDATE SET count=provider_usage_daily.count+1 WHERE provider_usage_daily.count<$2 RETURNING count`,
    [task.kind, maximum]);
    return Boolean(rowCount);
  });
}

export async function finishHostedAnalysis(tx: Tx, asset: string, checksum: string, stage: Stage) {
  if (!hosted) return;
  const { rows: [photo] } = await tx.query<{ id: string; name: string; owner: string; deleted_at: Date | null }>(
    "SELECT id,name,owner,deleted_at FROM asset WHERE id=$1", [asset]);
  if (!photo) return;
  await lockBilling(tx, photo.owner);
  const { rows: [request] } = await tx.query<{ reservation: string; vision_done: boolean; embedding_done: boolean }>(
    `UPDATE photo_processing_request SET ${stage === "vision" ? "vision_done" : "embedding_done"}=true
    WHERE owner=$1 AND asset=$2 AND generation=$3 AND checksum=$4 AND state='reserved'
    RETURNING reservation,vision_done,embedding_done`, [photo.owner, asset, analysisGeneration, checksum]);
  if (!request || !request.vision_done || !request.embedding_done) return;
  const spent = await settleCredit(tx, photo.owner, request.reservation, !photo.deleted_at, new Date(), photo);
  await tx.query("UPDATE photo_processing_request SET state=$4 WHERE owner=$1 AND asset=$2 AND generation=$3",
    [photo.owner, asset, analysisGeneration, spent ? "consumed" : "failed"]);
}

export async function failHostedAnalysis(tx: Tx, asset: string, checksum: string) {
  if (!hosted) return;
  const { rows: [photo] } = await tx.query<{ owner: string }>("SELECT owner FROM asset WHERE id=$1", [asset]);
  if (!photo) return;
  await lockBilling(tx, photo.owner);
  const { rows: [request] } = await tx.query<{ reservation: string }>(`UPDATE photo_processing_request SET state='failed'
    WHERE owner=$1 AND asset=$2 AND generation=$3 AND checksum=$4 AND state='reserved' RETURNING reservation`,
  [photo.owner, asset, analysisGeneration, checksum]);
  if (!request) return;
  await settleCredit(tx, photo.owner, request.reservation, false);
  await tx.query("UPDATE asset SET issue='Photo assessment is paused.' WHERE id=$1", [asset]);
}
