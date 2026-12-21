import assert from "node:assert/strict";
import {readFile,mkdir} from "node:fs/promises";
import {createHash} from "node:crypto";
import {chromium} from "playwright";
import {pool} from "@7book/db";
import {readBook} from "@7book/domain/books";
import {bookOccurrences,occurrenceLink} from "@7book/book/occurrences";
import {authenticate,origin} from "./wave31-fixture";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v23_e2e");
  const fixture=JSON.parse(await readFile(".local/v23-photo-only-parity/fixture.json","utf8"));
  const {owner,project,token,job}=fixture,proof=(await readBook(owner,project))!;
  const occurrence=Object.values(bookOccurrences(proof.scene).byAsset).flat().find(item=>item.role==="interior")!;
  const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
  const expected=hash(await readFile(".local/v23-photo-only-parity/initial.pdf")),folder=".local/v23-ui-evidence/download-focus";
  const browser=await chromium.launch();
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const path=`${folder}/${viewport.width}`;await mkdir(path,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,acceptDownloads:true,reducedMotion:"reduce"});
      await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(40_000);
      await page.goto(occurrenceLink(project,occurrence));
      const selected=page.locator(`[data-frame-asset="${occurrence.asset}"][data-frame-page="${occurrence.page}"][aria-pressed="true"]`);
      await selected.waitFor();await page.getByRole("button",{name:"Downloads",exact:true}).click();
      await page.getByText("Ready to download",{exact:true}).waitFor();
      assert.equal(await selected.isVisible(),false);
      await page.evaluate(async()=>{
        await document.fonts.ready;
        for(const element of document.querySelectorAll<SVGImageElement>("#export svg image")){
          const image=new Image();image.src=element.getAttribute("href")!;await image.decode();
        }
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      });
      for(const action of [page.getByRole("link",{name:"Download PDF",exact:true}),page.getByRole("link",{name:"Page images (.zip)",exact:true}),page.getByRole("button",{name:"View pages",exact:true}),page.getByRole("button",{name:"Return to book",exact:true})]){
        const bounds=await action.boundingBox();assert.ok(bounds&&bounds.y>=0&&bounds.y+bounds.height<=viewport.height,`Primary download action below fold at ${viewport.width}`);
      }
      await page.addScriptTag({path:".local/wave31-axe/package/axe.min.js"});
      assert.deepEqual(await page.evaluate(async()=> (await (window as any).axe.run()).violations.map((item:any)=>item.id)),[]);
      await page.screenshot({path:`${path}/download.png`});
      const link=page.getByRole("link",{name:"Download PDF",exact:true});assert.match(await link.getAttribute("href")??"",new RegExp(`/exports/${job}/book.pdf$`));
      const [download]=await Promise.all([page.waitForEvent("download"),link.click()]);await download.saveAs(`${path}/book.pdf`);
      assert.equal(hash(await readFile(`${path}/book.pdf`)),expected);
      await page.getByRole("button",{name:"View pages",exact:true}).click();
      await page.getByRole("link",{name:"Page PDF",exact:true}).waitFor();
      assert.ok(await page.getByRole("link",{name:"Page PNG",exact:true}).isVisible());
      await page.setViewportSize(viewport.width===390?{width:1440,height:900}:{width:390,height:844});
      await page.setViewportSize(viewport);
      await page.getByRole("button",{name:"Return to book",exact:true}).click();
      try{await page.waitForURL(url=>!url.searchParams.has("download"));await selected.waitFor();}catch(error){await page.screenshot({path:`${path}/return-failure.png`});console.log({url:page.url()});throw error;}
      assert.equal(new URL(page.url()).hash,"#book-pages");
      await page.getByRole("button",{name:"Downloads",exact:true}).click();await page.getByText("Ready to download",{exact:true}).waitFor();
      await page.goBack();await selected.waitFor();
      await page.evaluate(async()=>{
        for(const element of document.querySelectorAll<SVGImageElement>(".book-leaf svg image")){
          const image=new Image();image.src=element.getAttribute("href")!;await image.decode();
        }
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
      });
      await page.screenshot({path:`${path}/returned.png`});
      await page.goto(occurrenceLink(project,occurrence).replace("#book-pages","&download=1"));
      await page.getByRole("button",{name:"Return to book",exact:true}).click();await selected.waitFor();
      await page.waitForFunction(()=>Boolean(document.activeElement?.closest(".proof-primary")));
      await context.tracing.stop({path:`${path}/trace.zip`});await context.close();
    }
    console.log(JSON.stringify({project,job,exactReturn:true,pdfSha256:expected}));
  }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
