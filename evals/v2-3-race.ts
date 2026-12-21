import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {createProject} from "@7book/domain/projects";
import {editLibrary} from "@7book/domain/library";
import {activateContextFiles} from "@7book/domain/context-source";
import {contextHash,observation} from "@7book/domain/context-types";
import {schedulePlaceEvidence} from "@7book/domain/place-work";
import {runContextMembership,contextPublicationPending} from "@7book/domain/context-backfill";
import type {IngestionTask} from "@7book/domain/task-state";

async function exercise(activationFirst:boolean){
  const owner=randomUUID(),asset=randomUUID(),receipt=randomUUID();
  const raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-race',$1::uuid::text,'Race fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,'Race photo',4000,3000,'ready')",[asset,owner,contextHash(asset)]);
    await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
    await schedulePlaceEvidence(tx,owner,[asset]);
  });
  const book=await createProject(owner,{title:"Race book"});
  await pool.query("INSERT INTO context_import_receipt(id,owner,origin_project,expected_files,state,confirmed_at,consent) VALUES($1,$2,$3,1,'confirmed',now(),$4)",[receipt,owner,book,{scope:"book",products:["calendar"],activity:false}]);
  const scoped=async()=>(await pool.query("SELECT 1 FROM book_place_resolution_input WHERE project=$1 AND asset=$2",[book,asset])).rowCount;
  const attach=()=>editLibrary(owner,book,{op:"attach",assets:[asset]});
  const activate=async(gate?:()=>Promise<void>)=>transaction(async tx=>{
    await activateContextFiles(tx,owner,book,null,{scope:"book",activity:false,receipt},[{product:"calendar",format:"ics",path:"Calendar.ics",fingerprint:contextHash("race"),skipped:0,
      observations:[observation("plan","race",{start:"2025-02-01T01:00:00Z",end:"2025-02-01T02:00:00Z",precision:"interval",name:"Branch X"})]}]);
    if(gate)await gate();
    await tx.query("UPDATE context_import_receipt SET state='active' WHERE id=$1",[receipt]);
  });
  let attachmentBeforeCommit=false;
  if(activationFirst){
    let scanned!:()=>void,release!:()=>void;
    const scan=new Promise<void>(resolve=>{scanned=resolve}),wait=new Promise<void>(resolve=>{release=resolve});
    const activation=activate(async()=>{scanned();await wait;});
    await scan;
    const attachment=attach();
    try{attachmentBeforeCommit=await Promise.race([attachment.then(()=>true),delay(250,false)]);if(attachmentBeforeCommit)assert.equal(await scoped(),0);}
    finally{release();}
    await Promise.all([activation,attachment]);
    if(attachmentBeforeCommit)assert.equal(await scoped(),0,"Activation scan preceded the attachment commit");
  }else{await attach();await activate();assert.equal(await scoped(),1);}
  const {rows:[task]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
    WHERE kind='context_import' AND input_key=$1 RETURNING *`,[`membership:${asset}:${book}`]);
  assert.ok(task);assert.ok(await transaction(tx=>contextPublicationPending(tx,owner,book)));
  await runContextMembership(task,owner,asset,book);
  assert.equal(await scoped(),1);
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1",[task.id])).rows[0].state,"done");
  return {owner,book,activationFirst,attachmentBeforeCommit,scopeRecovered:true};
}
async function readinessRace(){
  const owner=randomUUID(),asset=randomUUID(),receipt=randomUUID();
  const raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-race',$1::uuid::text,'Readiness race',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,'In-flight photo',4000,3000,'queued')",[asset,owner,contextHash(asset)]);
    await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
    await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'confirmed',now(),$3)",[receipt,owner,{scope:"library",products:["calendar"],activity:false}]);
  });
  let scanned!:()=>void,release!:()=>void;
  const scan=new Promise<void>(resolve=>{scanned=resolve}),wait=new Promise<void>(resolve=>{release=resolve});
  const activation=transaction(async tx=>{
    await activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt},[{product:"calendar",format:"ics",path:"Calendar.ics",fingerprint:contextHash("ready race"),skipped:0,
      observations:[observation("plan","race",{start:"2025-02-01T01:00:00Z",end:"2025-02-01T02:00:00Z",precision:"interval",name:"Branch X"})]}]);
    scanned();await wait;await tx.query("UPDATE context_import_receipt SET state='active' WHERE id=$1",[receipt]);
  });
  await scan;
  try{
    await transaction(async tx=>{
      await tx.query("UPDATE asset SET state='ready' WHERE id=$1",[asset]);
      await schedulePlaceEvidence(tx,owner,[asset]);
    });
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_receipt_member WHERE receipt=$1",[receipt])).rows[0].n,0);
  }finally{release();}
  await activation;
  const {rows:[task]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
    WHERE kind='context_import' AND input_key=$1 RETURNING *`,[`membership:${asset}:library`]);
  assert.ok(task);await runContextMembership(task,owner,asset,null);
  const {rows:[window]}=await pool.query<{requested_version:string;context_requested_version:string}>(`SELECT w.requested_version,w.context_requested_version FROM place_resolution_input i
    JOIN place_resolution_window w ON w.id=i.window_id WHERE i.owner=$1 AND i.asset=$2`,[owner,asset]);
  assert.equal(window.context_requested_version,window.requested_version);
  return {owner,asset,readyBetweenScanAndCommit:true,contextWorkRecovered:true};
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT="1";
  console.log(JSON.stringify({races:[await exercise(true),await exercise(false),await readinessRace()]}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
