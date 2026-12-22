import { setTimeout as delay } from "node:timers/promises";
import { runTransport } from "./transport";
import { z } from "zod";
import { id } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { runPhotoAnalysis } from "@7book/domain/photo-analysis";
import { cleanFinishedUploads, runIngestionTask } from "@7book/domain/photo-ingestion";
import { cleanContextImports, runContextImportTask } from "@7book/domain/account-context-import";
import { finishIngestionTask, lockIngestionTask, recoversAutomatically, recoveryDelay, releaseIngestionTask, type IngestionTask } from "@7book/domain/task-state";
import { runStory } from "@7book/domain/stories";
import { runCuration } from "@7book/domain/curation";
import { processingUsage, type TaskUsage } from "@7book/ai/task-usage";
import { ProviderError } from "@7book/ai/gateway";
import { refreshAutomaticPicks } from "@7book/domain/memories";
import { failHostedAnalysis, resumeWaitingPhotoAnalysis } from "@7book/domain/hosted-processing";
import { recoverPhotoProcessing } from "@7book/domain/photo-recovery";
import { processStripeInbox, reconcileStripeBilling } from "@7book/domain/stripe-billing";
import { deliverNotificationEmail } from "@7book/domain/notification-email";
import { checkAccountInactivity } from "@7book/domain/account-lifecycle";
import { processGoogleDrive, pruneDriveAuthorizations } from "@7book/domain/google-drive";
import { processGooglePicker } from "@7book/domain/google-picker";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import { auditNextPlaceDayBook } from "@7book/domain/place-day";
import { queueInitialBookCompositions, runBookComposition } from "@7book/domain/books";
import { reconcileBookImportIntents } from "@7book/domain/projects";


import { pruneGeoapifyCache, usesGeoapify } from "@7book/domain/geoapify";

const shutdown = new AbortController();
const reportQueueError = (error: Error) => console.warn("Background work error", error.name);

async function runTask(task: IngestionTask) {
  const started = performance.now();
  let completed = false;
  const usage: TaskUsage = { input: 0, output: 0, actualCostUsd: null };
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, shutdown.signal]);
  const lease = setInterval(() => {
    void pool.query(`UPDATE processing_task SET lease_until=now()+interval '90 seconds'
      WHERE id=$1 AND state='running' AND lease_token=$2`, [task.id, task.lease_token]).catch(reportQueueError);
  }, 20_000);
  const watch = task.kind === "complete" || task.kind === "prepare" || task.kind === "vision" || task.kind === "embedding" || task.kind === "suggest" || task.kind === "resolve_places" || task.kind === "context_import" || task.kind === "compose_book"
    ? setInterval(() => {
      void pool.query("SELECT 1 FROM processing_task WHERE id=$1 AND state='running' AND lease_token=$2", [task.id, task.lease_token])
        .then((result) => { if (!result.rowCount) controller.abort(); }).catch(reportQueueError);
    }, 2000) : undefined;
  try {
    await processingUsage.run(usage, async () => {
      if (task.kind === "prepare" || task.kind === "complete") await runIngestionTask(task, signal);
      if (task.kind === "embedding" || task.kind === "vision") await runPhotoAnalysis(task, task.kind, signal);
      if (task.kind === "story") await runStory(task);
      if (task.kind === "suggest") await runCuration(task, signal);
      if (task.kind === "resolve_places") await runPlaceResolution(task, signal);
      if (task.kind === "context_import") await runContextImportTask(task, signal);
      if (task.kind === "compose_book") await runBookComposition(task, signal);
    });
    completed = !signal.aborted;
  } catch (error) {
    if (signal.aborted) return;
    console.warn("Background task failed", task.kind, error instanceof Error ? error.name : "Error");
    if (error instanceof ProviderError && [401, 403, 404].includes(error.status)) {
      await pool.query(`UPDATE processing_task SET state='blocked',lease_token=NULL,lease_until=NULL,
        error='Processing is temporarily unavailable.',available_at=now()+interval '5 minutes',attempt=greatest(attempt-1,0)
        WHERE id=$1 AND lease_token=$2`, [task.id, task.lease_token]);
    } else if (!(error instanceof z.ZodError) && (recoversAutomatically(task.kind) || task.attempt < task.max_attempts)) {
      const seconds = task.attempt >= task.max_attempts ? recoveryDelay(task.attempt, task.max_attempts)
        : [15, 60, 300, 900, 3600][Math.min(4, task.attempt - 1)];
      const providerDelay = error instanceof ProviderError ? error.retryAfter ?? (error.status === 401 || error.status === 403 ? 900 : 0) : 0;
      await releaseIngestionTask(task, Math.max(seconds, providerDelay) + Math.floor(Math.random() * 10), true);
    } else {
      await transaction(async (tx) => {
        if (!await lockIngestionTask(tx, task)) return;
        if (task.kind === "compose_book") await tx.query("UPDATE project SET editorial_pending=false WHERE id=$1 AND editorial_pending AND revision=$2", [(task.payload as { project: string }).project,(task.payload as { revision: number }).revision]);
        if (task.kind === "story") await tx.query(`UPDATE memory_story_draft SET state='failed'
          WHERE id=$1 AND state='pending'`, [task.payload && (task.payload as { draft?: string }).draft]);
        if (task.kind === "vision" || task.kind === "embedding") {
          const photo = z.object({ asset: id, checksum: z.string(), reassess: z.boolean().optional() }).safeParse(task.payload);
          if (photo.success && !photo.data.reassess) await failHostedAnalysis(tx, photo.data.asset, photo.data.checksum);
        }
        await tx.query(`UPDATE processing_task SET state='failed',error='This work could not finish.',
          lease_token=NULL,lease_until=NULL WHERE id=$1`, [task.id]);
      });
    }
  } finally {
    clearInterval(lease);
    clearInterval(watch);
    await pool.query(`INSERT INTO processing_attempt(task,lease,owner,kind,asset,elapsed_ms,outcome,input_tokens,output_tokens,actual_cost_usd)
      SELECT id,$2,owner,kind,(payload->>'asset')::uuid,$3,
        CASE WHEN $4 THEN CASE WHEN state='done' THEN 'done' ELSE 'deferred' END
          WHEN $5 THEN 'interrupted' ELSE 'failed' END,$6,$7,$8
      FROM processing_task WHERE id=$1 AND owner IS NOT NULL ON CONFLICT DO NOTHING`,
    [task.id, task.lease_token, Math.round(performance.now() - started), completed, signal.aborted, usage.input, usage.output, usage.actualCostUsd]).catch(reportQueueError);
  }
}


async function execute(kinds: IngestionTask["kind"][]) {
  while (!shutdown.signal.aborted) {
    try {
      const { rows: [task] } = await pool.query<IngestionTask>(`WITH eligible_owners AS (
        SELECT DISTINCT owner FROM processing_task WHERE kind=ANY($1::text[]) AND state='pending' AND available_at<=now()
          AND generation=accepted_generation AND owner IS NOT NULL
      ), turns AS (
        SELECT t.owner,count(*) FILTER (WHERE state='running') AS running,max(started_at) AS last_started
        FROM processing_task t JOIN eligible_owners e ON e.owner=t.owner WHERE kind=ANY($1::text[]) GROUP BY t.owner
      ), next AS (
        SELECT candidate.id FROM processing_task candidate LEFT JOIN turns ON turns.owner=candidate.owner
        WHERE candidate.kind=ANY($1::text[]) AND candidate.state='pending' AND candidate.available_at<=now()
          AND candidate.generation=candidate.accepted_generation
        ORDER BY CASE candidate.kind WHEN 'story' THEN 0 ELSE 1 END,coalesce(turns.running,0),turns.last_started NULLS FIRST,
          candidate.available_at,candidate.id LIMIT 1 FOR UPDATE OF candidate SKIP LOCKED)
        UPDATE processing_task t SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),
          lease_until=now()+interval '90 seconds' FROM next WHERE t.id=next.id
        RETURNING t.id,t.kind,t.attempt,t.max_attempts,t.input_key,t.lease_token,t.payload`, [kinds]);
      if (task) { await runTask(task); continue; }
    } catch (error) { reportQueueError(error instanceof Error ? error : new Error("Execution failed")); }
    await delay(750, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

async function cleanup() {
  while (!shutdown.signal.aborted) {
    try { if (usesGeoapify()) await pruneGeoapifyCache(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await pruneDriveAuthorizations(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await cleanFinishedUploads(); await cleanContextImports(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await pool.query("DELETE FROM gallery_selection_snapshot WHERE expires_at<now()"); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await recoverPhotoProcessing(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await auditNextPlaceDayBook(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await resumeWaitingPhotoAnalysis(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    try { await checkAccountInactivity(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    await delay(60_000, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

async function driveImports() {
  while (!shutdown.signal.aborted) {
    try { await processGoogleDrive(shutdown.signal); }
    catch (error) { if (error instanceof Error) reportQueueError(error); }
    await delay(2500, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

async function processServiceEvents() {
  while (!shutdown.signal.aborted) {
    const outcomes = await Promise.allSettled([processStripeInbox(), reconcileStripeBilling(), deliverNotificationEmail(), processGooglePicker(),
      reconcileBookImportIntents(), refreshAutomaticPicks()]);
    for (const outcome of outcomes) if (outcome.status === "rejected" && outcome.reason instanceof Error) reportQueueError(outcome.reason);
    try { await queueInitialBookCompositions(); } catch (error) { if (error instanceof Error) reportQueueError(error); }
    await delay(1500, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

process.once("SIGTERM", () => shutdown.abort());
process.once("SIGINT", () => shutdown.abort());
const visionSlots = Math.min(4, Math.max(1, Math.trunc(Number(process.env.VISION_CONCURRENCY)) || 1));
Promise.all([runTransport(shutdown.signal), cleanup(), processServiceEvents(), driveImports(),
  execute(["complete", "prepare", "context_import"]), execute(["complete", "prepare", "context_import"]), execute(["embedding"]), execute(["resolve_places"]), execute(["compose_book"]),
  ...Array.from({ length: visionSlots }, () => execute(["vision", "story", "suggest"])),
]).finally(() => pool.end()).catch((error) => { console.error("Worker stopped", error instanceof Error ? error.name : "Error"); process.exitCode = 1; });
