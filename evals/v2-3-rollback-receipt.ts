import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {contextHash} from "@7book/domain/context-types";
import {schedulePlaceEvidence} from "@7book/domain/place-work";
import {commitAutomaticPlaces,changePhotoPlacement,type AutomaticPlacePatch} from "@7book/domain/photo-placement";
import {retractContextReceiptPage} from "@7book/domain/context-backfill";
import {createProject} from "@7book/domain/projects";
import {editLibrary} from "@7book/domain/library";
import {readBoard} from "@7book/domain/board";

async function main(){
  assert.ok(["/seven_v23_rollback_template","/seven_v23_rollback_latest"].includes(new URL(process.env.DATABASE_URL!).pathname));
  const owner=randomUUID(),receipt=randomUUID(),otherReceipt=randomUUID(),assets=[randomUUID(),randomUUID(),randomUUID()];
  const raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-receipt-rollback',$1::uuid::text,'Rollback fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    for(const asset of assets){
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,'Receipt rollback photo',4000,3000,'ready')",[asset,owner,contextHash(asset)]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
    }
    await schedulePlaceEvidence(tx,owner,assets);
    for(const id of [receipt,otherReceipt])await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[id,owner,{scope:"library",products:["calendar"],activity:false}]);
  });
  const book=await createProject(owner,{title:"Receipt rollback"});await editLibrary(owner,book,{op:"attach",assets});
  await transaction(async tx=>{
    const patches:AutomaticPlacePatch[]=await Promise.all(assets.map(async(asset,index)=>{
      const {rows:[fact]}=await tx.query<{fingerprint:string}>("SELECT fingerprint FROM photo_capture_fact WHERE asset=$1",[asset]);
      const label=index===2?"Surviving place":"Withdrawn place";
      return {asset,expectedRevision:null,fingerprint:fact.fingerprint,rule:"context-sign",evidence:[],place:{id:label,label,externalId:label,point:{latitude:-37.8,longitude:145},source:"overture",kind:"venue"}};
    }));
    assert.deepEqual(await commitAutomaticPlaces(tx,owner,patches,async()=>true,null,{receipts:new Map([[assets[0],receipt],[assets[1],receipt],[assets[2],otherReceipt]])}),assets);
  });
  await changePhotoPlacement(owner,null,{op:"clearPlace",request:randomUUID(),assets:[assets[1]]});
  const before=await readBoard(owner,book);assert.ok(before.memories.some(memory=>memory.location==="Withdrawn place"));
  const audit=await retractContextReceiptPage(owner,receipt,false);assert.equal(audit.attributed,2);assert.equal(audit.eligiblePage,1);
  await assert.rejects(retractContextReceiptPage(owner,receipt,true),/Pause context writes/);
  await pool.query("INSERT INTO service_setting(key,value) VALUES('v23_context_writes_disabled','true'::jsonb) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  try{
    const changed=await retractContextReceiptPage(owner,receipt,true);assert.equal(changed.retracted,1);
    const retry=await retractContextReceiptPage(owner,receipt,true);assert.equal(retry.retracted,0);assert.equal(retry.eligiblePage,0);
    const after=await readBoard(owner,book);assert.ok(after.memories.some(memory=>memory.location==="Surviving place"));assert.ok(!after.memories.some(memory=>memory.location==="Withdrawn place"));
    const {rows:[clear]}=await pool.query("SELECT mode,place_id FROM photo_place_decision WHERE owner=$1 AND asset=$2 AND project IS NULL",[owner,assets[1]]);assert.deepEqual(clear,{mode:"clear",place_id:null});
    console.log(JSON.stringify({owner,receipt,book,attributed:2,retracted:1,laterClearPreserved:true,unrelatedReceiptPreserved:true,retryIdempotent:true}));
  }finally{await pool.query("UPDATE service_setting SET value='false'::jsonb WHERE key='v23_context_writes_disabled'");}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
