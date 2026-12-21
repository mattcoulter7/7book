import { BookError } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { purgePrivateObject } from "@7book/storage";
import { hosted, lockBilling, settleCredit } from "./credits";
import { notify } from "./notifications";
import { detachBookPhotos, requireRemovalImpact } from "./photo-removal";
import { schedulePlaceEvidence } from "./place-work";

const retained = `EXISTS (SELECT 1 FROM project_asset pa JOIN project p ON p.id=pa.project
  WHERE pa.asset=a.id AND pa.included AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft)
  OR EXISTS (SELECT 1 FROM project p WHERE p.cover_asset=a.id AND NOT p.historical_archive AND NOT p.conversion_draft)
  OR EXISTS (SELECT 1 FROM snapshot_asset s WHERE s.asset=a.id)`;

export async function trashLibraryPhotos(owner: string, input: string[], impactKey?: string) {
  const assets = [...new Set(input)].sort();
  return transaction(async (tx) => {
    const { rows: books } = await tx.query<{ id: string }>(`SELECT id FROM project p WHERE owner=$1 AND NOT library_import AND NOT historical_archive AND NOT conversion_draft
      AND (cover_asset=ANY($2::uuid[]) OR EXISTS (
        SELECT 1 FROM project_asset WHERE project=p.id AND included AND asset=ANY($2::uuid[]))) ORDER BY id FOR UPDATE`, [owner, assets]);
    const projectIds = books.map(({ id }) => id);
    const { rows } = await tx.query<{ id: string }>(`SELECT a.id FROM asset a
      WHERE owner=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [owner, assets]);
    if (rows.length !== assets.length) throw new BookError("PHOTO_UNAVAILABLE", "Some photos are no longer available.", 409);
    const changedBooks = await tx.query(`SELECT 1 FROM project_asset pa JOIN project p ON p.id=pa.project AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft
      WHERE pa.owner=$1 AND pa.asset=ANY($2::uuid[]) AND pa.included AND NOT (p.id=ANY($3::uuid[])) LIMIT 1`,
    [owner, assets, projectIds]);
    if (changedBooks.rowCount) {
      throw new BookError("BOOK_CHANGED", "A photo was just added to another book. Review the removal again.", 409);
    }
    await requireRemovalImpact(tx, owner, assets, undefined, impactKey);
    if (projectIds.length) await detachBookPhotos(tx, projectIds, assets);
    await tx.query("UPDATE asset SET deleted_at=transaction_timestamp() WHERE id=ANY($1::uuid[])", [assets]);
    await schedulePlaceEvidence(tx, owner, assets);
    const { rows: [change] } = await tx.query<{ id: string }>(`INSERT INTO library_removal(owner,assets,removed_at)
      VALUES ($1,$2,transaction_timestamp()) RETURNING id`, [owner, assets]);
    if (hosted) await notify(tx, owner, "photos_archived", "photos-archived:" + change.id,
      { imported: assets.length, deadline: new Date(Date.now() + 30 * 86_400_000).toISOString() });
    return { change: change.id };
  });
}

export async function undoLibraryRemoval(owner: string, change: string) {
  return transaction(async (tx) => {
    const { rows: [removal] } = await tx.query<{ assets: string[] }>(`SELECT assets FROM library_removal
      WHERE id=$1 AND owner=$2 AND undone_at IS NULL AND removed_at>now()-interval '30 days' FOR UPDATE`, [change, owner]);
    if (!removal) throw new BookError("UNDO_STALE", "This removal can no longer be undone.", 409);
    await tx.query("SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE", [owner, removal.assets]);
    const restored = await tx.query(`UPDATE asset a SET deleted_at=NULL FROM library_removal r
      WHERE r.id=$1 AND a.owner=r.owner AND a.id=ANY(r.assets) AND a.deleted_at=r.removed_at AND NOT a.purge_pending`, [change]);
    if (!restored.rowCount) throw new BookError("UNDO_STALE", "These photos have since changed or been purged.", 409);
    await schedulePlaceEvidence(tx, owner, removal.assets);
    await tx.query("UPDATE library_removal SET undone_at=now() WHERE id=$1", [change]);
    return { undone: true };
  });
}

export async function listLibraryRemovals(owner: string) {
  const { rows } = await pool.query<{ id: string; count: number; removed_at: Date }>(`SELECT r.id,remaining.count,r.removed_at
    FROM library_removal r CROSS JOIN LATERAL (SELECT count(*)::int AS count FROM asset a WHERE a.id=ANY(r.assets) AND a.owner=r.owner
      AND a.deleted_at=r.removed_at AND NOT a.purge_pending) remaining
    WHERE r.owner=$1 AND r.undone_at IS NULL AND r.removed_at>now()-interval '30 days' AND remaining.count>0
    ORDER BY r.removed_at DESC LIMIT 20`, [owner]);
  return rows;
}

type Original = { id: string; owner: string; sha256: string; original_key: string };

export async function lockOriginal(tx: Tx, owner: string, sha256: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`original:${owner}:${sha256}`]);
}

export async function clearPendingPurge(tx: Tx, owner: string, sha256: string) {
  const { rows: [asset] } = await tx.query<Original & { retained: boolean }>(`SELECT a.id,a.owner,a.sha256,a.original_key,(${retained}) AS retained
    FROM asset a WHERE a.owner=$1 AND a.sha256=$2 AND a.purge_pending AND a.deleted_at IS NOT NULL FOR UPDATE`, [owner, sha256]);
  if (!asset) return false;
  if (asset.retained || (await tx.query(`SELECT 1 FROM asset a WHERE a.id=$1 AND (${retained}) LIMIT 1`, [asset.id])).rowCount) {
    throw new Error("A retained photo cannot be purged.");
  }
  const requests = await tx.query<{ reservation: string }>(`SELECT reservation FROM photo_processing_request
    WHERE owner=$1 AND asset=$2 AND state='reserved'`, [owner, asset.id]);
  if (requests.rowCount) {
    await lockBilling(tx, owner);
    for (const photo of requests.rows) await settleCredit(tx, owner, photo.reservation, false);
  }
  const { rows: derivatives } = await tx.query<{ storage_key: string }>(`SELECT DISTINCT d.storage_key FROM asset_derivative d WHERE d.asset=$1
    AND NOT EXISTS (SELECT 1 FROM asset_derivative other WHERE other.storage_key=d.storage_key AND other.asset<>d.asset)
    UNION SELECT storage_key FROM generated_print_photo WHERE asset=$1`, [asset.id]);
  for (const { storage_key } of derivatives) await purgePrivateObject(storage_key);
  const shared = await tx.query("SELECT 1 FROM asset WHERE original_key=$1 AND id<>$2 LIMIT 1", [asset.original_key, asset.id]);
  if (!shared.rowCount) await purgePrivateObject(asset.original_key);
  await tx.query("DELETE FROM photo_comparison WHERE left_asset=$1 OR right_asset=$1", [asset.id]);
  await tx.query("UPDATE imported_sidecar SET asset=NULL WHERE asset=$1", [asset.id]);
  await tx.query("UPDATE imported_sidecar SET related_assets=array_remove(related_assets,$1) WHERE $1=ANY(related_assets)", [asset.id]);
  await tx.query("DELETE FROM imported_photo_name WHERE asset=$1", [asset.id]);
  // Historical copies do not extend photo retention. Clear their dependent cover
  // and hero references only when this photo's explicit removal is permanently purged.
  await tx.query(`UPDATE project SET cover_asset=NULL WHERE cover_asset=$1 AND (historical_archive OR conversion_draft)`, [asset.id]);
  await tx.query(`UPDATE memory m SET hero=NULL FROM project p WHERE m.project=p.id AND m.hero=$1
    AND (p.historical_archive OR p.conversion_draft)`, [asset.id]);
  await tx.query("DELETE FROM project_asset WHERE asset=$1", [asset.id]);
  await tx.query("DELETE FROM asset WHERE id=$1", [asset.id]);
  return true;
}

export async function collectTrash(limit: number, apply: boolean, assetId: string | null = null) {
  const { rows } = await pool.query<Original>(`SELECT a.id,a.owner,a.sha256,a.original_key FROM asset a
    WHERE a.deleted_at<now()-interval '30 days' AND NOT (${retained}) AND ($2::uuid IS NULL OR a.id=$2)
    ORDER BY a.deleted_at,a.id LIMIT $1`, [limit, assetId]);
  const report = { eligible: rows.length, purged: 0, deferred: 0, failed: 0, applied: apply };
  if (!apply) return report;
  for (const asset of rows) {
    try {
      const marked = await transaction(async (tx) => {
        await lockOriginal(tx, asset.owner, asset.sha256);
        await tx.query("SELECT id FROM asset WHERE id=$1 FOR UPDATE", [asset.id]);
        const eligible = await tx.query(`UPDATE asset a SET purge_pending=true WHERE a.id=$1 AND a.deleted_at<now()-interval '30 days'
          AND NOT (${retained})`, [asset.id]);
        if (!eligible.rowCount) return false;
        await tx.query("DELETE FROM processing_task WHERE payload->>'asset'=$1 AND state<>'running'", [asset.id]);
        if ((await tx.query("SELECT 1 FROM processing_task WHERE payload->>'asset'=$1 AND state='running' LIMIT 1", [asset.id])).rowCount) {
          await tx.query("UPDATE asset SET purge_pending=false WHERE id=$1", [asset.id]);
          return false;
        }
        return true;
      });
      if (!marked) { report.deferred++; continue; }
      const purged = await transaction(async (tx) => {
        await lockOriginal(tx, asset.owner, asset.sha256);
        return clearPendingPurge(tx, asset.owner, asset.sha256);
      });
      if (purged) report.purged++; else report.deferred++;
    } catch { report.failed++; }
  }
  return report;
}
