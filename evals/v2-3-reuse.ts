import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {pool} from "@7book/db";
import {createProject} from "@7book/domain/projects";
import {readBook} from "@7book/domain/books";
import {readAccountGallery} from "@7book/domain/account-gallery";
import {bookOccurrences} from "@7book/book/occurrences";
import {authenticate,origin} from "./wave31-fixture";

async function main(){
  assert.ok(["/seven_v2_e2e","/seven_v23_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname));
  const {owner,project}=JSON.parse(await readFile(`${process.env.BOOK_INGESTION_EVIDENCE??".local/v22-ingestion-evidence"}/fixture.json`,"utf8"));
  const proof=(await readBook(owner,project))!;
  const asset=Object.values(bookOccurrences(proof.scene).byAsset).flat().find(item=>item.role==="interior")!.asset;
  const token=randomUUID(),folder=".local/v23-ui-evidence/reuse",results=[];
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,owner]);
  const cost=async()=> (await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n;
  const baseline=await cost(),browser=await chromium.launch();
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const title=`Reuse ${viewport.width} ${randomUUID().slice(0,4)}`,book=await createProject(owner,{title});
      const path=`${folder}/${viewport.width}`;await mkdir(path,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"reduce"});
      await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(90_000);
      await page.goto("/photos");
      const tile=page.locator(`[data-gallery-photo="${asset}"]`).first();
      await page.getByRole("button",{name:"Select",exact:true}).click();
      await tile.getByRole("button",{name:"Select photo",exact:true}).click();
      const opener=page.getByRole("button",{name:"Use in book",exact:true});
      const dialog=page.getByRole("dialog",{name:"Use 1 photo",exact:true});
      await opener.click();await dialog.waitFor();
      const bounds=(await dialog.boundingBox())!;
      assert.ok(Math.abs(bounds.width-Math.min(560,viewport.width-40))<=2&&Math.abs(bounds.x+bounds.width/2-viewport.width/2)<=2,"Reuse chooser must match the reference width and remain centered");
      assert.ok(await dialog.getByRole("button",{name:`${proof.book.title} Already added`,exact:true}).isDisabled());
      assert.ok(await dialog.getByText("Reusing photos needs no extra credits.",{exact:true}).isVisible());
      const destination=dialog.getByRole("button",{name:`${title} Add 1`,exact:true});
      await destination.scrollIntoViewIfNeeded();await page.screenshot({path:`${path}/reuse.png`});
      await page.addScriptTag({path:".local/wave31-axe/package/axe.min.js"});
      assert.deepEqual(await page.evaluate(async()=> (await (window as any).axe.run()).violations.map((item:any)=>item.id)),[]);
      await page.keyboard.press("Escape");await dialog.waitFor({state:"detached"});
      assert.ok(await opener.evaluate(node=>document.activeElement===node));
      await opener.click();await destination.click();
      await page.getByText("Photos added to the book.",{exact:false}).waitFor();
      assert.deepEqual((await readAccountGallery(owner,book)).photos.map(photo=>photo.id),[asset]);
      await page.getByRole("button",{name:"Undo",exact:true}).click();
      await page.getByText("Added photos removed from the book.",{exact:false}).waitFor();
      assert.equal((await readAccountGallery(owner,book)).photos.length,0);
      await page.getByRole("button",{name:"Select",exact:true}).click();await tile.getByRole("button",{name:"Select photo",exact:true}).click();await opener.click();await destination.click();
      await page.getByRole("link",{name:"View book",exact:true}).click();
      const newProof=(await readBook(owner,book))!;
      const interior=bookOccurrences(newProof.scene).byAsset[asset].find(item=>item.role==="interior")!;
      assert.ok(interior);
      await page.locator(".book-contents summary").click();
      await page.locator(`.book-contents a[href*="page=${interior.page}&photo=${asset}"]`).click();
      await page.locator(`[data-frame-asset="${asset}"][data-frame-page="${interior.page}"][aria-pressed="true"]`).waitFor();
      await page.evaluate(async()=>{
        await document.fonts.ready;
        for(const element of document.querySelectorAll<SVGImageElement>(".book-leaf svg image")){
          const image=new Image();image.src=element.getAttribute("href")!;await image.decode();
        }
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      });
      await page.screenshot({path:`${path}/reused-book.png`});
      assert.equal(await cost(),baseline);
      results.push({viewport,book,asset,interior:interior.page,costUnchanged:true,undo:true});
      await context.tracing.stop({path:`${path}/trace.zip`});await context.close();
    }
  }finally{await browser.close();await writeFile(`${folder}/results.json`,JSON.stringify(results,null,2));}
  console.log(JSON.stringify(results));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
