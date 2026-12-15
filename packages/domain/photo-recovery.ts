import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion } from "@7book/ai/editorial";
import { pool } from "@7book/db";
import { hosted } from "./credits";
import { resumeFailedPhotoAnalysis } from "./hosted-processing";

export async function recoverPhotoProcessing() {
  // Older workers inherited a terminal state after a temporary failure or expired lease.
  // Respect explicit cancellations and keep unsupported or corrupt originals out of recovery.
  await pool.query(`WITH eligible AS (
    SELECT t.id,t.kind,a.id AS asset FROM processing_task t
    LEFT JOIN asset a ON a.id=CASE WHEN pg_input_is_valid(t.payload->>'asset','uuid') THEN (t.payload->>'asset')::uuid END
    LEFT JOIN upload_session u ON u.id=CASE WHEN t.kind='complete' AND pg_input_is_valid(t.input_key,'uuid') THEN t.input_key::uuid END
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$1
    WHERE t.state='failed' AND t.error IN ('7book could not prepare this photo. Try again.','This work needs attention.','The work could not finish.')
    AND (
      (t.kind='complete' AND u.state='transferring' AND (u.approval IS NOT NULL OR u.created_at>now()-interval '7 days'))
      OR (a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND (
        (t.kind='prepare' AND a.state IN ('queued','failed') AND t.input_key=a.id::text||':'||$1::int::text
          AND a.issue IS DISTINCT FROM 'This file could not be opened as a supported still photo.')
        OR (t.kind='group' AND a.state='ready')
        OR (NOT $2 AND a.state='ready' AND (
          (t.kind='vision' AND t.input_key=a.id::text||':'||$3||':'||d.checksum)
          OR (t.kind='embedding' AND t.input_key=a.id::text||':'||$4||':'||d.checksum)
        ))
      ))
    ) ORDER BY t.available_at,t.id LIMIT 100 FOR UPDATE OF t SKIP LOCKED
  ), restarted AS (
    UPDATE processing_task t SET state='pending',error=NULL,available_at=now(),dispatched_at=NULL,attempt=0,
      lease_until=NULL,lease_token=NULL FROM eligible e WHERE t.id=e.id RETURNING e.kind,e.asset
  )
  UPDATE asset a SET state='queued',issue=NULL FROM restarted r
    WHERE r.kind='prepare' AND r.asset=a.id AND a.state='failed' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL`,
  [lock.preprocessingVersion, hosted, editorialVersion, embeddingSpace]);
  if (hosted) await resumeFailedPhotoAnalysis();
}
