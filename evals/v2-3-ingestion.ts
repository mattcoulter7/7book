import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { authenticate, checkScreenAccessibility, origin } from "./wave31-fixture";
import { readContextReceipt } from "@7book/domain/account-context-import";
import { saveAssessmentPrice,recordAssessment } from "@7book/domain/assessment-cost";
import { lock, embeddingSpace } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { createProject } from "@7book/domain/projects";
import { editLibrary } from "@7book/domain/library";
import { readBook, editBook } from "@7book/domain/books";
import { readBoard } from "@7book/domain/board";
import { storagePath } from "@7book/storage";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import {bookOccurrences,occurrenceLink} from "@7book/book/occurrences";
import type {Scene} from "@7book/book/types";
import {readBatchProgress} from "@7book/domain/upload-review";

const evidence=".local/v23-ingestion-evidence";
const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
async function until<T>(read:()=>Promise<T>,accept:(value:T)=>boolean,message:string){
  const deadline=Date.now()+240_000;
  while(Date.now()<deadline){const value=await read();if(accept(value))return value;await delay(500)}
  throw new Error(message);
}

async function main(){
  assert.ok(["/seven_v2_e2e","/seven_v23_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use the isolated fixture database");
  const owner=randomUUID(),token=randomUUID();
  await mkdir(evidence,{recursive:true});
  await transaction(async(tx)=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES($1::uuid,'v23-fixture',$1::uuid::text,'V2.3 account fixture',true,'Australia/Sydney')",[owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[owner,"V2.3 account fixture",owner+"@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'4 hours\',now(),now())',[randomUUID(),token,owner]);

  });
  const counts=async()=> (await pool.query(`SELECT (SELECT count(*)::int FROM project WHERE owner=$1) AS projects,
    (SELECT count(*)::int FROM asset WHERE owner=$1) AS photos,(SELECT count(*)::int FROM import_batch WHERE owner=$1) AS batches,
    (SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1) AS assessments,(SELECT count(*)::int FROM credit_entry WHERE owner=$1) AS credits`,[owner])).rows[0];
  assert.deepEqual(await counts(),{projects:0,photos:0,batches:0,assessments:0,credits:0});
  const calendar=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:v23-market-plan","DTSTART:20250201T011000Z","DTEND:20250201T014000Z","LOCATION:Market Bakery","END:VEVENT","END:VCALENDAR"].join("\r\n");
  const calendarFile=`${evidence}/Calendar.ics`;await writeFile(calendarFile,calendar);
  const browser=await chromium.launch();
  let traceNumber=0;
  async function open(){const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900},acceptDownloads:true,timezoneId:"Australia/Sydney"});await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});const page=await context.newPage();page.setDefaultTimeout(120_000);return {context,page};}
  async function close(session:Awaited<ReturnType<typeof open>>){await session.context.tracing.stop({path:`${evidence}/trace-${++traceNumber}.zip`});await session.context.close();}
  async function capturePair(page:Page,label:string,fullPage=false){
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      await page.setViewportSize(viewport);await page.evaluate(async()=>{
        await document.fonts.ready;
        for(const node of document.images){
          const rect=node.getBoundingClientRect();
          if(rect.width>0&&rect.bottom>0&&rect.top<innerHeight)await node.decode();
        }
        for(const node of document.querySelectorAll<SVGImageElement>(".book-leaf svg image")){
          const rect=node.getBoundingClientRect(),source=node.getAttribute("href");
          if(source&&rect.width>0&&rect.bottom>0&&rect.top<innerHeight){const image=new Image();image.src=source;await image.decode();}
        }
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      });
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),`${label} overflow at ${viewport.width}`);
      await page.screenshot({path:`${evidence}/${label}${viewport.width===390?"-phone":""}.png`,fullPage});
      await checkScreenAccessibility(page,`${evidence}/${label}-${viewport.width}-axe.json`);
    }
    await page.setViewportSize({width:1440,height:900});
  }
  async function uploadDetails(page:Page, file:string, label:string){
    await page.goto("/place-details?return=%2Fphotos");
    await page.getByLabel("Choose place details",{exact:true}).setInputFiles(file);
    await page.getByRole("button",{name:"Use across my library",exact:true}).waitFor();
    assert.ok(await page.getByRole("button",{name:"Use across my library",exact:true}).isEnabled());
    await capturePair(page,`${label}-consent`);
    const receipt=new URL(page.url()).searchParams.get("receipt")!;assert.ok(receipt);
    await page.getByRole("button",{name:"Use across my library",exact:true}).click();
    await page.getByText(/You can leave now|No places changed yet|up to date/).first().waitFor();
    return receipt;
  }
  try{
    let session=await open();
    await session.page.goto("/photos");
    await session.page.getByRole("link",{name:"Add place details",exact:true}).click();
    await session.page.getByLabel("Choose place details",{exact:true}).waitFor({state:"attached"});
    assert.deepEqual(await counts(),{projects:0,photos:0,batches:0,assessments:0,credits:0});
    const first=await uploadDetails(session.page,calendarFile,"calendar");
    await close(session);
    const saved=await until(()=>readContextReceipt(owner,first),(r)=>r.state==="active"&&!r.checking,"Calendar did not activate with browser closed");
    assert.equal(saved.scope,"library");assert.equal(saved.credits,0);assert.equal(saved.placed,0);
    assert.deepEqual(await counts(),{projects:0,photos:0,batches:0,assessments:0,credits:0});
    const source=saved.result?.sources[0]?.sourceId;assert.ok(source);
    console.log(JSON.stringify({first,source,zeroPhotos:true,zeroProjects:true,zeroCredits:true,closedBrowser:true}));
    session=await open();await session.page.goto(`/place-details?receipt=${first}`);await session.page.getByRole("heading",{name:"Calendar saved",exact:true}).waitFor();
    assert.ok(await session.page.getByText("Across your library",{exact:true}).isVisible());
    assert.ok(await session.page.getByText("1 Feb 2025",{exact:true}).isVisible());
    assert.ok(await session.page.getByRole("link",{name:"Add photos",exact:true}).isVisible());
    assert.equal(await session.page.locator(".context-source-row").count(),0,"The result keeps source management and import history separate");
    await capturePair(session.page,"calendar-saved");
    await session.page.getByRole("link",{name:"Manage sources",exact:true}).click();
    await session.page.getByRole("heading",{name:"Active sources",exact:true}).waitFor();
    await session.page.locator(".context-source-row").filter({has:session.page.getByRole("heading",{name:"Calendar",exact:true})}).getByRole("button",{name:"Remove from my library",exact:true}).waitFor();
    await session.page.goBack();await session.page.getByRole("heading",{name:"Calendar saved",exact:true}).waitFor();
    assert.deepEqual(await counts(),{projects:0,photos:0,batches:0,assessments:0,credits:0});
    await session.page.goto("/reports?period=all");await session.page.getByText("0 credits",{exact:true}).waitFor();await capturePair(session.page,"reports-zero");
    if(process.argv.includes("--empty")){await close(session);return;}
    // Later ordinary device photos use the same approval and preparation path.
    await saveAssessmentPrice(owner,{currency:"AUD",inputRate:0,outputRate:0});
    await session.page.goto(`/place-details?receipt=${first}`);await session.page.getByRole("link",{name:"Add photos",exact:true}).click();
    const fromDevice=session.page.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true});
    await fromDevice.waitFor(); // #add-photos opens the existing menu after navigation.
    let releaseTransfer!:()=>void;const networkGate=new Promise<void>(resolve=>{releaseTransfer=resolve});
    await session.page.route("**/api/uploads/**",async route=>{if(route.request().method()==="PATCH")await networkGate;await route.continue()});
    const picker=session.page.waitForEvent("filechooser");
    await fromDevice.click();
    await (await picker).setFiles(Array.from({length:6},(_,i)=>`.local/v21-index/photos/photo-${i}.jpg`));
    try{
      await session.page.locator(".activity-trigger").click();
      await session.page.getByRole("progressbar",{name:"Photo transfer",exact:true}).waitFor();
      await capturePair(session.page,"photo-transfer");
    }finally{releaseTransfer();}
    await session.page.locator(".activity-trigger").click();
    await until(async()=>(await pool.query<{n:number}>("SELECT count(*)::int AS n FROM upload_session WHERE owner=$1 AND state='staged'",[owner])).rows[0].n,n=>n===6,"Staged photo transfers did not finish");
    await session.page.reload(); // Approval must survive a reload after all files arrive.
    const approve=session.page.getByRole("button",{name:"Approve processing",exact:true});
    try{await approve.waitFor({timeout:30_000});}catch(error){await session.page.screenshot({path:`${evidence}/approval-failure.png`,fullPage:true});throw error;}
    assert.equal(await session.page.locator("#photo-sources").count(),0,"Reload must leave the processing quote unobscured");
    assert.ok(await session.page.getByText(/estimated processing cost/).first().isVisible());
    await capturePair(session.page,"photo-approval",true);
    await approve.click();
    await until(async()=>(await pool.query<{n:number}>(`SELECT count(*)::int AS n FROM import_approval a JOIN import_batch b ON b.id=a.batch WHERE b.owner=$1`,[owner])).rows[0].n,n=>n===1,"Photo approval was not durably recorded");
    await session.page.locator(".activity-trigger").click();
    await session.page.getByRole("progressbar",{name:"Photo processing progress",exact:true}).first().waitFor();
    await capturePair(session.page,"photo-processing");
    await close(session);
    const assets=await until(async()=>(await pool.query<{id:string;name:string;sha256:string}>(`SELECT a.id,a.name,a.sha256 FROM asset a JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$2 WHERE a.owner=$1 AND a.state='ready' ORDER BY a.name`,[owner,lock.preprocessingVersion])).rows,(rows)=>rows.length===6,"Six later photos were not prepared");
    for(const [index,asset] of assets.entries())assert.equal(asset.sha256,hash(await readFile(`.local/v21-index/photos/photo-${index}.jpg`)));
    await transaction(async(tx)=>{
      for(const [index,asset] of assets.entries()){
        await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$5 ON CONFLICT DO NOTHING`,[asset.id,rubric,editorialVersion,{...(index===2?{venueText:"Market Bakery",observation:"A wide view of the bakery entrance and storefront.",shotType:"wide"}:{}),score:85},lock.preprocessingVersion]);
        await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding) SELECT asset,$2,$3,checksum,$4::vector FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$3 ON CONFLICT DO NOTHING`,[asset.id,embeddingSpace,lock.preprocessingVersion,JSON.stringify(Array.from({length:768},(_,i)=>Number(i===index)))]);
        // Complete the deterministic assessment boundary through the real
        // approval-linked cost writer, as the ordinary ingestion fixture does.
        await recordAssessment(tx,asset.id,owner,false,{prompt_tokens:2000,completion_tokens:400},true,null,0);
      }
      await schedulePlaceEvidence(tx,owner,assets.map(asset=>asset.id),true);
    });
    const {rows:[approvedBatch]}=await pool.query<{id:string}>(`SELECT b.id FROM import_batch b JOIN import_approval a ON a.batch=b.id WHERE b.owner=$1`,[owner]);
    const processing=(await readBatchProgress(owner,[approvedBatch.id])).get(approvedBatch.id)?.processing;
    assert.equal(processing?.done,6);assert.equal(processing?.active,false);
    await until(async()=>(await pool.query("SELECT decision FROM place_resolution_candidate WHERE asset=$1",[assets[2].id])).rows[0]?.decision,(decision)=>Boolean(decision?.contextEvidence),"Later photo failed to retrieve Calendar evidence");
    await changePhotoPlacement(owner,null,{op:"namePlace",place:{label:"Morning lookout"},request:randomUUID(),assets:[assets[0].id,assets[3].id]});
    const coast=await createProject(owner,{title:"Coast"}),weekend=await createProject(owner,{title:"Weekend"});
    for(const project of [coast,weekend])await editLibrary(owner,project,{op:"attach",assets:[assets[0].id,assets[2].id,assets[3].id]});
    async function render(project:string){
      const book=await until(()=>readBook(owner,project),value=>Boolean(value&&!value.blocked),"Book did not settle to an exportable proof");
      assert.ok(book);assert.equal(book.blocked,false);
      const job=await editBook(owner,project,{op:"export",revision:book.book.revision,request:randomUUID(),manualReview:true,acceptResolution:true,expectedCover:book.cover?.id??null,expectedPreview:book.previewHash});
      const exportRecord=await until(async()=>(await pool.query<{state:string;artifact:{key:string;pages:number};issue:string}>("SELECT state,artifact,issue FROM export_job WHERE id=$1",[job])).rows[0],r=>r.state==="done"||r.state==="failed","Renderer timed out");
      assert.equal(exportRecord.state,"done",exportRecord.issue);return {job,artifact:exportRecord.artifact};
    }
    const before=await render(coast);const frozen=hash(await readFile(storagePath(before.artifact.key+"/book.pdf")));
    const timeline=JSON.stringify([{startTime:"2025-02-01T00:20:00Z",endTime:"2025-02-01T00:40:00Z",visit:{topCandidate:{placeLocation:{latLng:"-37.81,145"},probability:.99,accuracyMeters:75}}},{startTime:"2025-02-01T01:00:00Z",endTime:"2025-02-01T01:50:00Z",visit:{topCandidate:{placeLocation:{latLng:"-37.8,145"},probability:.99,accuracyMeters:100}}}]);
    const timelineFile=`${evidence}/Timeline.json`;await writeFile(timelineFile,timeline);
    const prior=await counts();session=await open();const second=await uploadDetails(session.page,timelineFile,"timeline");await close(session);
    const outcome=await until(()=>readContextReceipt(owner,second),r=>r.state==="active"&&!r.checking,"Timeline did not settle");
    assert.deepEqual([outcome.placed,outcome.moved,outcome.books,outcome.credits],[1,0,2,0]);
    const placement=(await effectivePhotoPlacement(pool,owner,null,[assets[2].id]))[0];assert.equal(placement.label,"Market Bakery");
    for(const project of [coast,weekend]){const board=await readBoard(owner,project);assert.ok(board.memories.some(memory=>memory.location==="Market Bakery"&&memory.photos.some(photo=>photo.id===assets[2].id)))}
    assert.deepEqual(await counts(),prior);
    const after=await Promise.all([render(coast),render(weekend)]);
    assert.equal(hash(await readFile(storagePath(before.artifact.key+"/book.pdf"))),frozen);
    session=await open();await session.page.goto(`/place-details?receipt=${second}`);await session.page.getByRole("heading",{name:"Place details added",exact:true}).waitFor();
    await session.page.getByRole("link",{name:"Return to All photos",exact:true}).waitFor();await session.page.getByRole("link",{name:"Manage sources",exact:true}).waitFor();
    await capturePair(session.page,"timeline-receipt");
    for(const [index,project] of [coast,weekend].entries()){
      const proof=await readBook(owner,project);assert.ok(proof);
      const printed=bookOccurrences(proof.scene).byAsset[assets[2].id]?.find(item=>item.role==="interior");assert.ok(printed,"The newly resolved visit needs an actual printed photo frame");
      assert.equal(proof.visits.find(visit=>visit.id===printed.memory)?.title,"Market Bakery");
      const {rows:[edition]}=await pool.query<{scene:Scene;preview_hash:string}>(`SELECT s.scene,s.preview_hash FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.id=$1 AND e.owner=$2 AND e.state='done'`,[after[index].job,owner]);
      assert.equal(edition.preview_hash,proof.previewHash);
      assert.deepEqual(bookOccurrences(edition.scene).byAsset[assets[2].id],bookOccurrences(proof.scene).byAsset[assets[2].id]);
      assert.deepEqual(edition.scene.pages.map(page=>({number:page.number,side:page.side,label:page.label,text:page.text,frames:page.frames.map(({cropIntent:_intent,...frame})=>frame)})),proof.scene.pages.map(page=>({number:page.number,side:page.side,label:page.label,text:page.text,frames:page.frames.map(({cropIntent:_intent,...frame})=>frame)})));
      await session.page.goto(occurrenceLink(project,printed));await session.page.locator(`[data-frame-asset="${assets[2].id}"][data-frame-page="${printed.page}"][aria-pressed="true"]`).waitFor();
      await capturePair(session.page,`combined-proof-${index}`);
      await session.page.goto(`/projects/${project}?view=book&page=1`);await session.page.locator("#book-pages").waitFor();await capturePair(session.page,`book-${index}`);
      const response=await session.context.request.get(`/api/projects/${project}/exports/${after[index].job}/book.pdf`);assert.ok(response.ok());const bytes=await response.body();assert.equal(bytes.subarray(0,4).toString(),"%PDF");await writeFile(`${evidence}/book-${index}.pdf`,bytes);
      const png=await session.context.request.get(`/api/projects/${project}/exports/${after[index].job}/page-2.png`);assert.ok(png.ok());assert.equal((await png.body()).subarray(1,4).toString(),"PNG");await writeFile(`${evidence}/page-${index}.png`,await png.body());
      const matchedPage=await session.context.request.get(`/api/projects/${project}/exports/${after[index].job}/page-${printed.page}.png`);assert.ok(matchedPage.ok());await writeFile(`${evidence}/matched-page-${index}.png`,await matchedPage.body());
      await session.page.getByRole("button",{name:"Downloads",exact:true}).click();
      await session.page.getByText("Ready to download",{exact:true}).waitFor();
      assert.equal(await session.page.locator("#book-pages").isVisible(),false);
      await capturePair(session.page,`download-${index}`);
      const link=session.page.locator("#export").getByRole("link",{name:"Download PDF",exact:true});await link.waitFor();
      const [download]=await Promise.all([session.page.waitForEvent("download"),link.click()]);await download.saveAs(`${evidence}/browser-book-${index}.pdf`);
      assert.equal(hash(await readFile(`${evidence}/browser-book-${index}.pdf`)),hash(bytes));
      await session.page.getByRole("button",{name:"Return to book",exact:true}).click();await session.page.locator("#book-pages").waitFor();
      await writeFile(`${evidence}/proof-${index}.json`,JSON.stringify({revision:process.env.GITHUB_SHA??process.env.STAGE1_COMMIT,project,job:after[index].job,previewHash:proof.previewHash,printed,dimensions:{width:edition.scene.width,height:edition.scene.height},pages:edition.scene.pages.length,pdfSha256:hash(bytes)}));
    }
    await close(session);
    const cover=(await readBook(owner,coast))!.scene.pages[0].frames[0].asset;
    // Each viewport starts with an empty browser cache. Deliberately fail the
    // primary cover request, verify the real authorised thumbnail remains
    // available, then reload with the normal service restored.
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const recovery=await open();const page=recovery.page;await page.setViewportSize(viewport);
      const primary=`**/api/photos/${cover}/full`;let failed=0;
      try{
        await page.route(primary,async route=>{failed++;await route.abort("failed");});
        await page.goto(`/projects/${coast}?view=book&page=1`);
        const fallback=page.locator(`#book-pages .book-leaf svg image[href="/api/photos/${cover}/thumbnail"]`).first();
        await fallback.waitFor({state:"visible"});
        await page.waitForFunction(()=>document.fonts.status==="loaded");
        await fallback.evaluate(async element=>{const image=new Image();image.src=element.getAttribute("href")!;await image.decode();});
        assert.ok(failed>0,"The cold primary image request must actually fail");
        await page.screenshot({path:`${evidence}/cover-fallback-${viewport.width}.png`});
        await checkScreenAccessibility(page,`${evidence}/cover-fallback-${viewport.width}-axe.json`);
        await page.unroute(primary);await page.reload();
        const restored=page.locator(`#book-pages .book-leaf svg image[href="/api/photos/${cover}/full"]`).first();
        await restored.waitFor({state:"visible"});
        await restored.evaluate(async element=>{const image=new Image();image.src=element.getAttribute("href")!;await image.decode();});
        await page.screenshot({path:`${evidence}/cover-recovered-${viewport.width}.png`});
        await checkScreenAccessibility(page,`${evidence}/cover-recovered-${viewport.width}-axe.json`);
      }finally{await close(recovery);}
    }
    await writeFile(`${evidence}/result.json`,JSON.stringify({owner,first,second,coast,weekend,source,prior:before.job,after:after.map(r=>r.job),frozen,contextCredits:0}));
    console.log(JSON.stringify({owner,coast,weekend,placed:placement.label,priorPdfUnchanged:true,contextCredits:0,receipts:[first,second]}));
  }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
