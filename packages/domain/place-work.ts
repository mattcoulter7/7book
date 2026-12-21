import { createHash } from "node:crypto";
import type { Tx } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { readableEditorialVersions, rubric } from "@7book/ai/editorial";
import { refreshCaptureFacts } from "./place-day";
import { v2Owner } from "./photo-placement";

export async function dirtyPlaceWindow(tx: Tx, window: string) {
  const { rows: [row] } = await tx.query<{ owner: string; project: string | null }>(
    "UPDATE place_resolution_window SET requested_version=requested_version+1 WHERE id=$1 RETURNING owner,project", [window]);
  if (!row) return;
  await tx.query(`INSERT INTO processing_task(kind,input_key,payload,owner,available_at)
    VALUES ('resolve_places',$1::text,jsonb_build_object('window',$1::text::uuid,'project',$3::uuid),$2,now()+interval '3 seconds')
    ON CONFLICT(kind,input_key) DO UPDATE SET state='pending',attempt=0,lease_token=NULL,lease_until=NULL,
      dispatched_at=NULL,available_at=now()+interval '3 seconds',error=NULL
    WHERE processing_task.state IN ('done','failed','canceled','blocked')`, [window, row.owner, row.project]);
}

/** Coalesce material evidence changes into bounded local-time windows, including the old window on clock changes. */
export async function schedulePlaceEvidence(tx: Tx, owner: string, assets: readonly string[], force = false, project: string | null = null) {
  if (!assets.length || !await v2Owner(tx, owner)) return;
  if (project && !(await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2 AND archived_at IS NULL AND NOT conversion_draft", [project, owner])).rowCount) return;
  const inputTable = project ? "book_place_resolution_input" : "place_resolution_input";
  const candidateTable = project ? "book_place_resolution_candidate" : "place_resolution_candidate";
  await refreshCaptureFacts(tx, owner, assets);
  const { rows } = await tx.query<{
    asset: string; local_day: string | null; local_time: string | null; fingerprint: string; analysis: string | null;
    embedding: string | null; manual_revision: string | null; pair_evidence: string | null; public_approved: boolean; active: boolean; batch: string | null;
    old_window: string | null; old_fingerprint: string | null;
  }>(`SELECT a.id AS asset,(CASE WHEN d.capture_override THEN d.capture_day WHEN l.capture_override THEN l.capture_day ELSE f.local_day END)::text AS local_day,
    CASE WHEN d.capture_override THEN d.capture_local_time WHEN l.capture_override THEN l.capture_local_time ELSE f.local_time END AS local_time,
    f.fingerprint,vision.evidence AS analysis,embedding.input_checksum AS embedding,
    concat_ws(':',CASE WHEN d.mode IN ('manual','clear') OR d.capture_override THEN d.revision::text END,
      CASE WHEN l.mode IN ('manual','clear') OR l.capture_override THEN l.revision::text END) AS manual_revision,
    (SELECT string_agg(concat(left_asset,':',right_asset,':',together),',' ORDER BY left_asset,right_asset) FROM photo_pair_intent
      WHERE project=$3 AND (left_asset=a.id OR right_asset=a.id)) AS pair_evidence,
    a.assessment_approval IS NOT NULL AND NOT a.awaiting_assessment_approval AS public_approved,
    a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND a.state='ready' AND ($3::uuid IS NULL OR EXISTS(
      SELECT 1 FROM project_asset pa WHERE pa.project=$3 AND pa.asset=a.id AND pa.included)) AS active,origin.batch,
    prior.window_id AS old_window,prior.fingerprint AS old_fingerprint
    FROM asset a JOIN photo_capture_fact f ON f.asset=a.id
    LEFT JOIN photo_place_decision d ON d.asset=a.id AND d.project IS NOT DISTINCT FROM $3::uuid
    LEFT JOIN photo_place_decision l ON l.asset=a.id AND l.project IS NULL
    LEFT JOIN asset_derivative analysis ON analysis.asset=a.id AND analysis.purpose='analysis' AND analysis.preprocess_version=$4
    LEFT JOIN LATERAL (SELECT jsonb_build_array(version,input_checksum,result->'venueText')::text AS evidence FROM asset_analysis
      WHERE asset=a.id AND kind=$7 AND version=ANY($6::text[]) AND input_checksum=analysis.checksum
      ORDER BY array_position($6::text[],version) LIMIT 1) vision ON true
    LEFT JOIN asset_embedding embedding ON embedding.asset=a.id AND embedding.space=$5 AND embedding.preprocess_version=$4 AND embedding.input_checksum=analysis.checksum
    LEFT JOIN LATERAL (SELECT batch FROM imported_photo_name WHERE asset=a.id ORDER BY batch LIMIT 1) origin ON true
    LEFT JOIN ${inputTable} prior ON prior.asset=a.id ${project ? "AND prior.project=$3" : ""}
    WHERE a.owner=$1 AND a.id=ANY($2::uuid[]) ORDER BY a.id`, [owner, assets, project,
      lock.preprocessingVersion, embeddingSpace, readableEditorialVersions, rubric]);
  const dirty = new Set<string>();
  const { rows: dependants } = await tx.query<{ window_id: string }>(`SELECT DISTINCT i.window_id
    FROM place_evidence_dependency e JOIN photo_place_decision d ON d.id=e.decision
    JOIN place_resolution_input i ON i.asset=d.asset AND d.project IS NULL WHERE d.owner=$1 AND $3::uuid IS NULL AND e.evidence_asset=ANY($2::uuid[])
    UNION SELECT DISTINCT i.window_id FROM place_evidence_dependency e JOIN photo_place_decision d ON d.id=e.decision
    JOIN book_place_resolution_input i ON i.asset=d.asset AND i.project=d.project WHERE d.owner=$1 AND ($3::uuid IS NULL OR d.project=$3) AND e.evidence_asset=ANY($2::uuid[])`, [owner, assets, project]);
  for (const row of rows) {
    const fingerprint = createHash("sha256").update(JSON.stringify([row.fingerprint, row.analysis, row.embedding && [embeddingSpace, lock.preprocessingVersion, row.embedding], row.manual_revision, row.pair_evidence, row.public_approved, row.active])).digest("hex");
    if (!force && fingerprint === row.old_fingerprint) continue;
    if (row.old_window) dirty.add(row.old_window);
    dependants.forEach(({ window_id }) => dirty.add(window_id));
    if (!row.active) {
      await tx.query(`DELETE FROM ${inputTable} WHERE asset=$1 ${project ? "AND project=$2" : ""}`, project ? [row.asset, project] : [row.asset]);
      await tx.query(`DELETE FROM ${candidateTable} WHERE asset=$1 ${project ? "AND project=$2" : ""}`, project ? [row.asset, project] : [row.asset]);
      continue;
    }
    const hour = row.local_time ? Math.floor(Number(row.local_time.slice(11, 13)) / 2) : null;
    const windowKey = (project ? project + ":" : "") + (row.local_day ? row.local_day + ":" + (hour ?? "day") : "undated:" + (row.batch ?? row.asset));
    const { rows: [window] } = await tx.query<{ id: string }>(`INSERT INTO place_resolution_window(owner,window_key,local_day,hour_bucket,project)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (owner,window_key) DO UPDATE SET window_key=excluded.window_key RETURNING id`,
    [owner, windowKey, row.local_day, hour, project]);
    if (project) await tx.query(`INSERT INTO book_place_resolution_input(owner,project,asset,window_id,fingerprint) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(project,asset) DO UPDATE SET window_id=excluded.window_id,fingerprint=excluded.fingerprint`, [owner, project, row.asset, window.id, fingerprint]);
    else await tx.query(`INSERT INTO place_resolution_input(owner,asset,window_id,fingerprint) VALUES ($1,$2,$3,$4)
      ON CONFLICT(asset) DO UPDATE SET window_id=excluded.window_id,fingerprint=excluded.fingerprint`, [owner, row.asset, window.id, fingerprint]);
    dirty.add(window.id);
    if (hour !== null) {
      const { rows: adjacent } = await tx.query<{ id: string }>(
        "SELECT id FROM place_resolution_window WHERE owner=$1 AND local_day=$2 AND hour_bucket BETWEEN $3::int-1 AND $3::int+1 AND project IS NOT DISTINCT FROM $4::uuid", [owner, row.local_day, hour, project]);
      adjacent.forEach(({ id }) => dirty.add(id));
    }
  }
  for (const window of [...dirty].sort()) await dirtyPlaceWindow(tx, window);
  if (!project) {
    const { rows: scopes } = await tx.query<{ project: string; assets: string[] }>(`SELECT project,array_agg(asset ORDER BY asset) AS assets
      FROM book_place_resolution_input WHERE owner=$1 AND asset=ANY($2::uuid[]) GROUP BY project ORDER BY project`, [owner, assets]);
    for (const scope of scopes) await schedulePlaceEvidence(tx, owner, scope.assets, force, scope.project);
  }
}

export async function scheduleOwnerCalendar(tx: Tx, owner: string) {
  const { rows } = await tx.query<{ id: string }>("SELECT id FROM place_resolution_window WHERE owner=$1 AND local_day IS NOT NULL ORDER BY id", [owner]);
  for (const { id } of rows) await dirtyPlaceWindow(tx, id);
}

export async function scheduleRestoredBookEvidence(tx: Tx, owner: string, project: string, assets?: readonly string[]) {
  const { rows } = await tx.query<{ asset: string }>(`SELECT pa.asset FROM project_asset pa WHERE pa.project=$1 AND pa.owner=$2 AND pa.included
    AND ($3::uuid[] IS NULL OR pa.asset=ANY($3)) AND (EXISTS(SELECT 1 FROM book_place_resolution_input i WHERE i.project=pa.project AND i.asset=pa.asset)
      OR EXISTS(SELECT 1 FROM photo_place_decision d WHERE d.project=pa.project AND d.asset=pa.asset)) ORDER BY pa.asset`, [project, owner, assets ?? null]);
  await schedulePlaceEvidence(tx, owner, rows.map(({ asset }) => asset), true, project);
}

export async function cancelBookPlaceWork(tx: Tx, project: string) {
  await tx.query("UPDATE place_resolution_window SET requested_version=requested_version+1 WHERE project=$1", [project]);
  await tx.query(`UPDATE processing_task t SET state='canceled',lease_token=NULL,lease_until=NULL,error=NULL,finished_at=now()
    FROM place_resolution_window w WHERE w.project=$1 AND t.kind='resolve_places' AND t.input_key=w.id::text
    AND t.state IN ('pending','running','blocked')`, [project]);
}
