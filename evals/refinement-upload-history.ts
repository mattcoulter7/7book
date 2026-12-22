import assert from "node:assert/strict";
import {createHmac,randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium,type BrowserContext} from "playwright";
import {pool,transaction} from "@7book/db";
import {readPhotoUploadReceipt} from "@7book/domain/upload-receipt";
import {readUploadReviews} from "@7book/domain/upload-review";
import {readAccountGallery} from "@7book/domain/account-gallery";
import {archiveProject} from "@7book/domain/projects";

const root=process.env.REFINEMENT_EVIDENCE_ROOT??".local/programme-evidence/stage1";
const folder=process.env.STAGE1_HISTORY_EVIDENCE??root+"/upload-history";
const origin=process.env.APP_ORIGIN!,secret=process.env.BETTER_AUTH_SECRET!;
async function auth(context:BrowserContext,token:string){
  await context.addCookies([{name:"better-auth.session_token",value:encodeURIComponent(token+"."+createHmac("sha256",secret).update(token).digest("base64")),url:origin}]);
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_stage1_matched");
  const fixture=JSON.parse(await readFile(root+"/matched-fixture.json","utf8"));
  const owner=fixture.owner,batch=fixture.batches.bayside;
  // Only synthetic clone rows. Reuse exact originals to represent independently
  // recorded historical uploads. No upload, processing, new grant or charge.
  await transaction(async tx=>{
    for(let i=0;i<26;i++){
      const {rows:[record]}=await tx.query<{id:string}>(`INSERT INTO import_batch(id,project,owner,client_key,closed_at,archive_names)
        VALUES($1,$2,$3,$4,now(),ARRAY[$5::text]) ON CONFLICT(project,client_key) DO UPDATE SET client_key=excluded.client_key RETURNING id`,
        [randomUUID(),fixture.library,owner,"stage1-history-"+i,i<2?"Same archive":`Fixture archive ${i+1}`]);
      await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'','reused.jpg',$2)
        ON CONFLICT DO NOTHING`,[record.id,fixture.photos[i%fixture.photos.length].id]);
    }
  });
  const expected=(await pool.query<{asset:string}>(`SELECT DISTINCT n.asset FROM imported_photo_name n JOIN asset a ON a.id=n.asset AND a.owner=$2 AND a.deleted_at IS NULL
    WHERE n.batch=$1`,[batch,owner])).rows.map(row=>row.asset).sort();
  const summaries=await readUploadReviews(owner,25,26,undefined,undefined,false,undefined,true);
  assert.ok(summaries.some(row=>row.id===batch),"The actual upload must appear beyond page one");
  assert.equal((await readPhotoUploadReceipt(owner,batch)).photos,9);
  const usage=async()=> (await pool.query<{n:number}>("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n;
  const priorUsage=await usage();
  const browser=await chromium.launch();const result=[];
  const accessibility:{viewport:{width:number;height:number};label:string;violations:{id:string;targets:string[][]}[]}[]=[];
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const dir=folder+"/"+viewport.width;await mkdir(dir,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"reduce"});
      await auth(context,fixture.accounts.owner.token);await context.tracing.start({screenshots:true,snapshots:true});
      assert.equal((await context.request.get(`/api/library?batch=${batch}&place=${randomUUID()}`)).status(),409);
      assert.equal((await context.request.get(`/api/library?batch=${batch}&asset=${fixture.photos[16].id}`)).status(),404);
      const page=await context.newPage();page.setDefaultTimeout(60_000);
      try {
      const capture=async(label:string)=>{
        await page.evaluate(async()=>{
          await document.fonts.ready;
          for(const img of document.images){const box=img.getBoundingClientRect();if(box.top<innerHeight&&box.bottom>0&&box.width>0)await img.decode();}
        });
        await page.screenshot({path:dir+"/"+label+".png"});
        await page.screenshot({path:dir+"/"+label+"-full.png",fullPage:true});
        {
          if(!await page.evaluate(()=>Boolean((window as any).axe)))await page.addScriptTag({path:process.env.WAVE31_AXE_SOURCE??".local/wave31-axe/package/axe.min.js"});
          const violations=await page.evaluate(async()=>((await (window as any).axe.run()).violations as any[]).map(({id,nodes})=>({id,targets:nodes.map((node:any)=>node.target)})));
          accessibility.push({viewport,label,violations});
          assert.deepEqual(violations,[],label+" accessibility");
        }
      };
      await page.goto("/reports?period=all&imports=2&downloads=2");
      await page.getByRole("navigation",{name:"Upload report pages"}).getByRole("link",{name:"Older uploads"}).click();
      await page.waitForURL(url=>url.searchParams.get("uploads")==="2");
      const row=page.locator(`[data-upload-receipt="${batch}"]`);await row.waitFor();
      await capture("older-upload-list");
      await row.scrollIntoViewIfNeeded();
      const reportAnchor=await page.evaluate(()=>scrollY);
      await row.click();
      const dialog=page.getByRole("dialog",{name:"Upload details"});await dialog.waitFor();
      await page.waitForFunction(top=>Math.abs(scrollY-top)<=2,reportAnchor);
      await capture("receipt");
      await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
      await page.waitForFunction(batch=>document.activeElement?.getAttribute("data-upload-receipt")===batch,batch);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-reportAnchor)<=2);
      await row.click();await dialog.waitFor();
      await page.goBack();await dialog.waitFor({state:"hidden"});
      await page.waitForFunction(batch=>document.activeElement?.getAttribute("data-upload-receipt")===batch,batch);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-reportAnchor)<=2);
      await row.click();await dialog.waitFor();await page.reload();await dialog.waitFor();
      const photoLink=dialog.getByRole("link",{name:"View 9 photos",exact:true});
      assert.ok(await photoLink.evaluate(node=>node.classList.contains("coral")));
      assert.ok(await dialog.getByRole("link",{name:"View book",exact:true}).evaluate(node=>node.classList.contains("quiet")));
      await dialog.getByRole("link",{name:"View book",exact:true}).click();
      const linkedBook=(await readPhotoUploadReceipt(owner,batch)).books[0].id;
      await page.waitForURL(url=>url.pathname===`/projects/${linkedBook}`);
      await page.getByRole("link",{name:"Back to Reports",exact:true}).click();await dialog.waitFor();
      assert.equal(new URL(page.url()).searchParams.get("batch"),batch);
      assert.equal(new URL(page.url()).searchParams.get("uploads"),"2");
      await page.waitForFunction(top=>Math.abs(scrollY-top)<=2,reportAnchor);
      await photoLink.click();
      await page.waitForURL(url=>url.pathname==="/photos"&&url.searchParams.get("batch")===batch);
      await page.locator("[data-gallery-photo]").first().waitFor();
      await page.waitForFunction(()=>{
        const title=document.querySelector('main h1');const header=document.querySelector('header.site-header');
        return Boolean(title&&header&&scrollY<=2&&title.getBoundingClientRect().top>=header.getBoundingClientRect().bottom-1);
      });
      assert.deepEqual(await page.locator("[data-gallery-photo]").evaluateAll(nodes=>nodes.map(node=>node.getAttribute("data-gallery-photo")).sort()),expected);
      await capture("receipt-photos");
      const firstTile=page.locator("[data-gallery-photo]").first();
      const firstAsset=await firstTile.getAttribute("data-gallery-photo");assert.ok(firstAsset);
      await firstTile.locator(".tile-image").click();
      await page.getByRole("dialog",{name:"Photo viewer"}).waitFor();
      await page.waitForFunction(()=>[...document.querySelectorAll<HTMLImageElement>(".lightbox-frame img")].some(image=>image.complete&&image.naturalWidth>0&&Number(getComputedStyle(image).opacity)>0));
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await capture("receipt-photo-inspected");
      await page.keyboard.press("Escape");await page.getByRole("dialog",{name:"Photo viewer"}).waitFor({state:"hidden"});
      await page.waitForURL(url=>url.pathname==="/photos"&&url.searchParams.get("batch")===batch&&!url.searchParams.has("photo"));
      await page.waitForFunction(asset=>document.activeElement?.closest("[data-gallery-photo]")?.getAttribute("data-gallery-photo")===asset,firstAsset);
      const makeBook=page.getByRole("button",{name:"Make book from 9",exact:true});
      await makeBook.scrollIntoViewIfNeeded();
      const galleryAnchor=await page.evaluate(()=>scrollY);
      let derived:string|undefined;
      try{
        await makeBook.click();
        await page.waitForURL(url=>url.pathname.startsWith("/projects/"));
        derived=new URL(page.url()).pathname.split("/")[2];
        const derivedUrl=page.url();
        assert.deepEqual((await readAccountGallery(owner,derived)).photos.map(photo=>photo.id).sort(),expected);
        const returnUrl=new URL(new URL(derivedUrl).searchParams.get("return")!,origin);
        assert.equal(returnUrl.pathname,"/photos");assert.equal(returnUrl.searchParams.get("batch"),batch);
        assert.ok(returnUrl.searchParams.get("galleryReturn"));
        await page.goBack();await page.waitForURL(url=>url.pathname==="/photos"&&url.searchParams.get("batch")===batch&&!url.searchParams.has("photo"));
        await page.waitForFunction(top=>Math.abs(scrollY-top)<=2,galleryAnchor);
        await page.waitForFunction(asset=>document.activeElement?.closest("[data-gallery-photo]")?.getAttribute("data-gallery-photo")===asset,firstAsset);
        await page.goto(derivedUrl);
        await page.getByRole("link",{name:"Back to All photos",exact:true}).click();
        await page.waitForURL(url=>url.pathname==="/photos"&&url.searchParams.get("batch")===batch&&!url.searchParams.has("galleryReturn"));
        await page.waitForFunction(top=>Math.abs(scrollY-top)<=2,galleryAnchor);
        await page.waitForFunction(asset=>document.activeElement?.closest("[data-gallery-photo]")?.getAttribute("data-gallery-photo")===asset,firstAsset);
        assert.deepEqual(await page.locator("[data-gallery-photo]").evaluateAll(nodes=>nodes.map(node=>node.getAttribute("data-gallery-photo")).sort()),expected);
        await capture("derived-book-return");
      }finally{
        if(derived)await archiveProject(owner,derived,true);
      }
      await page.getByRole("link",{name:"Back",exact:true}).click();await dialog.waitFor();
      const params=new URL(page.url()).searchParams;assert.equal(params.get("uploads"),"2");assert.equal(params.get("downloads"),"2");assert.equal(params.get("imports"),"2");assert.equal(params.get("period"),"all");
      await page.waitForFunction(top=>Math.abs(scrollY-top)<=2,reportAnchor);
      await dialog.getByRole("button",{name:"Close upload details"}).click();await dialog.waitFor({state:"hidden"});
      await page.waitForFunction(batch=>document.activeElement?.getAttribute("data-upload-receipt")===batch,batch);
      assert.ok(Math.abs(await page.evaluate(()=>scrollY)-reportAnchor)<=2);
      assert.equal(await usage(),priorUsage);
      await context.tracing.stop({path:dir+"/trace.zip"});await context.close();
      result.push({viewport,actualBatch:batch,photos:expected.length,olderPage:true,escapeFocus:true,reload:true,exactDerivedBook:true,exactReturn:true,noCharge:true});
      } catch(error) {
        await page.screenshot({path:dir+"/failure.png"}).catch(()=>{});
        await writeFile(dir+"/failure.json",JSON.stringify({route:page.url(),error:String(error)},null,2));
        await context.tracing.stop({path:dir+"/failure-trace.zip"}).catch(()=>{});
        await context.close();
        throw error;
      }
    }
    const outsider=await browser.newContext({baseURL:origin});
    await auth(outsider,fixture.accounts.viewer.token);
    assert.equal((await outsider.request.get(`/api/library?batch=${batch}`)).status(),404);
    await outsider.close();
    await writeFile(folder+"/results.json",JSON.stringify(result,null,2));
    await writeFile(folder+"/accessibility.json",JSON.stringify(accessibility,null,2));
    console.log(result);
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
