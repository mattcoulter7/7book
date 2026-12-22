import { pool } from "@7book/db";

const stageLabels: Record<string, string> = { complete: "Saving photos", prepare: "Finding dates and making previews",
  vision: "Looking at photos", embedding: "Finding similar shots", orientation: "Rotating photo upright",
  group: "Finding memories", resolve_places: "Finding places for photos", story: "Naming memories", suggest: "Choosing the best shots", compose_book: "Preparing your book",
  review_places: "Finding places for photos", review_apply: "Applying automatic suggestions", review_undo: "Undoing automatic changes",
  export: "Making your book", credit: "Waiting for credits" };

let throughput: { until: number; result: Promise<number> } | undefined;
function photoThroughput() {
  if (throughput && throughput.until > Date.now()) return throughput.result;
  const result = pool.query<{ complete: number }>(`SELECT count(DISTINCT a.id)::int AS complete
    FROM processing_task t JOIN asset a ON a.id=(t.payload->>'asset')::uuid
    WHERE t.kind IN ('vision','embedding') AND t.state='done' AND t.finished_at>now()-interval '10 minutes'
    AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    AND EXISTS (SELECT 1 FROM processing_task peer WHERE peer.state='done' AND peer.kind IN ('vision','embedding')
      AND peer.kind<>t.kind AND peer.payload->>'asset'=a.id::text
      AND peer.payload->>'checksum' IS NOT DISTINCT FROM t.payload->>'checksum')`).then(({ rows: [row] }) => row.complete >= 3 ? row.complete / 10 : 0)
    .catch((error) => { throughput = undefined; throw error; });
  throughput = { until: Date.now() + 10_000, result };
  return result;
}

export async function readActivity(owner: string, project?: string) {
  const { rows } = await pool.query<{ id: string; kind: string; state: string; attempt: number; asset: string | null;
    started_at: Date | null; finished_at: Date | null; project: string | null; upload: string | null; name: string | null;
    memory: string | null; can_open_book: boolean; archive_book: boolean; asset_ready: boolean; reassess: boolean;
    batch: string | null; batch_started: Date | null; batch_book: string | null; current_total: number; reason: string | null;
    upload_state: string | null; review_batch: string | null; checking: boolean }>(`WITH activity AS (
    SELECT t.id,t.kind,t.state,t.attempt,t.started_at,t.finished_at,(t.payload->>'asset') AS asset,t.created_at,t.payload->>'upload' AS upload,
      coalesce(a.name,u.name,m.title,CASE WHEN t.kind='compose_book' THEN task_book.title END) AS name,coalesce(b.client_key,source.client_key) AS batch,
      coalesce(p.id,u.project,source.project,task_book.id)::text AS project,t.error AS reason,t.available_at,
      coalesce(b.created_at,source.created_at) AS batch_started,upload_book.title AS batch_book,m.id::text AS memory,
      coalesce(p.archived_at,upload_book.archived_at,task_book.archived_at) IS NULL AND NOT coalesce(p.library_import,upload_book.library_import,task_book.library_import,false) AS can_open_book,
      coalesce(upload_book.library_import,false) AS archive_book,coalesce(a.state='ready',false) AS asset_ready,t.payload ? 'reassess' AS reassess,
      u.state AS upload_state,CASE WHEN u.state='staged' THEN u.batch
        WHEN a.awaiting_assessment_approval AND t.error='Assessment needs approval' THEN consent.batch END AS review_batch,
      coalesce(u.review_required AND u.approval IS NULL,false) AS checking
    FROM processing_task t
    LEFT JOIN asset a ON a.id=(t.payload->>'asset')::uuid
    LEFT JOIN import_approval consent ON consent.id=a.assessment_approval
    LEFT JOIN upload_session u ON u.id=(t.payload->>'upload')::uuid
    LEFT JOIN import_batch b ON b.id=u.batch
    LEFT JOIN LATERAL (SELECT ib.client_key,ib.created_at,us.project FROM upload_session us JOIN import_batch ib ON ib.id=us.batch
      WHERE us.asset=a.id AND us.owner=a.owner AND us.started_processing AND ib.canceled_at IS NULL
      ORDER BY us.updated_at DESC LIMIT 1) source ON true
    LEFT JOIN project upload_book ON upload_book.id=coalesce(u.project,source.project)
    LEFT JOIN memory_story_draft d ON d.id=(t.payload->>'draft')::uuid
    LEFT JOIN memory m ON m.id=coalesce(d.memory,(t.payload->>'memory')::uuid) LEFT JOIN project p ON p.id=m.project
    LEFT JOIN project task_book ON t.kind IN ('group','compose_book') AND task_book.id=(t.payload->>'project')::uuid AND task_book.owner=coalesce(a.owner,t.owner)
    WHERE coalesce(a.owner,u.owner,p.owner,t.owner)=$1
      AND ($2::uuid IS NULL OR u.project=$2 OR p.id=$2 OR t.payload->>'project'=$2::text OR EXISTS(
        SELECT 1 FROM project_asset pa WHERE pa.project=$2 AND pa.asset=a.id AND pa.owner=$1 AND pa.included)
        OR t.kind='resolve_places' AND EXISTS(SELECT 1 FROM place_resolution_input i JOIN project_asset pa ON pa.asset=i.asset AND pa.project=$2
          WHERE i.window_id::text=t.input_key AND pa.included))
      AND t.kind IN ('complete','prepare','vision','embedding','group','story','suggest','orientation','resolve_places','compose_book')
      AND (t.state IN ('pending','running','failed','blocked') OR t.finished_at>now()-interval '1 day' OR u.state='staged'
        OR a.awaiting_assessment_approval AND t.error='Assessment needs approval')
      AND (a.id IS NULL OR a.deleted_at IS NULL)
    UNION ALL SELECT a.id,'credit','credit',0,NULL,NULL,a.id::text,r.created_at,NULL,a.name,NULL,NULL,NULL,r.created_at,NULL,NULL,NULL,false,false,a.state='ready',false,NULL,NULL,false
      FROM photo_processing_request r JOIN asset a ON a.id=r.asset AND a.owner=r.owner
      WHERE r.owner=$1 AND r.state='waiting' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
      AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM project_asset pa WHERE pa.project=$2 AND pa.asset=a.id AND pa.owner=$1 AND pa.included))
    UNION ALL SELECT e.id,'export',e.state,e.attempt,NULL,
      CASE WHEN e.state IN ('done','failed') THEN coalesce((e.artifact->>'completedAt')::timestamptz,e.created_at) END,NULL,
      coalesce((e.artifact->>'completedAt')::timestamptz,e.created_at),NULL,p.title,NULL,e.project::text,e.issue,e.created_at,NULL,NULL,NULL,
      p.archived_at IS NULL,false,false,false,NULL,NULL,false
      FROM export_job e JOIN project p ON p.id=e.project WHERE e.owner=$1 AND e.expires_at>now() AND ($2::uuid IS NULL OR e.project=$2)
      AND (e.state<>'done' OR coalesce((e.artifact->>'completedAt')::timestamptz,e.created_at)>now()-interval '1 day')
    UNION ALL SELECT r.id,r.kind,CASE WHEN r.remaining>0 THEN 'running' ELSE 'done' END,0,r.started_at,
      CASE WHEN r.remaining=0 THEN r.updated_at END,NULL,r.updated_at,NULL,
      p.title||CASE WHEN r.remaining>0 THEN ' · '||r.remaining||' remaining' ELSE '' END,NULL,p.id::text,NULL,r.started_at,
      NULL,NULL,NULL,true,false,false,false,NULL,NULL,false
      FROM photo_review_activity r JOIN project p ON p.id=r.project WHERE p.owner=$1 AND p.archived_at IS NULL
      AND ($2::uuid IS NULL OR p.id=$2) AND (r.remaining>0 OR r.updated_at>now()-interval '1 day')
    ) SELECT activity.*, (SELECT count(DISTINCT coalesce(asset,upload,id::text))::int FROM activity
      WHERE state IN ('pending','running','blocked','credit')) AS current_total
    FROM activity ORDER BY CASE WHEN review_batch IS NOT NULL THEN -1 ELSE CASE state WHEN 'running' THEN 0 WHEN 'pending' THEN 1 WHEN 'credit' THEN 2 WHEN 'blocked' THEN 3 ELSE 4 END END,
      CASE WHEN state IN ('running','pending') THEN available_at END NULLS LAST,created_at DESC,id LIMIT 80`, [owner, project ?? null]);
  const waiting = rows.filter((row) => row.asset && ["vision", "embedding", "prepare"].includes(row.kind) &&
    (row.state === "running" || row.state === "pending" && !row.attempt)).map((row) => row.asset);
  const rate = waiting.length ? await photoThroughput() : 0;
  const estimates = new Map<string, { ahead: number; perMinute: number; minutes: number }>();
  if (rate > 0) {
    const { rows: positions } = await pool.query<{ asset: string; ahead: number }>(`WITH photos AS (
      SELECT payload->>'asset' AS asset,bool_or(state='running') AS started,min(available_at) AS available
      FROM processing_task WHERE kind IN ('prepare','vision','embedding') AND state IN ('running','pending')
        AND available_at<=now() AND accepted_generation=generation AND payload ? 'asset' GROUP BY asset
    ), ranked AS (
      SELECT asset,(row_number() OVER (ORDER BY started DESC,available,asset)-1)::int AS ahead FROM photos
    ) SELECT asset,ahead FROM ranked WHERE asset=ANY($1::text[])`, [waiting]);
    for (const { asset, ahead } of positions) estimates.set(asset, { ahead, perMinute: rate, minutes: Math.max(1, Math.ceil((ahead + 1) / rate)) });
  }
  return rows.map((row) => ({ id: row.id, asset: row.asset, upload: row.upload, name: row.name, batch: row.batch, reassess: row.reassess,
    link: row.review_batch ? { href: `/reports?batch=${row.review_batch}`, label: "Review processing" }
      : row.asset && row.asset_ready ? { href: `/photos?photo=${row.asset}`, label: "Open photo" }
      : row.project && row.can_open_book ? row.memory ? { href: `/projects/${row.project}?view=memories&memory=${row.memory}`, label: "Open memory" }
        : row.kind === "export" ? { href: `/projects/${row.project}?view=book#export`, label: "Open export" }
          : row.kind.startsWith("review_") ? { href: `/projects/${row.project}?view=review`, label: "Open Action required" }
          : { href: `/projects/${row.project}`, label: "Open book" }
      : row.archive_book ? { href: "/photos", label: "Open photos" } : null,
    batchStarted: row.batch_started, batchBook: row.batch_book,
    label: row.reassess ? "Reassessing photo" : row.checking ? "Checking upload" : stageLabels[row.kind], estimate: row.asset ? estimates.get(row.asset) : undefined,
    cancelable: row.review_batch !== null && Boolean(row.upload) || row.state === "credit" || ["pending", "running", "blocked"].includes(row.state) &&
      ["complete", "prepare", "group", "vision", "embedding", "suggest"].includes(row.kind) && Boolean(row.asset || row.upload),
    status: row.review_batch ? "Awaiting approval" : row.upload_state === "excluded" && row.checking ? "Could not open this upload"
      : row.state === "running" ? "In progress" : row.state === "failed"
      ? row.kind === "prepare" && row.reason?.includes("supported still photo") ? "Could not open this photo" : "Could not finish"
      : row.state === "credit" ? "Waiting for credits" : row.state === "canceled" ? "Canceled"
        : row.state === "done" ? "Ready" : row.state === "blocked" || row.attempt ? "Will try again" : "Waiting",
    started: row.started_at, finished: row.finished_at, project: row.project, export: row.kind === "export", currentTotal: row.current_total }));
}

export async function activityCursor(owner: string, after: string) {
  const { rows: [next] } = await pool.query<{ id: string | null }>(`SELECT max(id)::text AS id FROM workflow_transition
    WHERE owner=$1 AND id>$2::bigint`, [owner, after]);
  return next.id ?? after;
}
