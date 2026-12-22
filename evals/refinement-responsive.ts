import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {pool} from "@7book/db";
import {readBook} from "@7book/domain/books";
import {bookOccurrences,occurrenceLink} from "@7book/book/occurrences";
import {checkScreenAccessibility} from "./wave31-fixture";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_stage1_matched");
  const root=process.env.REFINEMENT_EVIDENCE_ROOT??".local/programme-evidence/stage1";
  const folder=process.env.STAGE1_RESPONSIVE_DIR??root+"/responsive";
  await mkdir(folder,{recursive:true});
  const fixture=JSON.parse(await readFile(root+"/matched-fixture.json","utf8")),book=(await readBook(fixture.owner,fixture.bayside))!;
  const occurrence=bookOccurrences(book.scene).byAsset[fixture.photos[3].id].find(item=>item.role==="interior"&&item.page===2)!;
  assert.ok(occurrence);
  const origin=process.env.APP_ORIGIN!,token=fixture.accounts.owner.token;
  const browser=await chromium.launch(),results=[];
  try{
    for(const width of [320,350,351,390,760,761,768,800,801,1024,1440,1920].filter(width=>!process.env.STAGE1_RESPONSIVE_WIDTH||width===Number(process.env.STAGE1_RESPONSIVE_WIDTH))){
      const height=width===390?844:width===768?1024:900;
      const context=await browser.newContext({baseURL:origin,viewport:{width,height},hasTouch:width<=760,reducedMotion:"reduce"});
      await context.addCookies([{name:"better-auth.session_token",value:encodeURIComponent(token+"."+createHmac("sha256",process.env.BETTER_AUTH_SECRET!).update(token).digest("base64")),url:origin}]);
      await context.tracing.start({screenshots:true,snapshots:true});
      try{
        const page=await context.newPage();page.setDefaultTimeout(60000);
        await page.goto(occurrenceLink(fixture.bayside,occurrence));
        const frame=page.locator(`[data-frame-asset="${occurrence.asset}"][data-frame-page="${occurrence.page}"][aria-pressed="true"]`);
        await frame.waitFor();await page.waitForFunction(single=>document.querySelector(".book-spread")?.classList.contains("book-single-page")===single,width<=760);
        await page.evaluate(async()=>{
          await document.fonts.ready;
          for(const node of document.querySelectorAll<SVGImageElement>("#book-pages svg image")){
            const rect=node.getBoundingClientRect(),src=node.getAttribute("href");
            if(src&&rect.width>0&&rect.bottom>0&&rect.top<innerHeight){const image=new Image();image.src=src;await image.decode();}
          }
        });
        const measure=await page.evaluate(()=>{
          const controls=[...document.querySelectorAll<HTMLElement>(".proof-pager a,.proof-pager summary,.proof-pager button")].filter(node=>{
            const r=node.getBoundingClientRect();return r.height>0&&r.width>0&&!node.closest(".book-contents-grid,.book-setting-fields");
          }).map(node=>({name:node.getAttribute("aria-label")||node.textContent,rect:node.getBoundingClientRect()}));
          const collisions=controls.flatMap((a,i)=>controls.slice(i+1).filter(b=>a.rect.left<b.rect.right-2&&a.rect.right>b.rect.left+2&&a.rect.top<b.rect.bottom-2&&a.rect.bottom>b.rect.top+2).map(b=>[a.name,b.name]));
          const header=document.querySelector("header.site-header")!.getBoundingClientRect();
          const pager=document.querySelector(".proof-pager")!.getBoundingClientRect();
          const proof=document.querySelector(".book-spread")!.getBoundingClientRect();
          const nav=document.querySelector("header nav")!.getBoundingClientRect();
          return {width:innerWidth,height:innerHeight,header:{x:header.x,y:header.y,w:header.width,h:header.height},pager:JSON.parse(JSON.stringify(pager)),proof:JSON.parse(JSON.stringify(proof)),nav:JSON.parse(JSON.stringify(nav)),collisions,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1};
        });
        assert.equal(measure.overflow,false);assert.deepEqual(measure.collisions,[]);assert.equal(measure.header.w,width);assert.equal(measure.header.y,0);assert.ok(measure.pager.bottom<=measure.proof.top+2);
        await page.screenshot({path:folder+"/"+width+".png"});
        await checkScreenAccessibility(page,folder+"/"+width+"-axe.json");
        if(width===390){
          for(const viewport of [{width:844,height:390},{width:390,height:844}]){
            await page.setViewportSize(viewport);await frame.waitFor();
            await page.waitForFunction(single=>document.querySelector(".book-spread")?.classList.contains("book-single-page")===single,viewport.width<=760);
            assert.equal(new URL(page.url()).searchParams.get("photo"),occurrence.asset);
          }
          await page.getByRole("link",{name:"Enlarge preview",exact:true}).click();
          await page.locator("dialog.preview-dialog[open]").waitFor();await frame.waitFor();
          await page.evaluate(async()=>{
            for(const node of document.querySelectorAll<SVGImageElement>("dialog.preview-dialog svg image")){
              const rect=node.getBoundingClientRect(),src=node.getAttribute("href");
              if(src&&rect.width>0&&rect.bottom>0&&rect.top<innerHeight&&rect.right>0&&rect.left<innerWidth){
                const img=new Image();img.src=src;await img.decode();
              }
            }
            await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
          });
          await page.screenshot({path:folder+"/390-enlarged.png"});
          await checkScreenAccessibility(page,folder+"/390-enlarged-axe.json");
          await page.keyboard.press("Escape");await page.locator("dialog.preview-dialog[open]").waitFor({state:"hidden"});await frame.waitFor();
          assert.equal(new URL(page.url()).searchParams.get("photo"),occurrence.asset);
        }
        results.push({width,height,selected:occurrence.asset,measure,result:"PASS"});
      }catch(error){
        results.push({width,height,result:"FAIL",error:String(error)});
      }finally{await context.tracing.stop({path:folder+"/"+width+".zip"});await context.close();}
    }
  }finally{await browser.close();await writeFile(folder+"/results.json",JSON.stringify(results,null,2));}
  assert.equal(results.filter(row=>row.result==="FAIL").length,0);
  console.log(JSON.stringify({widths:results.length,passed:results.filter(row=>row.result==="PASS").length}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
