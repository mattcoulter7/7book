import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {libraryImport,readAccountGallery} from "@7book/domain/account-gallery";
import {approveUploadReview,discardAwaitingUpload,finishPartialUpload,readUploadReview,readUploadReviews} from "@7book/domain/upload-review";
import {readPhotoUploadReceipt,readPhotoUploadSummaries,photoInUpload} from "@7book/domain/upload-receipt";
import {lock} from "@7book/ai";
import {browseGalleryResults, createGallerySelection, toggleGalleryDays} from "@7book/domain/gallery-selection";
import {readPhotoSearch} from "@7book/domain/photo-search";
import {changePhotoPlacement} from "@7book/domain/photo-placement";
import {readPlaceDirectory} from "@7book/domain/personal-places";

async function run(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_programme_receipt","Use the isolated receipt database.");
  const owner=randomUUID(), outsider=randomUUID(), first=randomUUID(), second=randomUUID(), other=randomUUID();
  const photos=Array.from({length:651},()=>randomUUID());
  const outside=Array.from({length:7},()=>randomUUID());
  await transaction(async tx=>{
    for(const id of [owner,outsider])await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'receipt-fixture',$1::uuid::text,'Receipt fixture',true)",[id]);
  });
  const library=await libraryImport(owner),otherLibrary=await libraryImport(outsider);
  await transaction(async tx=>{
    for(const [batch,project,author] of [[first,library,owner],[second,library,owner],[other,otherLibrary,outsider]])await tx.query(
      "INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES($1::uuid,$2,$3,$1::uuid::text,now())",[batch,project,author]);
    for(const asset of [...photos,...outside]){
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$4,100,'Receipt fixture',4000,3000,'ready')",
        [asset,owner,createHash("sha256").update(asset).digest("hex"),"fixture/"+asset]);
      const batch=photos.includes(asset)?first:second;
      await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'',$2,$3)",[batch,asset+".jpg",asset]);
    }
    await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'','reused.jpg',$2)",[second,photos[0]]);
    await tx.query("UPDATE asset SET deleted_at=now() WHERE id=$1",[photos[650]]);
    await tx.query("UPDATE import_batch SET archive_names=ARRAY['Trip photos.zip'] WHERE id=$1",[first]);
    for(const [asset,version] of [[photos[0],lock.preprocessingVersion],[outside[0],lock.preprocessingVersion],[photos[1],lock.preprocessingVersion-1],[photos[650],lock.preprocessingVersion]] as const){
      await tx.query("INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum) VALUES($1,'thumb',$2,$1::uuid::text,160,120,$3)",[asset,version,createHash("sha256").update(asset+":thumb").digest("hex")]);
    }
    const {rows:[approval]}=await tx.query<{id:string}>("INSERT INTO import_approval(batch,quote,review_key,approved_at) VALUES($1,'{}','fixture',now()-interval '2 hours') RETURNING id",[first]);
    await tx.query(`INSERT INTO photo_assessment_usage(owner,asset,approval,model,created_at,reassessment,input_tokens,output_tokens,measured,currency,estimated_cost,actual_cost_usd)
      VALUES($1,$2,$5,'fixture',now()-interval '1 hour',false,100,100,true,'AUD',0.04,0.02),
      ($1,$3,$5,'fixture',now()-interval '1 hour',false,100,100,true,'AUD',0.03,NULL),
      ($1,$4,$5,'fixture',now()-interval '1 hour',false,100,100,true,NULL,NULL,NULL)`,[owner,photos[0],photos[1],photos[2],approval.id]);
    await tx.query("INSERT INTO billing_account(owner) VALUES($1) ON CONFLICT DO NOTHING",[owner]);
    const {rows:[lot]}=await tx.query<{id:string}>("INSERT INTO credit_lot(owner,kind,source,granted,available,consumed,effective_at) VALUES($1,'adjustment','fixture',1,0,1,now()-interval '1 hour') RETURNING id",[owner]);
    await tx.query("INSERT INTO credit_entry(owner,lot,action,amount,business_key,photo_asset) VALUES($1,$2,'consume',1,'fixture',$3)",[owner,lot.id,photos[0]]);
  });
  const expected=new Set(photos.slice(0,650));
  const a=await readAccountGallery(owner,undefined,false,undefined,{batch:first,limit:600});
  assert.equal(a.total,650);
  assert.equal(a.photos.length,600);assert.ok(a.next);
  const b=await readAccountGallery(owner,undefined,false,undefined,{batch:first,limit:600,after:a.next!});
  assert.equal(b.total,650);assert.equal(b.photos.length,50);
  assert.deepEqual(new Set([...a.photos,...b.photos].map(photo=>photo.id)),expected);
  assert.ok(await photoInUpload(owner,first,b.photos[0].id));
  assert.equal(await photoInUpload(owner,first,outside[0]),false);
  assert.equal(await photoInUpload(outsider,first,b.photos[0].id),false);
  const secondReceipt=await readPhotoUploadReceipt(owner,second);
  assert.equal(secondReceipt.photos,8);assert.equal(secondReceipt.credits,0);assert.equal(secondReceipt.assessed,0);
  const receipt=await readPhotoUploadReceipt(owner,first);
  assert.equal(receipt.photos,650);assert.equal(receipt.recordedPhotos,651);
  assert.equal(receipt.representative,photos[0]);assert.equal(receipt.title,"Trip photos.zip");
  assert.equal(receipt.assessed,3);assert.equal(receipt.credits,1);assert.equal(receipt.unpriced,1);
  assert.deepEqual(receipt.costs,[{currency:"AUD",cost:0.03,actual:false},{currency:"USD",cost:0.02,actual:true}]);
  assert.equal(secondReceipt.alreadyAssessed,1);
  const summaries=await readPhotoUploadSummaries(owner,[first,second,other]);
  const {books:_,...firstSummary}=receipt;
  const {books:__,...secondSummary}=secondReceipt;
  assert.deepEqual(summaries.get(first),firstSummary);assert.deepEqual(summaries.get(second),secondSummary);assert.equal(summaries.has(other),false);
  assert.equal((await readPhotoUploadSummaries(outsider,[first,second])).size,0);
  const firstSource=randomUUID(),secondSource=randomUUID();
  await transaction(async tx=>{
    await tx.query("INSERT INTO project(id,owner,title,timezone) VALUES($1,$3,'Autumn photos','UTC'),($2,$3,'Another book','UTC')",[firstSource,secondSource,owner]);
    await tx.query("INSERT INTO project_source_batch(project,owner,batch) VALUES($1,$2,$3)",[firstSource,owner,second]);
  });
  assert.equal((await readPhotoUploadReceipt(owner,second)).title,"Autumn photos");
  assert.equal((await readPhotoUploadSummaries(owner,[second])).get(second)?.title,"Autumn photos");
  await pool.query("INSERT INTO project_source_batch(project,owner,batch) VALUES($1,$2,$3)",[secondSource,owner,second]);
  assert.equal((await readPhotoUploadReceipt(owner,second)).title,secondReceipt.title);
  assert.match(secondReceipt.title,/\.jpg$/);
  assert.deepEqual(new Set((await readUploadReviews(owner,0,25,undefined,undefined,false,undefined,true)).map(item=>item.id)),new Set([first,second]));
  assert.equal(receipt.books.length,0);
  await assert.rejects(readPhotoUploadReceipt(outsider,first),/Upload not found/);
  await assert.rejects(readAccountGallery(owner,undefined,false,undefined,{batch:other}),/Upload not found/);
  await assert.rejects(readAccountGallery(owner,library,false,undefined,{batch:first}),/Open this upload/);
  const search=await readPhotoSearch(owner,{batch:first,text:"Receipt fixture",facets:[]},new AbortController().signal);
  assert.deepEqual(new Set(search.ids),expected);
  const input={batch:first,filter:"all" as const,day:"",membership:""};
  const browse=await browseGalleryResults(owner,{...input,sort:"earliest"},new AbortController().signal);
  assert.equal(browse.total,650);assert.deepEqual(new Set(browse.resultIds),expected);
  const selection=await createGallerySelection(owner,input,new AbortController().signal);
  assert.equal(selection.count,650);
  const out=await createGallerySelection(owner,{...input,batch:second},new AbortController().signal);
  await assert.rejects(toggleGalleryDays(owner,{...input,current:[],groupDays:[null],prior:{token:out.token,except:[]}},
    new AbortController().signal),/Select photos in this upload/);
  await assert.rejects(readPhotoSearch(outsider,{batch:first,text:"",facets:[]},new AbortController().signal),/Upload not found/);
  await changePhotoPlacement(owner,null,{op:"namePlace",place:{label:"Receipt test place"},request:randomUUID(),assets:[photos[0]]});
  const place=(await readPlaceDirectory(owner)).find(entry=>entry.name==="Receipt test place");
  assert.ok(place);
  const libraryInput={filter:"all" as const,day:"",membership:""};
  const librarySelection=await createGallerySelection(owner,{...libraryInput,only:[photos[0],outside[0]]},new AbortController().signal);
  await assert.rejects(toggleGalleryDays(owner,{...libraryInput,place:place.id,current:[],groupDays:[null],prior:{token:librarySelection.token,except:[]}},new AbortController().signal),/Select photos in this place/);
  await assert.rejects(toggleGalleryDays(owner,{...libraryInput,place:place.id,current:[outside[0]],groupDays:[null],currentVersions:{[outside[0]]:null}},new AbortController().signal),/Some selected photos changed/);
  const archivedProject=randomUUID(),archivedBatch=randomUUID(),partialArchived=randomUUID();
  await transaction(async tx=>{
    await tx.query("INSERT INTO project(id,owner,title,timezone,archived_at) VALUES($1,$2,'Archived source','UTC',now())",[archivedProject,owner]);
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES($1::uuid,$2,$3,$1::uuid::text,now())",[archivedBatch,archivedProject,owner]);
    await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'','Archived photo.jpg',$2)",[archivedBatch,photos[0]]);
    await tx.query("INSERT INTO import_approval(batch,quote,review_key) VALUES($1,$2,'historical')",[archivedBatch,{files:1,fileNames:["Archived photo.jpg"],photos:1,toProcess:0,paused:0,duplicates:1,model:null,rate:null,tokens:null,credits:0,cost:null}]);
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,expected_files,registered_files,received_files) VALUES($1::uuid,$2,$3,$1::uuid::text,2,1,1)",[partialArchived,archivedProject,owner]);
  });
  const archivedList=await readUploadReviews(owner,0,25,undefined,undefined,false,undefined,true);
  assert.ok(archivedList.some(row=>row.id===archivedBatch));
  const historical=await readUploadReview(owner,archivedBatch,{history:true});
  assert.ok(archivedList.some(row=>row.id===archivedBatch&&row.archived));
  assert.ok(archivedList.some(row=>row.id===partialArchived&&row.archived&&row.receivedFiles===1&&row.expectedFiles===2));
  assert.equal(historical.entry.archived,true);assert.equal(historical.quote,null);assert.equal(historical.key,null);assert.equal(historical.history.length,1);assert.deepEqual(historical.previewUploads,[]);
  const interrupted=await readUploadReview(owner,partialArchived,{history:true});
  assert.equal(interrupted.entry.archived,true);assert.equal(interrupted.entry.awaitingFiles,true);assert.equal(interrupted.quote,null);assert.equal(interrupted.key,null);
  assert.equal((await readPhotoUploadReceipt(owner,archivedBatch)).photos,1);
  await assert.rejects(readUploadReview(outsider,archivedBatch,{history:true}),/Upload not found/);
  await assert.rejects(readUploadReview(owner,archivedBatch),/Upload not found/);
  await assert.rejects(approveUploadReview(owner,partialArchived,"a".repeat(64)),/Upload not found/);
  await assert.rejects(discardAwaitingUpload(owner,partialArchived,"a".repeat(64)),/Upload not found/);
  await assert.rejects(finishPartialUpload(owner,partialArchived),/Upload not found/);
  const {rows:[unchanged]}=await pool.query<{expected_files:number;received_files:number}>("SELECT expected_files,received_files FROM import_batch WHERE id=$1",[partialArchived]);
  assert.deepEqual(unchanged,{expected_files:2,received_files:1});
  console.log("Receipt scope: pagination, exact reused source, search, bulk snapshot, recorded costs, ownership, archived read-only history and writer denial PASS");
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
