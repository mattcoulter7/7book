import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {spawn,type ChildProcess} from "node:child_process";
import {mkdir,writeFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {activateContextFiles} from "@7book/domain/context-source";
import {contextHash} from "@7book/domain/context-types";
import {parseContextFile} from "@7book/domain/context-parsers";
import {beginContextReceipt,confirmContextReceipt,readContextReceipt,registerContextTransfer,expediteContextUpload} from "@7book/domain/account-context-import";
import {lockOwnerContext} from "@7book/domain/context-epoch";
import {storagePath} from "@7book/storage";

async function until<T>(read:()=>Promise<T>,pass:(value:T)=>boolean,message:string,timeout=120_000,interval=100){
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await read();if(pass(value))return value;await delay(interval);}
  throw new Error(message);
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v23_e2e");
  const owner=randomUUID(),second=randomUUID(),receipt=randomUUID(),small=randomUUID(),file=randomUUID(),population=1600;
  const calendar=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:recovery-booking","DTSTART:20250201T010000Z","DTEND:20250201T020000Z","LOCATION:Fixture bakery","END:VEVENT","END:VCALENDAR"].join("\r\n");
  const raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await mkdir(storagePath("uploads"),{recursive:true});
  const path=storagePath(`uploads/${file}`);await writeFile(path,calendar);
  const parsed=await parseContextFile("calendar",path,"Calendar.ics",contextHash("worker-recovery"));assert.equal(parsed.observations.length,1);
  await transaction(async tx=>{
    for(const account of [owner,second]){
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-worker-recovery',$1::uuid::text,'Worker fixture',true)",[account]);
      await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[account]);
    }
    await tx.query(`INSERT INTO asset(owner,sha256,original_key,bytes,name,width,height,state)
      SELECT $1::uuid,md5($1::uuid::text||n::text)||md5(n::text||$1::uuid::text),$1::uuid::text||'/'||n::text,100,n::text,4000,3000,'ready' FROM generate_series(1,$2::int) n`,[owner,population]);
    await tx.query(`INSERT INTO photo_capture_fact(owner,asset,local_day,instant,local_time,fingerprint)
      SELECT owner,id,'2025-02-01'::date,'2025-02-01T01:30:00Z'::timestamptz,'2025-02-01T12:30:00',sha256::text FROM asset WHERE owner=$1`,[owner]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) SELECT id,2,$2,'{}',$3 FROM asset WHERE owner=$1`,[owner,raw,normalizeMetadata(raw)]);
    await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[receipt,owner,{scope:"library",products:["calendar"],activity:false}]);
    await activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt},[{...parsed,path:"Calendar.ics",fingerprint:contextHash(calendar)}]);
  });
  await beginContextReceipt(second,{request:small,files:1});await registerContextTransfer(second,small,file,"Calendar.ics",Buffer.byteLength(calendar));await expediteContextUpload(file);
  const pending=async()=>(await pool.query<{n:number}>("SELECT count(*)::int AS n FROM context_receipt_backfill WHERE receipt=$1",[receipt])).rows[0].n;
  assert.equal(await pending(),population);
  const task=async()=>(await pool.query<{id:string;state:string}>("SELECT id,state FROM processing_task WHERE kind='context_import' AND input_key=$1",[`backfill:${receipt}`])).rows[0];
  let worker:ChildProcess|undefined,locked=false;
  const lock=await pool.connect();
  const start=()=>{worker=spawn(process.execPath,["--import","tsx","apps/worker/main.ts"],{env:process.env,stdio:["ignore","ignore","ignore"],windowsHide:true});};
  async function stop(){if(worker&&worker.exitCode===null){const closed=new Promise<void>(resolve=>worker!.once("exit",()=>resolve()));worker.kill("SIGKILL");await closed;}worker=undefined;}
  try{
    start();
    await until(pending,n=>n<population&&n>0,"Worker did not complete a partial backfill page");
    await lock.query("BEGIN");locked=true;await lockOwnerContext(lock,owner);
    const remaining=await pending();assert.ok(remaining>0&&remaining<population);
    await until(task,t=>t?.state==="running","Worker did not claim the next page");
    const inspected=await until(()=>readContextReceipt(second,small),r=>r.products.some(p=>p.records===1),"Unrelated owner inspection starved");
    await confirmContextReceipt(second,{receipt:small,inspection:inspected.inspection,scope:"library",products:["calendar"],activity:false});
    await until(()=>readContextReceipt(second,small),r=>r.state==="active"&&!r.checking,"Unrelated owner activation starved");
    await stop();await lock.query("ROLLBACK");locked=false;
    assert.equal(await pending(),remaining,"Uncommitted page changed after worker interruption");
    const interrupted=await task();assert.equal(interrupted.state,"running");
    // Reproduce an expired crashed-process lease without waiting its full timeout.
    await pool.query("UPDATE processing_task SET lease_until=now()-interval '1 second' WHERE id=$1 AND state='running'",[interrupted.id]);
    start();await until(pending,n=>n===0,"Restart did not complete remaining pages",240_000);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_receipt_member WHERE receipt=$1",[receipt])).rows[0].n,population);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM place_resolution_input WHERE owner=$1",[owner])).rows[0].n,population);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=ANY($1::uuid[])",[[owner,second]])).rows[0].n,0);
    console.log(JSON.stringify({owner,second,population,completedBeforeCrash:population-remaining,remainingAtCrash:remaining,unrelatedOwnerCompleted:true,recovered:true,contextAssessmentRows:0}));
  }finally{if(locked)await lock.query("ROLLBACK");lock.release();await stop();}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
