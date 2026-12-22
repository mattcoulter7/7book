import assert from "node:assert/strict";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium,firefox,webkit,type Page } from "playwright";
import { authenticate,origin } from "./wave31-fixture";
import { openBookPhotoSources } from "./book-ui";
import { pool } from "@7book/db";
import { readContextReceipt } from "@7book/domain/account-context-import";
import { readContextSources } from "@7book/domain/context-source";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import { readBoard } from "@7book/domain/board";

const evidence=".local/v21-browser-evidence";
const screens=[{width:1440,height:900},{width:320,height:800},{width:390,height:844},{width:768,height:1024},{width:1024,height:768},{width:1920,height:1080}];
const phone={width:390,height:844};
async function until<T>(read:()=>Promise<T>,accept:(value:T)=>boolean,message:string){
  const deadline=Date.now()+120_000;
  while(Date.now()<deadline){const value=await read();if(accept(value))return value;await delay(400);}
  throw new Error(message);
}
async function assertLayout(page:Page) {
  const errors=await page.evaluate(()=>{
    const failures:string[]=[];
    if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1)failures.push("horizontal document overflow");
    for(const element of document.querySelectorAll<HTMLElement>(".source-options button,.source-options a,.context-sheet button,.context-sheet input,.context-source-row button")){
      const box=element.getBoundingClientRect();
      if(box.width && (box.left<0 || box.right>innerWidth+1))failures.push("clipped "+element.textContent);
    }
    return failures;
  });
  assert.deepEqual(errors,[]);
}
async function settle(page:Page) {
  await page.evaluate(()=>document.fonts.ready);
  for(const image of await page.locator("[data-gallery-photo] img,.receipt-changes img").all()){
    await image.scrollIntoViewIfNeeded();
    await image.evaluate(async(node:HTMLImageElement)=>{await node.decode();});
  }
  await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const fixture=JSON.parse(await readFile(".local/v21-ingestion-evidence/fixture.json","utf8")) as {
    owner:string;token:string;project:string;other:string;assets:string[];timeline:string;
  };
  await mkdir(evidence,{recursive:true});
  const records:unknown[]=[];
  const bookPath="/projects/"+fixture.project+"?view=photos";
  const scopePlacement=async(project:string|null)=>(await effectivePhotoPlacement(pool,fixture.owner,project,fixture.assets))
    .map(({asset,place_id,local_day,mode})=>({asset,place_id,local_day,mode})).sort((a,b)=>a.asset.localeCompare(b.asset));
  const sourceIds=async()=>(await readContextSources(fixture.owner,null)).map(({id})=>id).sort();
  const usage=async()=>(await pool.query(`SELECT
    (SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1) AS assessments,
    (SELECT count(*)::int FROM credit_entry WHERE owner=$1) AS credits`,[fixture.owner])).rows[0];
  const baseline={book:await scopePlacement(fixture.project),other:await scopePlacement(fixture.other),library:await scopePlacement(null),sources:await sourceIds(),usage:await usage()};
  assert.ok(!(await readBoard(fixture.owner,fixture.project)).memories.some(memory=>memory.location==="Market Bakery"),"The ingest fixture retracts its first Timeline source.");
  const assertNoActivation=async()=>{
    assert.deepEqual(await scopePlacement(fixture.project),baseline.book);
    assert.deepEqual(await scopePlacement(fixture.other),baseline.other);
    assert.deepEqual(await scopePlacement(null),baseline.library);
    assert.deepEqual(await sourceIds(),baseline.sources);
    assert.deepEqual(await usage(),baseline.usage);
  };
  const files=[
    {name:"Timeline.json",mimeType:"application/json",buffer:Buffer.from(fixture.timeline)},
    {name:"MapsActivity.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify([
      {header:"Maps",title:"Directions to Market Bakery",time:"2025-02-01T00:50:00Z"},
    ]))},
  ];
  for(const engine of [chromium,firefox,webkit]){
    const browser=await engine.launch();
    try{
      for(const viewport of engine===chromium?screens:[phone]){
        const label=engine.name()+"-"+viewport.width;
        const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width<=390,reducedMotion:"reduce",timezoneId:"Australia/Sydney"});
        await context.tracing.start({screenshots:true,snapshots:true,sources:false});
        try{
          await authenticate(context,fixture.token);
          const page=await context.newPage();
          page.on("pageerror",error=>console.warn("Browser error",error.message));
          page.setDefaultTimeout(75_000);
          await Promise.all([page.waitForResponse(response=>response.url().includes("/api/activity?snapshot=1")&&response.ok(),{timeout:60_000}),
            page.goto(bookPath,{waitUntil:"domcontentloaded"})]);
          const trigger=await openBookPhotoSources(page);
          const menu=page.locator("#photo-sources");
          const contextEntry=menu.getByRole("link",{name:"Add place details",exact:true});
          await contextEntry.waitFor();
          await assertLayout(page);
          await page.screenshot({path:evidence+"/open-"+label+".png"});
          await page.keyboard.press("Escape");
          await menu.waitFor({state:"hidden"});
          const triggerHandle=await trigger.elementHandle();assert.ok(triggerHandle);
          await page.waitForFunction(node=>node===document.activeElement,triggerHandle);
          await triggerHandle.dispose();
          await openBookPhotoSources(page);
          await contextEntry.click();
          await page.getByRole("heading",{name:"Add place details",exact:true}).waitFor();
          assert.equal(new URL(page.url()).searchParams.get("book"),fixture.project);
          assert.equal(await page.getByRole("button",{name:"Choose files",exact:true}).isEnabled(),true);
          await assertLayout(page);
          const chooser=page.waitForEvent("filechooser");
          await page.getByRole("button",{name:"Choose files",exact:true}).click();
          await (await chooser).setFiles(files);
          if(engine===chromium&&viewport.width===1440)await page.screenshot({path:evidence+"/upload-in-flight.png",fullPage:true});
          const consentHeading=page.getByRole("heading",{name:"Use these details to find places?",exact:true});
          await consentHeading.waitFor({timeout:120_000});
          const receipt=new URL(page.url()).searchParams.get("receipt")!;
          assert.ok(receipt);
          const preview=await readContextReceipt(fixture.owner,receipt);
          assert.equal(preview.state,"inspecting");
          assert.equal(preview.scope,null);
          assert.equal(preview.confirmedAt,null);
          assert.equal(preview.credits,0);
          assert.ok(preview.products.some(product=>product.product==="timeline"&&product.records>0));
          assert.ok(preview.products.some(product=>product.product==="maps-activity"&&product.records>0));
          const timeline=page.getByRole("checkbox",{name:/^Timeline/});
          const sensitive=page.getByRole("checkbox",{name:"Include sensitive Maps activity",exact:true});
          const maps=page.getByRole("checkbox",{name:/^Maps activity/});
          const bookConsent=page.getByRole("button",{name:"This book only · Market day",exact:true});
          const libraryConsent=page.getByRole("button",{name:"Use across my library",exact:true});
          assert.equal(await sensitive.isChecked(),false);
          assert.equal(await maps.isDisabled(),true);
          assert.equal(await maps.isChecked(),false);
          assert.equal(await timeline.isChecked(),true);
          assert.equal(await bookConsent.isEnabled(),true);
          await timeline.uncheck();
          assert.equal(await bookConsent.isDisabled(),true);
          assert.equal(await libraryConsent.isDisabled(),true);
          if(viewport.width<=390)await timeline.tap();
          else {await timeline.focus();await page.keyboard.press("Space");}
          assert.equal(await timeline.isChecked(),true);
          assert.equal(await bookConsent.isEnabled(),true);
          await assertNoActivation();
          await assertLayout(page);
          await page.screenshot({path:evidence+"/"+label+"-chooser.png",fullPage:true});
          await page.screenshot({path:evidence+"/"+label+"-consent-viewport.png"});
          await page.addScriptTag({path:".local/wave31-axe/package/axe.min.js"});
          const axe=await page.evaluate(async()=> (await (window as any).axe.run()).violations.map(({id,impact,nodes}:any)=>({id,impact,nodes:nodes.map(({target}:any)=>target)})));
          assert.deepEqual(axe,[]);
          if(engine===chromium&&viewport.width===1440){
            // Reports only carries the receipt and return route. The earlier
            // owned-book origin still determines the narrower consent option.
            await page.goto("/reports?period=all");
            await page.locator(`a[href*="receipt=${receipt}"]`).click();
            await bookConsent.waitFor();assert.ok(await bookConsent.isEnabled());
            assert.equal(await sensitive.isChecked(),false);
            await bookConsent.focus();await page.keyboard.press("Enter");
            await page.getByRole("heading",{name:/Updating places|Place details added/}).waitFor();
            const saved=await until(()=>readContextReceipt(fixture.owner,receipt),result=>result.state==="active"&&!result.checking,"Book-only Timeline did not settle");
            assert.equal(saved.scope,"book");
            assert.equal(saved.project,fixture.project);
            assert.equal(saved.credits,0);
            assert.equal(saved.placed,1);
            assert.equal(saved.books,1);
            assert.deepEqual(saved.result?.sources.map(source=>source.product),["timeline"]);
            const sourceId=saved.result?.sources[0].sourceId;
            assert.ok(sourceId);
            assert.deepEqual(saved.changes.map(({asset,project,outcome})=>({asset,project,outcome})),[{asset:fixture.assets[2],project:fixture.project,outcome:"placed"}]);
            const consent=(await pool.query("SELECT consent FROM context_import_receipt WHERE id=$1 AND owner=$2",[receipt,fixture.owner])).rows[0].consent;
            assert.equal(consent.activity,false);
            assert.deepEqual(consent.products,["timeline"]);
            const board=await readBoard(fixture.owner,fixture.project);
            assert.ok(board.memories.some(memory=>memory.location==="Market Bakery"&&memory.photos.some(photo=>photo.id===fixture.assets[2])));
            assert.deepEqual(await scopePlacement(fixture.other),baseline.other);
            assert.deepEqual(await scopePlacement(null),baseline.library);
            assert.deepEqual(await usage(),baseline.usage);
            await page.getByRole("heading",{name:"Place details added",exact:true}).waitFor({timeout:120_000});
            await page.getByText("1 photo placed",{exact:true}).waitFor();
            await page.reload();
            await page.getByRole("heading",{name:"Place details added",exact:true}).waitFor();
            await page.getByText("See changes",{exact:true}).click();
            const changed=page.locator(".receipt-changes").getByRole("link",{name:"View placed photo",exact:true});
            assert.equal(new URL((await changed.getAttribute("href"))!,origin).searchParams.get("photo"),fixture.assets[2]);
            await settle(page);
            await page.screenshot({path:evidence+"/uploaded.png",fullPage:true});
            await changed.click();
            await page.getByRole("dialog",{name:"Photo viewer"}).waitFor();
            await page.getByText("Market Bakery",{exact:true}).first().waitFor();
            await page.goBack();
            await page.getByRole("heading",{name:"Place details added",exact:true}).waitFor();
            await page.goto("/photos");
            await page.getByRole("link",{name:"Add place details",exact:true}).click();
            const source=page.locator(".context-source-row").filter({has:page.getByRole("heading",{name:"Timeline",exact:true})});
            await source.getByText(/Market day/).waitFor();
            await settle(page);
            await page.screenshot({path:evidence+"/library-scope.png",fullPage:true});
            await source.getByRole("button",{name:"Remove",exact:true}).click();
            const impact=page.getByRole("dialog",{name:"Confirm place details removal"});
            await impact.getByText(/may change/).waitFor();
            await page.screenshot({path:evidence+"/removal-confirm.png",fullPage:true});
            await impact.getByRole("button",{name:"Keep details",exact:true}).click();
            assert.ok((await sourceIds()).includes(sourceId));
            await source.getByRole("button",{name:"Remove",exact:true}).click();
            await impact.getByText(/may change/).waitFor();
            await impact.getByRole("heading",{name:"Remove Timeline from Market day?",exact:true}).waitFor();
            await impact.getByRole("button",{name:"Remove from this book",exact:true}).click();
            await until(sourceIds,ids=>!ids.includes(sourceId),"Timeline source did not retract");
            await until(()=>readBoard(fixture.owner,fixture.project),value=>!value.memories.some(memory=>memory.location==="Market Bakery"),"Book did not retract the automatic placement");
            await assertNoActivation();
            await page.reload();
            assert.equal(await source.count(),0);
            await page.goto("/connected-accounts");
            await page.getByRole("heading",{name:"Connected accounts",exact:true}).waitFor();
            assert.equal(await page.getByRole("button",{name:/Connect Google Calendar/iu}).count(),0);
            await page.getByText("Use a Calendar export (.ics)",{exact:false}).waitFor();
            await page.getByRole("link",{name:"Add place details",exact:true}).waitFor();
            assert.equal((await page.request.get("/api/calendar/google/connection")).status(),404);
            await page.screenshot({path:evidence+"/calendar-import.png",fullPage:true});
            await page.goto(bookPath);
            await openBookPhotoSources(page);
            await page.locator("#photo-sources").getByRole("button",{name:"Google Photos",exact:true}).click();
            const openPhotos=page.getByRole("button",{name:"Open Google Photos",exact:true});
            if(await openPhotos.count()){
              await page.goto("/imports/google");
              await page.getByRole("heading",{name:"Import from Google Photos",exact:true}).waitFor();
            } else {
              await page.getByText(/Direct import isn.t available here yet/).waitFor();
              assert.equal((await page.request.get("/imports/google")).status(),404,"Disabled Google Photos configuration is handled by the existing route guard.");
            }
            await page.goto("/imports/drive");
            await page.getByRole("heading",{name:"Google Drive",exact:true}).waitFor();
            // Dedicated provider tests cover authorized OAuth. The isolated
            // fixture must preserve the documented disabled-provider states as well.
          }else{
            await page.getByRole("button",{name:"Cancel",exact:true}).click();
            await page.getByRole("heading",{name:"Add place details",exact:true}).waitFor();
            const canceled=await readContextReceipt(fixture.owner,receipt);
            assert.equal(canceled.state,"canceled");
            assert.equal(canceled.scope,null);
            await assertNoActivation();
            await page.getByRole("link",{name:/Back to/}).first().click();
            await page.waitForURL(url=>url.pathname==="/projects/"+fixture.project&&url.searchParams.get("view")==="photos");
          }
          records.push({browser:engine.name(),width:viewport.width,axe:[],geometry:"pass",actualInspection:true,consent:engine===chromium&&viewport.width===1440?"book-only and removed":"canceled without activation"});
        }finally{
          await context.tracing.stop({path:evidence+"/"+label+".zip"});
          await context.close();
        }
      }
    }finally{await browser.close();}
  }
  await writeFile(evidence+"/results.json",JSON.stringify(records,null,2));
  console.log(JSON.stringify({matrix:records,upload:"real tus Timeline and Maps activity inspection, affirmative book-only consent, reload, cancellation and removal"}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
