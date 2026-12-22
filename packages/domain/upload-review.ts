import { createHash } from "node:crypto";
import { BookError } from "@7book/contracts";
import { hasPhotoExtension, maxPhotoBytes } from "@7book/contracts/photos";
import { pool, transaction, type Tx } from "@7book/db";
import { hosted } from "./credits";
import { assessmentModel, estimateAssessmentCost, estimateAssessmentTokens, loadAssessmentPrice, type AssessmentPrice } from "./assessment-cost";
import { lock } from "@7book/ai";
import { queueAnalysis } from "./analysis-queue";
import { admitPhotoAnalysis } from "./hosted-processing";
import { schedulePlaceEvidence } from "./place-work";

export type BatchProgress = {
  files: { name: string; bytes: number | null; transferred: number; state: string; started: string | null }[];
  scan: { total: number; checked: number; fresh: number; eta: number | null; current: number | null; expected: number | null; currency: string | null; active: boolean } | null;
  processing: { total: number; done: number; failed: number; eta: number | null; costs: { currency: string; current: number; expected: number | null }[]; active: boolean } | null;
};

export async function readBatchProgress(owner: string, batches: string[]) {
  const result = new Map<string, BatchProgress>();
  if (!batches.length) return result;
  const { rows } = await pool.query<{ id: string; files: BatchProgress["files"]; scan_total: number; scan_checked: number; scan_new: number;
    scan_started: Date | null; scan_active: boolean; approved_total: number; approved_at: Date | null; done: number;
    active: boolean; failed: number; costs: { currency: string; current: number; priced: number }[]; approved_cost: number | null; approved_currency: string | null }>(`SELECT b.id,
    coalesce(drive.files,'[]') AS files,coalesce(scan.total,0)::int AS scan_total,coalesce(scan.checked,0)::int AS scan_checked,
    coalesce(scan.fresh,0)::int AS scan_new,scan.started AS scan_started,coalesce(scan.active,false) AS scan_active,
    coalesce(approval.total,0)::int AS approved_total,approval.started AS approved_at,approval.cost AS approved_cost,approval.currency AS approved_currency,
    coalesce(usage.done,0)::int AS done,coalesce(usage.costs,'[]') AS costs,
    (SELECT count(*)::int FROM asset a JOIN import_approval i ON i.id=a.assessment_approval WHERE i.batch=b.id AND a.deleted_at IS NULL
      AND a.processing_canceled_at IS NULL AND NOT EXISTS (SELECT 1 FROM photo_assessment_usage u WHERE u.asset=a.id AND u.approval=i.id)
      AND (a.state='failed' OR EXISTS (SELECT 1 FROM processing_task t WHERE t.kind='vision' AND t.payload->>'asset'=a.id::text AND t.state='failed'))) AS failed,
    (EXISTS(SELECT 1 FROM upload_session u WHERE u.batch=b.id AND u.state='transferring' AND u.approval IS NOT NULL)
      OR EXISTS(SELECT 1 FROM asset a JOIN import_approval i ON i.id=a.assessment_approval WHERE i.batch=b.id AND a.deleted_at IS NULL
        AND a.processing_canceled_at IS NULL AND NOT a.awaiting_assessment_approval AND NOT EXISTS(
          SELECT 1 FROM photo_assessment_usage u WHERE u.asset=a.id AND u.approval=i.id)
        AND (a.state='queued' OR EXISTS (SELECT 1 FROM processing_task t WHERE t.kind IN ('prepare','vision')
          AND t.payload->>'asset'=a.id::text AND t.state IN ('pending','running','blocked'))))) AS active
    FROM import_batch b
    LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('name',coalesce(i.name,u.name,'Selected Drive file'),
      'bytes',coalesce(i.bytes,u.bytes),'transferred',i.transferred_bytes,'state',CASE WHEN d.state='failed' AND i.state='pending' THEN 'failed' ELSE i.state END,
      'started',i.started_at) ORDER BY i.name,i.file) files FROM google_drive_import d JOIN google_drive_item i ON i.import=d.id
      LEFT JOIN upload_session u ON u.id=i.upload WHERE d.batch=b.id) drive ON true
    LEFT JOIN LATERAL (SELECT sum(u.scan_total) total,sum(u.scan_checked) checked,sum(u.scan_new) fresh,min(u.scan_started_at) started,
      bool_or(u.state='transferring') active FROM upload_session u WHERE u.batch=b.id AND u.approval IS NULL AND u.state IN ('transferring','staged')
      AND u.scan_total IS NOT NULL) scan ON true
    LEFT JOIN LATERAL (SELECT sum((quote->>'toProcess')::int) total,min(approved_at) started,sum((quote->>'cost')::float8) cost,
      CASE WHEN count(DISTINCT quote->'rate'->>'currency')=1 THEN min(quote->'rate'->>'currency') END currency
      FROM import_approval i WHERE i.batch=b.id) approval ON true
    LEFT JOIN LATERAL (SELECT (SELECT count(DISTINCT u.asset) FROM photo_assessment_usage u JOIN import_approval i ON i.id=u.approval
      WHERE i.batch=b.id AND u.owner=b.owner) done,
      (SELECT jsonb_agg(jsonb_build_object('currency',currency,'current',cost,'priced',priced)) FROM (
        SELECT CASE WHEN u.actual_cost_usd IS NOT NULL THEN 'USD' ELSE u.currency END AS currency,
          sum(coalesce(u.actual_cost_usd,u.estimated_cost))::float8 AS cost,count(DISTINCT u.asset)::int AS priced
        FROM photo_assessment_usage u JOIN import_approval i ON i.id=u.approval
        WHERE i.batch=b.id AND u.owner=b.owner AND coalesce(u.actual_cost_usd,u.estimated_cost) IS NOT NULL GROUP BY 1
      ) totals WHERE currency IS NOT NULL) costs) usage ON true
    WHERE b.owner=$1 AND b.id=ANY($2::uuid[])`, [owner,batches]);
  const needsEstimate = rows.some((row) => row.scan_total > 0);
  const rate = !hosted && needsEstimate ? await loadAssessmentPrice(owner) : null;
  const tokens = rate ? await estimateAssessmentTokens(owner) : null;
  const average = rate && tokens ? estimateAssessmentCost(tokens, rate) : hosted ? 1 : null;
  const eta = (total: number, done: number, started: Date | null) => started && done > 0 && done < total
    ? Math.ceil((Date.now() - started.getTime()) / 1000 / done * (total - done)) : null;
  for (const row of rows) {
    const fresh = row.scan_new;
    const scan = row.scan_total > 0 ? { total: row.scan_total, checked: row.scan_checked, fresh,
      eta: row.scan_active ? eta(row.scan_total,row.scan_checked,row.scan_started) : null,
      current: average !== null ? fresh * average : null,
      expected: average !== null && row.scan_checked > 0 ? fresh * average + fresh / row.scan_checked * Math.max(0,row.scan_total-row.scan_checked) * average : null,
      currency: hosted ? "credits" : rate?.currency ?? null, active: row.scan_active } : null;
    const done = row.done;
    const total = Math.max(row.approved_total,done+row.failed);
    const remaining = Math.max(0,total-done-row.failed);
    const costs = row.costs.map((cost) => ({ currency: cost.currency, current: cost.current,
      expected: row.costs.length === 1 && cost.priced === done && done ? cost.current + cost.current / done * remaining : null }));
    if (!costs.length && row.approved_currency && row.approved_cost !== null) costs.push({currency:row.approved_currency,current:0,expected:row.approved_cost});
    const processing = row.approved_at ? { total: row.active ? total : done+row.failed, done, failed: row.failed,
      eta: row.active ? eta(total-row.failed,done,row.approved_at) : null, costs, active: row.active } : null;
    result.set(row.id,{files:row.files,scan,processing});
  }
  return result;
}

export async function readUploadReviews(owner: string, offset = 0, limit = 100, project?: string, range?: { first: Date | null; last: Date | null }, activeOnly = false, intent?: string, history = false) {
  const { rows } = await pool.query<{ id: string; clientKey: string; name: string; created_at: Date; pending: number; preparing: number; approved: boolean; canceled:boolean; archived:boolean; failed: number; intent: string | null; draft: string | null; intentIssue: string | null; total: number; expectedFiles: number | null; registeredFiles: number; receivedFiles: number; missingFiles: number; activeFiles: number }>(`
    SELECT b.id,b.client_key AS "clientKey",b.book_intent AS intent,i.project AS draft,i.issue AS "intentIssue",count(*) OVER ()::int AS total,coalesce(nullif(array_to_string(b.archive_names,', '),''),min(u.name),
      (SELECT a.quote->'fileNames'->>0 FROM import_approval a WHERE a.batch=b.id ORDER BY a.approved_at LIMIT 1),'Photo upload') AS name,b.created_at,
      count(u.id) FILTER (WHERE u.state='staged')::int + (SELECT count(*)::int FROM asset a JOIN import_approval p ON p.id=a.assessment_approval
        WHERE p.batch=b.id AND a.awaiting_assessment_approval AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL) AS pending,
      b.expected_files AS "expectedFiles",b.registered_files AS "registeredFiles",b.received_files AS "receivedFiles",
      greatest(0,coalesce(b.expected_files,0)-b.received_files-count(u.id) FILTER (WHERE u.counted_device_file AND NOT u.received_device_file AND u.state='transferring' AND u.approval IS NULL)::int) AS "missingFiles",
      count(u.id) FILTER (WHERE u.state='transferring' AND u.approval IS NULL)::int AS "activeFiles",
      (greatest(0,coalesce(b.expected_files,0)-b.received_files-count(u.id) FILTER (WHERE u.counted_device_file AND NOT u.received_device_file AND u.state='transferring' AND u.approval IS NULL)::int) + count(u.id) FILTER (WHERE u.state='transferring' AND u.approval IS NULL)::int
        + (SELECT count(*)::int FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')) AS preparing,
      (count(u.id) FILTER (WHERE u.state='excluded' AND (u.photo_hashes=ARRAY[]::text[] OR u.counted_device_file AND NOT u.received_device_file))::int
        + (SELECT count(*)::int FROM google_drive_import d JOIN google_drive_item i ON i.import=d.id
          WHERE d.batch=b.id AND (i.state='failed' OR d.state='failed' AND i.state='pending')
          AND NOT EXISTS (SELECT 1 FROM upload_session s WHERE s.id=i.upload AND s.photo_hashes=ARRAY[]::text[]))) AS failed,
      EXISTS (SELECT 1 FROM import_approval WHERE batch=b.id) AS approved,b.canceled_at IS NOT NULL AS canceled,
      EXISTS (SELECT 1 FROM project p WHERE p.id=b.project AND p.owner=b.owner AND p.archived_at IS NOT NULL) AS archived
    FROM import_batch b LEFT JOIN upload_session u ON u.batch=b.id AND u.review_required
    LEFT JOIN book_import_intent i ON i.owner=b.owner AND i.request_key=b.book_intent
    WHERE b.owner=$1 AND ($9 OR b.canceled_at IS NULL) AND ($9 OR EXISTS (SELECT 1 FROM project p WHERE p.id=b.project AND p.archived_at IS NULL))
    AND ($4::uuid IS NULL OR b.project=$4 OR i.project=$4 OR EXISTS(SELECT 1 FROM project_source_batch s WHERE s.project=$4 AND s.owner=$1 AND s.batch=b.id))
    AND ($5::timestamptz IS NULL OR b.created_at>=$5) AND ($6::timestamptz IS NULL OR b.created_at<$6)
    AND ($8::uuid IS NULL OR b.book_intent=$8)
    AND (NOT $7 OR b.expected_files>b.received_files
      OR EXISTS(SELECT 1 FROM upload_session f WHERE f.batch=b.id AND f.state IN ('staged','transferring'))
      OR EXISTS(SELECT 1 FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')
      OR EXISTS(SELECT 1 FROM imported_photo_name n JOIN asset a ON a.id=n.asset AND a.owner=b.owner
        WHERE n.batch=b.id AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND
          (a.state='queued' OR a.awaiting_assessment_approval OR EXISTS(SELECT 1 FROM processing_task t
            WHERE t.kind IN ('vision','embedding','orientation') AND t.payload->>'asset'=a.id::text AND t.state IN ('pending','running','blocked','credit')))))
    GROUP BY b.id,i.project,i.issue
    HAVING b.book_intent IS NOT NULL OR b.expected_files>b.received_files OR count(u.id) FILTER (WHERE u.state IN ('staged','transferring') OR u.state='excluded' AND (u.photo_hashes=ARRAY[]::text[] OR u.counted_device_file AND NOT u.received_device_file))>0 OR EXISTS (SELECT 1 FROM import_approval WHERE batch=b.id) OR EXISTS (SELECT 1 FROM google_drive_import WHERE batch=b.id)
      OR $9 AND EXISTS (SELECT 1 FROM imported_photo_name n WHERE n.batch=b.id)
    ORDER BY pending DESC,preparing DESC,b.created_at DESC,b.id DESC OFFSET $2 LIMIT $3`, [owner, offset, limit, project ?? null, range?.first ?? null, range?.last ?? null, activeOnly, intent ?? null,history]);
  const progress = await readBatchProgress(owner, rows.map(({ id }) => id));
  return rows.map((row) => ({ ...row, progress: progress.get(row.id) }));
}

async function draftQuote(tx: Tx | typeof pool, owner: string, batch: string, history=false) {
  const { rows: [entry] } = await tx.query<{ name: string[]; created_at: Date; importing: boolean; preparing: boolean; canceled: boolean; archived:boolean; reviewPending:boolean; failed: number; awaitingFiles: boolean; expectedFiles: number | null; registeredFiles: number; receivedFiles: number; activeFiles: number }>(`
    SELECT b.archive_names AS name,b.created_at,b.canceled_at IS NOT NULL AS canceled,p.archived_at IS NOT NULL AS archived,
      (EXISTS (SELECT 1 FROM upload_session u WHERE u.batch=b.id AND u.owner=b.owner AND u.state='staged')
        OR EXISTS (SELECT 1 FROM asset a JOIN import_approval i ON i.id=a.assessment_approval WHERE i.batch=b.id AND a.owner=b.owner
          AND a.awaiting_assessment_approval AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL)) AS "reviewPending",
      (EXISTS (SELECT 1 FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')) AS importing,
      ((SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.state='excluded' AND (u.photo_hashes=ARRAY[]::text[] OR u.counted_device_file AND NOT u.received_device_file))
        + (SELECT count(*)::int FROM google_drive_import d JOIN google_drive_item i ON i.import=d.id
          WHERE d.batch=b.id AND (i.state='failed' OR d.state='failed' AND i.state='pending')
          AND NOT EXISTS (SELECT 1 FROM upload_session s WHERE s.id=i.upload AND s.photo_hashes=ARRAY[]::text[]))) AS failed,
      (EXISTS (SELECT 1 FROM upload_session u WHERE u.batch=b.id AND u.review_required
          AND u.approval IS NULL AND u.state='transferring')
        OR EXISTS (SELECT 1 FROM google_drive_import d WHERE d.batch=b.id AND d.state='importing')
        OR EXISTS (SELECT 1 FROM google_photo_import g WHERE g.id::text=b.client_key AND g.owner=b.owner AND g.state='importing')) AS preparing,
      b.expected_files AS "expectedFiles",
      b.registered_files AS "registeredFiles",b.received_files AS "receivedFiles",
      (SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.review_required AND u.approval IS NULL AND u.state='transferring') AS "activeFiles",
      (b.expected_files IS NOT NULL AND (b.expected_files>b.received_files
       OR EXISTS(SELECT 1 FROM upload_session u WHERE u.batch=b.id AND u.review_required AND u.approval IS NULL AND u.state='transferring'))) AS "awaitingFiles"
    FROM import_batch b JOIN project p ON p.id=b.project AND p.owner=b.owner
    WHERE b.id=$1 AND b.owner=$2 AND ($3 OR p.archived_at IS NULL)`, [batch, owner,history]);
  if (!entry) throw new BookError("UPLOAD_NOT_FOUND", "Upload not found.", 404);
  // Reports retain the owner's receipt after archiving its source. Archived uploads cannot generate a new approval.
  if(entry.archived)return { entry,quote:null,key:null,staged:[],paused:[] };
  const { rows: staged } = await tx.query<{ id: string; name: string; bytes: string; photo_hashes: string[]; updated_at: Date; selection_order: number | null }>(`
    SELECT id,name,bytes,photo_hashes,updated_at,selection_order FROM upload_session WHERE batch=$1 AND owner=$2 AND state='staged' ORDER BY id`, [batch, owner]);
  const { rows: paused } = await tx.query<{ id: string; sha256: string; name: string; checksum: string }>(`
    SELECT a.id,a.sha256,a.name,d.checksum FROM asset a
    JOIN import_approval b ON b.id=a.assessment_approval
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3
    WHERE b.batch=$1 AND a.owner=$2 AND a.awaiting_assessment_approval AND a.deleted_at IS NULL
      AND a.processing_canceled_at IS NULL ORDER BY a.id`, [batch, owner, lock.preprocessingVersion]);
  if (entry.canceled || entry.importing || entry.awaitingFiles || !staged.length && !paused.length) return { entry, quote: null, key: null, staged: [], paused: [] };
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

export async function readUploadReview(owner: string, batch: string,options?:{history?:boolean}) {
  const { entry, quote, key, staged } = await draftQuote(pool, owner, batch,options?.history);
  const { rows: history } = await pool.query<{ approved_at: Date; quote: UploadQuote }>(`
    SELECT a.approved_at,a.quote-'newHashes' AS quote FROM import_approval a JOIN import_batch b ON b.id=a.batch
    WHERE b.owner=$1 AND b.id=$2 ORDER BY a.approved_at DESC`, [owner, batch]);
  const progress = (await readBatchProgress(owner, [batch])).get(batch);
  const previewUploads = staged.filter(file => hasPhotoExtension(file.name) && file.photo_hashes.length === 1 && Number(file.bytes) <= maxPhotoBytes)
    .sort((a,b) => (a.selection_order ?? Infinity) - (b.selection_order ?? Infinity) || a.id.localeCompare(b.id))
    .slice(0, 6).map(({ id, name }) => ({ id, name }));
  return { entry, quote, key, history, progress, previewUploads };
}

export type IntakePreview = { id: string; name: string; order: number | null; state: "waiting" | "staged" | "ready"; asset: string | null };

// An intake keeps the same direct upload identities across approval. A staged
// photograph is only available through its private preview endpoint, and a
// published photograph through the ordinary owner-authorised thumbnail route.
async function readIntakePreviews(owner: string, batch: string) {
  const { rows } = await pool.query<IntakePreview>(`SELECT u.id,u.name,u.selection_order AS "order",
    CASE WHEN a.id IS NOT NULL AND d.asset IS NOT NULL THEN 'ready'
      WHEN u.state='staged' AND u.approval IS NULL AND cardinality(u.photo_hashes)=1 THEN 'staged' ELSE 'waiting' END AS state,
    CASE WHEN d.asset IS NOT NULL THEN a.id ELSE NULL END AS asset
    FROM upload_session u JOIN import_batch b ON b.id=u.batch AND b.owner=u.owner
    JOIN project p ON p.id=b.project AND p.owner=b.owner
    LEFT JOIN asset a ON a.id=u.asset AND a.owner=u.owner AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    LEFT JOIN asset_derivative d ON d.asset=a.id AND a.state='ready' AND d.purpose='thumb' AND d.preprocess_version=$3
    WHERE u.owner=$1 AND u.batch=$2 AND b.canceled_at IS NULL AND p.archived_at IS NULL AND u.review_required
      AND u.state IN ('transferring','staged','uploaded') AND (u.asset IS NULL OR a.id IS NOT NULL)
      AND u.bytes<=$4 AND lower(u.name) ~ '\\.(jpg|jpeg|png|webp|heic|heif)$'
    ORDER BY u.selection_order NULLS LAST,u.relative_dir COLLATE "C",u.name COLLATE "C",u.id LIMIT 6`, [owner,batch,lock.preprocessingVersion,maxPhotoBytes]);
  return rows;
}

export async function readProjectUploadReceipts(owner: string, project: string, intent?: string) {
  const rows = await readUploadReviews(owner, 0, intent ? 100 : 25, project, undefined, false, intent);
  return Promise.all(rows.map(async (row) => {
    const review = row.pending ? await readUploadReview(owner, row.id) : null;
    const intakePreviews = intent ? await readIntakePreviews(owner,row.id) : [];
    return { ...row, quote: review?.quote ?? null, key: review?.key ?? null, previewUploads: review?.previewUploads ?? [], intakePreviews };
  }));
}

export async function finishPartialUpload(owner: string, batch: string) {
  return transaction(async (tx) => {
    const locked = await tx.query<{ received_files: number }>(`SELECT b.received_files FROM import_batch b JOIN project p ON p.id=b.project AND p.owner=b.owner
      WHERE b.id=$1 AND b.owner=$2 AND b.canceled_at IS NULL AND b.expected_files IS NOT NULL AND p.archived_at IS NULL FOR NO KEY UPDATE OF b FOR SHARE OF p`, [batch, owner]);
    if (!locked.rowCount) throw new BookError("UPLOAD_NOT_FOUND", "Upload not found.", 404);
    const { rows: [count] } = await tx.query<{ active: number }>(`SELECT count(*) FILTER(WHERE state='transferring' AND approval IS NULL)::int AS active FROM upload_session WHERE batch=$1 AND owner=$2 AND review_required`, [batch, owner]);
    const files = locked.rows[0].received_files;
    if (count.active) throw new BookError("UPLOAD_CHANGED", "Wait for the current transfers to finish.", 409);
    if (!files) throw new BookError("UPLOAD_CHANGED", "No files were received. Choose files again.", 409);
    await tx.query("UPDATE import_batch SET expected_files=$2 WHERE id=$1", [batch, files]);
    return { ok: true };
  });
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
      await schedulePlaceEvidence(tx, owner, [photo.id]);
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
    await schedulePlaceEvidence(tx, owner, paused.map(({ id }) => id));
  });
}

export type ApprovedUpload = { model: string | null; rate: AssessmentPrice | null; newHashes: string[] };
