import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, type Page } from "playwright";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { bookFormats,bookSize } from "@7book/book/formats";
import { pool } from "@7book/db";
import { editBoard } from "@7book/domain/board";
import { readBook } from "@7book/domain/books";

const root = resolve(process.env.REFINEMENT_EVIDENCE_ROOT ?? ".local/programme-evidence/stage1");
const folder = resolve(process.env.R2_EVIDENCE ?? `${root}/r2`);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const jsonScene = (scene: NonNullable<Awaited<ReturnType<typeof readBook>>>["scene"]) => JSON.parse(JSON.stringify(scene.pages.map(page => ({ ...page, frames: page.frames.map(({ cropIntent: _intent, ...frame }) => frame) }))));
const names = {15:"crop",16:"cropped",17:"size",18:"size-preview",19:"resized",39:"download"} as const;

async function main() {
  assert.ok(["/seven_stage1_matched", "/seven_stage1_r2"].includes(new URL(process.env.DATABASE_URL!).pathname), "Use the authorized matched synthetic fixture database, never a live account.");
  const fixture = JSON.parse(await readFile(`${root}/matched-fixture.json`, "utf8"));
  const origin=process.env.APP_ORIGIN!, secret=process.env.BETTER_AUTH_SECRET!, owner=fixture.owner, project=fixture.bayside;
  assert.ok(origin && secret && fixture.accounts.owner.token);
  const photo=fixture.photos.find((item:{index:number})=>item.index===3).id;
  const portrait=fixture.photos.find((item:{index:number})=>item.index===1).id;
  const huts=fixture.photos.find((item:{index:number})=>item.index===0).id;
  const read=async()=> (await readBook(owner,project))!;
  const original=await read();
  assert.ok(original, "Matched book not found");
  assert.equal(original.book.title, "Bayside weekend");
  assert.deepEqual([original.book.size,original.book.paper_style,original.book.cover_color,original.book.pick_count,original.book.photo_fit,original.book.page_layout,original.book.map,original.book.include_closing,original.book.include_cover,original.book.captions], ["21x21","warm","paper",3,"fill","auto",false,false,true,true], "Prepare the matched print settings through the current application before capture");
  const occurrence=bookOccurrences(original.scene).byAsset[photo]?.find(item=>item.role==="interior");
  assert.ok(occurrence && occurrence.page===2,"Bicycle must be the selected interior frame on page two");
  const initialPage=original.scene.pages.find(page=>page.number===occurrence.page)!;
  assert.deepEqual(initialPage.frames.map(frame=>frame.asset),[portrait,huts,photo],"Match the walkthrough's actual photo order before capturing");
  assert.equal(original.scene.pages.length,5,"Matched five-page example");
  const browser=await chromium.launch();
  const results:unknown[]=[];
  const downloads:{job:string;sha256:string;base:string;files:Record<string,string>}[]=[];
  await mkdir(folder,{recursive:true});
  try {
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const dir=`${folder}/${viewport.width}`;await mkdir(dir,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"reduce",timezoneId:"Australia/Melbourne"});
      const token=fixture.accounts.owner.token;
      await context.addCookies([{name:"better-auth.session_token",value:encodeURIComponent(token+"."+createHmac("sha256",secret).update(token).digest("base64")),url:origin}]);
      await context.tracing.start({screenshots:true,snapshots:true,sources:true});
      const page=await context.newPage();page.setDefaultTimeout(120000);
      const captures:unknown[]=[];
      const selected=()=>page.locator(`[data-frame-asset="${photo}"][aria-pressed=true]`);
      async function fresh(){const book=await read();const target=bookOccurrences(book.scene).byAsset[photo]?.find(item=>item.role==="interior")!;assert.ok(target);await page.goto(occurrenceLink(project,target),{waitUntil:"domcontentloaded"});await selected().waitFor();return book;}
      async function settled(){await page.evaluate(async()=>{await document.fonts.ready;for(const img of document.querySelectorAll<HTMLImageElement>(".proof-main img,.book-task-dialog img,.download-heading img")){const box=img.getBoundingClientRect();if(box.top<innerHeight&&box.bottom>0&&box.width>0)await img.decode();}for(const node of document.querySelectorAll<SVGImageElement>("svg image")){const box=node.getBoundingClientRect();if(box.width>0&&box.height>0&&box.top<innerHeight&&box.bottom>0){const href=node.getAttribute("href");if(!href)continue;const img=new Image();img.src=href;await img.decode();}}await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});}
      async function capture(name:string,id?:number){await settled();const geometry=await page.evaluate(()=>{const boxes:Record<string,unknown>={};for(const [key,selector] of Object.entries({proof:".book-spread",dialog:"dialog[open]",receipt:".proof-undo",sizePreview:".size-preview-card",download:".download-heading",header:".horizontal-header",selected:"[data-frame-asset][aria-pressed=true]",cropPreview:".crop-task-proof"})){const node=document.querySelector(selector);if(!node){boxes[key]=null;continue;}const {x,y,width,height}=node.getBoundingClientRect();boxes[key]={x,y,width,height};}return{viewport:[innerWidth,innerHeight],scrollY,...boxes,overflow:document.documentElement.scrollWidth>innerWidth+1};});
        assert.equal(geometry.overflow,false,"No horizontal overflow in matched viewport");await page.screenshot({path:`${dir}/${name}.png`,animations:"disabled"});
        if(!await page.evaluate(()=>Boolean((window as any).axe)))await page.addScriptTag({path:resolve(process.env.WAVE31_AXE_SOURCE ?? ".local/wave31-axe/package/axe.min.js")});
        const violations=await page.evaluate(async()=> (await (window as any).axe.run()).violations.map((item:any)=>({id:item.id,nodes:item.nodes.map((node:any)=>node.target)})));
        await writeFile(`${dir}/${name}-axe.json`,JSON.stringify(violations,null,2));assert.deepEqual(violations,[],`${name} ${viewport.width} axe`);
        const book=await read();captures.push({id,name,url:new URL(page.url()).pathname+new URL(page.url()).search,geometry,accessibility:violations,revision:book.book.revision,format:book.book.size,pages:book.scene.pages.length,selected:await selected().count()});}
      async function mutation(op:string, action:()=>Promise<unknown>){const [response]=await Promise.all([page.waitForResponse(res=>res.url().includes("/workspace")&&res.request().method()==="POST"&&res.request().postDataJSON()?.input?.op===op),action()]);assert.ok(response.ok(),await response.text());return response.json();}
      async function assertVisibleReceipt(label:string){
        await page.waitForFunction(label=>{
          const button=document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
          const receipt=button?.closest(".proof-undo")?.getBoundingClientRect();
          const rect=button?.getBoundingClientRect();
          const header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
          const selected=document.querySelector("[data-frame-asset][aria-pressed=true]")?.getBoundingClientRect();
          if(!button||!rect||!receipt||!selected)return false;
          const hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
          return receipt.top>=header-1&&receipt.bottom<=innerHeight+1&&selected.top>=header-1&&selected.bottom<=innerHeight+1&&!!hit&&button.contains(hit);
        },label,{timeout:12000});
      }
      async function openSettings(){await page.waitForFunction(()=>!document.querySelector("[data-proof-editing]"));await page.locator("#book-settings").click();const dialog=page.getByRole("dialog",{name:"Book settings"});await dialog.waitFor();await dialog.getByRole("group",{name:"Book size preview"}).waitFor();await dialog.locator(".settings-apply button.coral:not(:disabled)").waitFor();assert.equal(await dialog.getByText("Preview ready",{exact:true}).count(),1);return dialog;}
      async function stageSize(dialog:ReturnType<Page["getByRole"]>,size:string){const pending=page.waitForResponse(res=>res.url().includes("/workspace")&&res.request().method()==="POST"&&res.request().postDataJSON()?.type==="previewBookSettings"&&res.request().postDataJSON()?.settings?.size===size);await dialog.getByRole("combobox",{name:"Book size",exact:true}).selectOption(size);const response=await pending;assert.ok(response.ok(),await response.text());const proposal=await response.json();assert.equal(proposal.blocked,false,proposal.issues.join(" "));await dialog.locator(`[data-size-preview="${size}"]`).waitFor();await dialog.getByRole("group",{name:"Book size preview"}).waitFor();await dialog.locator(".settings-apply button.coral:not(:disabled)").waitFor();assert.equal(await dialog.getByText("Preview ready",{exact:true}).count(),1);return proposal;}
      async function readyDownload(name:string,id?:number){
        const before=await read();
        await page.locator(".proof-primary button").click();
        await page.waitForURL(url=>url.searchParams.get("download")==="1");
        const review=page.getByLabel(/reviewed the preview and want to export/i);
        if(await review.isVisible())await review.check();
        const exportButton=page.getByRole("button",{name:"Export book",exact:true});
        if(await exportButton.isVisible())await mutation("export",()=>exportButton.click());
        const pdfLink=page.getByRole("link",{name:"Download PDF",exact:true});await pdfLink.waitFor({timeout:120000});
        await page.evaluate(()=>window.scrollTo(0,0));await capture(name,id);
        const href=await pdfLink.getAttribute("href");assert.ok(href);
        const job=href.match(/\/exports\/([^/]+)\/book\.pdf$/u)?.[1];assert.ok(job);
        const base=href.slice(0,-"book.pdf".length);
        const {rows:[frozen]}=await pool.query(`SELECT e.state,s.scene,s.preview_hash FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.id=$1 AND e.owner=$2 AND e.project=$3`,[job,owner,project]);
        assert.equal(frozen.state,"done");assert.equal(frozen.preview_hash,before.previewHash);assert.deepEqual(frozen.scene.pages,jsonScene(before.scene));
        const destination=`${folder}/downloads/${job}`;await mkdir(destination,{recursive:true});
        const files:Record<string,string>={};
        for(const file of ["book.pdf","pages.zip","page-images.zip","page-1.pdf","page-1.png"]){const address=new URL(base+file,origin).href;const response=await context.request.get(address);assert.equal(response.status(),200);const bytes=await response.body();assert.equal(bytes.subarray(0,file.endsWith(".pdf")?5:file.endsWith(".zip")?2:4).toString("hex"),file.endsWith(".pdf")?"255044462d":file.endsWith(".zip")?"504b":"89504e47");files[file]=sha(bytes);await writeFile(`${destination}/${file}`,bytes);}
        const old=downloads[0];if(old)for(const [file,hash] of Object.entries(old.files)){const response=await context.request.get(new URL(old.base+file,origin).href);assert.equal(response.status(),200);assert.equal(sha(await response.body()),hash,`Earlier frozen ${file} changed bytes`);}
        const anonymous=await browser.newContext();try{assert.equal((await anonymous.request.head(new URL(href,origin).href)).status(),404);}finally{await anonymous.close();}
        downloads.push({job,sha256:files["book.pdf"],base,files});
        const expected = bookFormats[bookSize(before.book.size)];
        assert.equal(before.scene.width,expected.width);
        assert.equal(before.scene.height,expected.height);
        const {stdout}=await promisify(execFile)(process.env.PYTHON_BIN??"python",["evals/check-v22-download.py",destination,String(expected.width),String(expected.height),String(before.scene.pages.length)]);
        await writeFile(`${destination}/download-metadata.json`,JSON.stringify({job,format:before.book.size,width:before.scene.width,height:before.scene.height,pages:before.scene.pages.length,files,physicalFileCheck:stdout.trim()},null,2));
        await page.getByRole("button",{name:"Return to book",exact:true}).click();await page.waitForURL(url=>!url.searchParams.has("download"));await selected().waitFor();
      }
      try{
        const baseline=await fresh();assert.deepEqual(baseline.scene.pages,original.scene.pages);
        await readyDownload(names[39],39);
        const beforeCrop=await read();
        await page.getByRole("button",{name:"Crop",exact:true}).click();const crop=page.getByRole("dialog",{name:/Crop on page/});await crop.waitFor();
        const zoom=crop.getByRole("slider",{name:/Zoom/});const zoomIn=async()=>{await zoom.focus();await zoom.press("Home");await zoom.press("ArrowRight");await zoom.press("ArrowRight");assert.equal(await zoom.inputValue(),"1.1");};await zoomIn();assert.ok(await crop.getByText("Drag to reposition",{exact:true}).isVisible());assert.ok(await crop.getByRole("button",{name:"Reset crop",exact:true}).isVisible());assert.ok(await crop.getByRole("button",{name:"Done",exact:true}).evaluate(button=>button.classList.contains("coral")));assert.ok(await crop.locator(".book-crop-frame").evaluate(node=>getComputedStyle(node).boxShadow!=="none"));await capture(names[15],15);
        assert.equal((await read()).book.revision,beforeCrop.book.revision);
        await crop.getByRole("button",{name:"Cancel",exact:true}).click();await crop.waitFor({state:"hidden"});assert.deepEqual((await read()).scene.pages,beforeCrop.scene.pages);
        await page.getByRole("button",{name:"Crop",exact:true}).click();await crop.waitFor();await zoomIn();await crop.getByRole("button",{name:"Left",exact:true}).click();
        const saved=await mutation("focal",()=>crop.getByRole("button",{name:"Done",exact:true}).click());assert.ok(saved.change);await page.getByRole("button",{name:"Undo crop",exact:true}).waitFor();await selected().waitFor();
        const edited=await read();const frame=edited.scene.pages.find(p=>p.number===2)!.frames.find(f=>f.asset===photo)!;assert.equal(frame.cropIntent?.zoom,1.1);assert.ok(frame.crop.w<initialPage.frames[occurrence.frame].crop.w);assert.deepEqual(edited.scene.pages.find(p=>p.number===2)!.frames.filter(f=>f.asset!==photo),initialPage.frames.filter(f=>f.asset!==photo));
        await assertVisibleReceipt("Undo crop");await capture(names[16],16);
        let settings=await openSettings();assert.equal(await settings.getByRole("combobox",{name:"Book size",exact:true}).inputValue(),"21x21");await capture(names[17],17);
        const preview=await stageSize(settings,"28x21");assert.equal(preview.selected?.asset,photo);assert.equal((await read()).book.revision,edited.book.revision);await capture(names[18],18);
        await settings.getByRole("button",{name:"Cancel",exact:true}).click();await settings.waitFor({state:"hidden"});assert.deepEqual((await read()).scene.pages,edited.scene.pages);
        settings=await openSettings();await stageSize(settings,"28x21");await mutation("settingsApply",()=>settings.getByRole("button",{name:/^Apply(?: changes)?$/}).click());await settings.waitFor({state:"hidden"});await page.getByRole("button",{name:"Undo book settings"}).waitFor();await selected().waitFor();
        const resized=await read();assert.equal(resized.book.size,"28x21");assert.equal(resized.book.revision,edited.book.revision+1);assert.ok(resized.scene.pages.some(page=>page.frames.some(frame=>frame.asset===photo&&frame.cropIntent?.zoom===1.1)));await assertVisibleReceipt("Undo book settings");await capture(names[19],19);
        await readyDownload("download-edited");
        await page.getByRole("button",{name:"Undo book settings"}).waitFor();await mutation("settingsUndo",()=>page.getByRole("button",{name:"Undo book settings"}).click());await page.getByRole("button",{name:"Undo book settings"}).waitFor({state:"hidden"});assert.deepEqual((await read()).scene.pages,edited.scene.pages);
        // The settings action supersedes the crop receipt. Restore the synthetic
        // fixture using its original guarded operation before the next viewport.
        await editBoard(owner,project,{op:"undo",change:saved.change});assert.deepEqual((await read()).scene.pages,beforeCrop.scene.pages);
        results.push({viewport,captures,cropUndo:true,settingsUndo:true,cancelNoWrites:true,actualFiles:true});
      }catch(error){await page.screenshot({path:`${dir}/failure.png`}).catch(()=>{});throw error;}
      finally{await context.tracing.stop({path:`${dir}/trace.zip`});await context.close();await writeFile(`${folder}/results.json`,JSON.stringify({results,downloads},null,2));}
    }
  }finally{await browser.close();}
  console.log(JSON.stringify({results,downloads:downloads.map(({job,sha256})=>({job,sha256}))}));
}

main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
