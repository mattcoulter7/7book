import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,writeFile,stat} from "node:fs/promises";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {storagePath} from "@7book/storage";
import {createBookFromPhotos,createProject} from "@7book/domain/projects";
import {editBook,readBook} from "@7book/domain/books";
import {effectivePhotoPlacement} from "@7book/domain/place-day";
import {changePhotoPlacement,commitAutomaticPlaces} from "@7book/domain/photo-placement";
import {schedulePlaceEvidence} from "@7book/domain/place-work";
import {lockOwnerContext} from "@7book/domain/context-epoch";
import {contextHash} from "@7book/domain/context-types";
import {beginContextReceipt,registerContextTransfer,confirmContextReceipt,prepareContextPromotion,readContextReceipt,runContextImportTask} from "@7book/domain/account-context-import";
import {contextRemovalImpact,removeContextGrants,readContextSources} from "@7book/domain/context-source";
import type {IngestionTask} from "@7book/domain/task-state";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");

  const owner=randomUUID(),foreign=randomUUID();
  for(const person of [owner,foreign])await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-grants',$1::uuid::text,'Grant fixture',true)",[person]);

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
  const automatic=randomUUID(),manual=randomUUID();
  const raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await transaction(async tx=>{
    for(const asset of [automatic,manual]){
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,'Grant fixture photo',4000,3000,'ready')",[asset,owner,contextHash(asset)]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
    }
    await schedulePlaceEvidence(tx,owner,[automatic,manual],true);
  });
  const proof=await createBookFromPhotos(owner,[automatic,manual],randomUUID());
  await changePhotoPlacement(owner,proof,{op:"namePlace",assets:[manual],place:{label:"My chosen place"},request:randomUUID()});
  const {rows:memberships}=await pool.query<{input_key:string}>(`SELECT input_key FROM processing_task WHERE owner=$1 AND kind='context_import' AND state='pending' AND input_key LIKE 'membership:%'`,[owner]);
  for(const task of memberships)await run(task.input_key);
  const before=await readBook(owner,proof);assert.ok(before&&!before.blocked,before?.issues.join(" "));
  const exported=await editBook(owner,proof,{op:"export",revision:before.book.revision,request:randomUUID(),manualReview:true,
    acceptResolution:true,expectedCover:before.cover?.id??null,expectedPreview:before.previewHash});
  const snapshot=async()=>(await pool.query(`SELECT s.scene,s.content_hash FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1`,[exported])).rows[0];
  const frozen=await snapshot();assert.ok(frozen);
  const manualDecision=async()=>(await pool.query("SELECT to_jsonb(d) AS decision FROM photo_place_decision d WHERE asset=$1 AND project=$2",[manual,proof])).rows[0];
  const protectedDecision=await manualDecision();assert.ok(protectedDecision);
  // A fresh explicit consent may reactivate the library snapshot. It now has
  // the same revocation identity as the separately granted book snapshot.
  const regranted=await confirm(owner,await inspect(owner),"library");
  assert.equal(regranted.result!.sources[0].sourceId,broadId);
  const {rows:identities}=await pool.query(`SELECT DISTINCT product,source_key,fingerprint FROM context_import WHERE id=ANY($1::uuid[])`,[[source,broadId]]);
  assert.equal(identities.length,1,"The two active grants must share the same everywhere revocation identity");
  const {rows:[observation]}=await pool.query<{id:string}>("SELECT id FROM context_observation WHERE source=$1",[broadId]);
  const {rows:[fact]}=await pool.query<{fingerprint:string}>("SELECT fingerprint FROM photo_capture_fact WHERE asset=$1",[automatic]);
  await transaction(async tx=>{
    await lockOwnerContext(tx,owner);
    await commitAutomaticPlaces(tx,owner,[{asset:automatic,expectedRevision:null,fingerprint:fact.fingerprint,
      place:{id:"overture:grant-market",externalId:"grant-market",label:"Market",source:"overture",kind:"venue",point:{latitude:-37.8,longitude:145}},
      evidence:[`context:${observation.id}`],rule:"context-sign"}],async()=>true);
  });
  assert.equal((await effectivePhotoPlacement(pool,owner,proof,[automatic]))[0].label,"Market");
  const otherBook=await createProject(owner,{title:"Queued restricted grant"});
  const queued=await inspect(owner,otherBook);
  await confirmContextReceipt(owner,{receipt:queued.id,inspection:queued.inspection,scope:"book",products:["calendar"],activity:false});
  assert.equal((await readContextReceipt(owner,queued.id)).state,"confirmed");
  const all=await contextRemovalImpact(pool,owner,source,true);
  assert.deepEqual([...all.grants].sort(),[source,broadId].sort());
  assert.equal(all.photos,1);assert.equal(all.books,1);
  await removeContextGrants(owner,source,true,all.key);
  await assert.rejects(removeContextGrants(owner,source,true,all.key),{code:"CONTEXT_NOT_FOUND"});
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_everywhere_revocation WHERE owner=$1",[owner])).rows[0].n,1);
  assert.deepEqual(await manualDecision(),protectedDecision);
  assert.equal((await effectivePhotoPlacement(pool,owner,proof,[automatic]))[0].label,null);
  assert.equal((await effectivePhotoPlacement(pool,owner,proof,[manual]))[0].label,"My chosen place");
  assert.deepEqual(await snapshot(),frozen,"Everywhere removal preserves the earlier frozen export snapshot");
  await run(`activate:${queued.id}`);
  assert.equal((await readContextReceipt(owner,queued.id)).state,"failed","Queued consent in another scope cannot revive an everywhere removal");
  assert.equal((await readContextSources(owner,null)).length,0);
  assert.equal((await readContextSources(foreign,null)).length,1);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_observation WHERE owner=$1",[owner])).rows[0].n,0);
  console.log(JSON.stringify({owner,foreign,book,restricted:restricted.id,promotion,ownerIsolation:true,explicitPromotion:true,broadRemoval:true,staleRetryDenied:true,queuedOtherScopeDenied:true,rawPurged:true,removedEverywhere:true,sharedRevocationIdentity:true,manualPreserved:true,frozenSnapshotPreserved:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
