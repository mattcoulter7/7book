import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {pool} from "@7book/db";
import {editBook,readBook} from "@7book/domain/books";
import {readMemory} from "@7book/domain/memories";
import {bookOccurrences,occurrenceLink} from "@7book/book/occurrences";
import {authenticate,origin} from "./wave31-fixture";
import {chooseFrameEditTargets,legalSwapAlternatives} from "./frame-edit-fixture";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const {owner,project}=JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json","utf8"));
  const token=randomUUID(),base=".local/v23-ui-evidence/edits";
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,owner]);
  const browser=await chromium.launch(),results=[];
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const folder=`${base}/${viewport.width}`;await mkdir(folder,{recursive:true});
      const before=(await readBook(owner,project))!;
      const targets=await chooseFrameEditTargets(owner,project,before.scene);
      const {page:pageWithFrames,frame}=targets.crop;
      const {page:swapPage,frame:swapFrame,memory:swapBefore}=targets.swap;
      const original=bookOccurrences(before.scene).byAsset[swapFrame.asset].find(item=>item.page===swapPage.number)!;
      const swapMemory=swapPage.memory!;
      const expectedAlternative=legalSwapAlternatives(swapBefore,swapFrame.asset)[0];
      assert.ok(expectedAlternative,"The selected collage frame must have an actual legal alternative in its visit");
      await writeFile(`${folder}/swap-fixture.json`,JSON.stringify({crop:{asset:frame.asset,memory:pageWithFrames.memory,page:pageWithFrames.number},
        swap:{asset:swapFrame.asset,memory:swapMemory,page:swapPage.number,alternative:expectedAlternative.id,
          selectedStack:swapBefore.photos.find(photo=>photo.id===swapFrame.asset)?.stack,alternativeStack:expectedAlternative.stack,
          photos:swapBefore.photos.length,picks:swapBefore.picks.length}},null,2));
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"reduce"});await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(60_000);
      try{
        await Promise.all([page.waitForResponse(response=>response.url().includes("/api/activity?snapshot=1")&&response.ok()),page.goto(occurrenceLink(project,original),{waitUntil:"domcontentloaded"})]);
        const swapSelected=page.locator(`[data-frame-asset="${swapFrame.asset}"][aria-pressed="true"]`);await swapSelected.waitFor();
        const visibleFrame=()=>page.waitForFunction(()=>{
          const frame=document.querySelector<HTMLElement>("[data-frame-asset][aria-pressed=true]"),header=document.querySelector(".horizontal-header");if(!frame||!header)return false;
          const rect=frame.getBoundingClientRect(),top=header.getBoundingClientRect().bottom;return rect.top>=top-1&&rect.bottom<=innerHeight+1;
        });
        const visibleUndo=(label:string)=>page.waitForFunction(label=>{
          const undo=document.querySelector(`[aria-label="${label}"]`),header=document.querySelector(".horizontal-header");
          if(!undo||!header)return false;
          const rect=undo.getBoundingClientRect();return rect.top>=header.getBoundingClientRect().bottom&&rect.bottom<=innerHeight;
        },label);
        const capture=async(name:string)=>{await page.evaluate(async()=>{await document.fonts.ready;await Promise.all([...document.images].filter(image=>{const rect=image.getBoundingClientRect();return rect.width>0&&rect.bottom>0&&rect.top<innerHeight}).map(image=>image.decode().catch(()=>{})));});await page.screenshot({path:`${folder}/${name}.png`});};
        const mutate=async(action:()=>Promise<unknown>)=>{const [response]=await Promise.all([page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().method()==="POST"),action()]);assert.ok(response.ok(),await response.text());};
        await capture("swap-before");
        await page.getByRole("button",{name:"Swap",exact:true}).click();
        const alternative=page.getByRole("button",{name:"Use this photo 1",exact:true});await alternative.waitFor();await capture("swap");
        await mutate(()=>alternative.click());
        await page.getByRole("button",{name:"Undo photo change",exact:true}).waitFor();
        const swapped=(await readMemory(owner,project,swapMemory))!;
        assert.equal(swapped.memory.start_date,swapBefore.memory.start_date);
        assert.equal(swapped.memory.place_id,swapBefore.memory.place_id);
        assert.deepEqual(swapped.picks.map(({asset})=>asset).sort(),swapBefore.picks.map(({asset})=>asset===swapFrame.asset?expectedAlternative.id:asset).sort());
        await page.locator(`[data-frame-asset="${expectedAlternative.id}"][aria-pressed="true"]`).waitFor();
        await visibleFrame();
        await visibleUndo("Undo photo change");
        await capture("swapped");
        await mutate(()=>page.getByRole("button",{name:"Undo photo change",exact:true}).click());await swapSelected.waitFor();
        assert.deepEqual((await readMemory(owner,project,swapMemory))!.picks,swapBefore.picks);await visibleFrame();await capture("undo");
        if(swapFrame.asset!==frame.asset){
          const current=(await readBook(owner,project))!;
          const cropOccurrence=bookOccurrences(current.scene).byAsset[frame.asset].find(item=>item.page===pageWithFrames.number)!;
          assert.ok(cropOccurrence);
          await page.goto(occurrenceLink(project,cropOccurrence));
        }
        const selected=page.locator(`[data-frame-asset="${frame.asset}"][aria-pressed="true"]`);await selected.waitFor();
        await page.getByRole("button",{name:"Crop",exact:true}).click();
        const handle=page.getByRole("button",{name:/Position photo in book/});await handle.focus();
        await page.keyboard.press(frame.crop.w<frame.width*.95?(frame.crop.x>1?"ArrowRight":"ArrowLeft"):(frame.crop.y>1?"ArrowDown":"ArrowUp"));await capture("crop");
        await mutate(()=>page.getByRole("button",{name:"Done",exact:true}).click());
        const undoCrop=page.getByRole("button",{name:"Undo crop",exact:true});await undoCrop.waitFor();
        await visibleUndo("Undo crop");
        const cropped=(await readBook(owner,project))!.scene.pages.flatMap(item=>item.frames).find(item=>item.asset===frame.asset&&item.crop.w===frame.crop.w&&item.crop.h===frame.crop.h)!;
        assert.notDeepEqual(cropped.crop,frame.crop);await capture("cropped");
        await mutate(()=>undoCrop.click());await undoCrop.waitFor({state:"detached"});
        const restored=(await readBook(owner,project))!.scene.pages.flatMap(item=>item.frames).find(item=>item.asset===frame.asset&&item.crop.w===frame.crop.w&&item.crop.h===frame.crop.h)!;
        assert.deepEqual(restored.crop,frame.crop);
        await page.locator("#book-settings").click();await page.getByRole("dialog",{name:"Book settings"}).waitFor();await page.getByText("Preview ready",{exact:true}).waitFor();await capture("size");
        const target=before.book.size==="a4-portrait"?"28x21":"a4-portrait";
        const revisionBeforePreview=(await readBook(owner,project))!.book.revision;
        await page.getByLabel("Book size",{exact:true}).selectOption(target);
        await page.locator(`[data-size-preview="${target}"]`).waitFor();
        assert.equal((await readBook(owner,project))!.book.size,before.book.size);assert.equal((await readBook(owner,project))!.book.revision,revisionBeforePreview);
        await capture("size-preview");
        await page.getByRole("button",{name:"Cancel",exact:true}).click();await page.getByRole("dialog",{name:"Book settings"}).waitFor({state:"hidden"});
        assert.equal((await readBook(owner,project))!.book.revision,revisionBeforePreview);
        await page.locator("#book-settings").click();await page.getByRole("dialog",{name:"Book settings"}).waitFor();await page.getByText("Preview ready",{exact:true}).waitFor();
        await page.getByLabel("Book size",{exact:true}).selectOption(target);await page.locator(`[data-size-preview="${target}"]`).waitFor();
        await mutate(()=>page.getByRole("button",{name:"Apply changes",exact:true}).click());
        const undoSize=page.getByRole("button",{name:"Undo book settings",exact:true});await undoSize.waitFor();
        await visibleUndo("Undo book settings");
        const reflowed=(await readBook(owner,project))!;assert.equal(reflowed.book.size,target);assert.deepEqual(Object.keys(bookOccurrences(reflowed.scene).byMemory).sort(),Object.keys(bookOccurrences(before.scene).byMemory).sort());await selected.waitFor();
        assert.equal((await context.request.get(`/api/projects/${project}/workspace?sizePreview=${target}&revision=${revisionBeforePreview}`)).status(),409,"A preview requested against a stale revision must be rejected");
        await selected.scrollIntoViewIfNeeded();await capture("resized");
        await undoSize.waitFor();
        await mutate(()=>undoSize.click());await undoSize.waitFor({state:"detached"});assert.equal((await readBook(owner,project))!.book.size,before.book.size);
        if(viewport.width===1440){
          const current=(await readBook(owner,project))!;
          await page.locator("#book-settings").click();
          const settings=page.getByRole("dialog",{name:"Book settings"});await settings.getByText("Preview ready",{exact:true}).waitFor();
          await settings.getByLabel("Book size",{exact:true}).selectOption(target);
          await settings.locator(`[data-size-preview="${target}"]`).waitFor();
          await editBook(owner,project,{op:"include_closing",revision:current.book.revision,enabled:!current.book.include_closing});
          // A neighbouring edit arrives while the entire settings draft is staged.
          await settings.getByRole("heading",{name:"Book settings"}).click();
          const stale=settings.getByRole("button",{name:"Preview current book",exact:true});
          await stale.waitFor();await stale.click();
          await settings.getByText("Preview ready",{exact:true}).waitFor();
          await settings.getByText("Pages and paper",{exact:true}).click();
          assert.equal(await settings.getByRole("checkbox",{name:"Include closing page",exact:true}).isChecked(),!current.book.include_closing);
          await mutate(()=>settings.getByRole("button",{name:"Apply changes",exact:true}).click());
          const rebased=(await readBook(owner,project))!;
          assert.equal(rebased.book.size,target);
          assert.equal(rebased.book.include_closing,!current.book.include_closing,"Rebase must retain the other editor's untouched choice");
          await page.getByRole("button",{name:"Undo book settings",exact:true}).waitFor();
          await mutate(()=>page.getByRole("button",{name:"Undo book settings",exact:true}).click());
          const undone=(await readBook(owner,project))!;
          assert.equal(undone.book.size,current.book.size);
          assert.equal(undone.book.include_closing,!current.book.include_closing);
          await editBook(owner,project,{op:"include_closing",revision:undone.book.revision,enabled:current.book.include_closing});
        }
        results.push({viewport,swapUndo:true,cropUndo:true,sizeUndo:true,asset:frame.asset,swapAsset:swapFrame.asset,swapAlternative:expectedAlternative.id});
      }catch(error){await page.screenshot({path:`${folder}/editing-failure.png`,timeout:3_000}).catch(()=>{});throw error;}
      finally{await context.tracing.stop({path:`${folder}/trace.zip`});await context.close();}
    }
  }finally{await browser.close()}
  await writeFile(`${base}/results.json`,JSON.stringify(results,null,2));console.log(JSON.stringify(results));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
