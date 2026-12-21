import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,writeFile,stat} from "node:fs/promises";
import {pool,transaction} from "@7book/db";
import {storagePath} from "@7book/storage";
import {createProject} from "@7book/domain/projects";
import {beginContextReceipt,registerContextTransfer,confirmContextReceipt,prepareContextPromotion,readContextReceipt,runContextImportTask} from "@7book/domain/account-context-import";
import {contextRemovalImpact,removeContextGrants,readContextSources} from "@7book/domain/context-source";
import type {IngestionTask} from "@7book/domain/task-state";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT="1";
  const owner=randomUUID(),foreign=randomUUID();
  for(const person of [owner,foreign])await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-grants',$1::uuid::text,'Grant fixture',true)",[person]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[person]);
  });
  const book=await createProject(owner,{title:"Restricted"});
  const calendar=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:private-fixture-event","DTSTART:20250201T010000Z","DTEND:20250201T020000Z","LOCATION:Private fixture marker","END:VEVENT","END:VCALENDAR"].join("\r\n");
  async function run(key:string){
    const {rows:[task]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes',attempt=attempt+1
      WHERE kind='context_import' AND input_key=$1 AND state='pending' RETURNING *`,[key]);
    assert.ok(task,key);await runContextImportTask(task,new AbortController().signal);
  }
  async function inspect(person:string,project?:string){
    const receipt=randomUUID(),upload=randomUUID();
    await beginContextReceipt(person,{request:receipt,files:1,project});
    await registerContextTransfer(person,receipt,upload,"Calendar.ics",Buffer.byteLength(calendar));
    await mkdir(storagePath("uploads"),{recursive:true});await writeFile(storagePath(`uploads/${upload}`),calendar);
    await run(`inspect:${upload}`);await assert.rejects(stat(storagePath(`uploads/${upload}`)),{code:"ENOENT"});
    const staged=await readContextReceipt(person,receipt);assert.equal(staged.products[0].records,1);
    assert.ok(!JSON.stringify(staged).includes("Private fixture marker"));
    return staged;
  }
  async function confirm(person:string,staged:Awaited<ReturnType<typeof inspect>>,scope:"book"|"library"){
    await confirmContextReceipt(person,{receipt:staged.id,inspection:staged.inspection,scope,products:["calendar"],activity:false});
    await run(`activate:${staged.id}`);return readContextReceipt(person,staged.id);
  }
  const staged=await inspect(owner,book),restricted=await confirm(owner,staged,"book");
  const source=restricted.result!.sources[0].sourceId!;
  assert.equal(restricted.state,"active");assert.deepEqual((await readContextSources(owner,null)).map(s=>s.scope),["book"]);
  await assert.rejects(readContextReceipt(foreign,restricted.id),{code:"CONTEXT_NOT_FOUND"});
  await assert.rejects(contextRemovalImpact(pool,foreign,source,true),{code:"CONTEXT_NOT_FOUND"});
  await assert.rejects(prepareContextPromotion(foreign,source,randomUUID()),{code:"CONTEXT_NOT_FOUND"});
  const other=await confirm(foreign,await inspect(foreign),"library");
  assert.notEqual(other.result!.sources[0].sourceId,source);
  const promotion=randomUUID();await prepareContextPromotion(owner,source,promotion);
  assert.deepEqual((await readContextSources(owner,null)).map(s=>s.scope),["book"]);
  const broad=await confirm(owner,await readContextReceipt(owner,promotion),"library");
  assert.equal(broad.state,"active");assert.equal(broad.credits,0);
  const broadId=broad.result!.sources[0].sourceId!;
  const impact=await contextRemovalImpact(pool,owner,broadId,false);assert.equal(impact.remaining,1);
  await removeContextGrants(owner,broadId,false,impact.key);
  assert.deepEqual((await readContextSources(owner,null)).map(s=>s.scope),["book"]);
  await confirmContextReceipt(owner,{receipt:broad.id,inspection:broad.inspection,scope:"library",products:["calendar"],activity:false});
  assert.deepEqual((await readContextSources(owner,null)).map(s=>s.scope),["book"],"Retry cannot revive consent");
  const otherBook=await createProject(owner,{title:"Queued restricted grant"});
  const queued=await inspect(owner,otherBook);
  await confirmContextReceipt(owner,{receipt:queued.id,inspection:queued.inspection,scope:"book",products:["calendar"],activity:false});
  assert.equal((await readContextReceipt(owner,queued.id)).state,"confirmed");
  const all=await contextRemovalImpact(pool,owner,source,true);await removeContextGrants(owner,source,true,all.key);
  await run(`activate:${queued.id}`);
  assert.equal((await readContextReceipt(owner,queued.id)).state,"failed","Queued consent in another scope cannot revive an everywhere removal");
  assert.equal((await readContextSources(owner,null)).length,0);
  assert.equal((await readContextSources(foreign,null)).length,1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_observation WHERE owner=$1",[owner])).rows[0].n,0);
  console.log(JSON.stringify({owner,foreign,book,restricted:restricted.id,promotion,ownerIsolation:true,explicitPromotion:true,broadRemoval:true,staleRetryDenied:true,queuedOtherScopeDenied:true,rawPurged:true,removedEverywhere:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
