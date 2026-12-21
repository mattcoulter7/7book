import { pool, transaction } from "./index";
import { lock } from "@7book/ai";
import { queueAnalysis } from "@7book/domain/analysis-queue";
import { assessmentModel } from "@7book/domain/assessment-cost";
import { hosted, lockBilling, settleCredit } from "@7book/domain/credits";
import { analysisGeneration, failHostedAnalysis } from "@7book/domain/hosted-processing";

/** Migrate approved unfinished work without a reassessment charge or a new reservation. */
export async function migrateHistoricalAssessments() {
  const { rows: tasks } = await pool.query<{ task: string }>(`SELECT task FROM historical_assessment_upgrade WHERE completed_at IS NULL ORDER BY task`);
  for (const { task } of tasks) await transaction(async (tx) => {
    const { rows: [pending] } = await tx.query<{ asset: string | null; checksum: string | null; reassess: boolean }>(`SELECT
      CASE WHEN pg_input_is_valid(original_task->'payload'->>'asset','uuid') THEN (original_task->'payload'->>'asset')::uuid END AS asset,
      original_task->'payload'->>'checksum' AS checksum,original_task->'payload'->>'reassess'='true' AS reassess
      FROM historical_assessment_upgrade WHERE task=$1 AND completed_at IS NULL FOR UPDATE`, [task]);
    if (!pending) return;
    const { rows: [photo] } = await tx.query<{ owner: string; approved: boolean; available: boolean; assessed: boolean }>(`SELECT a.owner,
      a.assessment_approval IS NOT NULL AND b.quote->>'model'=$3 AND NOT a.awaiting_assessment_approval AS approved,
      a.state='ready' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND profile.enabled
        AND EXISTS(SELECT 1 FROM asset_derivative d WHERE d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$4 AND d.checksum=$2) AS available,
      EXISTS(SELECT 1 FROM asset_analysis rating WHERE rating.asset=a.id AND rating.result ? 'score') OR
        EXISTS(SELECT 1 FROM photo_assessment_usage usage WHERE usage.asset=a.id) AS assessed
      FROM asset a JOIN app_profile profile ON profile.id=a.owner LEFT JOIN import_approval b ON b.id=a.assessment_approval
      WHERE a.id=$1 FOR UPDATE OF a`, [pending.asset, pending.checksum, assessmentModel, lock.preprocessingVersion]);
    let outcome = "unavailable";
    if (photo && pending.asset && pending.checksum) {
      if (hosted) {
        await lockBilling(tx, photo.owner);
        const { rows: obsolete } = await tx.query<{ reservation: string }>(`UPDATE photo_processing_request SET state='failed'
          WHERE owner=$1 AND asset=$2 AND checksum=$3 AND generation LIKE '%:editorial-prompt1:schema2:prep%' AND state='reserved' RETURNING reservation`,
        [photo.owner, pending.asset, pending.checksum]);
        for (const { reservation } of obsolete) await settleCredit(tx, photo.owner, reservation, false);
      }
      if (photo.available && !photo.assessed && !pending.reassess) {
        const approved = hosted ? Boolean((await tx.query(`SELECT 1 FROM photo_processing_request WHERE owner=$1 AND asset=$2
          AND checksum=$3 AND generation=$4 AND state='reserved' AND NOT vision_done`,
        [photo.owner, pending.asset, pending.checksum, analysisGeneration])).rowCount) : photo.approved;
        if (approved) {
          await queueAnalysis(tx, pending.asset, pending.checksum, "vision");
          outcome = "queued-approved";
        } else if (!hosted) {
          await tx.query("UPDATE asset SET awaiting_assessment_approval=true WHERE id=$1", [pending.asset]);
          outcome = "approval-required";
        } else outcome = "no-current-reservation";
      } else if (photo.assessed) {
        if (hosted) await failHostedAnalysis(tx, pending.asset, pending.checksum);
        outcome = pending.reassess ? "held-reassessment" : "existing-assessment-retained";
      }
    }
    await tx.query("UPDATE historical_assessment_upgrade SET outcome=$2,completed_at=now() WHERE task=$1", [task, outcome]);
  });
}
