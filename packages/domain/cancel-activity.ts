import { BookError } from "@7book/contracts";
import { transaction, type Tx } from "@7book/db";
import { hosted, lockBilling, settleCredit } from "./credits";
import { lockOriginal } from "./asset-lifecycle";
import { schedulePlaceEvidence } from "./place-work";
import { v2Owner } from "./photo-placement";

async function cancelPhotoWork(tx: Tx, owner: string, asset: string) {
  const { rows: [original] } = await tx.query<{ sha256: string }>("SELECT sha256 FROM asset WHERE id=$1 AND owner=$2", [asset, owner]);
  if (!original) return false;
  await lockOriginal(tx, owner, original.sha256);
  // A publisher may be creating downstream tasks. Refresh the snapshot after it commits.
  await tx.query(`SELECT t.id FROM processing_task t JOIN asset a ON a.id=$2 AND a.owner=$1
    WHERE t.payload->>'asset'=a.id::text AND t.kind IN ('prepare','vision','embedding')
    ORDER BY CASE t.kind WHEN 'prepare' THEN 0 ELSE 1 END,t.id FOR UPDATE OF t`, [owner, asset]);
  const tasks = await tx.query(`UPDATE processing_task t SET state='canceled',lease_token=NULL,lease_until=NULL,
    error=NULL,finished_at=now() FROM asset a WHERE a.id=$2 AND a.owner=$1 AND a.deleted_at IS NULL
    AND t.state IN ('pending','running','blocked') AND t.kind IN ('prepare','group','vision','embedding','suggest')
    AND (t.payload->>'asset'=a.id::text OR t.kind='suggest' AND t.payload->>'right'=a.id::text)`, [owner, asset]);
  const photo = await tx.query(`UPDATE asset a SET processing_canceled_at=now(),
    state=CASE WHEN state='queued' THEN 'failed' ELSE state END,issue='Photo processing canceled.'
    WHERE a.id=$2 AND a.owner=$1 AND a.deleted_at IS NULL AND
    ($3 OR EXISTS (SELECT 1 FROM photo_processing_request r WHERE r.owner=$1 AND r.asset=a.id AND r.state IN ('waiting','reserved')))
    RETURNING a.id`, [owner, asset, Boolean(tasks.rowCount)]);
  if (photo.rowCount) await schedulePlaceEvidence(tx, owner, [asset]);
  return Boolean(photo.rowCount);
}

async function releasePhotoCredits(tx: Tx, owner: string, assets: string[]) {
  if (!hosted || !assets.length) return;
  await lockBilling(tx, owner);
  const { rows } = await tx.query<{ reservation: string | null }>(`UPDATE photo_processing_request SET state='failed'
    WHERE owner=$1 AND asset=ANY($2::uuid[]) AND state IN ('waiting','reserved') RETURNING reservation`, [owner, assets]);
  for (const row of rows) if (row.reservation) await settleCredit(tx, owner, row.reservation, false);
}

export type ActivityTarget = { asset: string } | { reassessment: string } | { project: string; upload: string } | { project: string; batch: string };
export async function cancelActivity(owner: string, target: ActivityTarget) {
  return transaction(async (tx) => {
    if ("reassessment" in target) {
      const { rowCount } = await tx.query(`UPDATE processing_task SET state='canceled',lease_token=NULL,lease_until=NULL,error=NULL,finished_at=now()
        WHERE id=$1 AND owner=$2 AND kind='vision' AND payload->>'reassess'='true' AND state IN ('pending','running','blocked')`,
      [target.reassessment, owner]);
      return Boolean(rowCount);
    }
    if ("asset" in target) {
      const canceled = await cancelPhotoWork(tx, owner, target.asset);
      if (canceled) await releasePhotoCredits(tx, owner, [target.asset]);
      return canceled;
    }
    const { project } = target;
    if (!(await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2", [project, owner])).rowCount)
      throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["uploads:" + owner]);
    if ("batch" in target) {
      await tx.query(`INSERT INTO import_batch(owner,project,client_key,canceled_at,closed_at) VALUES ($1,$2,$3,now(),now())
        ON CONFLICT(project,client_key) DO UPDATE SET canceled_at=coalesce(import_batch.canceled_at,now()),closed_at=now()`,
      [owner, project, target.batch]);
      await tx.query(`UPDATE google_photo_import SET state='canceled',token=NULL,verifier=NULL,claim=NULL,picker_uri=NULL,lease=NULL
        WHERE owner=$1 AND project=$2 AND id=$3 AND state IN ('authorization','connecting','picking','importing')`,
      [owner, project, target.batch]);
    }
    const { rows: uploads } = await tx.query<{ id: string }>(`SELECT id FROM upload_session WHERE owner=$1 AND project=$2 AND
      (id=$3 OR batch IN (SELECT id FROM import_batch WHERE owner=$1 AND project=$2 AND client_key=$4))
      UNION SELECT $3::uuid WHERE $3 IS NOT NULL`, [owner, project, "upload" in target ? target.upload : null, "batch" in target ? target.batch : null]);
    const ids = uploads.map((upload) => upload.id);
    const { rows: descendants } = await tx.query<{ upload: string }>(`SELECT upload FROM archive_import_entry
      WHERE owner=$1 AND archive=ANY($2::uuid[])`, [owner, ids]);
    ids.push(...descendants.map((entry) => entry.upload));
    if (!ids.length) return false;
    await tx.query(`INSERT INTO canceled_transfer(id,owner,project) SELECT id,$1,$2 FROM unnest($3::uuid[]) id ON CONFLICT DO NOTHING`,
      [owner, project, ids]);
    await tx.query(`UPDATE processing_task t SET state='canceled',lease_token=NULL,lease_until=NULL,finished_at=now(),error=NULL
      FROM upload_session u WHERE u.id=ANY($3::uuid[]) AND u.owner=$1 AND u.project=$2 AND u.state IN ('transferring','staged')
      AND t.kind='complete' AND t.input_key=u.id::text AND t.state IN ('pending','running','blocked','failed')`, [owner, project, ids]);
    const transferred = await tx.query(`UPDATE upload_session SET state='excluded',updated_at=now()
      WHERE owner=$1 AND project=$2 AND id=ANY($3::uuid[]) AND state IN ('transferring','staged') RETURNING id`, [owner, project, ids]);
    const { rows: assets } = await tx.query<{ asset: string }>(`SELECT DISTINCT asset FROM upload_session WHERE owner=$1 AND project=$2
      AND id=ANY($3::uuid[]) AND state='uploaded' AND started_processing AND asset IS NOT NULL
      AND (NOT $4 OR NOT EXISTS(SELECT 1 FROM upload_session other JOIN import_batch b ON b.id=other.batch AND b.canceled_at IS NULL
        WHERE other.owner=$1 AND other.asset=upload_session.asset AND other.state='uploaded' AND NOT other.id=ANY($3::uuid[])))
      ORDER BY asset`, [owner, project, ids, await v2Owner(tx, owner)]);
    const canceled: string[] = [];
    for (const { asset } of assets) if (await cancelPhotoWork(tx, owner, asset)) canceled.push(asset);
    await releasePhotoCredits(tx, owner, canceled);
    return Boolean(transferred.rowCount || canceled.length);
  });
}
