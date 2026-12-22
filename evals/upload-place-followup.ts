import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool, transaction } from "../packages/db";
import { applyPlacement, commitAutomaticPlaces } from "../packages/domain/photo-placement";
import { seed } from "./wave31-fixture";
import { startDriveImport } from "../packages/domain/google-drive";
import { matchPersonalPlaces, readPersonalPlaces } from "../packages/domain/personal-places";
import { lookupPlacesAtPin, searchPhotoPlaces } from "../packages/domain/photo-place";
import { readUploadReviews } from "../packages/domain/upload-review";
import { saveAssessmentPrice } from "../packages/domain/assessment-cost";
import { receiveSidecar } from "../packages/domain/metadata";
import { chromium } from "playwright";
import { authenticate, origin } from "./wave31-fixture";
import { mkdir } from "node:fs/promises";

async function main() {
  const fixture = await seed();
  const { rows: [{ owner }] } = await pool.query("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  process.env.GOOGLE_CLIENT_ID = "12345-upload-fixture.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET = "synthetic-upload-fixture";
  process.env.GOOGLE_DRIVE_PROJECT_NUMBER = "12345";
  process.env.GOOGLE_DRIVE_ENCRYPTION_KEY = Buffer.alloc(32).toString("base64");
  process.env.GOOGLE_MAPS_BROWSER_KEY = "fixture-browser-key";
  const selection = randomUUID();
  const input = { project: fixture.project, selection, token: "fixture-token", expiresIn: 3600,
    files: [{ id: "zip1", name: "takeout-20261218T021230Z-001.zip", size: 1_000_000 }, { id: "zip2", name: "takeout-20261218T021230Z-002.zip", size: 2_000_000 },
      { id: "image1", name: "photo.jpg", size: 5000 }, { id: "image2", name: "photo2.jpg", size: 5000 }] };
  const batch = await startDriveImport(owner, input);
  assert.equal(await startDriveImport(owner, input), batch);
  const { rows: groups } = await pool.query<{ id: string; client_key: string; names: string[]; files: number }>(`SELECT b.id,b.client_key,b.archive_names AS names,count(i.file)::int AS files
    FROM import_batch b JOIN google_drive_import d ON d.batch=b.id JOIN google_drive_item i ON i.import=d.id WHERE d.selection=$1 GROUP BY b.id`, [selection]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map(g=>g.files).sort(), [1,1,2]);
  assert.ok(groups.some(g=>g.names.includes("takeout-20261218T021230Z-002.zip")));
  const archives = groups.filter(group => group.files === 1);
  await pool.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'album','split.jpg',$2)`,
    [archives[0].id,fixture.assets[399]]);
  const sidecar = await receiveSidecar(owner, fixture.project, { batch: archives[1].client_key, relative: "album/split.jpg.json",
    filename: "split.jpg.json", text: JSON.stringify({ title: "split.jpg", geoDataExif: { latitude: -37.81, longitude: 144.96 } }) });
  assert.ok(sidecar.matched, "Separate archives from the same Takeout export still match supplemental metadata");
  const { rows: [item] } = await pool.query(`SELECT d.batch,i.upload,i.import,i.name,i.bytes FROM google_drive_item i JOIN google_drive_import d ON d.id=i.import
    WHERE d.selection=$1 AND i.file='zip1'`, [selection]);
  await pool.query("UPDATE google_drive_item SET state='done',transferred_bytes=bytes WHERE import=$1", [item.import]);
  await pool.query("UPDATE google_drive_import SET state='done',token=NULL WHERE id=$1", [item.import]);
  await pool.query(`INSERT INTO upload_session(id,owner,project,batch,name,bytes,review_required,scan_total,scan_checked,scan_new,scan_started_at)
    VALUES($1,$2,$3,$4,$5,$6,true,10,5,4,now()-interval '10 seconds')`,
    [item.upload,owner,fixture.project,item.batch,item.name,item.bytes]);
  await saveAssessmentPrice(owner,{currency:"AUD",inputRate:1,outputRate:2});
  const reviews=await readUploadReviews(owner);
  assert.equal(reviews.length,3);
  const scan=reviews.find(row=>row.id===item.batch)?.progress?.scan;
  assert.equal(scan?.checked,5);assert.equal(scan?.total,10);assert.ok(scan?.eta && scan.eta>0);
  assert.ok(scan?.current && scan.expected && Math.abs(scan.expected / scan.current - 2)<.0001);

  const photoBatch = groups.find(group => group.files === 2)!;
  await pool.query("UPDATE google_drive_item SET state='done',transferred_bytes=bytes WHERE import IN (SELECT id FROM google_drive_import WHERE batch=$1)",[photoBatch.id]);
  await pool.query("UPDATE google_drive_import SET state='done',token=NULL WHERE batch=$1",[photoBatch.id]);
  const { rows: [approval] } = await pool.query(`INSERT INTO import_approval(batch,quote,review_key,approved_at)
    VALUES($1,$2,'fixture',now()-interval '1 minute') RETURNING id`, [photoBatch.id,{toProcess:2,cost:.04,rate:{currency:"AUD"}}]);
  await pool.query("UPDATE asset SET assessment_approval=$1 WHERE id=ANY($2::uuid[])",[approval.id,fixture.assets.slice(4,6)]);
  await pool.query("UPDATE asset SET state='queued' WHERE id=$1",[fixture.assets[5]]);
  await pool.query(`INSERT INTO photo_assessment_usage(owner,asset,approval,model,reassessment,input_tokens,output_tokens,measured,currency,estimated_cost)
    VALUES($1,$2,$3,'fixture',false,100,20,true,'AUD',.02)`,[owner,fixture.assets[4],approval.id]);
  const processing = (await readUploadReviews(owner)).find(row=>row.id===photoBatch.id)?.progress?.processing;
  assert.equal(processing?.done,1);
  assert.equal(processing?.total,2);
  assert.ok(processing?.eta && processing.eta>0);
  assert.ok(Math.abs(processing!.costs[0].expected!-.04)<.0001);

  const pin={latitude:-37.81,longitude:144.96};
  await transaction(async tx=>{
    await applyPlacement(tx,owner,null,{op:"namePlace",assets:[fixture.assets[0]],request:randomUUID(),place:{label:"My custom cafe",point:pin}});
    const {rows:[fact]}=await tx.query<{fingerprint:string}>("SELECT fingerprint FROM photo_capture_fact WHERE asset=$1",[fixture.assets[1]]);
    const automatic=await commitAutomaticPlaces(tx,owner,[{asset:fixture.assets[1],expectedRevision:null,fingerprint:fact.fingerprint,
      place:{id:randomUUID(),label:"Copied suggestion",point:pin,source:"geoapify",externalId:randomUUID(),kind:"venue"},rule:"gps-sign",evidence:[]}],async()=>true);
    assert.ok(automatic);
    assert.equal((await tx.query("SELECT mode FROM photo_place_decision WHERE owner=$1 AND asset=$2 AND project IS NULL",[owner,fixture.assets[1]])).rows[0].mode,"automatic");
  });
  const catalog=await readPersonalPlaces(owner);
  assert.ok(catalog.some(place=>place.name==="My custom cafe"));
  assert.ok(!catalog.some(place=>place.name==="Copied suggestion"));
  assert.equal(matchPersonalPlaces(catalog,undefined,{...pin,latitude:pin.latitude+.0002},true)[0]?.placeLabel,"My custom cafe");
  assert.equal(matchPersonalPlaces(catalog,undefined,{...pin,latitude:pin.latitude+.0004},true).length,0);
  assert.equal((await readPersonalPlaces(randomUUID())).length,0);
  const realFetch=globalThis.fetch;
  process.env.MAP_PLACE_PROVIDER="geoapify";
  process.env.GEOAPIFY_API_KEY="fixture-lookup";
  globalThis.fetch=async()=>new Response(null,{status:503});
  try{
    const near=await lookupPlacesAtPin(pin,undefined,true,owner);
    assert.equal(near[0].source,"personal");
    assert.equal((await searchPhotoPlaces("custom cafe",pin,undefined,true,false,false,owner))[0].source,"personal");
  }finally{globalThis.fetch=realFetch;}
  console.log("Separate ZIP batches, immediate transfer entries, scan cost/ETA, private confirmed locations and strict radius passed.");

  if(process.argv.includes("--browser")){
    const output=".local/upload-place-evidence";
    await mkdir(output,{recursive:true});
    const browser=await chromium.launch();
    try{
      for(const width of [1440,390,320,768,1024,1920]){
        const context=await browser.newContext({viewport:{width,height:width===390?844:900},hasTouch:width===390,reducedMotion:"reduce"});
        await authenticate(context,fixture.token);
        const page=await context.newPage();
        await page.goto(origin+"/reports",{waitUntil:"load"});
        await page.getByText("takeout-20261218T021230Z-002.zip",{exact:true}).waitFor();
        await page.getByRole("progressbar",{name:"Photo estimate progress"}).first().waitFor();
        assert.equal(await page.getByRole("progressbar",{name:"Photo estimate progress"}).first().getAttribute("value"),"5");
        await page.waitForFunction(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
        await page.screenshot({path:output+"/uploads-"+width+".png"});
        await page.goto(origin+"/places",{waitUntil:"load"});
        await page.getByRole("heading",{name:"Your places"}).waitFor();
        const search=page.getByRole("textbox",{name:"Search your places"});
        await search.fill("my custom cafe");
        assert.equal(await page.locator(".personal-place-card").count(),1);
        await page.waitForFunction(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1);
        await page.screenshot({path:output+"/places-"+width+".png"});
        await page.locator(".personal-place-link").filter({hasText:"My custom cafe"}).click();
        await page.getByRole("heading",{name:"My custom cafe",exact:true}).waitFor();
        await page.locator(".place-day-card").first().waitFor();
        const exactPlace=new URL(page.url()).searchParams.get("place");assert.ok(exactPlace);
        await page.getByRole("link",{name:"View 1 photo",exact:true}).click();
        await page.locator("[data-gallery-photo]").first().waitFor();
        assert.equal(await page.locator("[data-gallery-photo]").count(),1);
        assert.equal(new URL(page.url()).searchParams.get("place"),exactPlace);
        await page.reload({waitUntil:"load"});
        assert.equal(await page.locator("[data-gallery-photo]").count(),1);
        if (width === 1440 || width === 390) {
          await page.goto(origin+"/photos?photo="+fixture.assets[0],{waitUntil:"load"});
          const viewer=page.getByRole("dialog",{name:"Photo viewer"});
          await viewer.getByRole("button",{name:"My custom cafe",exact:true}).click();
          await page.waitForURL(url=>url.pathname==="/photos"&&url.searchParams.get("location")===fixture.assets[0]);
          await page.goBack();
          await viewer.waitFor();
          await page.screenshot({path:output+"/photo-place-return-"+width+".png"});
        }
        await context.close();
      }
      console.log("Upload overview and place library verified in Chromium across six viewport sizes.");
    }finally{await browser.close();}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
