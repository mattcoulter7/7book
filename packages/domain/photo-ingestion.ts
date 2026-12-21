import { readFile, rename, stat, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import versions from "../../models.lock.json";
import { BookError } from "@7book/contracts";
import { isPhotoArchive, takeoutMetadataGroup, uploadLifetimeMs } from "@7book/contracts/photos";
import { standaloneContextProduct, type ContextProduct, type ContextScope } from "@7book/contracts/takeout";
import { pool, transaction } from "@7book/db";
import { checksum, immutableOriginal, storagePath } from "@7book/storage";
import { updatePhotoExceptions } from "./photos";
import { queueAnalysis } from "./photo-analysis";
import { queueGrouping } from "./memory-grouping";
import { schedulePlaceEvidence } from "./place-work";
import { attachSourceBatch, registerBookIntent } from "./projects";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { aliasesForImport, directoryName, extractorVersion, receiveSidecar, reconcileSidecars } from "./metadata";
import { clearPendingPurge, lockOriginal } from "./asset-lifecycle";
import { finishIngestionTask, lockIngestionTask, recoveryDelay, releaseIngestionTask, type IngestionTask } from "./task-state";
import { hosted, originalPhotoLimit, takeHostedUsage } from "./credits";
import { admitPhotoAnalysis } from "./hosted-processing";
import { InvalidPhotoArchive, scanPhotoArchive } from "./photo-archive";
import { notify } from "./notifications";
import { assessmentModel } from "./assessment-cost";
import type { ApprovedUpload } from "./upload-review";
import { activateContextFiles, validateContextConsent, type ContextConsent, type ContextFile } from "./context-source";
import { parseContextFile } from "./context-parsers";
import { contextEnabled, contextHash } from "./context-types";

export const photoStaging = "uploads";

export async function registerPhotoUpload(input: {
  upload: string; project: string; owner: string; batch: string; name: string; bytes: number; relative?: string; archive?: string;
  device?: boolean; review?: boolean; context?: ContextConsent; bookIntent?: string; expectedFiles?: number;
}) {
  await transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["uploads:" + input.owner]);
    const parent = input.archive ? (await tx.query<{ review_required: boolean; approval: string | null }>(
      "SELECT review_required,approval FROM upload_session WHERE id=$1 AND owner=$2 AND state='transferring'",
      [input.archive, input.owner])).rows[0] : null;
    if ((await tx.query("SELECT 1 FROM canceled_transfer WHERE id=$1 AND owner=$2", [input.upload, input.owner])).rowCount ||
      input.archive && (!parent || parent.review_required && !parent.approval)) {
      throw new BookError("TRANSFER_CANCELED", "This transfer was canceled.", 409);
    }
    if ((await tx.query("SELECT 1 FROM upload_session WHERE id=$1 AND owner=$2", [input.upload, input.owner])).rowCount) {
      if (input.device) throw new BookError("TRANSFER_EXISTS", "This transfer already exists.", 409);
      return;
    }
    if (hosted) {
      await takeHostedUsage(tx, input.owner, "upload", 2000);
      await tx.query("UPDATE billing_account SET last_active_at=now() WHERE owner=$1 AND last_active_at<now()-interval '1 hour'", [input.owner]);
    }
    const { rows: [quota] } = await tx.query<{ bytes: string }>(`SELECT
      coalesce((SELECT sum(bytes) FROM asset WHERE owner=$1 AND ($2::boolean OR deleted_at IS NULL)),0)
      + coalesce((SELECT sum(bytes) FROM upload_session WHERE owner=$1
        AND (state='staged' OR state='transferring' AND (approval IS NOT NULL OR created_at>now()-interval '7 days'))
        AND id IS DISTINCT FROM $3),0) AS bytes`,
    [input.owner, hosted, input.archive ?? null]);
    const limit = originalPhotoLimit();
    if (Number(quota.bytes) + input.bytes > limit) throw new BookError("PHOTO_QUOTA", "Your photo library is full.", 413);
    const archiveNames = isPhotoArchive(input.name) ? [input.name] : [];
    if (input.bookIntent) await registerBookIntent(tx, input.owner, input.project, input.bookIntent);
    const { rows: [batch] } = await tx.query<{ id: string }>(`INSERT INTO import_batch(project,owner,client_key,archive_names,metadata_group,book_intent,expected_files)
      SELECT id,owner,$3,$4,$5,$6,$7 FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT conversion_draft
      ON CONFLICT (project,client_key) DO UPDATE SET closed_at=NULL,archive_names=ARRAY(
        SELECT DISTINCT name FROM unnest(import_batch.archive_names || excluded.archive_names) AS name ORDER BY name),
        metadata_group=coalesce(excluded.metadata_group,import_batch.metadata_group),book_intent=coalesce(import_batch.book_intent,excluded.book_intent),
        expected_files=greatest(import_batch.expected_files,excluded.expected_files)
      WHERE import_batch.canceled_at IS NULL AND (excluded.book_intent IS NULL OR import_batch.book_intent IS NULL OR import_batch.book_intent=excluded.book_intent)
      RETURNING id`, [input.project, input.owner, input.batch, archiveNames, takeoutMetadataGroup(input.name), input.bookIntent ?? null, input.expectedFiles ?? null]);
    if (!batch) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    const scope = input.context ? await validateContextConsent(tx, input.owner, input.project, batch.id, input.context) : null;
    await tx.query(`INSERT INTO upload_session(id,owner,project,batch,name,bytes,relative_dir,review_required,approval,context_scope,context_target,context_activity,counted_device_file)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [input.upload, input.owner, input.project, batch.id, input.name, input.bytes,
      input.relative ? directoryName(input.relative, input.name) : "", Boolean(parent?.review_required || input.device || input.review), parent?.approval ?? null,
      scope?.scope ?? null, scope?.batch ?? scope?.project ?? null, input.context?.activity ?? false, Boolean(input.device && input.expectedFiles !== undefined && !input.archive)]);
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

type ContextSession = { owner: string; project: string; batch: string; name: string; created_at: Date; context_scope: ContextScope | null; context_target: string | null; context_activity: boolean };
function contextConsent(session: ContextSession): ContextConsent | null {
  return contextEnabled() && session.context_scope ? { scope: session.context_scope, target: session.context_target, activity: session.context_activity, confirmedAt:session.created_at } : null;
}

async function completeContextFile(task: IngestionTask, upload: string, path: string, session: ContextSession & { name: string }, product: ContextProduct, consent: ContextConsent, signal?: AbortSignal) {
  let files: ContextFile[] = [];
  try {
    const parsed = await parseContextFile(product, path, session.name, contextHash([session.owner, product, session.name]), signal);
    files = [{ ...parsed, path: session.name, fingerprint: await checksum(path) }];
  } catch (error) { if (signal?.aborted) throw error; }
  const committed = await transaction(async (tx) => {
    await tx.query("SELECT id FROM import_batch WHERE id=$1 FOR NO KEY UPDATE", [session.batch]);
    if (!await lockIngestionTask(tx, task) || !(await tx.query("SELECT 1 FROM upload_session WHERE id=$1 AND state='transferring'", [upload])).rowCount) return false;
    let discarded=false;
    const sources = await activateContextFiles(tx, session.owner, session.project, session.batch, consent, files).catch((error) => {
      if (error instanceof BookError && error.status === 409) {discarded=true;return [];}
      throw error;
    });
    const result = { products: [product], sources, status: discarded?"discarded":sources.some((source) => source.records) ? "ready" : "unsupported" };
    await tx.query("UPDATE upload_session SET state='uploaded',updated_at=now(),context_result=$2 WHERE id=$1", [upload, result]);
    await tx.query(`UPDATE import_batch SET closed_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM upload_session WHERE batch=$1 AND state IN ('transferring','staged'))`, [session.batch]);
    await finishIngestionTask(tx, task);
    return true;
  });
  if (committed) await clearStaging(upload);
}

async function completeArchive(task: IngestionTask, upload: string, staged: string,
  session: ContextSession, signal?: AbortSignal) {
  const { rows: [batch] } = await pool.query<{ client_key: string }>("SELECT client_key FROM import_batch WHERE id=$1 AND owner=$2",
    [session.batch, session.owner]);
  if (!batch) return transaction((tx) => finishIngestionTask(tx, task));
  let invalid = false;
  let skipped = 0;
  let products: ContextProduct[] = [];
  let photoCount = 0;
  const consent = contextConsent(session);
  const contextFiles: ContextFile[] = [];
  try {
    ({ skipped, products, photos: photoCount } = await scanPhotoArchive(staged, async (file) => {
      signal?.throwIfAborted();
      if (file.context) {
        if (!consent || file.context === "maps-activity" && !consent.activity) return;
        const temporary = storagePath(`${photoStaging}/${randomUUID()}.context.part`);
        try {
          await file.extract(temporary);
          const parsed = await parseContextFile(file.context, temporary, file.name, contextHash([session.owner, file.context, file.relative]), signal);
          contextFiles.push({ ...parsed, path: file.relative, fingerprint: await checksum(temporary) });
          if (contextFiles.length > 256 || contextFiles.reduce((sum, part) => sum + part.observations.length, 0) > 200_000) throw new InvalidPhotoArchive();
        } catch (error) {
          if (signal?.aborted || error instanceof InvalidPhotoArchive) throw error;
          contextFiles.push({ product: file.context, format: "unsupported", observations: [], skipped: 1, path: file.relative, fingerprint: "unsupported" });
        } finally { await rm(temporary, { force: true }); }
        return;
      }
      const { rows: [entry] } = await pool.query<{ upload: string; state: string }>(`INSERT INTO archive_import_entry(archive,path,owner)
        VALUES ($1,$2,$3) ON CONFLICT(archive,path) DO UPDATE SET path=excluded.path RETURNING upload,state`,
      [upload, file.relative, session.owner]);
      if (entry.state !== "pending") return;
      if ((await pool.query("SELECT 1 FROM upload_session WHERE id=$1 AND owner=$2 AND state='uploaded'", [entry.upload, session.owner])).rowCount) {
        await pool.query("UPDATE archive_import_entry SET state='queued' WHERE archive=$1 AND path=$2", [upload, file.relative]);
        return;
      }
      const target = storagePath(`${photoStaging}/${entry.upload}`);
      const temporary = target + "." + randomUUID() + ".part";
      let state = "queued";
      try {
        await file.extract(temporary);
        if (file.sidecar) {
          await receiveSidecar(session.owner, session.project, { batch: batch.client_key, filename: file.name,
            relative: file.relative, text: await readFile(temporary, "utf8") });
        } else {
          await rename(temporary, target);
          await registerPhotoUpload({ ...session, batch: batch.client_key, upload: entry.upload, name: file.name,
            bytes: file.bytes, relative: file.relative, archive: upload });
          await expeditePhotoUpload(entry.upload);
        }
      } catch (error) {
        if (!(error instanceof InvalidPhotoArchive) && !(error instanceof z.ZodError) &&
          !(error instanceof BookError && error.status >= 400 && error.status < 500)) throw error;
        state = "skipped";
        if (!file.sidecar) await clearStaging(entry.upload);
      } finally { await rm(temporary, { force: true }); }
      await pool.query("UPDATE archive_import_entry SET state=$3 WHERE archive=$1 AND path=$2", [upload, file.relative, state]);
    }, signal ? AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) : AbortSignal.timeout(10 * 60_000), undefined, Boolean(consent), session.name));
  } catch (error) {
    if (!(error instanceof InvalidPhotoArchive)) throw error;
    invalid = true;
  }
  const committed = await transaction(async (tx) => {
    await tx.query("SELECT id FROM import_batch WHERE id=$1 FOR NO KEY UPDATE", [session.batch]);
    if (!await lockIngestionTask(tx, task)) return false;
    let discarded=false;
    const sources = !invalid && consent ? await activateContextFiles(tx, session.owner, session.project, session.batch, consent, contextFiles).catch((error) => {
      if (error instanceof BookError && error.status === 409) {discarded=true;return [];}
      throw error;
    }) : [];
    const excludedProducts=products.filter((product)=>!consent||product==="maps-activity"&&!consent.activity);
    const result = products.length || consent ? { products, sources,excludedProducts, status: invalid ? "invalid" : discarded?"discarded":sources.some((source) => source.records) ? "ready" : consent ? "unsupported" : "not-included" } : null;
    await tx.query("UPDATE upload_session SET state=$2,updated_at=now(),context_result=$3 WHERE id=$1", [upload, invalid ? "excluded" : "uploaded", result]);
    const { rows: [counts] } = await tx.query<{ ready: number; rejected: number }>(`SELECT
      count(*) FILTER(WHERE state='queued')::int AS ready,count(*) FILTER(WHERE state='skipped')::int AS rejected
      FROM archive_import_entry WHERE archive=$1`, [upload]);
    if (invalid || photoCount > 0 || !result) await notify(tx, session.owner, invalid ? "archive_import_failed" : "archive_import_scanned", "archive-import:" + upload,
      { imported: counts.ready, skipped: counts.rejected + skipped });
    await tx.query(`UPDATE import_batch SET closed_at=now() WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM upload_session WHERE batch=$1 AND state IN ('transferring','staged'))`, [session.batch]);
    await finishIngestionTask(tx, task);
    return true;
  });
  if (committed) await clearStaging(upload);
}

async function completeUpload(task: IngestionTask, upload: string, signal?: AbortSignal) {
  const { rows: [session] } = await pool.query<{
    owner: string; project: string; batch: string; name: string; bytes: string; created_at: Date; state: string; relative_dir: string;
    review_required: boolean; approval: string | null; quote: ApprovedUpload | null; context_scope: ContextScope | null; context_target: string | null; context_activity: boolean;
  }>(`SELECT u.owner,u.project,u.batch,u.name,u.bytes,u.created_at,u.state,u.relative_dir,u.review_required,u.approval,i.quote,u.context_scope,u.context_target,u.context_activity
    FROM upload_session u LEFT JOIN import_approval i ON i.id=u.approval WHERE u.id=$1`, [upload]);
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

  const archive = isPhotoArchive(session.name);
  const consent = contextConsent(session);
  const contextProduct = standaloneContextProduct(session.name);
  if (contextProduct && !archive) {
    if (consent && (contextProduct !== "maps-activity" || consent.activity)) return completeContextFile(task, upload, staged, session, contextProduct, consent, signal);
    await transaction(async (tx) => {
      if (!await lockIngestionTask(tx, task)) return;
      await tx.query("UPDATE upload_session SET state='uploaded',context_result=$2,updated_at=now() WHERE id=$1", [upload, { products: [contextProduct], sources: [], status: "not-included" }]);
      await finishIngestionTask(tx, task);
    });
    await clearStaging(upload);
    return;
  }
  if (session.review_required && (!session.quote || session.quote.model !== (hosted ? null : assessmentModel))) {
    const hashes: string[] = [];
    let checked = 0;
    let total = 0;
    let detected: ContextProduct[] = [];
    let validArchive = true;
    let lastProgress = 0;
    const publishProgress = async (start = false) => {
      const { rows: [count] } = await pool.query<{ total: number }>(`SELECT count(DISTINCT hash)::int AS total FROM unnest($2::text[]) hash
        WHERE NOT EXISTS (SELECT 1 FROM asset a WHERE a.owner=$1 AND a.sha256=hash AND a.processing_canceled_at IS NULL)`, [session.owner, hashes]);
      await pool.query(`UPDATE upload_session SET scan_total=$2,scan_checked=$3,scan_new=$4,
        scan_started_at=CASE WHEN $5 THEN now() ELSE scan_started_at END WHERE id=$1 AND state='transferring'
        AND EXISTS(SELECT 1 FROM processing_task WHERE id=$6 AND lease_token=$7 AND state='running')`,
      [upload, total, checked, count.total, start, task.id, task.lease_token]);
    };
    try {
      if (archive) {
        await scanPhotoArchive(staged, async (file) => {
          if (file.sidecar || file.context) return;
          try { hashes.push(await file.digest()); }
          catch (error) { if (!(error instanceof InvalidPhotoArchive)) throw error; }
          checked++;
          if (Date.now() - lastProgress >= 2000) { lastProgress = Date.now(); await publishProgress(); }
        }, signal ? AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) : AbortSignal.timeout(10 * 60_000), async (count, products) => {
          total = count; detected = products; await publishProgress(true);
        }, Boolean(consent), session.name);
      } else { total = 1; await publishProgress(true); hashes.push(await checksum(staged)); checked = 1; }
      await publishProgress();
    } catch (error) {
      if (!(error instanceof InvalidPhotoArchive)) throw error;
      hashes.length = 0;
      validArchive = false;
    }
    if (archive && validArchive && total === 0 && (consent || detected.length)) return completeArchive(task, upload, staged, session, signal);
    const inspected = await transaction(async (tx) => {
      await tx.query("SELECT id FROM import_batch WHERE id=$1 FOR NO KEY UPDATE", [session.batch]);
      if (!await lockIngestionTask(tx, task)) return false;
      await tx.query(`UPDATE upload_session SET state=$2,approval=NULL,photo_hashes=$3,updated_at=now(),context_result=$4 WHERE id=$1`,
        [upload, hashes.length ? "staged" : "excluded", hashes, detected.length ? { products: detected, sources: [], status: "waiting" } : null]);
      if (!hashes.length) await notify(tx, session.owner, "archive_import_failed", "archive-import:" + upload, {});
      await finishIngestionTask(tx, task);
      return true;
    });
    if (inspected && !hashes.length) await clearStaging(upload);
    return;
  }
  if (archive) return completeArchive(task, upload, staged, session, signal);
  const sha = await checksum(staged);
  await transaction(async (tx) => {
    // Match the batch lock order used by cancellation and sidecar uploads.
    await tx.query("SELECT id FROM import_batch WHERE id=$1 FOR NO KEY UPDATE", [session.batch]);
    if (!await lockIngestionTask(tx, task)) return;
    await lockOriginal(tx, session.owner, sha);
    const { rows: [previous] } = await tx.query<{ canceled: boolean }>(`SELECT processing_canceled_at IS NOT NULL AS canceled
      FROM asset WHERE owner=$1 AND sha256=$2 FOR UPDATE`, [session.owner, sha]);
    if (session.quote && (!previous || previous.canceled) && !session.quote.newHashes.includes(sha)) {
      await tx.query(`UPDATE upload_session SET state='staged',approval=NULL,photo_hashes=ARRAY[$2::text],updated_at=now() WHERE id=$1`,
        [upload, sha]);
      await finishIngestionTask(tx, task);
      return;
    }
    await clearPendingPurge(tx, session.owner, sha);
    const original = await immutableOriginal(session.owner, staged, sha);
    const { rows: [asset] } = await tx.query<{ id: string; state: string; created: boolean }>(`INSERT INTO asset(owner,sha256,original_key,bytes,name,assessment_approval)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (owner,sha256) DO UPDATE SET deleted_at=NULL,
        assessment_approval=CASE WHEN asset.processing_canceled_at IS NOT NULL THEN excluded.assessment_approval ELSE asset.assessment_approval END,
        state=CASE WHEN asset.processing_canceled_at IS NOT NULL AND asset.state='failed' THEN 'queued' ELSE asset.state END,
        issue=CASE WHEN asset.processing_canceled_at IS NOT NULL THEN NULL ELSE asset.issue END,processing_canceled_at=NULL
      RETURNING id,state,(xmax=0) AS created`, [session.owner, original.sha, original.key, session.bytes, session.name, session.approval]);
    const { rows: [book] } = await tx.query<{ id: string; timezone: string; timezone_confirmed: boolean; library_import: boolean }>(
      `SELECT id,timezone,timezone_confirmed,library_import FROM project WHERE id=$1 AND owner=$2 FOR UPDATE`, [session.project, session.owner],
    );
    if (!book) {
      await finishIngestionTask(tx, task);
      return;
    }
    await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,$2,$3,$4)
      ON CONFLICT DO NOTHING`, [session.batch, session.relative_dir, session.name, asset.id]);
    // The owner-scoped hash identifies the asset. Every import can add metadata, including an existing asset.
    await reconcileSidecars(tx, session.batch, session.owner, session.relative_dir, aliasesForImport(session.name), undefined, session.name);
    const attached = await tx.query(`INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)
      ON CONFLICT (project,asset) DO UPDATE SET included=true WHERE NOT project_asset.included`, [book.id, session.owner, asset.id]);
    if (attached.rowCount) {
      await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [book.id]);
    }
    if (asset.state === "queued") {
      await tx.query(`INSERT INTO processing_task(kind,input_key,payload) VALUES ('prepare',$1,$2)
        ON CONFLICT (kind,input_key) DO UPDATE SET state='pending',attempt=0,available_at=now(),error=NULL,dispatched_at=NULL
        WHERE processing_task.state='canceled' AND $3`, [`${asset.id}:${versions.preprocessingVersion}`, { asset: asset.id }, !!previous?.canceled]);
    }
    if (asset.state === "ready" && (attached.rowCount || previous?.canceled) && !book.library_import) {
      const { rows } = await tx.query<{ asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown> }>(
        `SELECT pa.asset,m.raw,pa.overrides FROM project_asset pa JOIN asset_metadata m ON m.asset=pa.asset
         WHERE pa.project=$1 AND pa.asset=$2`, [book.id, asset.id],
      );
      await updatePhotoExceptions(tx, book, rows);
      await queueGrouping(tx, book.id, asset.id);
    }
    if (asset.state === "ready" && previous?.canceled) {
      const { rows: [analysis] } = await tx.query<{ checksum: string }>(`SELECT checksum FROM asset_derivative
        WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$2`, [asset.id, versions.preprocessingVersion]);
      if (analysis && hosted) await admitPhotoAnalysis(tx, session.owner, asset.id, analysis.checksum, true);
      if (analysis && !hosted) {
        await queueAnalysis(tx, asset.id, analysis.checksum, "vision", true);
        await queueAnalysis(tx, asset.id, analysis.checksum, "embedding", true);
      }
    }
    await tx.query("UPDATE upload_session SET state='uploaded',updated_at=now(),asset=$2,started_processing=$3 WHERE id=$1",
      [upload, asset.id, asset.created || Boolean(previous?.canceled)]);
    const { rows: linked } = await tx.query<{ project: string }>(`SELECT s.project FROM project_source_batch s JOIN project p ON p.id=s.project
      WHERE s.batch=$1 AND s.owner=$2 AND p.archived_at IS NULL ORDER BY s.project`, [session.batch, session.owner]);
    for (const { project } of linked) await attachSourceBatch(tx, session.owner, project, session.batch);
    if (asset.state === "ready") await schedulePlaceEvidence(tx, session.owner, [asset.id]);
    await tx.query(`UPDATE import_batch SET closed_at=now() WHERE id=$1 AND NOT EXISTS
      (SELECT 1 FROM upload_session WHERE batch=$1 AND state IN ('transferring','staged'))`, [session.batch]);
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

async function preparePhoto(task: IngestionTask, id: string, signal?: AbortSignal) {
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
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000),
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
      const { rows: [existing] } = await tx.query<{ raw: Record<string, unknown>; technical: Record<string, unknown> }>(
        "SELECT raw,technical FROM asset_metadata WHERE asset=$1 FOR UPDATE", [id]);
      const raw = { ...existing?.raw, ...photo.metadata };
      const technical = { ...existing?.technical, ...photo.technical };
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (asset) DO UPDATE SET extractor_version=excluded.extractor_version,raw=excluded.raw,technical=excluded.technical,normalized=excluded.normalized`,
      [id, extractorVersion, raw, technical, normalizeMetadata(raw)]);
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
      await schedulePlaceEvidence(tx, asset.owner, [id]);
      if (hosted) {
        await admitPhotoAnalysis(tx, asset.owner, id, photo.derivatives.analysis.checksum);
      } else {
        await queueAnalysis(tx, id, photo.derivatives.analysis.checksum, "embedding");
        if (!(await tx.query("SELECT 1 FROM asset_analysis WHERE asset=$1 LIMIT 1", [id])).rowCount) {
          await queueAnalysis(tx, id, photo.derivatives.analysis.checksum, "vision");
        }
      }
    }
    await finishIngestionTask(tx, task);
  });
}

const uploadPayload = z.object({ upload: z.uuid() });
const preparePayload = z.object({ asset: z.uuid() });

export async function runIngestionTask(task: IngestionTask, signal?: AbortSignal) {
  try {
    if (task.kind === "complete") return await completeUpload(task, uploadPayload.parse(task.payload).upload, signal);
    return await preparePhoto(task, preparePayload.parse(task.payload).asset, signal);
  } catch (error) {
    if (signal?.aborted) return;
    if (!(error instanceof UnreadablePhoto) && !(error instanceof z.ZodError)) {
      // A fully transferred file stays recoverable when the database or disk is briefly unavailable.
      console.warn("Photo ingestion will retry", task.kind, error instanceof Error ? error.name : "Error");
      const seconds = task.attempt < 4 ? 5 * Math.max(task.attempt, 1) : recoveryDelay(task.attempt, 4);
      await releaseIngestionTask(task, seconds, true);
      return;
    }
    const issue = error instanceof UnreadablePhoto ? error.message : "7book could not prepare this photo.";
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
  await pool.query("DELETE FROM canceled_transfer WHERE created_at<now()-interval '7 days'");
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM upload_session WHERE state IN ('uploaded','excluded')
    AND updated_at<now()-interval '1 day' ORDER BY updated_at LIMIT 100`);
  for (const { id } of rows) {
    await clearStaging(id);
    await pool.query("DELETE FROM upload_session WHERE id=$1 AND state IN ('uploaded','excluded')", [id]);
  }
}
