import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lock } from "@7book/ai";
import { rubric, editorialVersion } from "@7book/ai/editorial";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction } from "@7book/db";
import { bookSettingsSchema, editBook, readBook, readBookSettingsPreview } from "@7book/domain/books";
import { editMemory, refreshAutomaticPicks } from "@7book/domain/memories";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos } from "@7book/domain/projects";

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_programme_editorial");
  const owner=randomUUID(), assets=[randomUUID(),randomUUID()];
  const place=await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'editorial-stability',$1::uuid::text,'Stability fixture',true)",[owner]);
    for(const [index,asset] of assets.entries()){
      const checksum=createHash("sha256").update(asset).digest("hex");
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$4,100,'Stability fixture',4000,3000,'ready')",[asset,owner,checksum,"fixture/"+asset]);
      const raw={"ExifIFD:DateTimeOriginal":`2025:02:01 10:0${index}:00`};
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
      await tx.query("INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum) VALUES($1,'analysis',$2,$3,768,576,$4)",[asset,lock.preprocessingVersion,"fixture/analysis/"+asset,checksum]);
      await tx.query("INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES($1,$2,$3,$4,$5,0)",[asset,rubric,editorialVersion,checksum,{score:index===0?95:15,shotType:index===0?"wide":"portrait",uncertainty:"low",technicalFlags:[]}]);
    }
    return canonicalPlace(tx,owner,{source:"manual",label:"Stability park",kind:"private"});
  });
  await changePhotoPlacement(owner,null,{op:"setPlace",assets,place,request:randomUUID()});
  const project=await createBookFromPhotos(owner,assets,randomUUID());
  const original=(await readBook(owner,project))!;
  const settings=bookSettingsSchema.parse({...original.book,size:"21x21",map:false,include_cover:false,include_closing:false,pick_count:1,length_mode:"recommended"});
  const preview=await readBookSettingsPreview(owner,project,{revision:original.book.revision,settings});
  await editBook(owner,project,{op:"settingsApply",revision:original.book.revision,settings,request:randomUUID(),proposalHash:preview.proposalHash});
  const saved=(await readBook(owner,project))!;
  assert.equal(saved.photos.length,1);
  assert.equal(saved.photos[0].id,assets[0]);
  await transaction(async tx=>{
    for(const [index,asset] of assets.entries()) await tx.query("UPDATE asset_analysis SET result=jsonb_set(result,'{score}',to_jsonb($2::int)) WHERE asset=$1 AND kind=$3 AND version=$4",[asset,index===0?15:95,rubric,editorialVersion]);
    await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE project=$1",[project]);
  });
  await refreshAutomaticPicks(project);
  const after=(await readBook(owner,project))!;
  assert.deepEqual(after.scene.pages,saved.scene.pages,"Late local ballot cannot replace a published selection.");
  const reopened=await readBookSettingsPreview(owner,project,{revision:after.book.revision,settings});
  assert.equal(reopened.removedPhotos,0,"Opening unchanged settings cannot replace an inspected proof after late quality evidence.");
  assert.equal(reopened.addedPhotos,0);
  assert.deepEqual(reopened.page,after.scene.pages[0]);
  assert.equal((await readBook(owner,project))!.book.revision,after.book.revision);
  const chosenPage=after.scene.pages[0], memory=chosenPage.memory!;
  await editMemory(owner,project,memory,{op:"focal",revision:after.memoryRevisions[memory],bookRevision:after.book.revision,
    page:chosenPage.number,asset:assets[0],point:{x:.75,y:.25},zoom:1.4});
  const cropped=(await readBook(owner,project))!;
  const other=await transaction(tx=>canonicalPlace(tx,owner,{source:"manual",label:"Second stability park",kind:"private"}));
  await changePhotoPlacement(owner,project,{op:"setPlace",assets:[assets[0]],place:other,revision:cropped.book.revision,request:randomUUID()});
  const moved=(await readBook(owner,project))!;
  await changePhotoPlacement(owner,project,{op:"setPlace",assets:[assets[0]],place,revision:moved.book.revision,request:randomUUID()});
  const returned=(await readBook(owner,project))!;
  assert.equal(returned.visits.length,1);
  assert.equal(returned.photos.length,1);
  assert.equal(returned.photos[0].id,assets[0],"A deliberately cropped printed photo must survive returning to a full automatic visit.");
  assert.equal(returned.scene.pages[0].frames[0].cropIntent?.zoom,1.4);
  console.log("Published automatic layout remains exact after a late quality update and unchanged settings preview; deliberate crop survives returning to a full visit.");
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
