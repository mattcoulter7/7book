import { transaction, type Tx } from "@7book/db";
import { lockOwnerContext } from "./context-epoch";
import { schedulePlaceEvidence, scheduleRestoredBookEvidence } from "./place-work";
import { finishIngestionTask, lockIngestionTask, type IngestionTask } from "./task-state";
import {commitAutomaticPlaces,type AutomaticPlacePatch} from "./photo-placement";

type Member = { asset: string; project: string | null };

export async function recordContextWindows(tx: Tx, owner: string, receipt: string, windows: Set<string>) {
  if (!windows.size) return;
  await tx.query(`INSERT INTO context_receipt_window(receipt,window_id,requested_version)
    SELECT $1,id,requested_version FROM place_resolution_window WHERE owner=$2 AND id=ANY($3::uuid[])
    ON CONFLICT(receipt,window_id) DO UPDATE SET requested_version=excluded.requested_version`, [receipt, owner, [...windows]]);
}

/** Attribute coalesced changes to a receipt whose source contributed to the
 * winning or withdrawn automatic decision for that particular asset. */
export async function contextReceiptAttribution(tx:Tx,owner:string,window:string,patches:AutomaticPlacePatch[]){
  if(!patches.length)return new Map<string,string>();
  const {rows}=await tx.query<{asset:string;receipt:string}>(`WITH patches AS (
    SELECT * FROM jsonb_to_recordset($3::jsonb) p(asset uuid,evidence text[])
  ), possible AS (
    SELECT p.asset,r.id AS receipt,r.confirmed_at,
      max(CASE WHEN ('context:'||o.id::text)=ANY(p.evidence) THEN 2 ELSE 1 END) AS strength
    FROM context_receipt_window pending JOIN context_import_receipt r ON r.id=pending.receipt AND r.owner=$1 AND r.state='active'
    JOIN place_resolution_window w ON w.id=pending.window_id AND w.completed_version<pending.requested_version AND pending.requested_version<=w.requested_version
    JOIN context_receipt_member m ON m.receipt=r.id AND (m.project IS NULL OR m.project=w.project)
    JOIN patches p ON p.asset=m.asset
    JOIN context_receipt_observation changed ON changed.receipt=r.id
    JOIN context_observation o ON o.id=changed.observation AND o.owner=r.owner
    WHERE pending.window_id=$2 AND (
      ('context:'||o.id::text)=ANY(p.evidence) OR EXISTS(
        SELECT 1 FROM photo_place_decision d JOIN context_decision_dependency dep ON dep.decision=d.id
        JOIN context_observation prior ON prior.id=dep.observation
        WHERE d.owner=r.owner AND d.asset=p.asset AND d.project IS NOT DISTINCT FROM w.project
          AND (prior.id=o.id OR prior.kind=o.kind AND prior.origin_group=o.origin_group)))
    GROUP BY p.asset,r.id,r.confirmed_at
  ) SELECT DISTINCT ON(asset) asset,receipt FROM possible ORDER BY asset,strength DESC,confirmed_at DESC,receipt`,
  [owner,window,JSON.stringify(patches.map(({asset,evidence})=>({asset,evidence})))]);
  return new Map(rows.map(({asset,receipt})=>[asset,receipt]));
}

export async function markContextWindows(tx:Tx,owner:string,windows:Set<string>){
  if(windows.size)await tx.query("UPDATE place_resolution_window SET context_requested_version=requested_version WHERE owner=$1 AND id=ANY($2::uuid[])",[owner,[...windows]]);
}

async function scheduleMembers(tx: Tx, owner: string, members: Member[]) {
  const windows = new Set<string>();
  for (const [project, rows] of Map.groupBy(members, (row) => row.project))
    for (const window of await schedulePlaceEvidence(tx, owner, [...new Set(rows.map(({asset})=>asset))], true, project)) windows.add(window);
  await markContextWindows(tx,owner,windows);
  return windows;
}

export async function scheduleContextMembers(tx: Tx, owner: string, members: Member[], receipt?: string) {
  if(receipt&&members.length)await tx.query(`INSERT INTO context_receipt_member(receipt,asset,project)
    SELECT $1,m.asset,m.project FROM jsonb_to_recordset($2::jsonb) m(asset uuid,project uuid) ON CONFLICT DO NOTHING`,[receipt,JSON.stringify(members)]);
  if (!receipt || members.length <= 500) return scheduleMembers(tx, owner, members);
  await tx.query(`INSERT INTO context_receipt_backfill(receipt,owner,asset,project)
    SELECT $1,$2,m.asset,m.project FROM jsonb_to_recordset($3::jsonb) m(asset uuid,project uuid) ON CONFLICT DO NOTHING`,
  [receipt,owner,JSON.stringify(members)]);
  await tx.query(`INSERT INTO processing_task(kind,input_key,payload,owner) VALUES('context_import',$1,
    jsonb_build_object('receipt',$2::uuid,'backfill',true),$3) ON CONFLICT(kind,input_key) DO NOTHING`, [`backfill:${receipt}`,receipt,owner]);
  return new Set<string>();
}

export async function runContextBackfill(task: IngestionTask, receipt: string) {
  await transaction(async (tx) => {
    const {rows:[record]} = await tx.query<{owner:string;state:string}>(`SELECT r.owner,r.state FROM context_import_receipt r
      JOIN app_profile a ON a.id=r.owner AND a.enabled WHERE r.id=$1
      AND NOT EXISTS(SELECT 1 FROM account_data_request d WHERE d.owner=r.owner AND d.kind='close' AND d.state='requested')`,[receipt]);
    if (!record || record.state !== "active") {
      if (await lockIngestionTask(tx,task)) {
        await tx.query("DELETE FROM context_receipt_backfill WHERE receipt=$1",[receipt]);
        await finishIngestionTask(tx,task);
      }
      return;
    }
    await lockOwnerContext(tx,record.owner);
    if (!await lockIngestionTask(tx,task) || !(await tx.query("SELECT 1 FROM processing_task WHERE id=$1 AND lease_until>now()",[task.id])).rowCount) return;
    const {rows:members} = await tx.query<Member>(`SELECT asset,project FROM context_receipt_backfill
      WHERE receipt=$1 AND owner=$2 ORDER BY asset,project NULLS FIRST LIMIT 256`,[receipt,record.owner]);
    await recordContextWindows(tx,record.owner,receipt,await scheduleMembers(tx,record.owner,members));
    await tx.query(`DELETE FROM context_receipt_backfill b USING jsonb_to_recordset($2::jsonb) m(asset uuid,project uuid)
      WHERE b.receipt=$1 AND b.asset=m.asset AND b.project IS NOT DISTINCT FROM m.project`,[receipt,JSON.stringify(members)]);
    if ((await tx.query("SELECT 1 FROM context_receipt_backfill WHERE receipt=$1 LIMIT 1",[receipt])).rowCount) {
      await tx.query(`UPDATE processing_task SET state='pending',available_at=now(),dispatched_at=NULL,
        attempt=0,lease_until=NULL,lease_token=NULL WHERE id=$1`,[task.id]);
    } else await finishIngestionTask(tx,task);
  });
}

export async function contextPublicationPending(tx: Tx, owner: string, project: string) {
  return Boolean((await tx.query(`SELECT 1 FROM project_asset pa WHERE pa.project=$1 AND pa.owner=$2 AND pa.included AND (
    EXISTS(SELECT 1 FROM context_receipt_backfill b WHERE b.owner=pa.owner AND b.asset=pa.asset AND (b.project IS NULL OR b.project=pa.project))
    OR EXISTS(SELECT 1 FROM place_resolution_window w JOIN place_resolution_input i ON i.window_id=w.id AND i.asset=pa.asset
      WHERE w.owner=pa.owner AND w.completed_version<w.context_requested_version)
    OR EXISTS(SELECT 1 FROM place_resolution_window w JOIN book_place_resolution_input i ON i.window_id=w.id AND i.asset=pa.asset AND i.project=pa.project
      WHERE w.owner=pa.owner AND w.completed_version<w.context_requested_version)
    OR EXISTS(SELECT 1 FROM processing_task t WHERE t.kind='context_import' AND t.state IN ('pending','running')
      AND t.input_key IN ('membership:'||pa.asset::text||':library','membership:'||pa.asset::text||':'||pa.project::text))) LIMIT 1`,[project,owner])).rowCount);
}

export async function runContextMembership(task:IngestionTask,owner:string,asset:string,project:string|null) {
  await transaction(async tx=>{
    await lockOwnerContext(tx,owner);
    if(!await lockIngestionTask(tx,task) || !(await tx.query("SELECT 1 FROM processing_task WHERE id=$1 AND lease_until>now()",[task.id])).rowCount)return;
    const active=await tx.query(`SELECT 1 FROM context_import c JOIN app_profile a ON a.id=c.owner AND a.enabled
      JOIN asset photo ON photo.owner=c.owner AND photo.id=$2 AND photo.state='ready' AND photo.deleted_at IS NULL AND photo.processing_canceled_at IS NULL
      WHERE c.owner=$1 AND c.state='active' AND NOT EXISTS(SELECT 1 FROM account_data_request r WHERE r.owner=c.owner AND r.kind='close' AND r.state='requested')
      AND (c.scope='library' OR c.project=$3 OR c.scope='batch' AND EXISTS(SELECT 1 FROM imported_photo_name n WHERE n.asset=$2 AND n.batch=c.batch)) LIMIT 1`,
      [owner,asset,project]);
    if(active.rowCount){
      const windows=project?await scheduleRestoredBookEvidence(tx,owner,project,[asset]):await schedulePlaceEvidence(tx,owner,[asset],true);
      await markContextWindows(tx,owner,windows);
    }
    await finishIngestionTask(tx,task);
  });
}

/** An operator can withdraw an attributed automatic result while context
 * writes are paused. Every page rechecks the exact decision revision, then
 * uses the shared placement projection and queues fresh permitted evidence. */
async function rollbackCandidates(tx:Tx,owner:string,receipt:string){
  if(!(await tx.query("SELECT 1 FROM context_import_receipt WHERE id=$1 AND owner=$2",[receipt,owner])).rowCount)throw new Error("Receipt unavailable for this owner");
  return (await tx.query<{asset:string;project:string|null;expectedRevision:string;fingerprint:string;eligibleTotal:number}>(`WITH latest AS (
    SELECT DISTINCT ON(c.project,i.asset) c.project,i.asset,i.after_revision
    FROM context_receipt_change r JOIN place_change c ON c.id=r.change_id AND c.owner=$1
    JOIN place_change_item i ON i.change_id=r.change_id AND i.asset=r.asset WHERE r.receipt=$2
    ORDER BY c.project,i.asset,c.created_at DESC,c.id DESC
  ) SELECT l.asset,l.project,l.after_revision::text AS "expectedRevision",f.fingerprint,count(*) OVER()::int AS "eligibleTotal"
    FROM latest l JOIN photo_place_decision d ON d.owner=$1 AND d.asset=l.asset AND d.project IS NOT DISTINCT FROM l.project AND d.revision=l.after_revision
    JOIN photo_capture_fact f ON f.asset=l.asset AND f.owner=$1
    WHERE d.mode='automatic' OR d.source='context-conflict' ORDER BY l.project NULLS FIRST,l.asset LIMIT 256`,[owner,receipt])).rows;
}

export async function retractContextReceiptPage(owner:string,receipt:string,apply:boolean){
  return transaction(async tx=>{
    await lockOwnerContext(tx,owner);
    const candidates=await rollbackCandidates(tx,owner,receipt);
    const {rows:[counts]}=await tx.query<{attributed:number;deltas:number}>(`SELECT
      (SELECT count(*)::int FROM context_receipt_change WHERE receipt=$1) AS attributed,
      (SELECT count(*)::int FROM context_receipt_delta WHERE receipt=$1) AS deltas`,[receipt]);
    const eligibleTotal=candidates[0]?.eligibleTotal??0;
    if(!apply)return {...counts,eligibleTotal,eligiblePage:candidates.length,retracted:0};
    if(!(await tx.query("SELECT 1 FROM service_setting WHERE key='v23_context_writes_disabled' AND value='true'::jsonb")).rowCount)
      throw new Error("Pause context writes before retracting an attributed result");
    if(!counts.attributed&&counts.deltas)throw new Error("This older receipt has no decision revision attribution; review its affected changes before any withdrawal");
    let retracted=0;
    for(const [project,items] of Map.groupBy(candidates,item=>item.project)){
      const patches=items.map(({asset,expectedRevision,fingerprint})=>({asset,expectedRevision,fingerprint,place:null,evidence:[],rule:"context-rollback"}));
      const changed=await commitAutomaticPlaces(tx,owner,patches,async()=>true,project,{revocation:true})??[];
      retracted+=changed.length;
      await scheduleContextMembers(tx,owner,changed.map(asset=>({asset,project})));
    }
    return {...counts,eligibleTotal,eligiblePage:candidates.length,retracted};
  });
}
