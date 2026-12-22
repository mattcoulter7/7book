import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { libraryImport } from "@7book/domain/account-gallery";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos } from "@7book/domain/projects";
import { readBook } from "@7book/domain/books";
import { editMemory, readMemory, readReplacement, replacePrintPhoto } from "@7book/domain/memories";
import { auditPlaceDayMemories } from "@7book/domain/place-day";

async function main() {
  const database=new URL(process.env.DATABASE_URL!).pathname;
  assert.ok(["/seven_latest_upgrade_browser","/seven_programme_upgrade_browser","/seven_v2_test","/seven_programme_crop"].includes(database));
  const owner=randomUUID(), outsider=randomUUID();
  const photos=[
    {id:randomUUID(),day:"2025:02:01",width:1200,height:900},
    {id:randomUUID(),day:"2025:02:01",width:4800,height:3600},
    {id:randomUUID(),day:"2025:02:02",width:4800,height:3600},
    {id:randomUUID(),day:"2025:02:01",width:900,height:700}
  ];
  const [original,better,wrongDay,smaller]=photos;
  const place=await transaction(async tx=>{
    for(const account of [owner,outsider]) await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'print-replacement',$1::uuid::text,'Print fixture',true)",[account]);
    for(const photo of photos) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$4,100,'Museum photo',$5,$6,'ready')`,[photo.id,owner,createHash("sha256").update(photo.id).digest("hex"),"fixture/"+photo.id,photo.width,photo.height]);
      const raw={"ExifIFD:DateTimeOriginal":photo.day+" 10:00:00"};
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[photo.id,raw,normalizeMetadata(raw)]);
    }
    return canonicalPlace(tx,owner,{source:"manual",label:"Museum",kind:"private"});
  });
  await changePhotoPlacement(owner,null,{op:"setPlace",assets:photos.map(photo=>photo.id),place,request:randomUUID()});
  const library=await libraryImport(owner), batch=randomUUID();
  const transfers=await transaction(async tx=>{
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES($1,$2,$3,$4,now())",[batch,library,owner,"higher-resolution"]);
    const result=new Map<string,string>();
    for (const photo of photos.slice(1)) {
      const transfer=randomUUID();
      await tx.query(`INSERT INTO upload_session(id,owner,project,batch,name,bytes,state,asset,started_processing)
        VALUES($1,$2,$3,$4,'Prepared photo',100,'uploaded',$5,true)`,[transfer,owner,library,batch,photo.id]);
      result.set(photo.id,transfer);
    }
    return result;
  });
  const project=await createBookFromPhotos(owner,[original.id],randomUUID());
  const initial=await readBook(owner,project);
  assert.ok(initial&&initial.visits.length===1);
  const memory=initial.visits[0].id;
  const start=await readMemory(owner,project,memory);
  assert.ok(start);
  await editMemory(owner,project,memory,{op:"photoPreference",revision:start.memory.revision,asset:original.id,mode:"keep"});
  const chosen=await readMemory(owner,project,memory);
  assert.ok(chosen);
  const choice=await readBook(owner,project);
  assert.ok(choice);
  const page=choice.scene.pages.find(page=>page.memory===memory&&page.frames.some(frame=>frame.asset===original.id))!;
  await editMemory(owner,project,memory,{op:"focal",revision:chosen.memory.revision,bookRevision:choice.book.revision,page:page.number,asset:original.id,point:{x:0.73,y:0.22},zoom:1.6});
  const before=await readBook(owner,project);
  assert.ok(before);
  assert.equal((await readReplacement(owner,transfers.get(better.id)!)).state,"ready");
  assert.equal((await readReplacement(outsider,transfers.get(better.id)!)).id,null);
  const action={revision:before.book.revision,asset:original.id,transfer:transfers.get(better.id)!};
  await assert.rejects(replacePrintPhoto(outsider,project,action),/not found/i);
  await assert.rejects(replacePrintPhoto(owner,project,{...action,revision:action.revision-1}),/book changed/i);
  await assert.rejects(replacePrintPhoto(owner,project,{...action,transfer:transfers.get(smaller.id)!}),/more pixels/i);
  await assert.rejects(replacePrintPhoto(owner,project,{...action,transfer:transfers.get(wrongDay.id)!}),/place and capture day/i);
  const still=await readBook(owner,project);
  assert.ok(still);
  assert.equal(still.book.revision,before.book.revision,"Rejected replacements cannot leave partial membership or revision changes.");
  assert.deepEqual(still.visits,before.visits);
  await replacePrintPhoto(owner,project,action);
  const final=await readBook(owner,project);
  assert.ok(final);
  assert.ok(final.scene.pages.some(page=>page.memory===memory&&page.frames.some(frame=>frame.asset===better.id)));
  assert.equal(final.scene.pages.some(page=>page.frames.some(frame=>frame.asset===original.id)),false);
  assert.equal(final.visits.length,1);
  assert.equal(final.visits[0].id,memory);
  assert.equal(final.visits[0].day,before.visits[0].day);
  assert.deepEqual((await pool.query("SELECT focal_x,focal_y,crop_zoom FROM memory_asset WHERE memory=$1 AND asset=$2",[memory,better.id])).rows[0],{focal_x:0.73,focal_y:0.22,crop_zoom:1.6});
  assert.equal((await pool.query("SELECT pinned FROM selection_item WHERE memory=$1 AND asset=$2",[memory,better.id])).rows[0]?.pinned,true);
  assert.equal((await pool.query("SELECT deleted_at FROM asset WHERE id=$1",[original.id])).rows[0]?.deleted_at,null);
  assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,project)),[]);
  console.log("Print replacement passes same-visit correction, resolution, stale write, permission, crop, pin, membership and source preservation checks.");
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
