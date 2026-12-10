import { setTimeout as delay } from "node:timers/promises";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import { pool } from "@7book/db";
import { cleanFinishedUploads, runIngestionTask, type IngestionTask } from "@7book/domain/photo-ingestion";

const redis = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const dispatcher = new Redis(redis, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
const listener = new Redis(redis, { maxRetriesPerRequest: null });
const queue = new Queue<{ id: string }>("7book-ingestion", { connection: dispatcher });
const shutdown = new AbortController();
const worker = new Worker<{ id: string }>(queue.name, async (job) => {
  const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task
    SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes'
    WHERE id=$1 AND kind IN ('complete','prepare') AND
      ((state='pending' AND available_at<=now()) OR (state='running' AND lease_until<=now()))
    RETURNING id,kind,attempt,lease_token,payload`, [job.data.id]);
  if (task) await runIngestionTask(task);
}, { connection: listener, concurrency: 1 });

const reportQueueError = (error: Error) => console.warn("Photo queue error", error.name);
dispatcher.on("error", reportQueueError);
listener.on("error", reportQueueError);
queue.on("error", reportQueueError);
worker.on("error", reportQueueError);
worker.on("failed", (_job, error) => console.warn("Photo job will be reconciled", error.name));

async function dispatchDueTasks() {
  const { rows } = await pool.query<{ id: string }>(`WITH due AS (
    SELECT id FROM processing_task WHERE kind IN ('complete','prepare') AND
      (dispatched_at IS NULL OR dispatched_at<now()-interval '15 seconds') AND
      ((state='pending' AND available_at<=now()) OR (state='running' AND lease_until<=now()))
    ORDER BY available_at,id LIMIT 40 FOR UPDATE SKIP LOCKED)
    UPDATE processing_task t SET dispatched_at=now() FROM due WHERE t.id=due.id RETURNING t.id`);
  if (rows.length) {
    await queue.addBulk(rows.map(({ id }) => ({ name: "ingest", data: { id },
      opts: { jobId: id, removeOnComplete: true, removeOnFail: true },
    })));
  }
}

async function run() {
  let nextCleanup = Date.now();
  while (!shutdown.signal.aborted) {
    try {
      await dispatchDueTasks();
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 60_000;
        await cleanFinishedUploads();
      }
    } catch (error) {
      console.warn("Photo dispatcher will retry", error instanceof Error ? error.name : "Error");
    }
    await delay(1_000, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

process.once("SIGTERM", () => shutdown.abort());
process.once("SIGINT", () => shutdown.abort());
run().finally(async () => {
  await worker.close();
  await queue.close();
  dispatcher.disconnect();
  listener.disconnect();
  await pool.end();
}).catch((error) => { console.error("Photo worker stopped", error instanceof Error ? error.name : "Error"); process.exitCode = 1; });
