import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createWriteStream} from "node:fs";
import {mkdir,writeFile} from "node:fs/promises";
import {pipeline} from "node:stream/promises";
import {setTimeout as delay} from "node:timers/promises";
import archiver from "archiver";
import {chromium} from "playwright";
import {pool,transaction} from "@7book/db";
import {readContextReceipt} from "@7book/domain/account-context-import";
import {saveAssessmentPrice} from "@7book/domain/assessment-cost";
import {origin,authenticate} from "./wave31-fixture";

async function until<T>(read:()=>Promise<T>,accept:(value:T)=>boolean,message:string){
  const end=Date.now()+180_000;while(Date.now()<end){const value=await read();if(accept(value))return value;await delay(400)}throw new Error(message);
}
async function main(){
  assert.ok(["/seven_v23_e2e","/seven_v2_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use an isolated fixture database");
  const owner=randomUUID(),token=randomUUID(),folder=".local/v23-mixed-evidence";
  await mkdir(folder,{recursive:true});
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES($1::uuid,'v23-mixed',$1::uuid::text,'Mixed fixture',true,'Australia/Sydney')",[owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[owner,"Mixed fixture",owner+"@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'4 hours\',now(),now())',[randomUUID(),token,owner]);

  });
  await saveAssessmentPrice(owner,{currency:"AUD",inputRate:0,outputRate:0});
  const timeline=JSON.stringify([{startTime:"2025-02-01T01:00:00Z",endTime:"2025-02-01T02:00:00Z",visit:{topCandidate:{placeLocation:{latLng:"-37.8,145"},probability:.99,accuracyMeters:80}}}]);
  await writeFile(`${folder}/Timeline.json`,timeline);
  const calendar=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:mixed-fixture","DTSTART:20250201T010000Z","DTEND:20250201T020000Z","LOCATION:Market Bakery","END:VEVENT","END:VCALENDAR"].join("\r\n");
  async function zip(name:string,photo:boolean,index=0){
    const path=`${folder}/${name}`,archive=archiver("zip");const finished=pipeline(archive,createWriteStream(path));
    archive.append(calendar,{name:"Takeout/Calendar/Fixture.ics"});
    if(photo)archive.file(`.local/v21-index/photos/photo-${index}.jpg`,{name:`Takeout/Google Photos/Photos from 2025/photo-${index}.jpg`});
    await archive.finalize();await finished;return path;
  }
  const contextZip=await zip("context-only.zip",false),mixedZip=await zip("mixed.zip",true),otherPart=await zip("mixed-part-2.zip",true,1);
  const browser=await chromium.launch();
  const counts=async()=>(await pool.query(`SELECT (SELECT count(*)::int FROM project WHERE owner=$1) AS projects,(SELECT count(*)::int FROM asset WHERE owner=$1) AS photos,
    (SELECT count(*)::int FROM import_batch WHERE owner=$1) AS batches,(SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1) AS assessments,
    (SELECT count(*)::int FROM credit_entry WHERE owner=$1) AS credits`,[owner])).rows[0];
  async function importFile(path:string|string[],mixed:boolean,button:string,phone=false){
    const context=await browser.newContext({baseURL:origin,viewport:phone?{width:390,height:844}:{width:1440,height:900},hasTouch:phone,timezoneId:"America/Los_Angeles"});await authenticate(context,token);
    const page=await context.newPage();page.setDefaultTimeout(120_000);
    const errors:string[]=[];page.on("pageerror",error=>errors.push(error.message));
    await page.goto(`/place-details?return=%2Fphotos${mixed?"&mixed=1":""}`);
    if(mixed){
      const accountDate=new Date("2025-02-01T23:30:00Z").toLocaleString("en-AU",{timeZone:"Australia/Sydney",dateStyle:"medium",timeStyle:"short"});
      assert.equal(await page.getByText(`${accountDate} · Saved`,{exact:true}).count(),2,"Receipt history uses the account day in a different browser timezone");
    }
    await page.getByLabel("Choose place details",{exact:true}).setInputFiles(path);
    await page.getByRole("button",{name:button,exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
    const receipt=new URL(page.url()).searchParams.get("receipt")!;assert.ok(receipt);
    await page.screenshot({path:`${folder}/${(Array.isArray(path)?path[0]:path).split("/").at(-1)}-${button.replace(/[^a-z]/gi,"")}.png`,fullPage:true});
    await page.getByRole("button",{name:button,exact:true}).click();
    await page.getByText(/You can leave now|No places changed yet|up to date/).first().waitFor();
    assert.deepEqual(errors,[],"Import should hydrate without losing the file selection");
    await context.close();
    return until(()=>readContextReceipt(owner,receipt),r=>r.state==="active"&&!r.checking&&!r.addingPhotos,"Receipt or photo handoff did not finish");
  }
  try{
    const empty={projects:0,photos:0,batches:0,assessments:0,credits:0};
    const first=await importFile(`${folder}/Timeline.json`,false,"Use across my library",true);
    assert.deepEqual(await counts(),empty);
    const second=await importFile(contextZip,false,"Use across my library");
    assert.deepEqual(await counts(),empty);assert.equal(first.credits,0);assert.equal(second.credits,0);
    await pool.query("UPDATE context_import_receipt SET created_at=$2 WHERE owner=$1 AND id=ANY($3::uuid[])",[owner,"2025-02-01T23:30:00Z",[first.id,second.id]]);
    const photos=await importFile(mixedZip,true,"Photos only");
    assert.equal(photos.result?.sources.length,0);assert.ok(photos.photoBatch);
    await until(async()=>(await pool.query<{n:number}>("SELECT count(*)::int AS n FROM upload_session WHERE batch=$1 AND state='staged'",[photos.photoBatch])).rows[0].n,n=>n===1,"Photos-only handoff did not reach approval");
    const third=await importFile([mixedZip,otherPart],true,"Add photos & use details across my library");
    assert.ok(third.photoBatch);assert.ok(third.result?.sources[0]?.duplicate);
    await until(async()=>(await pool.query<{n:number}>("SELECT count(*)::int AS n FROM upload_session WHERE batch=$1 AND state='staged'",[third.photoBatch])).rows[0].n,n=>n===2,"Split photo handoff did not reach approval");
    const {rows:[batch]}=await pool.query("SELECT expected_files,received_files FROM import_batch WHERE id=$1",[third.photoBatch]);
    assert.deepEqual(batch,{expected_files:2,received_files:2});
    assert.equal((await counts()).assessments,0);assert.equal((await counts()).credits,0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM import_approval a JOIN import_batch b ON b.id=a.batch WHERE b.owner=$1",[owner])).rows[0].n,0,"Mixed context must not approve photo processing");
    console.log(JSON.stringify({owner,first:first.id,second:second.id,photos:photos.id,mixed:third.id,zeroBooksAndPhotosBeforeMixed:true,contextCredits:0,photosAwaitApproval:true}));
  }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
