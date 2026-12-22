import assert from "node:assert/strict";
import { createHmac,randomUUID } from "node:crypto";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { chromium,type Page,type BrowserContext } from "playwright";
import { pool } from "@7book/db";
import { readBook,editBook } from "@7book/domain/books";
import { setTimeout as delay } from "node:timers/promises";
import { readMemory } from "@7book/domain/memories";
import { editBoard } from "@7book/domain/board";
import { bookOccurrences } from "@7book/book/occurrences";

const root=process.env.REFINEMENT_EVIDENCE_ROOT??".local/programme-evidence/stage1";
const evidence=process.env.STAGE1_CAPTURE_DIR??root+"/r1";
const origin=process.env.APP_ORIGIN!;
const secret=process.env.BETTER_AUTH_SECRET!;
const screenshots=["proof","secondary","photo","place","other-visit","back-visit","back-photo","back","swap","swap-confirmation","swapped","undo","book-photos","memories","responsive-proof"];
async function auth(context:BrowserContext,token:string){
  const signature=createHmac("sha256",secret).update(token).digest("base64");
  await context.addCookies([{name:"better-auth.session_token",value:encodeURIComponent(token+"."+signature),url:origin}]);
}
async function settled(page:Page){
  await page.evaluate(async()=>{
    await document.fonts.ready;
    for(const node of document.querySelectorAll<HTMLImageElement>("img")){
      const rect=node.getBoundingClientRect();
      if(rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight)await node.decode();
    }
    for(const node of document.querySelectorAll<SVGImageElement>("#book-pages svg image")){
      const rect=node.getBoundingClientRect();
      if(!(rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight))continue;
      const url=node.getAttribute("href");
      if(!url)throw new Error("Proof image source is missing");
      const image=new Image();image.src=url;await image.decode();
    }
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_stage1_matched");
  assert.ok(origin && secret);
  const fixture=JSON.parse(await readFile(root+"/matched-fixture.json","utf8"));
  await mkdir(evidence,{recursive:true});
  const original=await readBook(fixture.owner,fixture.bayside);
  assert.ok(original);
  const originalComposition=JSON.stringify(original.scene.pages);
  const originalMemory=await readMemory(fixture.owner,fixture.bayside,fixture.primary.memory);
  assert.ok(originalMemory);
  const records:any[]=[];
  const browser=await chromium.launch();
  const roles=fixture.accounts;
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}].filter(v=>!process.env.STAGE1_WIDTH||v.width===Number(process.env.STAGE1_WIDTH))){
      {
        const book=(await readBook(fixture.owner,fixture.bayside))!;
        const existing=book.exports.find(job=>job.state==="done"&&job.revision===book.book.revision&&job.previewHash===book.previewHash);
        if(!existing){
          const job=await editBook(fixture.owner,fixture.bayside,{op:"export",revision:book.book.revision,request:randomUUID(),manualReview:true,acceptResolution:true,expectedCover:book.cover?.id??null,expectedPreview:book.previewHash});
          for(let i=0;i<240;i++){
            const {rows:[jobState]}=await pool.query("SELECT state,issue FROM export_job WHERE id=$1",[job]);
            if(jobState.state==="failed")throw new Error(jobState.issue);
            if(jobState.state==="done")break;
            if(i===239)throw new Error("Real baseline export did not finish");
            await delay(500);
          }
        }
      }
      const dir=evidence+"/"+viewport.width;
      await mkdir(dir,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"reduce",timezoneId:"Australia/Melbourne"});
      await auth(context,roles.owner.token);
      await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(45_000);
      const geometry:Record<string,unknown>={};
      let pendingUndo:string|undefined;
      const capture=async(label:string,state?:Record<string,unknown>,full=true)=>{
        // Lazy gallery rows can mount during the first animation frame after
        // navigation. Wait for every visible tile's actual image.
        if(label==="book-photos"){
          await page.waitForFunction(()=>[...document.querySelectorAll<HTMLElement>("[data-gallery-photo]")].filter(node=>{
            const r=node.getBoundingClientRect();return r.width>0&&r.bottom>0&&r.top<innerHeight;
          }).every(node=>Array.from(node.querySelectorAll("img")).some(img=>img.complete&&img.naturalWidth>0)));
        }
        await settled(page);
        const measure=await page.evaluate(()=>{
          const elements={header:"header.site-header",main:"main",title:".project-head h1",tabs:".project-tabs",primary:".proof-primary",pager:".print-nav",proof:".book-spread",tray:".book-frame-tray",collage:".collage-choices",rail:".book-page-strip",viewer:"dialog[aria-label='Photo viewer']",visits:"dialog[aria-label='Visits to this place']",gallery:"[data-gallery-photo]",memory:"[data-memory-card]"};
          return {url:location.pathname+location.search+location.hash,scrollY:scrollY,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth+1,
            focus:{tag:document.activeElement?.tagName,label:document.activeElement?.getAttribute("aria-label"),asset:document.activeElement?.getAttribute("data-frame-asset")},
            regions:Object.fromEntries(Object.entries(elements).map(([name,selector])=>{const node=document.querySelector(selector);if(!node)return[name,null];const rect=node.getBoundingClientRect(),style=getComputedStyle(node);return[name,{x:rect.x,y:rect.y,w:rect.width,h:rect.height,font:style.fontFamily,fontSize:style.fontSize,weight:style.fontWeight,background:style.backgroundColor}]})),
            selected:[...document.querySelectorAll("[data-frame-asset][aria-pressed='true']")].map(node=>({asset:node.getAttribute("data-frame-asset"),page:node.getAttribute("data-frame-page")})),
            body:getComputedStyle(document.body).fontFamily};
        });
        geometry[label]={...measure,expected:state};
        await page.screenshot({path:`${dir}/${label}.png`});
        if(full)await page.screenshot({path:`${dir}/${label}-full.png`,fullPage:true});
        {
          if(!await page.evaluate(()=>Boolean((window as any).axe)))await page.addScriptTag({path:process.env.WAVE31_AXE_SOURCE??".local/wave31-axe/package/axe.min.js"});
          const violations=await page.evaluate(async()=>((await (window as any).axe.run()).violations as any[]).map(({id,nodes})=>({id,targets:nodes.map((n:any)=>n.target)})));
          geometry[label]={...geometry[label] as object,violations};
          records.push({viewport,label:label+"-axe",violations});
          assert.deepEqual(violations,[],label+" accessibility");
        }
        {
          await context.tracing.stopChunk({path:`${dir}/${label}-trace.zip`});
          await context.tracing.startChunk({title:`After ${label}`});
        }
        records.push({viewport,label,route:measure.url,state,geometry:measure,reproduced:true});
      };
      const open=async(path:string)=>page.goto(path,{waitUntil:"domcontentloaded"});
      const pressed=(asset:string,pageNumber:number)=>page.locator(`[data-frame-asset="${asset}"][data-frame-page="${pageNumber}"][aria-pressed="true"]`);
      const mutate=async(action:()=>Promise<unknown>)=>{
        const [response]=await Promise.all([page.waitForResponse(res=>res.url().includes("/workspace")&&res.request().method()==="POST"),action()]);
        assert.ok(response.ok(),await response.text());return response.json();
      };
      try{
        const primary=fixture.primary,other=fixture.other;
        const portrait=fixture.photos[1].id,bicycle=fixture.photos[3].id,umbrella=fixture.photos[2].id;
        await open(`/projects/${fixture.bayside}?view=book&page=2`);
        await page.locator(`[data-frame-asset="${portrait}"][data-frame-page="2"]`).waitFor();
        await page.waitForURL(url=>url.searchParams.get("photo")===portrait,{timeout:10_000}).catch(()=>{});
        await settled(page);
        const coldSelected=await pressed(portrait,2).count()>0;
        await capture("proof-cold",{asset:portrait,page:2,selected:coldSelected});
        assert.ok(coldSelected,"Cold-load selected frame is missing");
        await pressed(portrait,2).waitFor();
        await capture("proof",{asset:portrait,page:2,selected:true});
        const frame=page.locator(`[data-frame-asset="${bicycle}"][data-frame-page="2"]`);
        if(viewport.width===390)await frame.tap();else{await frame.focus();await page.keyboard.press("Enter")}
        await pressed(bicycle,2).waitFor();
        const initialAnchor=await page.evaluate(()=>scrollY);
        await capture("secondary",{asset:bicycle,page:2,frame:primary.frame,anchor:initialAnchor});
        await capture("responsive-proof",{asset:bicycle,page:2});
        await page.getByRole("button",{name:"View photo",exact:true}).click();
        const viewer=page.getByRole("dialog",{name:"Photo viewer"});
        await viewer.waitFor();await viewer.locator("img.full-photo:not(.loading)").waitFor();
        await page.waitForFunction(()=>scrollY===0,undefined,{timeout:10000});
        const headerBounds=await page.locator("header.site-header").boundingBox();
        assert.ok(headerBounds&&Math.abs(headerBounds.width-viewport.width)<=1);
        await capture("photo",{asset:bicycle,layer:"photo"});
        await viewer.getByRole("button",{name:"Brighton Beach",exact:true}).click();
        const visits=page.getByRole("dialog",{name:"Visits to this place"});
        await visits.waitFor();
        assert.ok(await visits.locator('time[datetime="2026-02-14"]').isVisible());
        assert.ok(await visits.locator('time[datetime="2026-02-15"]').isVisible());
        await capture("place",{place:"Brighton Beach",days:["2026-02-14","2026-02-15"]});
        await visits.getByRole("link",{name:"Page 5",exact:true}).click();
        await pressed(other.asset,5).waitFor();
        await settled(page);
        const previousPage=page.getByRole("button",{name:"Previous page",exact:true});
        const nextPage=page.getByRole("button",{name:"Next page",exact:true});
        assert.equal(await nextPage.getAttribute("aria-disabled"),"true");
        assert.equal(await previousPage.getAttribute("aria-disabled"),"false");
        const arrowStyle=(element:Element)=>{
          const style=getComputedStyle(element);
          return {border:style.borderColor,shadow:style.boxShadow,colour:style.color,cursor:style.cursor};
        };
        const enabledStyle=await previousPage.evaluate(arrowStyle);
        const disabledStyle=await nextPage.evaluate(arrowStyle);
        assert.notEqual(disabledStyle.border,enabledStyle.border,"Final page's unavailable arrow needs a subdued border");
        assert.notEqual(disabledStyle.shadow,enabledStyle.shadow,"Final page's unavailable arrow needs a subdued shadow");
        assert.notEqual(disabledStyle.colour,enabledStyle.colour,"Final page's unavailable arrow needs a subdued icon");
        assert.equal(disabledStyle.cursor,"default");
        await capture("other-visit",{asset:other.asset,page:5});
        const terminalUrl=page.url();
        if(viewport.width===390)await nextPage.tap({force:true});else await nextPage.click({force:true});
        await settled(page);
        assert.equal(page.url(),terminalUrl,"The terminal arrow must not change the page on pointer input");
        assert.ok(await pressed(other.asset,5).isVisible());
        await previousPage.focus();
        await page.keyboard.press("Tab");
        assert.ok(await nextPage.evaluate(node=>document.activeElement===node&&node.matches(":focus-visible")&&getComputedStyle(node).outlineStyle!=="none"),"The unavailable arrow keeps its keyboard focus indicator");
        await page.keyboard.press("Enter");
        await settled(page);
        assert.equal(page.url(),terminalUrl,"The terminal arrow must not change the page on keyboard input");
        assert.ok(await pressed(other.asset,5).isVisible());
        records.push({viewport,label:"terminal-page-arrow-assertion",enabledStyle,disabledStyle,focus:true,unchanged:true,result:"PASS"});
        assert.equal(await page.evaluate(()=>history.state?.proofProject),fixture.bayside,"Book visit link must carry contextual Back state");await page.locator(".proof-pager .proof-back").click();await visits.waitFor();await capture("back-visit",{layer:"place"});
        await visits.getByRole("button",{name:/Back/}).click();await viewer.waitFor();await capture("back-photo",{asset:bicycle});
        await viewer.getByRole("button",{name:"Close photo"}).click();await pressed(bicycle,2).waitFor();
        await settled(page);
        const focus=await frame.evaluate(node=>document.activeElement===node);
        assert.ok(focus,"Back must restore the original frame focus");
        await page.waitForFunction(anchor=>Math.abs(scrollY-anchor)<=2,initialAnchor,{timeout:10000});
        records.push({viewport,label:"back-focus-assertion",focus,expected:true,result:focus?"PASS":"FAIL"});
        await capture("back",{asset:bicycle,page:2,originalAnchor:initialAnchor,focus});
        await page.getByRole("button",{name:"Swap",exact:true}).click();
        const alternative=page.locator(".frame-options button").filter({has:page.locator(`img[src*="${umbrella}"]`)});
        await alternative.waitFor();
        await capture("swap",{asset:bicycle,alternative:umbrella});
        assert.ok(await page.getByRole("dialog",{name:"Swap on page 2"}).isVisible());
        const swap=await mutate(()=>alternative.click());
        pendingUndo=swap.change;
        const swapped=await readBook(fixture.owner,fixture.bayside);
        assert.ok(swapped);
        const replaced=bookOccurrences(swapped.scene).byAsset[umbrella]?.find(item=>item.role==="interior");
        assert.ok(replaced);
        await pressed(umbrella,replaced.page).waitFor();
        await page.getByRole("button",{name:"Undo photo change",exact:true}).waitFor();
        await page.waitForFunction(()=>{
          const undo=document.querySelector('[aria-label="Undo photo change"]'),header=document.querySelector(".horizontal-header");
          if(!undo||!header)return false;
          const rect=undo.getBoundingClientRect();return rect.top>=header.getBoundingClientRect().bottom&&rect.bottom<=innerHeight;
        },undefined,{timeout:10000});
        await capture("swapped",{asset:umbrella,page:replaced.page,revision:swapped.book.revision});
        await mutate(()=>page.getByRole("button",{name:"Undo photo change",exact:true}).click());
        pendingUndo=undefined;
        await pressed(bicycle,2).waitFor();
        const restored=await readBook(fixture.owner,fixture.bayside);
        assert.ok(restored);
        const currentMemory=await readMemory(fixture.owner,fixture.bayside,primary.memory);
        assert.deepEqual(currentMemory?.picks,originalMemory.picks);
        assert.equal(JSON.stringify(restored.scene.pages),originalComposition,"Undo must restore the prior composition and crop geometry");
        await capture("undo",{asset:bicycle,page:2,revision:restored.book.revision,compositionRestored:true});
        const tabs=page.getByRole("navigation",{name:"Book workspace"});
        await tabs.getByRole("link",{name:/Photos/}).click();
        await page.locator("[data-gallery-photo]").first().waitFor();
        assert.equal(await page.locator("[data-gallery-photo]").count(),9);
        await capture("book-photos",{photos:9});
        await tabs.getByRole("link",{name:/Memories/}).click();
        await page.locator("[data-memory-card]").first().waitFor();
        assert.equal(await page.locator("[data-memory-card]").count(),4);
        await capture("memories",{visits:4});
      }catch(error){
        records.push({viewport,label:"failure",route:page.url(),message:error instanceof Error?error.message:String(error)});
        await page.screenshot({path:dir+"/failure.png",fullPage:true}).catch(()=>{});
        console.warn("Matched owner capture failure",viewport.width,error);
      }finally{
        if(pendingUndo)await editBoard(fixture.owner,fixture.bayside,{op:"undo",change:pendingUndo}).catch(error=>console.warn("Fixture undo recovery failed",error));
        await writeFile(dir+"/geometry.json",JSON.stringify(geometry,null,2));
        {
          await context.tracing.stopChunk({path:dir+"/end-trace.zip"});
          await context.tracing.stop();
        }
        await context.close();
      }
    }
  }finally{
    await browser.close();
    const final=await readBook(fixture.owner,fixture.bayside);
    assert.ok(final);
    const restored=JSON.stringify(final.scene.pages)===originalComposition;
    await writeFile(evidence+"/results.json",JSON.stringify({records,originalRevision:original.book.revision,finalRevision:final.book.revision,compositionRestored:restored,unexecuted:screenshots.filter(label=>!records.some(record=>record.label===label))},null,2));
    assert.ok(restored,"Fixture composition must be restored at the end");
  }
  const failures=records.filter(record=>record.label==="failure");
  assert.deepEqual(failures,[]);
  assert.equal(records.filter(record=>record.reproduced).length, process.env.STAGE1_WIDTH?15:30);
  console.log(JSON.stringify({captures:records.filter(record=>record.reproduced).length,failures}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
