import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {contextHash,observation} from "@7book/domain/context-types";
import {activateContextFiles,type ContextFile} from "@7book/domain/context-source";
import {schedulePlaceEvidence} from "@7book/domain/place-work";
import {contextReceiptAttribution} from "@7book/domain/context-backfill";
import {commitAutomaticPlaces,type AutomaticPlacePatch} from "@7book/domain/photo-placement";
import {readContextReceipt} from "@7book/domain/account-context-import";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");process.env.SEVEN_V21_CONTEXT="1";
  const owner=randomUUID(),assets=[randomUUID(),randomUUID()],raw={"ExifIFD:DateTimeOriginal":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-attribution',$1::uuid::text,'Attribution fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    for(const asset of assets){
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,'Clue photo',4000,3000,'ready')",[asset,owner,contextHash(asset)]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
    }
    await schedulePlaceEvidence(tx,owner,assets);
  });
  async function activate(name:string,sequence=0,cancel=false){
    const receipt=randomUUID(),file:ContextFile={product:"calendar",format:"ics",path:"Calendar.ics",fingerprint:contextHash([name,sequence,cancel]),skipped:0,
      observations:[observation("plan",name,{start:"2025-02-01T01:00:00Z",end:"2025-02-01T02:00:00Z",precision:"interval",name,status:cancel?"cancelled":"active",details:{sequence}})]};
    return transaction(async tx=>{
      await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[receipt,owner,{scope:"library",products:["calendar"],activity:false}]);
      const sources=await activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt},[file]);
      await tx.query("UPDATE context_import_receipt SET result=$2 WHERE id=$1",[receipt,{sources}]);
      const {rows:[fact]}=await tx.query<{id:string}>("SELECT id FROM context_observation WHERE source=$1 AND record_key=$2",[sources[0].sourceId,file.observations[0].recordKey]);
      return {receipt,ref:"context:"+fact.id};
    });
  }
  const A=await activate("First source"),B=await activate("Unrelated simultaneous source");
  const {rows:[{window_id:window}]}=await pool.query<{window_id:string}>("SELECT window_id FROM place_resolution_input WHERE owner=$1 AND asset=$2",[owner,assets[0]]);
  async function patches(refs:string[][],remove=false){
    return Promise.all(assets.map(async(asset,index)=>{
      const {rows:[fact]}=await pool.query<{revision:string|null;fingerprint:string}>(`SELECT d.revision,f.fingerprint FROM photo_capture_fact f LEFT JOIN photo_place_decision d
        ON d.asset=f.asset AND d.project IS NULL WHERE f.asset=$1`,[asset]);
      return {asset,expectedRevision:fact.revision??null,fingerprint:fact.fingerprint,evidence:refs[index],rule:"context-sign",
        place:remove?null:{id:"overture:"+index,externalId:"receipt-test-"+index,label:"Branch "+index,point:{latitude:-37.8,longitude:145},source:"overture",kind:"venue"}} as AutomaticPlacePatch;
    }));
  }
  const first=await patches([[A.ref],[B.ref]]);
  await transaction(async tx=>{
    const receipts=await contextReceiptAttribution(tx,owner,window,first);
    assert.equal(receipts.get(assets[0]),A.receipt);assert.equal(receipts.get(assets[1]),B.receipt);
    await commitAutomaticPlaces(tx,owner,first,async()=>true,null,{receipts});
    await tx.query("UPDATE place_resolution_window SET completed_version=requested_version WHERE id=$1",[window]);
  });
  assert.equal((await readContextReceipt(owner,A.receipt)).placed,1);
  assert.equal((await readContextReceipt(owner,B.receipt)).placed,1);
  const cancellation=await activate("First source",1,true),unrelated=await activate("Later unrelated source");
  const withdrawn=[(await patches([[],[]],true))[0]];
  await transaction(async tx=>{
    const receipts=await contextReceiptAttribution(tx,owner,window,withdrawn);
    assert.equal(receipts.get(assets[0]),cancellation.receipt);
    await commitAutomaticPlaces(tx,owner,withdrawn,async()=>true,null,{receipts});
  });
  assert.equal((await readContextReceipt(owner,cancellation.receipt)).unplaced,1);
  assert.equal((await readContextReceipt(owner,unrelated.receipt)).unplaced,0);
  assert.equal((await readContextReceipt(owner,A.receipt)).placed,1);
  console.log(JSON.stringify({owner,coalescedReceipts:true,unrelatedLatestReceiptIgnored:true,cancellationAttributed:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
