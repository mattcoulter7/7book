import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {chromium,type BrowserContext} from "playwright";
import {pool,transaction} from "@7book/db";
import {authenticate,checkScreenAccessibility,origin} from "./wave31-fixture";
import {readContextReceipt,readContextReceipt as receiptDetails} from "@7book/domain/account-context-import";
import {readContextSources} from "@7book/domain/context-source";
import {readBoard} from "@7book/domain/board";
import {readBook} from "@7book/domain/books";
import {editSharing} from "@7book/domain/sharing";
import {renameBook} from "@7book/domain/projects";
import {storagePath} from "@7book/storage";
import {bookOccurrences,occurrenceLabel} from "@7book/book/occurrences";

async function until<T>(read:()=>Promise<T>,accept:(value:T)=>boolean,message:string){
  const end=Date.now()+180_000;while(Date.now()<end){const value=await read();if(accept(value))return value;await delay(450)}throw new Error(message);
}
async function main(){
  assert.ok(["/seven_v23_e2e","/seven_v2_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use an isolated fixture database");
  const fixture=JSON.parse(await readFile(".local/v23-ingestion-evidence/result.json","utf8"));
  const owner=fixture.owner,foreign=randomUUID(),email=foreign+"@example.test",token=randomUUID(),foreignToken=randomUUID(),marker="V23 PRIVATE EVENT MARKER";
  const folder=".local/v23-ui-evidence/context-removal";await mkdir(folder,{recursive:true});
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email) VALUES($1::uuid,'v23-foreign',$1::uuid::text,'Viewer fixture',true,$2)",[foreign,email]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[foreign,"Viewer fixture",email]);
    for(const [account,session] of [[owner,token],[foreign,foreignToken]])await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),session,account]);
  });
  const timeline=(await receiptDetails(owner,fixture.second)).result!.sources[0].sourceId!;
  const calendar=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:v23-private-outside","DTSTART:20240101T010000Z","DTEND:20240101T020000Z",`LOCATION:${marker}`,"END:VEVENT","END:VCALENDAR"].join("\r\n");
  const path=`${folder}/Calendar.ics`;await writeFile(path,calendar);
  const browser=await chromium.launch();
  let context:BrowserContext|undefined;
  let tracing=false;
  let sharedGranted=false;
  try{
    context=await browser.newContext({baseURL:origin,viewport:{width:390,height:844},hasTouch:true});await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});tracing=true;
    const page=await context.newPage();page.setDefaultTimeout(90_000);
    await page.goto("/photos");await page.getByRole("link",{name:"Add place details",exact:true}).click();
    await page.getByLabel("Choose place details",{exact:true}).setInputFiles(path);
    await page.getByRole("button",{name:"Use across my library",exact:true}).waitFor();
    await page.screenshot({path:`${folder}/phone-consent.png`});
    const receipt=new URL(page.url()).searchParams.get("receipt")!;
    await page.getByRole("button",{name:"Use across my library",exact:true}).click();
    const saved=await until(()=>readContextReceipt(owner,receipt),r=>r.state==="active"&&!r.checking,"Marker import did not settle");
    assert.ok(!JSON.stringify(saved).includes(marker));
    await page.goto(`/place-details?receipt=${fixture.second}&return=%2Freports%3Fperiod%3Dall`);
    await page.getByRole("heading",{name:"Place details added",exact:true}).waitFor();
    await page.screenshot({path:`${folder}/phone-receipt.png`});
    await page.getByText("See changes",{exact:true}).click();
    const change=page.locator(".receipt-changes").filter({has:page.getByRole("heading",{name:"Coast",exact:true})}).getByRole("link").first();
    await page.screenshot({path:`${folder}/phone-receipt-photos.png`});
    await page.setViewportSize({width:1440,height:900});await page.screenshot({path:`${folder}/desktop-receipt-photos.png`});await page.setViewportSize({width:390,height:844});
    const changedAsset=new URL((await change.getAttribute("href"))!,origin).searchParams.get("photo")!;
    const printed=bookOccurrences((await readBook(owner,fixture.coast))!.scene).byAsset[changedAsset].find(item=>item.role==="interior")!;
    assert.ok(printed);
    await change.click();const viewer=page.getByRole("dialog",{name:"Photo viewer"});await viewer.waitFor();
    await viewer.getByRole("button",{name:occurrenceLabel(printed),exact:true}).click();
    await page.locator(`[data-frame-asset="${changedAsset}"][data-frame-page="${printed.page}"][aria-pressed="true"]`).waitFor();
    await page.goBack();await viewer.waitFor();
    await page.goBack();await page.getByRole("heading",{name:"Place details added",exact:true}).waitFor();
    await change.waitFor();await page.waitForFunction(key=>document.activeElement?.getAttribute("data-receipt-change")===key,`${fixture.coast}:${changedAsset}`);
    await editSharing(owner,fixture.coast,{op:"grant",email,viewer:foreign,role:"edit"});
    sharedGranted=true;
    const other=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900}});await authenticate(other,foreignToken);
    const shared=await other.newPage();
    const privatePayloads:string[]=[];
    shared.on("response",async response=>{
      if(new URL(response.url()).origin===origin&&(response.headers()["content-type"]??"").match(/json|text\/html/)){
        try{if((await response.text()).includes(marker))privatePayloads.push(response.url());}catch{}
      }
    });
    await shared.goto(`/projects/${fixture.coast}?view=book`);await shared.getByText("Shared with you · Can edit",{exact:true}).waitFor();
    await shared.screenshot({path:`${folder}/editor.png`});
    await shared.setViewportSize({width:390,height:844});await shared.screenshot({path:`${folder}/editor-phone.png`});await shared.setViewportSize({width:1440,height:900});
    assert.equal((await other.request.get(`/api/place-details?receipt=${receipt}`)).status(),404);
    assert.equal((await other.request.get(`/api/place-details?source=${timeline}`)).status(),404);
    assert.equal((await other.request.post("/api/place-details",{headers:{origin},data:{op:"promote",source:timeline,request:randomUUID()}})).status(),404);
    for(const route of ["/api/place-details?sources=1","/api/activity?snapshot=1",`/api/activity?snapshot=1&project=${fixture.coast}`,"/api/notifications"]){
      const response=await other.request.get(route);assert.ok(response.ok(),`${route}: ${response.status()}`);
      assert.match(response.headers()["cache-control"]??"",/private.*no-store/);
      const payload=await response.text();assert.ok(!payload.includes(marker),`${route} exposed private evidence`);
      assert.ok(!payload.includes(receipt),`${route} exposed the owner's receipt`);
    }
    // The account map endpoint has always required the project owner. A shared
    // proof has its own authorised artwork rather than access to owner map data.
    assert.equal((await other.request.get(`/api/photos/map?project=${fixture.coast}`)).status(),404);
    const ownerMap=await context.request.get(`/api/photos/map?project=${fixture.coast}`);
    assert.ok(ownerMap.ok());assert.match(ownerMap.headers()["cache-control"]??"",/private.*no-store/);assert.ok(!(await ownerMap.text()).includes(marker));
    const search=await other.request.post("/api/photo-search",{headers:{origin},data:{project:fixture.coast,text:"Museum",facets:[],visual:false}});
    assert.ok(search.ok());assert.match(search.headers()["cache-control"],/private.*no-store/);assert.ok(!(await search.text()).includes(marker));
    const privateSearch=await other.request.post("/api/photo-search",{headers:{origin},data:{project:fixture.coast,text:marker,facets:[],visual:false}});
    assert.ok(privateSearch.ok());assert.deepEqual((await privateSearch.json()).ids,[]);
    assert.equal((await other.request.get(`/api/projects/${fixture.coast}/exports/${fixture.after[0]}/book.pdf`)).status(),404);
    const bookRevision=(await readBook(owner,fixture.coast))!.book.revision;
    const sizePreviewPath=`/api/projects/${fixture.coast}/workspace?sizePreview=21x21&revision=${bookRevision}`;
    const editorPreview=await other.request.get(sizePreviewPath);assert.ok(editorPreview.ok());assert.ok(!JSON.stringify(await editorPreview.json()).includes(marker));
    await editSharing(owner,fixture.coast,{op:"role",viewer:foreign,role:"view"});await shared.reload();
    await shared.getByText("Shared with you · Can view",{exact:true}).waitFor();await shared.screenshot({path:`${folder}/viewer.png`});
    await shared.setViewportSize({width:390,height:844});await shared.screenshot({path:`${folder}/viewer-phone.png`});await shared.setViewportSize({width:1440,height:900});
    assert.equal((await other.request.get(sizePreviewPath)).status(),404);
    assert.deepEqual(privatePayloads,[]);
    await editSharing(owner,fixture.coast,{op:"revoke",viewer:foreign});sharedGranted=false;
    assert.equal((await other.request.get(`/api/photos/map?project=${fixture.coast}`)).status(),404);
    assert.ok(!JSON.stringify((await readBook(owner,fixture.coast))!.scene).includes(marker));
    await other.close();
    // Create a real separately consented grant of the same Timeline file for
    // one book. The library-only and everywhere removal choices must remain distinct.
    await page.goto(`/place-details?book=${fixture.coast}&return=%2Fphotos`);
    await page.getByLabel("Choose place details",{exact:true}).setInputFiles(".local/v23-ingestion-evidence/Timeline.json");
    const bookOnly=page.getByRole("button",{name:"This book only · Coast",exact:true});await bookOnly.waitFor();
    const restrictedReceipt=new URL(page.url()).searchParams.get("receipt")!;assert.ok(restrictedReceipt);
    await bookOnly.click();
    const restricted=await until(()=>readContextReceipt(owner,restrictedReceipt),value=>value.state==="active"&&!value.checking,"Restricted Timeline did not settle");
    assert.equal(restricted.scope,"book");assert.equal(restricted.project,fixture.coast);
    const restrictedSource=restricted.result?.sources[0]?.sourceId;assert.ok(restrictedSource&&restrictedSource!==timeline);
    await page.goto("/place-details?manage=1&return=%2Fphotos");
    const source=page.locator(".context-source-row").filter({has:page.getByRole("heading",{name:"Timeline",exact:true})});
    const removal=page.getByRole("dialog",{name:"Confirm place details removal"});
    const removeSource=source.getByRole("button",{name:"Remove from my library",exact:true});
    // Delay the actual impact response, dismiss the dialog, and release it.
    // A canceled request must never reopen a previously dismissed dialog.
    let impactStarted!:()=>void,releaseImpact!:()=>void;
    const impactReceived=new Promise<void>(resolve=>impactStarted=resolve);
    const impactGate=new Promise<void>(resolve=>releaseImpact=resolve);
    const impactPattern=`**/api/place-details?source=${timeline}&everywhere=0`;
    await page.route(impactPattern,async route=>{
      const response=await route.fetch();impactStarted();await impactGate;
      await route.fulfill({response}).catch(()=>{});
    },{times:1});
    await removeSource.click();await removal.waitFor();await impactReceived;
    await page.keyboard.press("Escape");await removal.waitFor({state:"hidden"});releaseImpact();
    await page.waitForTimeout(350);
    assert.equal(await removal.isVisible(),false,"A delayed impact must not reopen a dismissed dialog");
    await page.waitForFunction(()=>document.activeElement?.textContent?.includes("Remove from my library"));
    await removeSource.click();
    await removal.getByRole("heading",{name:"Remove Timeline from your library?",exact:true}).waitFor();
    await removal.getByText(/1 restricted use will remain/).waitFor();
    await removal.locator("img").evaluateAll(async images=>{for(const image of images)await (image as HTMLImageElement).decode();});
    await page.screenshot({path:`${folder}/phone-removal.png`});
    await checkScreenAccessibility(page,`${folder}/phone-removal-axe.json`);
    await page.setViewportSize({width:1440,height:900});await page.screenshot({path:`${folder}/desktop-removal.png`});
    await checkScreenAccessibility(page,`${folder}/desktop-removal-axe.json`);
    await page.setViewportSize({width:390,height:844});
    await removal.getByRole("button",{name:"Remove everywhere instead",exact:true}).click();
    await removal.getByRole("heading",{name:"Remove Timeline everywhere?",exact:true}).waitFor();
    await removal.getByText("This also removes every restricted use of this source in your books and uploads.",{exact:true}).waitFor();
    await removal.getByRole("button",{name:"Limit removal to your library",exact:true}).click();
    await removal.getByText(/1 restricted use will remain/).waitFor();
    await removal.getByRole("button",{name:"Remove everywhere instead",exact:true}).click();
    const confirmEverywhere=removal.getByRole("button",{name:"Remove everywhere",exact:true});
    await confirmEverywhere.waitFor();
    await removal.getByText(/may change/).waitFor();
    await renameBook(owner,fixture.coast,"Coast","Coast edited during removal");
    const [stale]=await Promise.all([page.waitForResponse(response=>response.request().method()==="POST"&&response.url().endsWith("/api/place-details")&&response.request().postDataJSON()?.op==="remove"),confirmEverywhere.click()]);
    assert.equal(stale.status(),409);
    await removal.getByRole("alert").filter({hasText:"Details changed. Check the updated removal before confirming."}).waitFor();
    assert.ok((await readContextSources(owner,null)).some(source=>source.id===timeline));
    assert.ok((await readContextSources(owner,null)).some(source=>source.id===restrictedSource));
    await renameBook(owner,fixture.coast,"Coast edited during removal","Coast");
    await removal.getByRole("button",{name:"Limit removal to your library",exact:true}).click();
    await removal.getByText(/1 restricted use will remain/).waitFor();
    await removal.getByRole("button",{name:"Remove everywhere instead",exact:true}).click();
    await removal.getByText(/may change/).waitFor();
    await page.screenshot({path:`${folder}/phone-removal-everywhere.png`});
    await checkScreenAccessibility(page,`${folder}/phone-removal-everywhere-axe.json`);
    await page.setViewportSize({width:1440,height:900});await page.screenshot({path:`${folder}/desktop-removal-everywhere.png`});
    await checkScreenAccessibility(page,`${folder}/desktop-removal-everywhere-axe.json`);await page.setViewportSize({width:390,height:844});
    // Complete the real request at the server but drop the browser response.
    // Recovery must confirm removed grants instead of asking indefinitely to retry.
    type RemovalRequest={op:string;source:string;everywhere:boolean;impact:string};
    let committed!: (value:{status:number;data:RemovalRequest})=>void;
    const removed=new Promise<{status:number;data:RemovalRequest}>(resolve=>committed=resolve);
    await page.route("**/api/place-details",async route=>{
      const data=route.request().postDataJSON();
      if(route.request().method()!=="POST"||data?.op!=="remove"){await route.continue();return;}
      const response=await route.fetch();committed({status:response.status(),data});await route.abort("failed");
    },{times:1});
    await confirmEverywhere.click();const removalResult=await removed;assert.equal(removalResult.status,200);
    await removal.waitFor({state:"hidden"});await page.getByRole("status").filter({hasText:"Timeline removed everywhere."}).waitFor();
    const replay=await context.request.post("/api/place-details",{headers:{origin},data:removalResult.data});assert.equal(replay.status(),404);
    await until(()=>readContextSources(owner,null),sources=>!sources.some(item=>item.id===timeline||item.id===restrictedSource),"Both Timeline grants must be removed");
    await page.goto(`/place-details?receipt=${fixture.second}`);await page.getByRole("heading",{name:"Timeline removed",exact:true}).waitFor();
    assert.deepEqual((await receiptDetails(owner,fixture.second)).activeSources,[]);
    for(const book of [fixture.coast,fixture.weekend]){
      const board=await until(()=>readBoard(owner,book),board=>!board.memories.some(memory=>memory.location==="Market Bakery"),"Source-dependent visit was not removed");
      assert.ok(board.memories.some(memory=>memory.location==="Morning lookout"));
      const proof=await until(()=>readBook(owner,book),value=>Boolean(value&&!value.blocked),"Proof did not settle after removal");assert.ok(proof);
    }
    const {rows:[job]}=await pool.query("SELECT artifact FROM export_job WHERE id=$1 AND owner=$2",[fixture.prior,owner]);
    assert.equal(createHash("sha256").update(await readFile(storagePath(job.artifact.key+"/book.pdf"))).digest("hex"),fixture.frozen);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_observation WHERE source=$1",[timeline])).rows[0].n,0);
    console.log(JSON.stringify({owner,receipt,timeline,privateMarkerDenied:true,editorViewer:true,scopedRemoval:true,oldPdfUnchanged:true}));
  }finally{
    try{if(tracing)await context!.tracing.stop({path:`${folder}/trace.zip`});}
    finally{try{if(sharedGranted)await editSharing(owner,fixture.coast,{op:"revoke",viewer:foreign});}finally{await browser.close();}}
  }
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
