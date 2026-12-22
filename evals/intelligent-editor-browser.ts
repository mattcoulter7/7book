import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, firefox, webkit, type Page, type BrowserContext, type Request } from "playwright";
import { pool } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { checkScreenAccessibility } from "./wave31-fixture";

const root=resolve(process.env.REFINEMENT_EVIDENCE_ROOT??".local/programme-evidence/stage1");
const evidence=resolve(process.env.INTELLIGENT_EDITOR_EVIDENCE??".local/programme-evidence/stage2/settings");
const sha=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const modes=["compact","recommended","detailed"] as const;
const settingsRequest=(request:Request)=>request.method()==="POST"&&request.url().includes("/workspace")?request.postDataJSON():null;
const isPreview=(request:Request)=>settingsRequest(request)?.type==="previewBookSettings";
const isAction=(request:Request,operation:string)=>settingsRequest(request)?.input?.op===operation;
const physicalCheck=promisify(execFile);

type Book=NonNullable<Awaited<ReturnType<typeof readBook>>>;
const pages=(book:Book)=>JSON.parse(JSON.stringify(book.scene.pages));
const printed=(book:Book)=>new Set(book.scene.pages.flatMap(page=>page.memory?page.frames.map(frame=>frame.asset):[]));
const coverage=(book:Book)=>[...new Set(book.scene.pages.filter(page=>page.memory&&page.frames.length).map(page=>page.memory))];

async function main(){
  assert.ok(["/seven_stage1_matched","/seven_stage1_r2","/seven_intelligent_editor_browser"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use only the dedicated synthetic browser database");
  const fixture=JSON.parse(await readFile(`${root}/matched-fixture.json`,"utf8"));
  const {owner,bayside:project}=fixture;
  const asset=fixture.photos.find((item:{index:number})=>item.index===3).id;
  const origin=process.env.APP_ORIGIN!,secret=process.env.BETTER_AUTH_SECRET!;
  assert.ok(origin&&secret&&fixture.accounts.owner.token);
  const read=async()=>{const result=await readBook(owner,project);assert.ok(result);return result;};
  const original=await read();
  assert.equal(original.scene.pages.length,5);
  assert.equal(original.book.include_cover,true);
  assert.equal(coverage(original).length,4);
  assert.equal(printed(original).size,7);
  const selected=bookOccurrences(original.scene).byAsset[asset]?.find(item=>item.role==="interior");
  assert.ok(selected&&selected.page===2&&selected.frame>0);
  const results:unknown[]=[];
  const frozen:{base:string;files:Record<string,string>}[]=[];
  await mkdir(evidence,{recursive:true});
  async function authenticate(context:BrowserContext){const token=fixture.accounts.owner.token;await context.addCookies([{name:"better-auth.session_token",value:encodeURIComponent(token+"."+createHmac("sha256",secret).update(token).digest("base64")),url:origin}]);}

  for(const [engine,viewports] of [[chromium,[[1440,900],[390,844],[320,800],[760,900],[761,900],[768,1024],[800,900],[801,900],[1024,768],[1920,1080]]],[firefox,[[390,844]]],[webkit,[[390,844]]]] as const){
    const browser=await engine.launch();
    try{for(const [width,height] of viewports){
      const full=engine===chromium&&(width===1440||width===390);
      const keyboardOnly=engine===chromium&&width===320;
      const touch=width<=390&&!keyboardOnly;
      const dir=resolve(evidence,`${engine.name()}-${width}`);await mkdir(dir,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport:{width,height},hasTouch:width<=390,reducedMotion:width===320?"reduce":"no-preference",timezoneId:"Australia/Melbourne",acceptDownloads:true});
      await authenticate(context);await context.tracing.start({screenshots:true,snapshots:true,sources:true});
      const page=await context.newPage();page.setDefaultTimeout(120000);
      const requests:unknown[]=[];page.on("request",request=>{if(isPreview(request)||isAction(request,"settingsApply"))requests.push(settingsRequest(request));});
      try{
        const before=await read();assert.deepEqual(pages(before),pages(original));
        const target=bookOccurrences(before.scene).byAsset[asset].find(item=>item.role==="interior")!;
        await page.goto(occurrenceLink(project,target),{waitUntil:"domcontentloaded"});
        const frame=page.locator(`[data-frame-asset="${asset}"][aria-pressed=true]`);await frame.waitFor();
        const opener=page.locator("#book-settings");
        const dialog=page.getByRole("dialog",{name:"Book settings"});
        const mode=dialog.getByRole("combobox",{name:"Book length",exact:true});
        const custom=dialog.getByLabel("Inside pages",{exact:true});
        const apply=dialog.getByRole("button",{name:"Apply changes",exact:true});
        const ready=async()=>{await dialog.getByText("Preview ready",{exact:true}).waitFor({state:"attached"});await apply.waitFor();assert.equal(await apply.isEnabled(),true);};
        async function open(){const response=page.waitForResponse(res=>isPreview(res.request()));if(keyboardOnly){await opener.focus();await opener.press("Enter");}else if(touch)await opener.tap();else await opener.click();await dialog.waitFor();await mode.waitFor();const actual=await response;assert.ok(actual.ok(),await actual.text());await ready();return actual.json();}
        async function chooseCustom(){if(keyboardOnly){await mode.focus();await mode.press("End");assert.equal(await mode.inputValue(),"custom");}else await mode.selectOption("custom");}
        async function typeCount(value:string){if(keyboardOnly){await custom.focus();await custom.press("ControlOrMeta+A");await custom.press("Backspace");if(value)await custom.pressSequentially(value);}else await custom.fill(value);}
        async function capture(name:string,scan=true){
          await page.evaluate(async()=>{
            let timer:number|undefined;
            try{await Promise.race([(async()=>{await document.fonts.ready;const nodes=[...document.querySelectorAll<SVGImageElement>("svg image")];for(const node of nodes){const r=node.getBoundingClientRect();const href=node.getAttribute("href");if(href&&r.width>0&&r.height>0&&r.top<innerHeight&&r.bottom>0){const img=new Image();img.src=href;await img.decode();}}await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));})(),new Promise<never>((_,reject)=>{timer=window.setTimeout(()=>reject(new Error("Actual visible preview images did not settle")),30000);})]);}
            finally{window.clearTimeout(timer);}
          });
          await page.screenshot({path:`${dir}/${name}.png`});
          const geometry=await page.evaluate(()=>{
            const boxes=Object.fromEntries(Object.entries({dialog:"dialog.settings-task[open]",preview:".size-preview-card",fields:".settings-fields",choices:".settings-choices",footer:".settings-apply"}).map(([key,selector])=>{
              const node=document.querySelector(selector);if(!node)return [key,null];const r=node.getBoundingClientRect();return[key,{x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height}];
            }));
            const footer=document.querySelector("dialog.settings-task[open] .settings-apply"),buttons=footer?[...footer.querySelectorAll("button")].map(button=>{const r=button.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{x:r.x,y:r.y,right:r.right,bottom:r.bottom,height:r.height,hit:!!hit&&button.contains(hit)};}):[];
            const frameBounds=[...document.querySelectorAll<SVGSVGElement>(".size-preview-card > svg, .settings-spread-thumbnail > div > svg")].flatMap(sheet=>{
              const bounds=sheet.getBoundingClientRect(),transform=sheet.getScreenCTM();if(!bounds.width||!bounds.height||!transform)return[];
              return [...sheet.querySelectorAll<SVGSVGElement>(":scope > svg[x][y]")].map(frame=>{
                const x=frame.x.baseVal.value,y=frame.y.baseVal.value,w=Number(frame.getAttribute("width")),h=Number(frame.getAttribute("height"));
                const expectedTop=new DOMPoint(x,y).matrixTransform(transform),expectedBottom=new DOMPoint(x+w,y+h).matrixTransform(transform);
                // The nested SVG's own bounding box can include out-of-crop
                // pixels, and Gecko reports a different root CTM. Measure a
                // transparent descendant exactly covering its source viewBox.
                // It is a geometry probe only, added after capture and removed
                // before accessibility scanning.
                const view=frame.viewBox.baseVal,probe=document.createElementNS("http://www.w3.org/2000/svg","rect");
                probe.setAttribute("x",String(view.x));probe.setAttribute("y",String(view.y));probe.setAttribute("width",String(view.width));probe.setAttribute("height",String(view.height));probe.setAttribute("opacity","0");probe.setAttribute("pointer-events","none");probe.setAttribute("aria-hidden","true");
                frame.appendChild(probe);const actual=probe.getBoundingClientRect();probe.remove();
                return{page:sheet.getAttribute("aria-label"),frame:frame.querySelector("title")?.textContent,expected:[expectedTop.x,expectedTop.y,expectedBottom.x,expectedBottom.y],actual:[actual.x,actual.y,actual.right,actual.bottom],delta:Math.max(Math.abs(expectedTop.x-actual.x),Math.abs(expectedTop.y-actual.y),Math.abs(expectedBottom.x-actual.right),Math.abs(expectedBottom.y-actual.bottom))};
              });
            });
            return{viewport:[innerWidth,innerHeight],overflow:document.documentElement.scrollWidth-innerWidth,dialog:boxes.dialog,preview:boxes.preview,fields:boxes.fields,choices:boxes.choices,footer:boxes.footer,buttons,frameBounds,focus:document.activeElement?.id||document.activeElement?.getAttribute("aria-label")||document.activeElement?.tagName};
          });
          assert.equal(geometry.overflow,0,JSON.stringify(geometry));
          if(geometry.preview&&geometry.preview.height>0){assert.ok(geometry.frameBounds.length>0,JSON.stringify(geometry));assert.ok(geometry.frameBounds.every(frame=>frame.delta<=1),JSON.stringify(geometry.frameBounds));}
          if(geometry.dialog){const [actualWidth,actualHeight]=geometry.viewport;assert.ok(geometry.dialog.x>=0&&geometry.dialog.right<=actualWidth+1&&geometry.dialog.y>=0&&geometry.dialog.bottom<=actualHeight+1,JSON.stringify(geometry));assert.ok(geometry.buttons.every(button=>button.hit&&button.x>=0&&button.right<=actualWidth&&button.y>=0&&button.bottom<=actualHeight&&button.height>=44),JSON.stringify(geometry));const {preview,fields,choices}=geometry;if((actualHeight>=600||actualWidth>=761&&actualHeight>=550)&&preview&&preview.height>0){assert.ok(fields&&choices);assert.ok(preview.y>=fields.y-1&&preview.bottom<=fields.bottom+1&&choices.y>=preview.bottom,JSON.stringify(geometry));}}
          await writeFile(`${dir}/${name}-geometry.json`,JSON.stringify(geometry,null,2));
          if(scan)await checkScreenAccessibility(page,`${dir}/${name}-axe.json`);
        }
        async function stage(target:string){
          const response=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).settings.custom_inside_pages===Number(target));
          await typeCount(target);const actual=await response;assert.ok(actual.ok(),await actual.text());return actual.json();
        }
        async function download(name:string,expected:number){
          const committed=await read();assert.equal(committed.scene.pages.length,expected);
          await page.locator(".proof-primary button").click();
          // The reviewed fixture has genuine print-quality warnings.
          await page.waitForURL(url=>url.searchParams.get("download")==="1");
          const confirm=page.getByLabel(/reviewed the preview and want to export/i);
          if(await confirm.isVisible())await confirm.check();
          const exportButton=page.getByRole("button",{name:"Export book",exact:true});
          if(await exportButton.isVisible()){const pending=page.waitForResponse(res=>isAction(res.request(),"export"));await exportButton.click();assert.equal((await pending).status(),200);}
          const link=page.getByRole("link",{name:"Download PDF",exact:true});await link.waitFor();
          const href=await link.getAttribute("href");assert.ok(href);const base=href.slice(0,-"book.pdf".length);
          const job=href.match(/\/exports\/([^/]+)\/book\.pdf$/u)?.[1];assert.ok(job);
          const {rows:[snapshot]}=await pool.query(`SELECT e.state,s.preview_hash,s.scene FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.id=$1 AND e.owner=$2 AND e.project=$3`,[job,owner,project]);
          assert.equal(snapshot.state,"done");assert.equal(snapshot.preview_hash,committed.previewHash);assert.deepEqual(snapshot.scene.pages,JSON.parse(JSON.stringify(committed.scene.pages.map(p=>({...p,frames:p.frames.map(({cropIntent:_intent,...f})=>f)})))));
          const folder=`${dir}/${name}`;await mkdir(folder,{recursive:true});const files:Record<string,string>={};
          for(const file of ["book.pdf","pages.zip","page-images.zip","page-1.pdf","page-1.png"]){const response=await context.request.get(new URL(base+file,origin).href);assert.equal(response.status(),200);const bytes=await response.body();files[file]=sha(bytes);await writeFile(`${folder}/${file}`,bytes);}
          const physical=await physicalCheck(process.env.PYTHON_BIN??"python",["evals/check-v22-download.py",folder,String(committed.scene.width),String(committed.scene.height),String(expected)]);
          for(const old of frozen)for(const [file,digest] of Object.entries(old.files)){const response=await context.request.get(new URL(old.base+file,origin).href);assert.equal(response.status(),200);assert.equal(sha(await response.body()),digest,"Earlier frozen file changed");}
          frozen.push({base,files});await writeFile(`${folder}/checks.json`,JSON.stringify({job,files,physical:physical.stdout.trim(),pages:expected,width:committed.scene.width,height:committed.scene.height},null,2));
          await capture(name+"-ready");await page.getByRole("button",{name:"Return to book",exact:true}).click();await page.waitForURL(url=>!url.searchParams.has("download"));await frame.waitFor();
        }
        if(full)await download("original-download",5);
        const initial=await open();await capture("01-current");assert.equal(await mode.inputValue(),"current");assert.equal(await custom.count(),0);
        if(full){
          for(const value of modes){
            if(!await mode.locator(`option[value=${value}]`).count()){
              const choice=initial.length.choices.find((item:{mode:string})=>item.mode===value);
              assert.ok(choice?.compositionKey&&initial.length.choices.some((item:{mode:string;compositionKey?:string})=>item.mode!==value&&item.compositionKey===choice.compositionKey),"Hide only truly identical compositions");
              continue;
            }
            const response=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).settings.length_mode===value);await mode.selectOption(value);const actual=await response;assert.ok(actual.ok(),await actual.text());const result=await actual.json();assert.equal(result.length.mode,value);assert.equal(result.length.inside,result.insidePages);assert.equal(result.length.exported,result.pages);await ready();await capture(`02-${value}`);assert.equal((await read()).book.revision,before.book.revision);
          }
        }
        await chooseCustom();assert.equal(await custom.inputValue(),"4");await ready();
        if(full){
          const size=dialog.getByRole("combobox",{name:"Book size",exact:true}),fit=dialog.getByRole("combobox",{name:"Photo framing",exact:true});
          let pending=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).settings.size==="28x21"&&settingsRequest(res.request()).settings.photo_fit==="fit");
          await size.selectOption("28x21");await fit.selectOption("fit");let response=await pending;assert.ok(response.ok(),await response.text());let planned=await response.json();assert.equal(planned.settings.size,"28x21");assert.equal(planned.settings.photo_fit,"fit");await dialog.locator('[data-size-preview="28x21"]').waitFor();await capture("02b-size-fit");
          pending=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).settings.size==="21x21"&&settingsRequest(res.request()).settings.photo_fit==="fill");
          await size.selectOption("21x21");await fit.selectOption("fill");response=await pending;assert.ok(response.ok(),await response.text());planned=await response.json();assert.equal(planned.settings.size,"21x21");assert.equal(planned.settings.photo_fit,"fill");await ready();
          assert.deepEqual(pages(await read()),pages(before));
        }
        const invalidInputs=full?["","0","-1","1.5","1e99","999999999999999999999"]:["0"];
        for(const value of invalidInputs){const prior=requests.length;await typeCount(value);await dialog.getByText("Enter 1 or more whole pages.",{exact:true}).waitFor();assert.equal(await apply.isEnabled(),false);await page.waitForTimeout(350);assert.equal(requests.length,prior,"Invalid text must not start a preview request");}
        await capture("03-invalid");
        if(full){const impossible=await stage("3");assert.equal(impossible.blocked,true);assert.ok(impossible.length.alternatives.includes(4));await dialog.getByRole("button",{name:"Use 4 pages",exact:true}).waitFor();assert.equal(await apply.isEnabled(),false);await capture("04-impossible");await dialog.getByRole("button",{name:"Use 4 pages",exact:true}).click();await ready();assert.equal(await custom.inputValue(),"4");assert.equal((await read()).book.revision,before.book.revision);}
        let proposal;
        if(full){
          // Use the real server response for the old target and delay only its
          // delivery. A newer, verified proposal must win even if it arrives first.
          let releaseOld!:()=>void,oldFetched!:()=>void;
          const holdOld=new Promise<void>(resolve=>{releaseOld=resolve;});
          const fetchedOld=new Promise<void>(resolve=>{oldFetched=resolve;});
          let oldRequest:Request|undefined;
          let heldResponse:number|undefined;
          await page.route("**/workspace",async route=>{
            const request=route.request();
            if(!isPreview(request)||settingsRequest(request).settings.custom_inside_pages!==7){await route.continue();return;}
            oldRequest=request;
            const actual=await route.fetch();heldResponse=actual.status();oldFetched();await holdOld;
            try{await route.fulfill({response:actual});}
            catch(error){if(!request.failure()?.errorText.match(/abort|cancel/i))throw error;}
          });
          try{
            await custom.fill("7");let deadline:ReturnType<typeof setTimeout>|undefined;
            try{await Promise.race([fetchedOld,new Promise<never>((_,reject)=>{deadline=setTimeout(()=>reject(new Error("Timed out waiting for the real seven-page response")),30000);})]);}
            finally{clearTimeout(deadline);}
            assert.equal(heldResponse,200);assert.equal(await apply.isEnabled(),false);await capture("04b-older-preview-pending");
            proposal=await stage("5");await ready();releaseOld();
            await page.unrouteAll({behavior:"wait"});
            assert.ok(oldRequest);assert.equal(await custom.inputValue(),"5");
            assert.ok(await dialog.getByText("5 inside pages · 6 PDF pages",{exact:true}).isVisible());
          }finally{releaseOld();await page.unrouteAll({behavior:"wait"});}
          const paper=dialog.getByText("Pages and paper",{exact:true});await paper.click();
          const cover=dialog.getByLabel("Include cover page",{exact:true});
          let response=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).settings.include_cover===false);
          await cover.uncheck();let actual=await response;assert.ok(actual.ok(),await actual.text());const bare=await actual.json();assert.equal(bare.insidePages,5);assert.equal(bare.pages,5);await ready();await capture("04c-cover-off");
          response=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).settings.include_cover===true);await cover.check();actual=await response;assert.ok(actual.ok(),await actual.text());proposal=await actual.json();await ready();await paper.click();
        }else proposal=await stage("5");
        assert.equal(proposal.blocked,false);assert.equal(proposal.length.status,"exact");assert.equal(proposal.insidePages,5);assert.equal(proposal.pages,6);assert.equal(proposal.selected?.asset,asset);await ready();await capture("05-five-preview");
        const actualPreview=await page.evaluate(()=>[...document.querySelectorAll<SVGSVGElement>(".size-preview-card > svg, .settings-spread-thumbnail > div > svg")].filter(sheet=>sheet.getBoundingClientRect().width>0).map(sheet=>({page:Number(sheet.getAttribute("aria-label")?.match(/^Page (\d+)/)?.[1]),frames:[...sheet.querySelectorAll(":scope > svg[x][y]")].map(frame=>({alt:frame.querySelector("title")?.textContent,x:Number(frame.getAttribute("x")),y:Number(frame.getAttribute("y")),w:Number(frame.getAttribute("width")),h:Number(frame.getAttribute("height")),crop:frame.getAttribute("viewBox")?.split(/\s+/).map(Number),source:frame.querySelector("image")?.getAttribute("href")}))})));
        const expectedPreview=(width<=760?[proposal.page]:proposal.spread).map((item:{number:number;frames:{asset:string;alt:string;x:number;y:number;w:number;h:number;crop:{x:number;y:number;w:number;h:number}}[]})=>({page:item.number,frames:item.frames.map(({asset,alt,x,y,w,h,crop})=>({alt,x,y,w,h,crop:[crop.x,crop.y,crop.w,crop.h],source:`/api/photos/${asset}/thumbnail`}))}));
        assert.deepEqual(actualPreview,expectedPreview,"Actual thumbnail frames must match the complete current proposal and active/facing page");
        await writeFile(`${dir}/05-exact-preview-frames.json`,JSON.stringify({expected:expectedPreview,actual:actualPreview},null,2));
        if(full&&width===390){
          // A phone keyboard can shorten the viewport. Verify the single scroll
          // fallback and keep the typed target, focus and Apply action reachable.
          await custom.focus();await page.setViewportSize({width,height:500});await custom.scrollIntoViewIfNeeded();
          const inputVisible=await custom.evaluate(input=>{const r=input.getBoundingClientRect(),footer=document.querySelector(".settings-apply")!.getBoundingClientRect(),fields=input.closest(".settings-fields")!.getBoundingClientRect();return r.top>=fields.top-1&&r.bottom<=footer.top&&document.activeElement===input;});
          assert.equal(inputVisible,true);await capture("05c-short-viewport");assert.equal(await custom.inputValue(),"5");
          await page.setViewportSize({width,height});await capture("05d-restored-height");assert.equal(await custom.inputValue(),"5");await ready();
        }
        if(full){
          await dialog.getByRole("button",{name:"See changes",exact:true}).click();await dialog.getByRole("heading",{name:"Changes to your book"}).waitFor();await capture("05b-changed-spreads");
          await dialog.getByRole("button",{name:"Back to settings",exact:false}).click();assert.equal(await custom.inputValue(),"5");await ready();
        }
        assert.equal((await read()).book.revision,before.book.revision);assert.deepEqual(pages(await read()),pages(before));
        if(keyboardOnly||width===390)await page.keyboard.press("Escape");else if(touch)await dialog.getByRole("button",{name:"Cancel",exact:true}).tap();else await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
        await dialog.waitFor({state:"hidden"});await page.waitForFunction(()=>document.activeElement?.id==="book-settings");assert.equal((await read()).book.revision,before.book.revision);assert.deepEqual(pages(await read()),pages(before));await frame.waitFor();
        if(full){
          await open();await mode.selectOption("custom");await ready();await stage("5");await ready();
          const response=page.waitForResponse(res=>isAction(res.request(),"settingsApply"));if(touch)await apply.tap();else await apply.click();assert.equal((await response).status(),200);await dialog.waitFor({state:"hidden"});await page.getByRole("button",{name:"Undo book settings"}).waitFor();await frame.waitFor();await page.waitForFunction(()=>document.activeElement?.id==="book-settings");
          const committed=await read();assert.equal(committed.book.revision,before.book.revision+1);assert.equal(committed.scene.pages.length,6);assert.deepEqual(coverage(committed),coverage(before));assert.deepEqual([...printed(committed)].sort(),[...printed(before)].sort());assert.equal(requests.filter((request:any)=>request.input?.op==="settingsApply").length,1);const committedOccurrence=bookOccurrences(committed.scene).byAsset[asset].find(item=>item.role==="interior")!;assert.equal(await frame.getAttribute("data-frame-page"),String(committedOccurrence.page));await capture("06-applied");
          await page.reload();await frame.waitFor();await page.getByRole("button",{name:"Undo book settings"}).waitFor();await download("six-page-download",6);
          const undo=page.waitForResponse(res=>isAction(res.request(),"settingsUndo"));await page.getByRole("button",{name:"Undo book settings"}).click();assert.equal((await undo).status(),200);await page.getByRole("button",{name:"Undo book settings"}).waitFor({state:"hidden"});await frame.waitFor();await page.waitForFunction(expected=>document.activeElement?.getAttribute("data-frame-asset")===expected,asset);assert.equal(await frame.getAttribute("data-frame-page"),String(target.page));assert.deepEqual(pages(await read()),pages(before));await capture("07-undo");
          if(width===1440){
            // Real authorised outtake in the same visit, absent from print.
            // A missing occurrence must never highlight its replacement frame.
            const current=await read();const outtake=fixture.photos.find((item:{index:number})=>item.index===2).id;
            assert.ok(current.photoSequence.some(photo=>photo.asset===outtake));assert.equal(bookOccurrences(current.scene).byAsset[outtake],undefined);
            const staleUrl=new URL(occurrenceLink(project,bookOccurrences(current.scene).byAsset[asset].find(item=>item.role==="interior")!),origin);staleUrl.searchParams.set("photo",outtake);
            await page.goto(staleUrl.href,{waitUntil:"domcontentloaded"});
            await page.getByText("This photo is no longer on a page in this book.",{exact:true}).waitFor();assert.equal(await page.locator("[data-frame-asset][aria-pressed=true]").count(),0);
            await capture("08-outtake-recovery");
            const view=page.getByRole("button",{name:"View photo",exact:true});await view.click();
            await page.waitForURL(url=>url.searchParams.get("inspectAsset")===outtake&&url.searchParams.get("photo")===outtake&&url.searchParams.get("inspect")==="1");
            const lightbox=page.getByRole("dialog",{name:"Photo viewer",exact:true});await lightbox.waitFor();await lightbox.locator(`img[src="/api/photos/${outtake}/full"]`).waitFor();await lightbox.getByText("Not on a page",{exact:true}).waitFor();await capture("08-outtake-photo");
            await lightbox.getByRole("button",{name:"Close photo"}).click();await lightbox.waitFor({state:"hidden"});await page.waitForFunction(()=>document.activeElement?.textContent?.trim()==="View photo");
            assert.equal(await page.locator("[data-frame-asset][aria-pressed=true]").count(),0);
            await page.goto(occurrenceLink(project,bookOccurrences(current.scene).byAsset[asset].find(item=>item.role==="interior")!),{waitUntil:"domcontentloaded"});await frame.waitFor();

            // Another authorised client commits a change during an exact Custom
            // preview. Rebase must retain the staged count and new real revision.
            const saved=await open();await mode.selectOption("custom");await ready();await stage("5");await ready();
            const endpoint=`/api/projects/${project}/workspace`;
            const secondSettings={type:"previewBookSettings",revision:current.book.revision,settings:{...saved.settings,cover_color:current.book.cover_color==="coral"?"butter":"coral"}};
            const missingOrigin=await context.request.post(endpoint,{data:secondSettings});assert.equal(missingOrigin.status(),403);assert.equal((await missingOrigin.json()).code,"INVALID_ORIGIN");
            const foreignOrigin=await context.request.post(endpoint,{headers:{origin:"https://untrusted.example.test"},data:secondSettings});assert.equal(foreignOrigin.status(),403);assert.equal((await foreignOrigin.json()).code,"INVALID_ORIGIN");assert.equal((await read()).book.revision,current.book.revision);
            // Real second tab uses the browser's normal same-origin POST (no
            // synthetic Origin override, no unauthorised domain shortcut).
            const second=await context.newPage();
            try{
              await second.goto(occurrenceLink(project,bookOccurrences(current.scene).byAsset[asset].find(item=>item.role==="interior")!),{waitUntil:"domcontentloaded"});
              async function secondClient(data:unknown){return second.evaluate(async({endpoint,data})=>{const response=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});return{status:response.status,body:await response.json()};},{endpoint,data});}
              const secondPreview=await secondClient(secondSettings);assert.equal(secondPreview.status,200,JSON.stringify(secondPreview.body));const staged=secondPreview.body;assert.equal(staged.blocked,false);
              const secondApply=await secondClient({type:"book",input:{op:"settingsApply",revision:current.book.revision,settings:staged.settings,proposalHash:staged.proposalHash,request:randomUUID()}});assert.equal(secondApply.status,200,JSON.stringify(secondApply.body));const updated=secondApply.body;
              await page.bringToFront();await dialog.getByRole("heading",{name:"Book settings"}).click();
              await dialog.getByText("The book changed while you were editing. Review a new preview before applying.",{exact:true}).waitFor();assert.equal(await apply.isEnabled(),false);await capture("09-stale");
              const refreshed=page.waitForResponse(res=>isPreview(res.request())&&settingsRequest(res.request()).revision===updated.revision);
              await dialog.getByRole("button",{name:"Preview current book",exact:true}).click();const revised=await refreshed;assert.ok(revised.ok(),await revised.text());assert.equal((await revised.json()).insidePages,5);assert.equal(await custom.inputValue(),"5");await ready();await capture("09-rebased");
              await dialog.getByRole("button",{name:"Cancel",exact:true}).click();await dialog.waitFor({state:"hidden"});assert.equal((await read()).book.revision,updated.revision);
              const restored=await secondClient({type:"book",input:{op:"settingsUndo",revision:updated.revision,change:updated.change}});assert.equal(restored.status,200,JSON.stringify(restored.body));assert.deepEqual(pages(await read()),pages(original));
              await writeFile(`${dir}/two-tab-revision.json`,JSON.stringify({missingOrigin:403,foreignOrigin:403,before:current.book.revision,committed:updated.revision,restored:restored.body.revision,retainedStaged:5},null,2));
            }finally{await second.close();}
          }
        }
        results.push({engine:engine.name(),width,height,full,input:keyboardOnly?"keyboard":touch?"touch":"mouse",passed:true});
      }catch(error){await page.screenshot({path:`${dir}/failure.png`}).catch(()=>{});results.push({engine:engine.name(),width,height,full,passed:false,error:String(error)});throw error;}
      finally{await context.tracing.stop({path:`${dir}/trace.zip`});await context.close();await writeFile(`${evidence}/results.json`,JSON.stringify(results,null,2));}
    }}finally{await browser.close();}
  }
  console.log(JSON.stringify({cases:results.length,actualFiles:frozen.length}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
