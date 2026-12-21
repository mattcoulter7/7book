import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,stat,writeFile} from "node:fs/promises";
import {pool,transaction} from "@7book/db";
import {storagePath} from "@7book/storage";
import {beginContextReceipt,cancelContextReceipt,confirmContextReceipt,readContextReceipt,registerContextTransfer,runContextImportTask} from "@7book/domain/account-context-import";
import {readContextSources} from "@7book/domain/context-source";
import type {IngestionTask} from "@7book/domain/task-state";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT="1";
  const owner=randomUUID();
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-recovery',$1::uuid::text,'Recovery fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
  });
  await mkdir(storagePath("uploads"),{recursive:true});
  const calendar=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:recovery-1","DTSTART:20250201T010000Z","DTEND:20250201T020000Z","LOCATION:Fixture bakery","END:VEVENT","END:VCALENDAR"].join("\r\n");
  async function run(key:string){
    const {rows:[task]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes',attempt=attempt+1
      WHERE kind='context_import' AND input_key=$1 AND state='pending' RETURNING *`,[key]);
    assert.ok(task,key);await runContextImportTask(task,new AbortController().signal);
  }
  async function begin(files:number){
    const request=randomUUID();
    await Promise.all([beginContextReceipt(owner,{request,files}),beginContextReceipt(owner,{request,files})]);
    await assert.rejects(beginContextReceipt(owner,{request,files:files+1}),{code:"CONTEXT_CHANGED"});
    return request;
  }
  async function stage(receipt:string,name:string,content:string,partial=false){
    const upload=randomUUID();
    await registerContextTransfer(owner,receipt,upload,name,Buffer.byteLength(content));
    const path=storagePath(`uploads/${upload}`);
    if(partial){
      await writeFile(path,content.slice(0,20));await run(`inspect:${upload}`);
      assert.equal((await readContextReceipt(owner,receipt)).files.find(file=>file.id===upload)?.state,"transferring");
    }
    await writeFile(path,content);await run(`inspect:${upload}`);
    await assert.rejects(stat(path),{code:"ENOENT"});
    return upload;
  }
  async function consent(receipt:string){
    const inspected=await readContextReceipt(owner,receipt);
    return {receipt,inspection:inspected.inspection,scope:"library" as const,products:["calendar" as const],activity:false};
  }
  const first=await begin(1);
  await assert.rejects(registerContextTransfer(owner,first,randomUUID(),"unsupported.exe",10),{code:"CONTEXT_FILE"});
  await assert.rejects(registerContextTransfer(owner,first,randomUUID(),"Calendar.ics",Number.MAX_SAFE_INTEGER),{code:"CONTEXT_FILE"});
  await stage(first,"Calendar.ics",calendar,true);
  const approved=await consent(first);
  await Promise.all([confirmContextReceipt(owner,approved),confirmContextReceipt(owner,approved)]);
  await assert.rejects(confirmContextReceipt(owner,{...approved,activity:true}),{code:"CONTEXT_CHANGED"});
  await run(`activate:${first}`);
  const active=await readContextReceipt(owner,first);
  assert.equal(active.state,"active");assert.equal(active.credits,0);
  const sources=await readContextSources(owner,null);
  assert.equal(sources.length,1);

  const replacement=await begin(2);
  await stage(replacement,"Calendar.ics","broken replacement");
  const beforeSecondPart=await consent(replacement);
  await assert.rejects(confirmContextReceipt(owner,beforeSecondPart),{code:"CONTEXT_CHANGED"});
  await stage(replacement,"Takeout-002.zip","not a ZIP archive");
  const failed=await readContextReceipt(owner,replacement);
  assert.equal(failed.files.length,2);assert.ok(failed.files.every(file=>file.state==="unsupported"));
  await assert.rejects(confirmContextReceipt(owner,await consent(replacement)),{code:"CONTEXT_CHANGED"});
  await cancelContextReceipt(owner,replacement);
  assert.equal((await readContextReceipt(owner,replacement)).state,"canceled");
  await assert.rejects(confirmContextReceipt(owner,beforeSecondPart),{code:"CONTEXT_NOT_FOUND"});
  assert.deepEqual(await readContextSources(owner,null),sources);

  const canceled=await begin(1);
  const upload=randomUUID(),path=storagePath(`uploads/${upload}`);
  await registerContextTransfer(owner,canceled,upload,"Calendar.ics",Buffer.byteLength(calendar));
  await writeFile(path,calendar.slice(0,20));
  await cancelContextReceipt(owner,canceled);
  await assert.rejects(stat(path),{code:"ENOENT"});
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE kind='context_import' AND input_key=$1",[`inspect:${upload}`])).rows[0].state,"canceled");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,0);
  console.log(JSON.stringify({owner,duplicateRequest:true,partialResume:true,dualConfirmation:true,unsupportedAndOversized:true,corruptSplit:true,previousGrantRetained:true,preActivationCancel:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
