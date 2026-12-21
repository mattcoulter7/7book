import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {createProject} from "@7book/domain/projects";
import {editLibrary} from "@7book/domain/library";
import {changePhotoPlacement,commitAutomaticPlaces,type AutomaticPlacePatch} from "@7book/domain/photo-placement";
import {effectivePhotoPlacement} from "@7book/domain/place-day";
import {schedulePlaceEvidence} from "@7book/domain/place-work";
import {activateContextFiles,removeContextSource,type ContextFile} from "@7book/domain/context-source";
import {observation,contextHash} from "@7book/domain/context-types";
import {readContextReceipt} from "@7book/domain/account-context-import";
import {contextEpoch,lockOwnerContext} from "@7book/domain/context-epoch";

const X={id:"overture:v23-X",label:"Branch X",externalId:"v23-X",source:"overture",kind:"venue",point:{latitude:-37.8,longitude:145}} as const;
const Y={...X,id:"overture:v23-Y",label:"Branch Y",externalId:"v23-Y"} as const;
const day="2025-02-01", before="2025-02-01T01:00:00Z", end="2025-02-01T02:00:00Z";
const files: ContextFile[]=[
  {product:"calendar",format:"ics",skipped:0,path:"Calendar.ics",fingerprint:contextHash("plan"),
    observations:[observation("plan","plan",{start:before,end,precision:"interval",name:"Branch X"})]},
  {product:"timeline",format:"timeline",skipped:0,path:"Timeline.json",fingerprint:contextHash("stop"),
    observations:[observation("stop","stop",{start:before,end,precision:"interval",point:X.point,radius:80})]}
];

async function fixture(order: number[], sourcesFirst: boolean) {
  const owner=randomUUID(), assets=Array.from({length:6},()=>randomUUID());
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-fixture',$1::uuid::text,'Ava fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
  });
  async function addPhoto(index:number){
    const asset=assets[index], raw={"ExifIFD:DateTimeOriginal":index===4?"2025:04:01 12:30:00":"2025:02:01 12:30:00","ExifIFD:OffsetTimeOriginal":"+11:00"};
    await transaction(async tx=>{
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,$4,4000,3000,'ready')",[asset,owner,contextHash(asset),`P${index+1}`]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
      await schedulePlaceEvidence(tx,owner,[asset],true);
    });
  }
  async function activate(index:number) {
    const receipt=randomUUID();
    const sources=await transaction(async tx=>{
      // Deterministic propagation harness starts at the confirmed receipt boundary.
      await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[receipt,owner,{scope:"library",products:[files[index].product],activity:false}]);
      return activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt},[files[index]]);
    });
    return {receipt,source:sources[0].sourceId!};
  }
  async function automatic(indexes:number[], places:(AutomaticPlacePatch["place"])[], receipt?:string, refs:string[]=[]){
    const patches=await Promise.all(indexes.map(async(index,i)=>{
      const {rows:[row]}=await pool.query<{fingerprint:string;revision:string|null}>(`SELECT f.fingerprint,d.revision FROM photo_capture_fact f
        LEFT JOIN photo_place_decision d ON d.asset=f.asset AND d.project IS NULL WHERE f.asset=$1`,[assets[index]]);
      return {asset:assets[index],expectedRevision:row.revision??null,fingerprint:row.fingerprint,place:places[i],evidence:refs,rule:refs.length?"context-sign":"gps-sign"};
    }));
    return transaction(async tx=>{await lockOwnerContext(tx,owner);return commitAutomaticPlaces(tx,owner,patches,async()=>true,null,{receipt})});
  }
  const placed=async(project:string|null=null)=>(await Promise.all(assets.map(async asset=>(await effectivePhotoPlacement(pool,owner,project,[asset]))[0]?.label??null)));
  const activated:Awaited<ReturnType<typeof activate>>[]=[];
  if(sourcesFirst)for(const index of order)activated.push(await activate(index));
  for(let i=0;i<5;i++)await addPhoto(i);
  await automatic([1,4],[Y,Y]);
  const coast=await createProject(owner,{title:"Coast"}),weekend=await createProject(owner,{title:"Weekend"});
  await editLibrary(owner,coast,{op:"attach",assets:[assets[0],assets[1],assets[3]]});
  await editLibrary(owner,weekend,{op:"attach",assets:[assets[0],assets[1]]});
  await changePhotoPlacement(owner,weekend,{op:"namePlace",assets:[assets[0]],place:{label:"Z"},request:randomUUID()});
  await changePhotoPlacement(owner,null,{op:"clearPlace",assets:[assets[3]],request:randomUUID()});
  assert.deepEqual((await placed()).slice(0,5),[null,"Branch Y",null,null,"Branch Y"]);
  const beforeP5=(await pool.query("SELECT revision FROM photo_place_decision WHERE asset=$1 AND project IS NULL",[assets[4]])).rows[0].revision;
  if(!sourcesFirst)for(const index of order)activated.push(await activate(index));
  const last=activated.at(-1)!;
  const refs=(await pool.query<{id:string}>("SELECT id FROM context_observation WHERE owner=$1 ORDER BY id",[owner])).rows.map(({id})=>"context:"+id);
  await automatic([0,1,2,3],[X,X,X,X],sourcesFirst?undefined:last.receipt,refs);
  assert.deepEqual((await placed()).slice(0,5),["Branch X","Branch X","Branch X",null,"Branch Y"]);
  assert.deepEqual((await placed(coast)).slice(0,5),["Branch X","Branch X",null,null,null]);
  assert.deepEqual((await placed(weekend)).slice(0,5),["Z","Branch X",null,null,null]);
  assert.equal((await pool.query("SELECT revision FROM photo_place_decision WHERE asset=$1 AND project IS NULL",[assets[4]])).rows[0].revision,beforeP5);
  const memories=async(project:string)=>(await pool.query(`SELECT p.label,m.local_day::text,count(ma.asset)::int AS photos FROM memory m JOIN place p ON p.id=m.place_id
    JOIN memory_asset ma ON ma.memory=m.id WHERE m.project=$1 GROUP BY p.label,m.local_day ORDER BY p.label`,[project])).rows;
  assert.deepEqual(await memories(coast),[{label:"Branch X",local_day:day,photos:2}]);
  assert.deepEqual(await memories(weekend),[{label:"Branch X",local_day:day,photos:1},{label:"Z",local_day:day,photos:1}]);
  const receipt=await readContextReceipt(owner,last.receipt);
  if(!sourcesFirst)assert.deepEqual([receipt.placed,receipt.moved,receipt.books,receipt.credits],[2,1,2,0]);
  else assert.deepEqual([receipt.placed,receipt.moved,receipt.books,receipt.credits],[0,0,0,0]);
  assert.equal((await readContextReceipt(owner,activated[0].receipt)).placed,0);
  const highlights=await createProject(owner,{title:"Highlights"});
  await editLibrary(owner,highlights,{op:"attach",assets:[assets[0],assets[2]]});
  assert.deepEqual(await memories(highlights),[{label:"Branch X",local_day:day,photos:2}]);
  await addPhoto(5);await automatic([5],[X],undefined,refs);assert.equal((await placed())[5],"Branch X");
  const final=await placed();
  const epoch=await contextEpoch(pool,owner);
  await removeContextSource(owner,activated[order.indexOf(1)].source);
  // A worker that read the old epoch may not commit. The remaining evidence is
  // supplied at the existing deterministic resolver boundary.
  assert.notEqual(await contextEpoch(pool,owner),epoch);
  await automatic([1],[Y]);
  assert.deepEqual(await placed(),[null,"Branch Y",null,null,"Branch Y",null]);
  assert.equal((await placed(weekend))[0],"Z");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,0);
  return {owner,order,sourcesFirst,final,receipt:[receipt.placed,receipt.moved,receipt.books,receipt.credits]};
}

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT="1";
  const results=[await fixture([0,1],false),await fixture([1,0],false),await fixture([0,1],true)];
  for(const result of results)assert.deepEqual(result.final,results[0].final);
  console.log(JSON.stringify({deterministicPropagation:results}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
