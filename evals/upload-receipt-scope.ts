import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {libraryImport,readAccountGallery} from "@7book/domain/account-gallery";
import {readUploadReviews} from "@7book/domain/upload-review";
import {readPhotoUploadReceipt,photoInUpload} from "@7book/domain/upload-receipt";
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
  console.log("Receipt scope: 650 across pagination, exact duplicated source, search, bulk snapshot, stale cross-scope, ownership and zero new charge PASS");
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
