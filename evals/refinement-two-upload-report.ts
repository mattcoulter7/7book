import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {chromium} from "playwright";
import {pool} from "@7book/db";
import {readPhotoUploadReceipt} from "@7book/domain/upload-receipt";
import {authenticate,checkScreenAccessibility,origin} from "./wave31-fixture";
const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
async function until<T>(read:()=>Promise<T>,matches:(value:T)=>boolean,message:string){
  const end=Date.now()+180_000;
  while(Date.now()<end){const result=await read();if(matches(result))return result;await delay(500);}
  throw new Error(message);
}
async function main(){
  const database=new URL(process.env.DATABASE_URL!);
  assert.equal(database.pathname,"/seven_v2_e2e");
  const evidence=process.env.BOOK_INGESTION_EVIDENCE??".local/v22-ingestion-evidence";
  const fixture=JSON.parse(await readFile(evidence+"/fixture.json","utf8"));
  const {owner,token,project,job}=fixture;
  const folder=process.env.STAGE1_TWO_UPLOAD_EVIDENCE??evidence+"/two-upload-report";
  await mkdir(folder,{recursive:true});
  const counts=async()=> (await pool.query(`SELECT
    (SELECT count(*)::int FROM project WHERE owner=$1 AND NOT library_import) AS books,
    (SELECT count(*)::int FROM asset WHERE owner=$1) AS assets,
    (SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1) AS usage,
    (SELECT count(*)::int FROM credit_entry WHERE owner=$1) AS credits,
    (SELECT count(*)::int FROM export_job WHERE owner=$1) AS exports`,[owner])).rows[0];
  const before=await counts();assert.equal(before.exports,1);
  const first=(await pool.query<{id:string}>("SELECT id FROM import_batch WHERE owner=$1",[owner])).rows;
  assert.equal(first.length,1,"Use the freshly ingested fixture, with one upload and one export");
  const browser=await chromium.launch();
  const oldPdf=hash(await readFile(evidence+"/initial.pdf"));
  try{
    const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900},acceptDownloads:true});
    await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true});
    const page=await context.newPage();page.setDefaultTimeout(120_000);
    await page.goto("/photos");
    await page.getByRole("link",{name:"Add photos",exact:true}).click();
    const choose=page.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true});await choose.waitFor();
    const picker=page.waitForEvent("filechooser");await choose.click();
    await (await picker).setFiles(Array.from({length:4},(_,i)=>`${evidence}/${owner}/photo-${i}.jpg`));
    const quote=page.getByRole("region",{name:"Upload receipt"});const approve=quote.getByRole("button",{name:"Approve processing",exact:true});
    await approve.waitFor();assert.match(await quote.innerText(),/0 to process.*4 reused or duplicate photos/s);
    await approve.click();
    const second=await until(async()=>{
      const {rows:[batch]}=await pool.query<{id:string;remaining:number}>(`SELECT b.id,(SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.state IN ('staged','transferring')) remaining
        FROM import_batch b WHERE b.owner=$1 AND b.id<>$2 ORDER BY b.created_at DESC LIMIT 1`,[owner,first[0].id]);
      return batch;
    },batch=>Boolean(batch&&batch.remaining===0),"Duplicate upload did not finish after approval");
    const reused=await readPhotoUploadReceipt(owner,second.id);assert.equal(reused.photos,4);assert.equal(reused.assessed,0);assert.equal(reused.alreadyAssessed,4);assert.equal(reused.credits,0);
    assert.deepEqual(await counts(),before,"Exact duplicate upload must not charge, add originals, books, or exports");
    await page.goto("/reports?period=all");
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      await page.setViewportSize(viewport);
      const path=folder+"/"+viewport.width;await mkdir(path,{recursive:true});
      await page.locator(`[data-upload-receipt="${second.id}"]`).waitFor();
      assert.equal(await page.locator("[data-upload-receipt]").count(),2);
      await page.evaluate(async()=>{
        await document.fonts.ready;
        for(const image of document.images){const rect=image.getBoundingClientRect();if(rect.width&&rect.top<innerHeight&&rect.bottom>0)await image.decode();}
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      });
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1),false);
      await page.screenshot({path:path+"/reports.png"});await page.screenshot({path:path+"/reports-full.png",fullPage:true});
      await checkScreenAccessibility(page,path+"/reports-axe.json");
      const row=page.locator(`[data-upload-receipt="${second.id}"]`);await row.click();
      const dialog=page.getByRole("dialog",{name:"Upload details"});await dialog.waitFor();
      await page.screenshot({path:path+"/duplicate-receipt.png"});
      await checkScreenAccessibility(page,path+"/duplicate-receipt-axe.json");
      await dialog.getByRole("button",{name:"Close upload details"}).click();await dialog.waitFor({state:"hidden"});
    }
    const previous=await context.request.get(`/api/projects/${project}/exports/${job}/book.pdf`);
    assert.ok(previous.ok());assert.equal(hash(await previous.body()),oldPdf);
    await context.tracing.stop({path:folder+"/trace.zip"});await context.close();
    await writeFile(folder+"/results.json",JSON.stringify({first:first[0].id,second:second.id,reused:4,costUnchanged:true,exports:1,oldPdfUnchanged:true,bothWidths:true},null,2));
    console.log("Actual four-photo duplicate upload, two receipts, one frozen PDF and zero new charge PASS");
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
