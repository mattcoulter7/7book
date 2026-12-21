import { BookError } from "@7book/contracts";
import type { ContextOverview, ContextProduct, ContextScope } from "@7book/contracts/takeout";
import { pool, transaction, type Tx } from "@7book/db";
import { contextEnabled, contextHash, contextParserVersion, type ContextObservation, type ParsedContext } from "./context-types";
import { schedulePlaceEvidence } from "./place-work";
import { v2Owner } from "./photo-placement";
import { hosted,lockBilling } from "./credits";

export type ContextConsent = { scope: ContextScope; target?: string | null; activity: boolean };
export type ContextFile = ParsedContext & { path: string; fingerprint: string };
type Scope = { owner: string; scope: ContextScope; project: string | null; batch: string | null };

export async function validateContextConsent(tx: Tx, owner: string, project: string, batch: string, consent: ContextConsent): Promise<Scope> {
  if (!contextEnabled()) throw new BookError("CONTEXT_UNAVAILABLE", "Takeout context is unavailable.", 409);
  if (hosted) await lockBilling(tx,owner);
  if (!await v2Owner(tx,owner)) throw new BookError("CONTEXT_UNAVAILABLE","Takeout context is unavailable for this account.",409);
  const { rows: [book] } = await tx.query<{ library_import: boolean; pipeline_version: number }>(`SELECT p.library_import,p.pipeline_version FROM project p
    JOIN app_profile a ON a.id=p.owner AND a.enabled
    WHERE p.id=$1 AND p.owner=$2 AND p.archived_at IS NULL AND NOT p.conversion_draft
      AND NOT EXISTS(SELECT 1 FROM account_data_request r WHERE r.owner=p.owner AND r.kind='close' AND r.state='requested')`, [project, owner]);
  if (!book || !book.library_import && book.pipeline_version !== 2) throw new BookError("CONTEXT_SCOPE", "Choose a place-day book or your photo library.", 409);
  if (consent.scope === "book") {
    if (book.library_import || consent.target && consent.target !== project) throw new BookError("CONTEXT_SCOPE", "Choose a book for this context.", 409);
    return { owner, scope: "book", project, batch: null };
  }
  if (consent.scope === "library") {
    if (consent.target) throw new BookError("CONTEXT_SCOPE", "Choose the context scope again.", 409);
    return { owner, scope: "library", project: null, batch: null };
  }
  const target = consent.target || batch;
  const valid = await tx.query(`SELECT 1 FROM import_batch b WHERE b.id=$1 AND b.owner=$2 AND b.canceled_at IS NULL
    AND ($3 OR b.project=$4 OR EXISTS(SELECT 1 FROM project_source_batch s WHERE s.batch=b.id AND s.project=$4 AND s.owner=$2))`,
  [target, owner, book.library_import, project]);
  if (!valid.rowCount) throw new BookError("CONTEXT_SCOPE", "That photo upload is unavailable.", 409);
  return { owner, scope: "batch", project: null, batch: target };
}

type StoredObservation = { id: string; kind: ContextObservation["kind"]; start_at: Date | null; end_at: Date | null;
  precision: string; latitude: number | null; longitude: number | null; name: string | null; address: string | null;
  origin_group: string; status: string; details: Record<string, unknown> };

function observationRange(row: Pick<StoredObservation, "start_at" | "end_at" | "details" | "kind">) {
  if (row.details.recurring === true && row.start_at) return { first: row.start_at.toISOString().slice(0, 10), last: "2199-12-31" };
  if (!row.start_at) return row.kind === "plan" && row.details.event ? { first: "1839-01-01", last: "2199-12-31" } : null;
  return { first: new Date(+row.start_at - 36 * 3_600_000).toISOString().slice(0, 10), last: new Date(+(row.end_at ?? row.start_at) + 36 * 3_600_000).toISOString().slice(0, 10) };
}

/** Dirty only candidate photos with overlapping capture days, nearby camera
 * coordinates or a matching visible name, plus previous direct dependencies. */
async function invalidateContext(tx: Tx, scope: Scope, changed: StoredObservation[]) {
  if (!changed.length) return;
  const ranges = changed.flatMap((row) => observationRange(row) ?? []);
  const names = [...new Set(changed.flatMap((row) => row.name ? [row.name.toLowerCase()] : []))];
  const points = changed.flatMap((row) => row.latitude != null && row.longitude != null ? [{ latitude: row.latitude, longitude: row.longitude }] : []);
  const { rows: affected } = await tx.query<{ asset: string }>(`SELECT f.asset FROM photo_capture_fact f
    JOIN asset a ON a.id=f.asset AND a.owner=f.owner AND a.state='ready' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    WHERE f.owner=$1 AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=$2 AND pa.asset=f.asset AND pa.included))
    AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM imported_photo_name n WHERE n.batch=$3 AND n.asset=f.asset)) AND (
      EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) r(first date,last date) WHERE f.local_day BETWEEN r.first AND r.last
        OR EXISTS(SELECT 1 FROM photo_place_decision d WHERE d.asset=f.asset AND d.owner=f.owner AND d.capture_override
          AND (d.project IS NULL OR $2::uuid IS NULL OR d.project=$2) AND d.capture_day BETWEEN r.first AND r.last))
      OR EXISTS(SELECT 1 FROM jsonb_to_recordset($5::jsonb) r(latitude float8,longitude float8) WHERE f.latitude BETWEEN r.latitude-.005 AND r.latitude+.005
        AND abs(f.longitude-r.longitude)<.02)
      OR EXISTS(SELECT 1 FROM context_observation stop JOIN context_import c ON c.id=stop.source AND c.owner=f.owner AND c.state='active'
        JOIN jsonb_to_recordset($5::jsonb) r(latitude float8,longitude float8) ON stop.latitude BETWEEN r.latitude-.005 AND r.latitude+.005
          AND abs(stop.longitude-r.longitude)<.02
        WHERE stop.kind='stop' AND stop.status='active' AND (f.instant BETWEEN stop.start_at AND stop.end_at OR EXISTS(
          SELECT 1 FROM photo_place_decision d WHERE d.asset=f.asset AND d.owner=f.owner AND d.capture_override
            AND (d.project IS NULL OR $2::uuid IS NULL OR d.project=$2) AND d.capture_instant BETWEEN stop.start_at AND stop.end_at))
        AND ($2::uuid IS NULL AND $3::uuid IS NULL OR c.scope='library' OR c.project=$2 OR c.batch=$3
          OR c.scope='batch' AND EXISTS(SELECT 1 FROM project_source_batch s WHERE s.project=$2 AND s.batch=c.batch AND s.owner=f.owner)))
      OR EXISTS(SELECT 1 FROM asset_analysis v CROSS JOIN unnest($6::text[]) n(name) WHERE v.asset=f.asset
        AND length(v.result->>'venueText')>=4 AND strpos(n.name,lower(v.result->>'venueText'))>0))
    ORDER BY f.asset`, [scope.owner, scope.project, scope.batch, JSON.stringify(ranges), JSON.stringify(points), names]);
  const { rows: dependants } = await tx.query<{ asset: string; project: string | null }>(`SELECT DISTINCT d.asset,d.project FROM context_decision_dependency e
    JOIN photo_place_decision d ON d.id=e.decision WHERE d.owner=$1 AND e.observation=ANY($2::uuid[])
    UNION SELECT DISTINCT e.asset,w.project FROM context_candidate_dependency e JOIN place_resolution_window w ON w.id=e.window_id
    WHERE w.owner=$1 AND e.observation=ANY($2::uuid[])`, [scope.owner, changed.map(({ id }) => id)]);
  const assets = affected.map(({ asset }) => asset);
  if (scope.scope === "library") {
    await schedulePlaceEvidence(tx, scope.owner, [...new Set([...assets, ...dependants.filter((d) => !d.project).map((d) => d.asset)])], true);
    for (const [book, members] of Map.groupBy(dependants.filter((d) => d.project), (d) => d.project!))
      await schedulePlaceEvidence(tx, scope.owner, members.map((d) => d.asset), true, book);
  } else {
    const { rows: books } = await tx.query<{ project: string; assets: string[] }>(`SELECT pa.project,array_agg(pa.asset ORDER BY pa.asset) AS assets FROM project_asset pa
      JOIN project p ON p.id=pa.project AND p.owner=pa.owner AND p.pipeline_version=2 AND p.archived_at IS NULL AND NOT p.conversion_draft
      WHERE pa.owner=$1 AND pa.included AND pa.asset=ANY($2::uuid[]) AND ($3::uuid IS NULL OR pa.project=$3)
        AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM project_source_batch b WHERE b.project=pa.project AND b.batch=$4 AND b.owner=$1)
          OR EXISTS(SELECT 1 FROM import_batch b WHERE b.id=$4 AND b.project=pa.project AND b.owner=$1)) GROUP BY pa.project ORDER BY pa.project`,
    [scope.owner, assets, scope.project, scope.batch]);
    const byBook = new Map(books.map(({ project, assets }) => [project, new Set(assets)]));
    for (const dependant of dependants) if (dependant.project) {
      if (!byBook.has(dependant.project)) byBook.set(dependant.project, new Set());
      byBook.get(dependant.project)!.add(dependant.asset);
    }
    for (const [book, members] of byBook) await schedulePlaceEvidence(tx, scope.owner, [...members], true, book);
  }
}

function storageRow(row: ContextObservation) {
  return { record_key: row.recordKey, kind: row.kind, start_at: row.start, end_at: row.end, precision: row.precision,
    latitude: row.point?.latitude ?? null, longitude: row.point?.longitude ?? null, radius: row.radius, name: row.name, address: row.address,
    device: row.device, status: row.status, origin_group: row.origin, details: row.details };
}

export async function activateContextFiles(tx: Tx, owner: string, project: string, batch: string, consent: ContextConsent, files: ContextFile[]) {
  const scope = await validateContextConsent(tx, owner, project, batch, consent);
  const summaries: { product: string; records: number; skipped: number; duplicate: boolean; sourceId?: string }[] = [];
  for (const file of files) {
    if (file.product === "maps-activity" && !consent.activity) continue;
    if (!file.observations.length) { summaries.push({ product: file.product, records: 0, skipped: file.skipped, duplicate: false }); continue; }
    // The Takeout root and ZIP name can change on re-export. Stable files below
    // a product folder represent its logical source, not a new book batch.
    const key = contextHash(file.path.replace(/^takeout\//iu, "").normalize("NFC").toLowerCase());
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`context:${owner}:${scope.scope}:${scope.project ?? scope.batch ?? "library"}:${file.product}`]);
    const duplicate = await tx.query<{id:string}>(`SELECT id FROM context_import WHERE owner=$1 AND scope=$2 AND project IS NOT DISTINCT FROM $3::uuid
      AND batch IS NOT DISTINCT FROM $4::uuid AND product=$5 AND fingerprint=$6 AND state='active'`,
    [owner, scope.scope, scope.project, scope.batch, file.product, file.fingerprint]);
    if (duplicate.rowCount) { summaries.push({ product:file.product, records:file.observations.length, skipped:file.skipped, duplicate:true,sourceId:duplicate.rows[0].id }); continue; }
    const { rows: [prior] } = await tx.query<{ id: string; fingerprint: string; state: string; revision: string }>(`SELECT id,fingerprint,state,revision FROM context_import
      WHERE owner=$1 AND scope=$2 AND project IS NOT DISTINCT FROM $3::uuid AND batch IS NOT DISTINCT FROM $4::uuid AND product=$5 AND source_key=$6 FOR UPDATE`,
    [owner, scope.scope, scope.project, scope.batch, file.product, key]);
    if (prior?.fingerprint === file.fingerprint && prior.state === "active") {
      summaries.push({ product: file.product, records: file.observations.length, skipped: file.skipped, duplicate: true,sourceId:prior.id }); continue;
    }
    const { rows: [source] } = await tx.query<{ id: string; revision: string }>(`INSERT INTO context_import(owner,scope,project,batch,product,source_key,fingerprint,parser_version,format)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT(owner,scope,project,batch,product,source_key) DO UPDATE SET fingerprint=excluded.fingerprint,parser_version=excluded.parser_version,
        format=excluded.format,state='active',revision=context_import.revision+1,updated_at=now() RETURNING id,revision`,
    [owner, scope.scope, scope.project, scope.batch, file.product, key, file.fingerprint, contextParserVersion, file.format]);
    const rows = [...Map.groupBy(file.observations, (row) => row.recordKey).values()].map((versions) => storageRow(versions.sort((a,b) =>
      Number(b.details.sequence ?? 0) - Number(a.details.sequence ?? 0) || String(b.details.modified ?? "").localeCompare(String(a.details.modified ?? "")) ||
      Number(b.status === "cancelled") - Number(a.status === "cancelled"))[0]));
    const { rows: previous } = await tx.query<StoredObservation>(`SELECT o.id,o.kind,o.start_at,o.end_at,o.precision,o.latitude,o.longitude,o.name,o.address,o.origin_group,o.status,o.details FROM context_observation o
      JOIN context_import c ON c.id=o.source WHERE c.owner=$1 AND c.scope=$2 AND c.project IS NOT DISTINCT FROM $3::uuid AND c.batch IS NOT DISTINCT FROM $4::uuid
      AND c.product=$5 AND c.state='active' AND o.origin_group=ANY($6::text[])`,
    [owner,scope.scope,scope.project,scope.batch,file.product,rows.map(({origin_group})=>origin_group)]);
    const { rows: current } = await tx.query<StoredObservation>(`INSERT INTO context_observation(owner,source,record_key,revision,kind,start_at,end_at,precision,latitude,longitude,radius,name,address,device,status,origin_group,details)
      SELECT $1,$2,x.record_key,$3,x.kind,x.start_at,x.end_at,x.precision,x.latitude,x.longitude,x.radius,x.name,x.address,x.device,x.status,x.origin_group,x.details
      FROM jsonb_to_recordset($4::jsonb) x(record_key text,kind text,start_at timestamptz,end_at timestamptz,precision text,latitude float8,longitude float8,radius float8,name text,address text,device text,status text,origin_group text,details jsonb)
      ON CONFLICT(source,record_key) DO UPDATE SET revision=excluded.revision,kind=excluded.kind,
        start_at=CASE WHEN excluded.status='cancelled' AND excluded.start_at IS NULL THEN context_observation.start_at ELSE excluded.start_at END,
        end_at=CASE WHEN excluded.status='cancelled' AND excluded.start_at IS NULL THEN context_observation.end_at ELSE excluded.end_at END,precision=excluded.precision,
        latitude=excluded.latitude,longitude=excluded.longitude,radius=excluded.radius,
        name=CASE WHEN excluded.status='cancelled' THEN coalesce(excluded.name,context_observation.name) ELSE excluded.name END,
        address=CASE WHEN excluded.status='cancelled' THEN coalesce(excluded.address,context_observation.address) ELSE excluded.address END,
        device=excluded.device,status=excluded.status,origin_group=excluded.origin_group,details=excluded.details
      WHERE (coalesce((excluded.details->>'sequence')::int,0),coalesce(excluded.details->>'modified','')) >=
        (coalesce((context_observation.details->>'sequence')::int,0),coalesce(context_observation.details->>'modified',''))
        AND NOT (context_observation.status='cancelled' AND excluded.status='active' AND (coalesce((excluded.details->>'sequence')::int,0),coalesce(excluded.details->>'modified','')) <=
          (coalesce((context_observation.details->>'sequence')::int,0),coalesce(context_observation.details->>'modified','')))
      RETURNING id,kind,start_at,end_at,precision,latitude,longitude,name,address,origin_group,status,details`, [owner, source.id, source.revision, JSON.stringify(rows)]);
    await tx.query(`UPDATE context_import SET coverage_start=(SELECT min(start_at) FROM context_observation WHERE source=$1),
      coverage_end=(SELECT max(coalesce(end_at,start_at)) FROM context_observation WHERE source=$1) WHERE id=$1`, [source.id]);
    await invalidateContext(tx, scope, [...previous, ...current]);
    summaries.push({ product: file.product, records: current.length, skipped: file.skipped, duplicate: false, sourceId:source.id });
  }
  return summaries;
}

export async function removeContextSource(owner: string, id: string) {
  return transaction(async (tx) => {
    const { rows: [source] } = await tx.query<Scope>("SELECT owner,scope,project,batch FROM context_import WHERE id=$1 AND owner=$2 AND state='active' FOR UPDATE", [id, owner]);
    if (!source) throw new BookError("CONTEXT_NOT_FOUND", "This context source is unavailable.", 404);
    const { rows } = await tx.query<StoredObservation>("SELECT id,kind,start_at,end_at,precision,latitude,longitude,name,address,origin_group,status,details FROM context_observation WHERE source=$1", [id]);
    // Drop private observations in the same transaction that dirties their affected windows.
    await tx.query("UPDATE context_import SET state='removed',revision=revision+1,coverage_start=NULL,coverage_end=NULL,updated_at=now() WHERE id=$1", [id]);
    await invalidateContext(tx, source, rows);
    await tx.query("DELETE FROM context_observation WHERE source=$1", [id]);
    return { removed: true };
  });
}

export async function readContextSources(owner: string, project: string) {
  if (!contextEnabled()) return [];
  const { rows } = await pool.query<{ id: string; scope: ContextScope; product: ContextProduct; format: string; coverage_start: Date | null; coverage_end: Date | null; records: number; batch_name: string | null; book_title:string|null; placed: number; changed: number; overlap_days:string[] }>(`SELECT c.id,c.scope,c.product,c.format,c.coverage_start,c.coverage_end,context_book.title AS book_title,
    (SELECT count(*)::int FROM context_observation o WHERE o.source=c.id) AS records,
    coalesce(outcomes.placed,0)::int AS placed,coalesce(outcomes.changed,0)::int AS changed,
    coalesce((SELECT array_agg(DISTINCT effective.day::text ORDER BY effective.day::text) FROM photo_capture_fact f JOIN asset a ON a.id=f.asset
      LEFT JOIN photo_place_decision local ON local.asset=a.id AND local.project=CASE WHEN c.project IS NOT NULL THEN c.project WHEN p.library_import THEN NULL ELSE p.id END
      LEFT JOIN photo_place_decision lib ON lib.asset=a.id AND lib.project IS NULL
      CROSS JOIN LATERAL(SELECT CASE WHEN local.capture_override THEN local.capture_day WHEN lib.capture_override THEN lib.capture_day ELSE f.local_day END AS day,
        CASE WHEN local.capture_override THEN local.capture_instant WHEN lib.capture_override THEN lib.capture_instant ELSE f.instant END AS instant) effective
      WHERE f.owner=c.owner AND a.deleted_at IS NULL AND a.state='ready' AND effective.day IS NOT NULL
        AND (c.batch IS NULL OR EXISTS(SELECT 1 FROM imported_photo_name n WHERE n.batch=c.batch AND n.asset=f.asset))
        AND (c.project IS NULL OR EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=c.project AND pa.asset=f.asset AND pa.included))
        AND (p.library_import OR EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.asset=f.asset AND pa.included))
        AND EXISTS(SELECT 1 FROM context_observation o WHERE o.source=c.id AND o.kind='stop' AND o.status='active' AND effective.instant BETWEEN o.start_at AND o.end_at)),ARRAY[]::text[]) AS overlap_days,
    nullif(array_to_string(b.archive_names,', '),'') AS batch_name FROM context_import c
    JOIN project p ON p.id=$2 AND p.owner=c.owner AND p.archived_at IS NULL AND NOT p.conversion_draft
    LEFT JOIN project context_book ON context_book.id=c.project AND context_book.owner=c.owner
    LEFT JOIN import_batch b ON b.id=c.batch AND b.owner=c.owner
    LEFT JOIN LATERAL (SELECT count(DISTINCT d.asset) FILTER(WHERE i.before_value IS NULL OR i.before_value->>'place_id' IS NULL) placed,
      count(DISTINCT d.asset) FILTER(WHERE i.before_value->>'place_id' IS NOT NULL AND i.before_value->>'place_id' IS DISTINCT FROM d.place_id::text) changed
      FROM context_observation o JOIN context_decision_dependency e ON e.observation=o.id
      JOIN photo_place_decision d ON d.id=e.decision AND d.owner=c.owner AND d.mode='automatic'
      LEFT JOIN LATERAL (SELECT ci.before_value FROM place_change_item ci JOIN place_change pc ON pc.id=ci.change_id
        WHERE ci.asset=d.asset AND pc.owner=d.owner AND pc.project IS NOT DISTINCT FROM d.project AND ci.after_value->'evidence' ? ('context:'||o.id::text)
        ORDER BY pc.created_at,pc.id LIMIT 1) i ON true
      WHERE o.source=c.id AND (p.library_import OR d.project=$2 OR d.project IS NULL AND EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=$2 AND pa.asset=d.asset AND pa.included))) outcomes ON true
    WHERE c.owner=$1 AND c.state='active' AND (p.library_import OR c.scope='library' OR c.project=$2 OR b.project=$2
      OR EXISTS(SELECT 1 FROM project_source_batch s WHERE s.project=$2 AND s.batch=c.batch AND s.owner=$1)) ORDER BY c.updated_at DESC,c.id`, [owner, project]);
  return rows.map((row) => ({ ...row, coverage_start: row.coverage_start?.toISOString() ?? null, coverage_end: row.coverage_end?.toISOString() ?? null }));
}

export async function readContextOverview(owner: string, project: string): Promise<ContextOverview | undefined> {
  if (!contextEnabled() || !await v2Owner(pool, owner)) return;
  const { rows: [book] } = await pool.query<{ library_import: boolean }>(`SELECT library_import FROM project
    WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT conversion_draft AND (library_import OR pipeline_version=2)`, [project, owner]);
  if (!book) return;
  const { rows: batches } = await pool.query<ContextOverview["batches"][number]>(`SELECT b.id,coalesce(nullif(array_to_string(b.archive_names,', '),''),'Upload · '||to_char(b.created_at,'DD Mon YYYY HH24:MI')) AS name,
    count(DISTINCT n.asset)::int AS photos FROM import_batch b JOIN imported_photo_name n ON n.batch=b.id
    WHERE b.owner=$1 AND b.canceled_at IS NULL AND ($3 OR b.project=$2 OR EXISTS(SELECT 1 FROM project_source_batch s WHERE s.batch=b.id AND s.project=$2 AND s.owner=$1))
    GROUP BY b.id ORDER BY b.created_at DESC,b.id LIMIT 100`, [owner, project, book.library_import]);
  const { rows: uploads } = await pool.query<ContextOverview["uploads"][number]>(`SELECT id,name,context_result AS result FROM upload_session
    WHERE owner=$1 AND project=$2 AND context_result IS NOT NULL ORDER BY updated_at DESC,id LIMIT 12`, [owner, project]);
  const sources=await readContextSources(owner,project);
  const {rows:[work]}=await pool.query<{checking:boolean}>(`SELECT EXISTS(SELECT 1 FROM place_resolution_window w
    JOIN processing_task t ON t.kind='resolve_places' AND t.input_key=w.id::text
    WHERE w.owner=$1 AND w.requested_version>w.completed_version AND t.state IN ('pending','running')
      AND ($3 OR w.project=$2 OR w.project IS NULL AND EXISTS(SELECT 1 FROM place_resolution_input i JOIN project_asset pa
        ON pa.asset=i.asset AND pa.project=$2 AND pa.included WHERE i.window_id=w.id))) AS checking`,[owner,project,book.library_import]);
  const active=new Set(sources.map((source)=>source.id));
  return { library: book.library_import,checking:work.checking, batches, uploads:uploads.map((upload)=>{
    const linked=upload.result.sources.filter((source)=>source.records>0);
    return upload.result.status==="ready" && linked.length>0 && linked.every((source)=>source.sourceId ? !active.has(source.sourceId) : !sources.some((s)=>s.product===source.product))
      ? {...upload,result:{...upload.result,status:"removed"}} : upload;
  }), sources };
}
