import { createHash } from "node:crypto";
import { BookError } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { hosted } from "./credits";
import { assessmentModel, estimateAssessmentCost, estimateAssessmentTokens, loadAssessmentPrice, type AssessmentPrice } from "./assessment-cost";
import { lock } from "@7book/ai";
import { queueAnalysis } from "./analysis-queue";
import { admitPhotoAnalysis } from "./hosted-processing";

export async function readUploadReviews(owner: string, offset = 0, limit = 100) {
  const { rows } = await pool.query<{ id: string; name: string; created_at: Date; pending: number; preparing: number; approved: boolean; failed: number }>(`
    SELECT b.id,coalesce(nullif(array_to_string(b.archive_names,', '),''),min(u.name),
      (SELECT a.quote->'fileNames'->>0 FROM import_approval a WHERE a.batch=b.id ORDER BY a.approved_at LIMIT 1),'Photo upload') AS name,b.created_at,
      count(u.id) FILTER (WHERE u.state='staged')::int + (SELECT count(*)::int FROM asset a JOIN import_approval p ON p.id=a.assessment_approval
        WHERE p.batch=b.id AND a.awaiting_assessment_approval AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL) AS pending,
      (count(u.id) FILTER (WHERE u.state='transferring' AND u.approval IS NULL)::int
        + (SELECT count(*)::int FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')) AS preparing,
      (count(u.id) FILTER (WHERE u.state='excluded' AND u.photo_hashes=ARRAY[]::text[])::int
        + (SELECT count(*)::int FROM google_drive_import d JOIN google_drive_item i ON i.import=d.id
          WHERE d.batch=b.id AND (i.state='failed' OR d.state='failed' AND i.state='pending')
          AND NOT EXISTS (SELECT 1 FROM upload_session s WHERE s.id=i.upload AND s.photo_hashes=ARRAY[]::text[]))) AS failed,
      EXISTS (SELECT 1 FROM import_approval WHERE batch=b.id) AS approved
    FROM import_batch b LEFT JOIN upload_session u ON u.batch=b.id AND u.review_required
    WHERE b.owner=$1 AND b.canceled_at IS NULL AND EXISTS (SELECT 1 FROM project p WHERE p.id=b.project AND p.archived_at IS NULL)
    GROUP BY b.id
    HAVING count(u.id) FILTER (WHERE u.state IN ('staged','transferring') OR u.state='excluded' AND u.photo_hashes=ARRAY[]::text[])>0 OR EXISTS (SELECT 1 FROM import_approval WHERE batch=b.id) OR EXISTS (SELECT 1 FROM google_drive_import WHERE batch=b.id)
    ORDER BY pending DESC,b.created_at DESC,b.id DESC OFFSET $2 LIMIT $3`, [owner, offset, limit]);
  return rows;
}

async function draftQuote(tx: Tx | typeof pool, owner: string, batch: string) {
  const { rows: [entry] } = await tx.query<{ name: string[]; created_at: Date; importing: boolean; preparing: boolean; canceled: boolean; failed: number }>(`
    SELECT b.archive_names AS name,b.created_at,b.canceled_at IS NOT NULL AS canceled,
      (EXISTS (SELECT 1 FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')) AS importing,
      ((SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.state='excluded' AND u.photo_hashes=ARRAY[]::text[])
        + (SELECT count(*)::int FROM google_drive_import d JOIN google_drive_item i ON i.import=d.id
          WHERE d.batch=b.id AND (i.state='failed' OR d.state='failed' AND i.state='pending')
          AND NOT EXISTS (SELECT 1 FROM upload_session s WHERE s.id=i.upload AND s.photo_hashes=ARRAY[]::text[]))) AS failed,
      (EXISTS (SELECT 1 FROM upload_session u WHERE u.batch=b.id AND u.review_required
          AND u.approval IS NULL AND u.state='transferring')
        OR EXISTS (SELECT 1 FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')
        OR EXISTS (SELECT 1 FROM google_photo_import g WHERE g.id::text=b.client_key AND g.owner=b.owner AND g.state='importing')) AS preparing
    FROM import_batch b JOIN project p ON p.id=b.project
    WHERE b.id=$1 AND b.owner=$2 AND p.archived_at IS NULL`, [batch, owner]);
  if (!entry) throw new BookError("UPLOAD_NOT_FOUND", "Upload not found.", 404);
  const { rows: staged } = await tx.query<{ id: string; name: string; photo_hashes: string[]; updated_at: Date }>(`
    SELECT id,name,photo_hashes,updated_at FROM upload_session WHERE batch=$1 AND owner=$2 AND state='staged' ORDER BY id`, [batch, owner]);
  const { rows: paused } = await tx.query<{ id: string; sha256: string; name: string; checksum: string }>(`
    SELECT a.id,a.sha256,a.name,d.checksum FROM asset a
    JOIN import_approval b ON b.id=a.assessment_approval
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3
    WHERE b.batch=$1 AND a.owner=$2 AND a.awaiting_assessment_approval AND a.deleted_at IS NULL
      AND a.processing_canceled_at IS NULL ORDER BY a.id`, [batch, owner, lock.preprocessingVersion]);
  if (entry.canceled || entry.importing || !staged.length && !paused.length) return { entry, quote: null, key: null, staged: [], paused: [] };
  const hashes = staged.flatMap((transfer) => transfer.photo_hashes);
  const distinct = [...new Set(hashes)].sort();
  // Losing an exact match to cancellation or permanent deletion can make processing necessary.
  const { rows: reusable } = await tx.query<{ sha256: string }>(`SELECT sha256 FROM asset
    WHERE owner=$1 AND sha256=ANY($2::text[]) AND processing_canceled_at IS NULL`, [owner, distinct]);
  const existing = new Set(reusable.map(({ sha256 }) => sha256));
  const newHashes = distinct.filter((hash) => !existing.has(hash));
  const assessmentCount = newHashes.length + paused.length;
  const rate = await loadAssessmentPrice(owner, tx);
  const tokens = hosted ? null : await estimateAssessmentTokens(owner, tx);
  const quote = { files: staged.length, fileNames: staged.map(({ name }) => name), photos: hashes.length,
    toProcess: assessmentCount, paused: paused.length, duplicates: hashes.length - newHashes.length, model: hosted ? null : assessmentModel,
    rate, tokens, credits: hosted ? assessmentCount : null,
    cost: rate && tokens ? assessmentCount * estimateAssessmentCost(tokens, rate) : null };
  const key = createHash("sha256").update(JSON.stringify([quote, staged.map(({ id, updated_at }) => [id, updated_at]),
    newHashes, paused])).digest("hex");
  return { entry, quote, key, staged, newHashes, paused };
}

export type UploadQuote = NonNullable<Awaited<ReturnType<typeof draftQuote>>["quote"]>;

export async function readUploadReview(owner: string, batch: string) {
  const { entry, quote, key } = await draftQuote(pool, owner, batch);
  const { rows: history } = await pool.query<{ approved_at: Date; quote: UploadQuote }>(`
    SELECT a.approved_at,a.quote-'newHashes' AS quote FROM import_approval a JOIN import_batch b ON b.id=a.batch
    WHERE b.owner=$1 AND b.id=$2 ORDER BY a.approved_at DESC`, [owner, batch]);
  return { entry, quote, key, history };
}

export async function approveUploadReview(owner: string, batch: string, expected: string) {
  return transaction(async (tx) => {
    const locked = await tx.query(`SELECT 1 FROM import_batch WHERE id=$1 AND owner=$2 AND canceled_at IS NULL FOR NO KEY UPDATE`,
      [batch, owner]);
    if (!locked.rowCount) throw new BookError("UPLOAD_NOT_FOUND", "Upload not found.", 404);
    const previous = await tx.query("SELECT 1 FROM import_approval WHERE batch=$1 AND review_key=$2", [batch, expected]);
    if (previous.rowCount) return;
    const { quote, key, staged, newHashes, paused } = await draftQuote(tx, owner, batch);
    if (!quote || key !== expected || !hosted && quote.toProcess > 0 && !quote.rate) {
      throw new BookError("UPLOAD_QUOTE_CHANGED", "The estimate has changed. Review it again before approving.", 409);
    }
    const { rows: [approval] } = await tx.query<{ id: string }>(`INSERT INTO import_approval(batch,quote,review_key)
      VALUES ($1,$2,$3) RETURNING id`, [batch, { ...quote, newHashes }, key]);
    const uploads = staged.map(({ id }) => id);
    await tx.query("UPDATE upload_session SET state='transferring',approval=$2,updated_at=now() WHERE id=ANY($1::uuid[])", [uploads, approval.id]);
    await tx.query(`UPDATE processing_task SET state='pending',available_at=now(),finished_at=NULL,dispatched_at=NULL,
      attempt=0,error=NULL WHERE kind='complete' AND input_key=ANY($1::text[])`, [uploads]);
    for (const photo of paused) {
      const changed = await tx.query(`UPDATE asset SET assessment_approval=$3,awaiting_assessment_approval=false
        WHERE id=$1 AND owner=$2 AND awaiting_assessment_approval AND deleted_at IS NULL AND processing_canceled_at IS NULL`,
      [photo.id, owner, approval.id]);
      if (!changed.rowCount) continue;
      if (hosted) await admitPhotoAnalysis(tx, owner, photo.id, photo.checksum, true);
      else await queueAnalysis(tx, photo.id, photo.checksum, "vision", true);
    }
  });
}

export async function discardAwaitingUpload(owner: string, batch: string, expected: string) {
  await transaction(async (tx) => {
    const locked = await tx.query("SELECT 1 FROM import_batch WHERE id=$1 AND owner=$2 FOR NO KEY UPDATE", [batch, owner]);
    if (!locked.rowCount) throw new BookError("UPLOAD_NOT_FOUND", "Upload not found.", 404);
    const { staged, paused, key } = await draftQuote(tx, owner, batch);
    if ((!staged.length && !paused.length) || key !== expected) throw new BookError("UPLOAD_QUOTE_CHANGED", "The upload changed. Review it again.", 409);
    await tx.query(`UPDATE upload_session SET state='excluded',photo_hashes=NULL,updated_at=now()
      WHERE batch=$1 AND owner=$2 AND id=ANY($3::uuid[]) AND state='staged'`, [batch, owner, staged.map(({ id }) => id)]);
    await tx.query(`UPDATE asset SET awaiting_assessment_approval=false,processing_canceled_at=now()
      WHERE owner=$1 AND id=ANY($2::uuid[]) AND awaiting_assessment_approval`, [owner, paused.map(({ id }) => id)]);
  });
}

export type ApprovedUpload = { model: string | null; rate: AssessmentPrice | null; newHashes: string[] };
