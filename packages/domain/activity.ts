import { pool } from "@7book/db";

const stageLabels: Record<string, string> = { complete: "Saving photos", prepare: "Finding dates and making previews",
  vision: "Looking at photos", embedding: "Finding similar shots", group: "Finding memories", story: "Writing a story", suggest: "Choosing the best shots",
  export: "Making your book" };

export async function readActivity(owner: string, project?: string) {
  const { rows } = await pool.query<{ id: string; kind: string; state: string; attempt: number; asset: string | null;
    started_at: Date | null; finished_at: Date | null; project: string | null; current_total: number }>(`SELECT activity.*,
    (count(*) FILTER (WHERE state<>'done') OVER ())::int AS current_total FROM (
    SELECT t.id,t.kind,t.state,t.attempt,t.started_at,t.finished_at,(t.payload->>'asset') AS asset,t.created_at,
      coalesce(p.id,u.project)::text AS project
    FROM processing_task t
    LEFT JOIN asset a ON a.id=(t.payload->>'asset')::uuid
    LEFT JOIN upload_session u ON u.id=(t.payload->>'upload')::uuid
    LEFT JOIN memory_story_draft d ON d.id=(t.payload->>'draft')::uuid
    LEFT JOIN memory m ON m.id=d.memory LEFT JOIN project p ON p.id=m.project
    WHERE coalesce(a.owner,u.owner,p.owner)=$1
      AND ($2::uuid IS NULL OR u.project=$2 OR p.id=$2 OR t.payload->>'project'=$2::text OR EXISTS(
        SELECT 1 FROM project_asset pa WHERE pa.project=$2 AND pa.asset=a.id AND pa.owner=$1 AND pa.included))
      AND t.kind IN ('complete','prepare','vision','embedding','group','story','suggest')
      AND (t.state IN ('pending','running','failed','blocked') OR t.finished_at>now()-interval '1 day')
    UNION ALL SELECT e.id,'export',e.state,e.attempt,NULL,
      CASE WHEN e.state='done' THEN coalesce((e.artifact->>'completedAt')::timestamptz,e.created_at) END,NULL,
      coalesce((e.artifact->>'completedAt')::timestamptz,e.created_at),e.project::text
      FROM export_job e WHERE e.owner=$1 AND ($2::uuid IS NULL OR e.project=$2)
      AND (e.state<>'done' OR coalesce((e.artifact->>'completedAt')::timestamptz,e.created_at)>now()-interval '1 day')
    ) activity ORDER BY CASE state WHEN 'running' THEN 0 WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 WHEN 'blocked' THEN 3 ELSE 4 END,
      created_at DESC LIMIT 80`, [owner, project ?? null]);
  return rows.map((row) => ({ id: row.id, asset: row.asset, label: stageLabels[row.kind],
    status: row.state === "running" ? "In progress" : row.state === "failed" ? "Needs attention" :
      row.state === "done" ? "Ready" : row.state === "blocked" ? "Temporarily unavailable" : row.attempt ? "Will try again" : "Waiting",
    started: row.started_at, finished: row.finished_at, project: row.project, export: row.kind === "export", currentTotal: row.current_total }));
}

export async function activityCursor(owner: string, after: string) {
  const { rows } = await pool.query<{ id: string }>(`SELECT id::text FROM workflow_transition
    WHERE owner=$1 AND id>$2::bigint ORDER BY id LIMIT 100`, [owner, after]);
  return rows.at(-1)?.id ?? after;
}
