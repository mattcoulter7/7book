import { createHash } from "node:crypto";
import { lock } from "@7book/ai";
import type { Tx } from "@7book/db";
import { hosted } from "./credits";

const curationSuffix = ":memory-curation1:prep" + lock.preprocessingVersion;
export const curationVersion = (process.env.COMPARISON_ROUTE_VERSION || lock.vision.digest) + curationSuffix;
const priorCurationVersions = (process.env.COMPARISON_COMPATIBLE_ROUTE_VERSIONS ?? "").split(",")
  .map((provider) => provider.trim()).filter(Boolean).map((provider) => provider + curationSuffix);

export async function curationInputs(db: Pick<Tx, "query">, memories: readonly string[]) {
  const { rows } = await db.query<{ memory: string; id: string; thumbnail: string; checksum: string; pick_count: number }>(`SELECT m.id AS memory,a.id,
    t.storage_key AS thumbnail,t.checksum,m.pick_count FROM memory m
    JOIN project p ON p.id=m.project AND p.archived_at IS NULL
    JOIN app_profile actor ON actor.id=p.owner AND actor.enabled
    JOIN memory_asset ma ON ma.memory=m.id AND NOT ma.excluded
    JOIN project_asset pa ON pa.project=m.project AND pa.asset=ma.asset AND pa.owner=p.owner AND pa.included
    JOIN asset a ON a.id=ma.asset AND a.owner=p.owner AND a.state='ready'
      AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    JOIN asset_derivative t ON t.asset=a.id AND t.purpose='thumb' AND t.preprocess_version=$2
    WHERE m.id=ANY($1::uuid[]) AND m.included AND (
      NOT $3 OR EXISTS (
        SELECT 1 FROM asset_derivative d JOIN photo_processing_request r
          ON r.owner=p.owner AND r.asset=a.id AND r.checksum=d.checksum AND r.state='consumed'
        WHERE d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$2
      )
    ) ORDER BY m.id,a.id`, [memories, lock.preprocessingVersion, hosted]);
  const groups=Map.groupBy(rows,row=>row.memory);
  return new Map(memories.map(memory=>[memory,curationFingerprint((groups.get(memory)??[]).map(({memory:_memory,...row})=>row))]));
}

export async function curationInput(db: Pick<Tx,"query">, memory: string) {
  return (await curationInputs(db,[memory])).get(memory)!;
}

function curationFingerprint(rows: { id:string; thumbnail:string; checksum:string; pick_count:number }[]) {
  const pickCount = rows[0]?.pick_count ?? 7;
  const photos = rows.map(({ id, checksum }) => [id, checksum]);
  const compatibleSnapshots = [...new Set([curationVersion, ...priorCurationVersions])].map((route) => {
    const version = pickCount === 7 ? route : `${route}:picks${pickCount}`;
    return createHash("sha256").update(JSON.stringify([version, photos])).digest("hex");
  });
  return { rows, snapshot: compatibleSnapshots[0], compatibleSnapshots, pickCount };
}

export async function savedCurations(tx: Tx, inputs: readonly { memory: string; snapshot: string }[]) {
  const { rows } = await tx.query<{ memory:string; scores: Record<string, number> }>(`SELECT c.memory,c.scores
    FROM memory_curation c JOIN jsonb_to_recordset($1::jsonb) AS requested(memory uuid,snapshot text)
      ON requested.memory=c.memory AND requested.snapshot=c.snapshot`, [JSON.stringify(inputs)]);
  return new Map(rows.map(row=>[row.memory,new Map(Object.entries(row.scores))]));
}
export async function savedCuration(tx: Tx, memory: string, snapshot: string) {
  return (await savedCurations(tx,[{memory,snapshot}])).get(memory);
}

export async function queueCuration(tx: Tx, memory: string, project: string, input: Awaited<ReturnType<typeof curationInput>>, cached: boolean) {
  const key = memory + ":" + input.snapshot;
  await tx.query(`UPDATE processing_task SET state='canceled',lease_token=NULL,lease_until=NULL
    WHERE kind='suggest' AND payload ? 'snapshot' AND payload->>'memory'=$1
      AND state IN ('pending','running','blocked') AND (input_key<>$2 OR $3)`, [memory, key, input.rows.length < 2]);
  if (cached || input.rows.length < 2) return;
  await tx.query(`INSERT INTO processing_task(kind,input_key,payload,owner,max_attempts,available_at)
    SELECT 'suggest',$1,$2,owner,3,now()+interval '30 seconds' FROM project WHERE id=$3
    ON CONFLICT (kind,input_key) DO UPDATE SET state='pending',attempt=0,error=NULL,available_at=excluded.available_at,
      dispatched_at=NULL WHERE processing_task.state IN ('canceled','done')`,
  [key, { memory, project, snapshot: input.snapshot }, project]);
}
