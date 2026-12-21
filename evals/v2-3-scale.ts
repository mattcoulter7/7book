import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {contextHash,observation} from "@7book/domain/context-types";
import {activateContextFiles} from "@7book/domain/context-source";
import {runContextBackfill,contextPublicationPending} from "@7book/domain/context-backfill";
import {createProject} from "@7book/domain/projects";
import {editLibrary} from "@7book/domain/library";
import type {IngestionTask} from "@7book/domain/task-state";
import {normalizeMetadata} from "@7book/clustering/metadata";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT="1";
  const large=process.argv.includes("--large"), owner=randomUUID(), receipt=randomUUID(), population=large?100_000:25_000, matching=650;
  const started=performance.now();
  const raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-scale',$1::uuid::text,'Scale fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    await tx.query(`INSERT INTO asset(owner,sha256,original_key,bytes,name,width,height,state)
      SELECT $1::uuid,md5($1::uuid::text||n::text)||md5(n::text||$1::uuid::text),$1::uuid::text||'/'||n::text,100,n::text,4000,3000,'ready' FROM generate_series(1,$2::int) n`,[owner,population]);
    await tx.query(`INSERT INTO photo_capture_fact(owner,asset,local_day,instant,local_time,fingerprint)
      SELECT owner,id,CASE WHEN name::int<=$2 THEN '2025-02-01'::date ELSE '2025-04-01'::date END,
      CASE WHEN name::int<=$2 THEN '2025-02-01 01:30Z'::timestamptz ELSE '2025-04-01 01:30Z'::timestamptz END,'2025-02-01T12:30:00',sha256::text
      FROM asset WHERE owner=$1`,[owner,matching]);
    await tx.query(`WITH fixture_assets AS MATERIALIZED (SELECT id,name FROM asset WHERE owner=$1)
      INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized)
      SELECT id,2,$2,'{}',$3 FROM fixture_assets WHERE name::int<=$4`,[owner,raw,normalizeMetadata(raw),matching]);
    await tx.query("INSERT INTO context_owner_epoch(owner,revision) VALUES($1,1)",[owner]);
  });
  const {rows:[affected]}=await pool.query<{id:string}>("SELECT id FROM asset WHERE owner=$1 AND name='650'",[owner]);
  const {rows:[unrelated]}=await pool.query<{id:string}>("SELECT id FROM asset WHERE owner=$1 AND name=$2",[owner,String(population)]);
  const coast=await createProject(owner,{title:"Affected"}),other=await createProject(owner,{title:"Unrelated"});
  await editLibrary(owner,coast,{op:"attach",assets:[affected.id]});await editLibrary(owner,other,{op:"attach",assets:[unrelated.id]});
  const projects=[{id:coast,affected:true},{id:other,affected:false}];
  for(let index=2;large&&index<50;index++){
    const id=await createProject(owner,{title:`Scale book ${index}`}),hit=index%2===0;
    await editLibrary(owner,id,{op:"attach",assets:[hit?affected.id:unrelated.id]});projects.push({id,affected:hit});
  }
  const beforeActivation=performance.now();
  await transaction(async tx=>{
    await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[receipt,owner,{scope:"library",products:["calendar"],activity:false}]);
    await activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt},[{product:"calendar",format:"ics",path:"Calendar.ics",
      fingerprint:contextHash("scale"),skipped:0,observations:[observation("plan","booking",{start:"2025-02-01T01:00:00Z",end:"2025-02-01T02:00:00Z",precision:"interval",name:"Branch"})]}]);
  });
  const activationMs=performance.now()-beforeActivation;
  const pending=async()=>(await pool.query<{n:number}>("SELECT count(*)::int AS n FROM context_receipt_backfill WHERE receipt=$1",[receipt])).rows[0].n;
  assert.equal(await pending(),matching);
  const {rows:oracle}=await pool.query<{n:number}>(`SELECT a.name::int AS n FROM context_receipt_member m JOIN asset a ON a.id=m.asset
    WHERE m.receipt=$1 ORDER BY a.name::int`,[receipt]);
  assert.deepEqual(oracle.map(row=>row.n),Array.from({length:matching},(_,index)=>index+1));
  for(const project of projects)assert.equal(await transaction(tx=>contextPublicationPending(tx,owner,project.id)),project.affected);
  async function claim(expired=false){
    return (await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),
      lease_until=now()+CASE WHEN $2 THEN interval '-1 second' ELSE interval '5 minutes' END,attempt=attempt+1
      WHERE input_key=$1 AND kind='context_import' RETURNING *`,[`backfill:${receipt}`,expired])).rows[0];
  }
  const beforeBackfill=performance.now();
  await runContextBackfill(await claim(true),receipt);assert.equal(await pending(),matching);
  await runContextBackfill(await claim(),receipt);assert.equal(await pending(),matching-256);
  // Replaying a stale lease after the first completed chunk cannot consume the next one.
  const old=await claim();await runContextBackfill(old,receipt);assert.equal(await pending(),matching-512);
  await runContextBackfill(old,receipt);assert.equal(await pending(),matching-512);
  await runContextBackfill(await claim(),receipt);assert.equal(await pending(),0);
  const backfillMs=performance.now()-beforeBackfill;
  const {rows:[count]}=await pool.query<{n:number}>(`WITH fixture_assets AS MATERIALIZED (SELECT id,name FROM asset WHERE owner=$1)
    SELECT count(*)::int AS n FROM place_resolution_input i JOIN fixture_assets a ON a.id=i.asset
    WHERE i.owner=$1 AND a.name::int<=$2`,[owner,matching]);assert.equal(count.n,matching);
  const {rows:[plan]}=await pool.query<{ "QUERY PLAN":unknown }>(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)
    SELECT asset FROM photo_capture_fact WHERE owner=$1 AND local_day BETWEEN '2025-01-30'::date AND '2025-02-03'::date`,[owner]);
  const queryPlan=JSON.stringify(plan["QUERY PLAN"]);assert.match(queryPlan,/capture_owner_day_time/);
  const untimed=randomUUID();
  await transaction(async tx=>{
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES($1,'vision','v23-scale','fixture',$2,0)`,[unrelated.id,{venueText:"Garden"}]);
    await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[untimed,owner,{scope:"library",products:["aliases"],activity:false}]);
    await activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt:untimed},[{product:"aliases",format:"json",path:"Labels.json",fingerprint:contextHash("scale-untimed"),skipped:0,observations:[observation("alias","garden",{name:"Market Garden"})]}]);
  });
  const {rows:labelMatches}=await pool.query<{asset:string}>("SELECT asset FROM context_receipt_member WHERE receipt=$1",[untimed]);
  assert.deepEqual(labelMatches.map(row=>row.asset),[unrelated.id]);
  const {rows:[credits]}=await pool.query<{n:number}>("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner]);assert.equal(credits.n,0);
  console.log(JSON.stringify({owner,population,matching,books:projects.length,affectedBooks:projects.filter(project=>project.affected).length,activationMs,backfillMs,totalMs:performance.now()-started,queuedAssets:count.n,assessmentRows:credits.n,exactMembers:true,untimedSubstring:true,expiredLeaseUnchanged:true,staleReplayUnchanged:true,unrelatedExportAllowed:true,queryPlan:plan["QUERY PLAN"]}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
