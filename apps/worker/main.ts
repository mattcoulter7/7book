import { setTimeout as delay } from "node:timers/promises";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { z } from "zod";
import { id } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { groupPhoto, type PhotoBook, type PhotoMetadata } from "@7book/domain/memory-grouping";
import { runPhotoAnalysis } from "@7book/domain/photo-analysis";
import { cleanFinishedUploads, runIngestionTask } from "@7book/domain/photo-ingestion";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "@7book/domain/task-state";
import { runStory } from "@7book/domain/stories";
import { touchBook } from "@7book/domain/memories";

const redis = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const dispatcher = new Redis(redis, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
const listener = new Redis(redis, { maxRetriesPerRequest: null });
const shutdown = new AbortController();
const reportQueueError = (error: Error) => console.warn("Work queue error", error.name);
dispatcher.on("error", reportQueueError);
listener.on("error", reportQueueError);

async function runGrouping(task: IngestionTask) {
  const { project, asset } = z.object({ project: id, asset: id }).parse(task.payload);
  await transaction(async (tx) => {
    const { rows: [book] } = await tx.query<PhotoBook>("SELECT id,timezone,timezone_confirmed FROM project WHERE id=$1 FOR UPDATE", [project]);
    if (!await lockIngestionTask(tx, task)) return;
    if (book) {
      const { rows: [photo] } = await tx.query<PhotoMetadata>(`SELECT pa.asset,am.raw,pa.overrides
        FROM project_asset pa JOIN asset_metadata am ON am.asset=pa.asset
        JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL AND a.state='ready'
        WHERE pa.project=$1 AND pa.asset=$2 AND pa.included
          AND NOT EXISTS (SELECT 1 FROM memory_asset WHERE project=$1 AND asset=$2)
          AND NOT EXISTS (SELECT 1 FROM clustering_exception WHERE project=$1 AND asset=$2 AND resolution IS NOT NULL)`, [project, asset]);
      if (photo) {
        await groupPhoto(tx, book, photo);
        await touchBook(tx, project);
      }
    }
    await finishIngestionTask(tx, task);
  });
}

async function runTask(task: IngestionTask) {
  const lease = setInterval(() => {
    void pool.query(`UPDATE processing_task SET lease_until=now()+interval '90 seconds'
      WHERE id=$1 AND state='running' AND lease_token=$2`, [task.id, task.lease_token]).catch(reportQueueError);
  }, 20_000);
  try {
    if (task.kind === "prepare" || task.kind === "complete") await runIngestionTask(task);
    if (task.kind === "embedding" || task.kind === "vision") await runPhotoAnalysis(task, task.kind);
    if (task.kind === "group") await runGrouping(task);
    if (task.kind === "story") await runStory(task);
  } catch (error) {
    console.warn("Background task failed", task.kind, error instanceof Error ? error.name : "Error");
    if (task.attempt < 4) {
      await releaseIngestionTask(task, 5 * 2 ** (task.attempt - 1), true);
    } else {
      await transaction(async (tx) => {
        if (!await lockIngestionTask(tx, task)) return;
        if (task.kind === "story") await tx.query(`UPDATE memory_story_draft SET state='failed'
          WHERE id=$1 AND state='pending'`, [task.payload && (task.payload as { draft?: string }).draft]);
        await tx.query(`UPDATE processing_task SET state='failed',error='The task could not finish. Try again.',
          lease_token=NULL,lease_until=NULL WHERE id=$1`, [task.id]);
      });
    }
  } finally {
    clearInterval(lease);
  }
}

function lane(name: string, kinds: IngestionTask["kind"][], concurrency: number) {
  const queue = new Queue<{ id: string }>(name, { connection: dispatcher });
  const worker = new Worker<{ id: string }>(name, async (job) => {
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task
      SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '90 seconds'
      WHERE id=$1 AND kind=ANY($2::text[]) AND
        ((state='pending' AND available_at<=now()) OR (state='running' AND lease_until<=now()))
      RETURNING id,kind,attempt,lease_token,payload`, [job.data.id, kinds]);
    if (task) await runTask(task);
  }, { connection: listener, concurrency });
  queue.on("error", reportQueueError);
  worker.on("error", reportQueueError);
  worker.on("failed", (_job, error) => console.warn("Job will be reconciled", error.name));
  return { queue, worker, kinds };
}

const lanes = [
  lane("7book-ingestion", ["complete", "prepare"], 2),
  lane("7book-grouping", ["group"], 1),
  lane("7book-embedding", ["embedding"], 1),
  lane("7book-editorial", ["vision", "story"], Math.min(4, Math.max(1, Math.trunc(Number(process.env.VISION_CONCURRENCY)) || 1))),
];

async function dispatchDueTasks({ kinds, queue }: ReturnType<typeof lane>) {
  const { rows } = await pool.query<{ id: string }>(`WITH due AS (
    SELECT id FROM processing_task WHERE kind=ANY($1::text[]) AND
      (dispatched_at IS NULL OR dispatched_at<now()-interval '15 seconds') AND
      ((state='pending' AND available_at<=now()) OR (state='running' AND lease_until<=now()))
    ORDER BY CASE WHEN kind='story' THEN 0 ELSE 1 END,available_at,id LIMIT $2 FOR UPDATE SKIP LOCKED)
    UPDATE processing_task t SET dispatched_at=now() FROM due WHERE t.id=due.id RETURNING t.id`, [kinds, kinds.includes("vision") ? 4 : 40]);
  if (rows.length) await queue.addBulk(rows.map(({ id }) => ({ name: "run", data: { id },
    opts: { jobId: id, removeOnComplete: true, removeOnFail: true },
  })));
}

async function run() {
  let nextCleanup = Date.now();
  while (!shutdown.signal.aborted) {
    try {
      await Promise.all(lanes.map(dispatchDueTasks));
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 60_000;
        await cleanFinishedUploads();
      }
    } catch (error) {
      console.warn("Work dispatcher will retry", error instanceof Error ? error.name : "Error");
    }
    await delay(1_000, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

process.once("SIGTERM", () => shutdown.abort());
process.once("SIGINT", () => shutdown.abort());
run().finally(async () => {
  await Promise.all(lanes.map(({ worker }) => worker.close()));
  await Promise.all(lanes.map(({ queue }) => queue.close()));
  dispatcher.disconnect();
  listener.disconnect();
  await pool.end();
}).catch((error) => { console.error("Worker stopped", error instanceof Error ? error.name : "Error"); process.exitCode = 1; });
