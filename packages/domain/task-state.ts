import { pool, type Tx } from "@7book/db";

export type IngestionTask = { id: string; kind: "complete" | "prepare" | "group" | "vision" | "embedding" | "story" | "suggest" | "export" | "orientation" | "resolve_places" | "context_import";
  attempt: number; max_attempts: number; input_key: string; lease_token: string; payload: unknown };

export function recoversAutomatically(kind: IngestionTask["kind"]) {
  return kind === "complete" || kind === "prepare" || kind === "group" || kind === "vision" || kind === "embedding" || kind === "resolve_places" || kind === "context_import";
}

export function recoveryDelay(attempt: number, limit: number) {
  return Math.min(21_600, 900 * 2 ** Math.min(5, Math.max(0, attempt - limit)));
}

export async function lockIngestionTask(tx: Tx, task: IngestionTask) {
  const result = await tx.query(`SELECT 1 FROM processing_task WHERE id=$1 AND state='running' AND lease_token=$2 FOR UPDATE`,
    [task.id, task.lease_token]);
  return Boolean(result.rowCount);
}

export async function finishIngestionTask(tx: Tx, task: IngestionTask) {
  await tx.query(`UPDATE processing_task SET state='done',lease_until=NULL,lease_token=NULL,error=NULL
    WHERE id=$1 AND lease_token=$2`, [task.id, task.lease_token]);
}

export async function releaseIngestionTask(task: IngestionTask, seconds: number, countAttempt: boolean) {
  await pool.query(`UPDATE processing_task SET state='pending',available_at=now()+($3::int * interval '1 second'),
    dispatched_at=NULL,lease_until=NULL,lease_token=NULL,attempt=attempt-$4
    WHERE id=$1 AND lease_token=$2`, [task.id, task.lease_token, seconds, countAttempt ? 0 : 1]);
}
