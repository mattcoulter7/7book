import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, type Page, type BrowserContext, type Request } from "playwright";
import { pool } from "@7book/db";
import { readBoard } from "@7book/domain/board";
import { readBook, readBookShelfCard } from "@7book/domain/books";
import { archiveProject } from "@7book/domain/projects";
import { undoLibraryAttachment } from "@7book/domain/library";
import { readAccountGallery } from "@7book/domain/account-gallery";
import { readReuseDestinations } from "@7book/domain/photo-reuse";
import { undoPhotoOmission } from "@7book/domain/photo-omission";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { authenticate, checkScreenAccessibility, origin } from "./wave31-fixture";

/** Run only on the isolated matched reference fixture. Images are never bundled. */
async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_stage1_matched");
  const evidence=process.env.REFINEMENT_BROWSE_EVIDENCE??".local/programme-evidence/stage1/browse-release";
  const fixturePath=process.env.REFINEMENT_MATCHED_FIXTURE??".local/programme-evidence/stage1/matched-fixture.json";
  const fixture=JSON.parse(await readFile(fixturePath,"utf8"));
  const {owner,bayside,tram}=fixture;
  const sessions: {id:string;token:string;actor:string}[]=[];
  for(const actor of [owner,fixture.accounts.viewer.id,fixture.accounts.empty.id]) {
    const session={id:randomUUID(),token:randomUUID(),actor};sessions.push(session);
    await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'4 hours\',now(),now())',[session.id,session.token,actor]);
  }
  const results:unknown[]=[];
  const browser=await chromium.launch();
  try {
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]) {
      const path=`${evidence}/${viewport.width}`;await mkdir(path,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390,reducedMotion:"no-preference",timezoneId:"Australia/Sydney"});
      await authenticate(context,sessions[0].token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(60_000);
      async function capture(name:string, target:Page=page, role="owner", inFlight=false) {
        await target.evaluate(async()=>{
          await document.fonts.ready;
          const photoSelector=".welcome-hero img,[data-gallery-photo] img,[data-memory-card] img,.received-photos img,.board-picture img";
          // Rows may mount or resize while thumbnails decode. Settle the actual
          // visible population, including rows added after the initial paint.
          for(let i=0;i<3;i++){
            for(const img of document.querySelectorAll<HTMLImageElement>(photoSelector)){
              const rect=img.getBoundingClientRect();
              if(rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight)await img.decode();
            }
            await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
          }
          for(const img of document.querySelectorAll<HTMLImageElement>(photoSelector)){
            const rect=img.getBoundingClientRect();
            if(rect.width>0&&rect.height>0&&rect.bottom>0&&rect.top<innerHeight&&(!img.complete||img.naturalWidth===0))throw new Error("Visible photo thumbnails have not loaded");
          }
          if(!document.querySelector("[data-photo-drag-preview]"))for(const frame of document.querySelectorAll<SVGImageElement>(".book-leaf svg image,.book-card .cover svg image")) {
            const href=frame.getAttribute("href");if(!href)continue;
            const bounds=frame.getBoundingClientRect();if(bounds.bottom<=0||bounds.top>=innerHeight)continue;
            const img=new Image();img.src=href;await img.decode();
          }
        });
        await target.screenshot({path:`${path}/${name}.png`});
        if(!inFlight)await target.screenshot({path:`${path}/${name}-full.png`,fullPage:true});
        const geometry=await target.evaluate(()=>{
          const regions=Object.fromEntries(Object.entries({header:".horizontal-header",photo:".tile-image",tile:"[data-gallery-photo]",memory:"[data-memory-card]",toolbar:".gallery-selection-bar",shelf:".book-card .cover"}).map(([name,selector])=>{
            const node=document.querySelector(selector);if(!node)return [name,null];const b=node.getBoundingClientRect();return [name,{x:b.x,y:b.y,width:b.width,height:b.height}];
          }));
          return {overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,scroll:scrollY,...regions,focus:document.activeElement?.getAttribute("aria-label")??document.activeElement?.textContent?.trim().slice(0,60)};
        });
        assert.ok(geometry.overflow<=1,`${name} overflows at ${viewport.width}`);
        await writeFile(`${path}/${name}.json`,JSON.stringify({viewport,role,route:target.url(),geometry,inFlight},null,2));
        if(!inFlight){
          try{await checkScreenAccessibility(target,`${path}/${name}-axe.json`);}
          catch(error){results.push({id:name,viewport,result:"FAIL",kind:"accessibility",reason:String(error)});console.error(`${name} ${viewport.width} accessibility`,error);}
        }
      }
      async function runCase(id:string, run:()=>Promise<void>) {
        if(process.env.REFINEMENT_CASES&&!process.env.REFINEMENT_CASES.split(",").includes(id)){results.push({id,viewport,result:"NOT RUN",reason:"Targeted rerun requested"});return;}
        try { await run();results.push({id,viewport,result:"CAPTURED"});console.log(`${id} ${viewport.width} assertions passed`); }
        catch(error) { results.push({id,viewport,result:"FAIL",reason:String(error)});console.error(`${id} ${viewport.width}`,error);await page.screenshot({path:`${path}/${id}-failure.png`}).catch(()=>{}); }
      }
      const bookRoute=`/projects/${bayside}`;
      await runCase("01-02",async()=>{
        const emptyContext=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390});await authenticate(emptyContext,sessions[2].token);
        await emptyContext.tracing.start({screenshots:true,snapshots:true,sources:false});
        try {
          const empty=await emptyContext.newPage();await empty.goto("/");await empty.getByRole("heading",{name:/From photos/}).waitFor();await capture("01",empty,"first-run owner");
          await empty.getByRole("link",{name:"Add my photos",exact:true}).click();await empty.getByRole("heading",{name:"Choose your photos",exact:true}).waitFor();await capture("02",empty,"first-run owner");
          const sheet=(await empty.locator(".photo-import-heading").boundingBox())!;const choice=(await empty.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true}).boundingBox())!;
          assert.ok(Math.abs(sheet.x+sheet.width/2-viewport.width/2)<=2,"Source chooser must be centred");
          assert.ok(Math.abs(sheet.width-(viewport.width===1440?610:362))<=4);assert.ok(choice.width>=sheet.width-(viewport.width===1440?66:38),"Source choices must span the task sheet");
          const picker=empty.waitForEvent("filechooser");await empty.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true}).click();await (await picker).setFiles([]);
          await empty.getByRole("heading",{name:"Choose your photos",exact:true}).waitFor();await empty.getByRole("link",{name:"Back",exact:true}).click();await empty.getByRole("heading",{name:/From photos/}).waitFor();
          assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1 AND NOT library_import",[sessions[2].actor])).rows[0].n,0);
        }finally{await emptyContext.tracing.stop({path:`${path}/01-02-trace.zip`});await emptyContext.close();}
      });
      await runCase("20",async()=>{
        await page.goto(`${bookRoute}?view=photos`);await page.locator("[data-gallery-photo]").first().waitFor();
        await page.waitForFunction(()=>{
          const tiles=[...document.querySelectorAll("[data-gallery-photo] .tile-image")];
          const visible=tiles.filter(tile=>{const bounds=tile.getBoundingClientRect();return bounds.width>0&&bounds.height>0&&bounds.bottom>0&&bounds.top<innerHeight});
          return tiles.length===9&&visible.length>=(innerWidth>1000?9:4)&&visible.every(tile=>{const img=tile.querySelector("img");return img?.complete&&img.naturalWidth>0;});
        });await capture("20");
        assert.equal(await page.locator("[data-gallery-photo]").count(),9);
        const first=page.locator("[data-gallery-photo]").first();assert.equal(await first.getAttribute("data-gallery-photo"),fixture.photos[0].id);
        const image=(await first.locator(".tile-image").boundingBox())!;
        assert.ok(Math.abs(image.width-(viewport.width===390?176:225))<=4);
        assert.ok(image.y<=(viewport.width===390?557:388));assert.ok(image.y+image.height<viewport.height);
        const multiple=page.locator(`[data-gallery-photo="${fixture.photos[0].id}"]`).getByRole("button",{name:"Locate photo on 2 pages"});
        await multiple.click();const viewer=page.getByRole("dialog",{name:"Photo viewer",exact:true});await viewer.waitFor();assert.equal(await viewer.getByRole("button",{name:/Cover|Page 2/}).count(),2);
        await viewer.getByRole("button",{name:"Close photo",exact:true}).click();await viewer.waitFor({state:"hidden"});
      });
      await runCase("21",async()=>{
        const asset=fixture.photos[3].id;const before=(await readBook(owner,bayside))!.scene.pages;
        await page.goto(`${bookRoute}?view=photos`);const tile=page.locator(`[data-gallery-photo="${asset}"]`);await tile.waitFor();
        await page.getByRole("button",{name:"Select",exact:true}).click();
        await tile.getByRole("button",{name:"Select photo",exact:true}).click();const toolbar=page.getByRole("toolbar",{name:"Selected photo actions"});await toolbar.getByText("1 selected",{exact:true}).waitFor();await capture("21");
        await tile.getByRole("button",{name:"Preview",exact:true}).click();const viewer=page.getByRole("dialog",{name:"Photo viewer",exact:true});await viewer.waitFor();await viewer.getByRole("button",{name:"Close photo",exact:true}).click();await toolbar.getByText("1 selected",{exact:true}).waitFor();
        let change:string|undefined,undone=false;
        try {
          const response=page.waitForResponse(response=>response.url().endsWith("/api/library")&&response.request().method()==="POST"&&response.request().postDataJSON()?.op==="photoOmission");
          await toolbar.getByRole("button",{name:"Leave out",exact:true}).click();const saved=await response;assert.ok(saved.ok());change=(await saved.json()).change;
          await page.getByText("Photos left out of the book.",{exact:true}).waitFor();
          assert.ok((await readBoard(owner,bayside)).memories.some(memory=>memory.photos.some(photo=>photo.id===asset&&photo.excluded)));await tile.getByRole("button",{name:"Restore",exact:true}).waitFor();await capture("21-left-out");
          const undo=page.getByRole("button",{name:"Undo",exact:true});const undoBounds=(await undo.boundingBox())!;const headerBounds=(await page.locator(".horizontal-header").boundingBox())!;
          assert.ok(undoBounds.y>=headerBounds.y+headerBounds.height&&undoBounds.y+undoBounds.height<=viewport.height,"Undo must remain visible beside the anchored gallery after an edit");
          await undo.click();await page.getByText("Change undone.",{exact:true}).waitFor();undone=true;assert.deepEqual((await readBook(owner,bayside))!.scene.pages,before);
        }finally{if(change&&!undone)await undoPhotoOmission(owner,bayside,change);}
      });
      await runCase("22",async()=>{
        await page.goto(`${bookRoute}?view=memories`);await page.locator("[data-memory-card]").first().waitFor();await capture("22");
        assert.equal(await page.locator("[data-memory-card]").count(),4);const first=(await page.locator("[data-memory-card]").first().boundingBox())!;assert.ok(first.y+first.height<=viewport.height);
        const search=page.getByRole("textbox",{name:"Search memories",exact:true});await search.fill("Brighton Beach");await page.waitForFunction(()=>document.querySelectorAll("[data-memory-card]").length===2);
        await page.getByRole("button",{name:"By place",exact:true}).click();assert.equal(await page.locator("[data-memory-card]").count(),2);await capture("22-by-place");
        await page.locator(`[data-memory-card="${fixture.visits[3].id}"]`).getByRole("link",{name:"Page 5",exact:true}).click();await page.locator("#book-pages").waitFor();await page.goBack();await search.waitFor();assert.equal(await search.inputValue(),"Brighton Beach");
      });
      await runCase("20-22-feedback",async()=>{
        const before=(await readBook(owner,bayside))!;
        await page.goto(`${bookRoute}?view=book`);await page.locator("#book-settings").click();
        const settings=page.getByRole("dialog",{name:"Book settings",exact:true});await settings.getByText("Preview ready",{exact:true}).waitFor();
        const colour=settings.locator("label").filter({hasText:/^Cover colour/u}).locator("select");assert.equal(await colour.count(),1);const current=await colour.inputValue();
        let change:string|undefined,undone=false;
        try{
          const pendingPreview=page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().postDataJSON()?.type==="previewBookSettings"&&response.request().postDataJSON()?.settings?.cover_color===(current==="coral"?"butter":"coral"));
          await colour.selectOption(current==="coral"?"butter":"coral");assert.ok((await pendingPreview).ok());await settings.getByText("Preview ready",{exact:true}).waitFor();
          const pending=page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().postDataJSON()?.input?.op==="settingsApply");await settings.getByRole("button",{name:/^Apply(?: changes)?$/u}).click();const saved=await pending;assert.ok(saved.ok());change=(await saved.json()).change;assert.ok(change);
          await settings.waitFor({state:"hidden"});await page.getByRole("button",{name:"Undo book settings",exact:true}).waitFor();
          await page.getByRole("link",{name:"Photos",exact:true}).click();const undo=page.getByRole("button",{name:"Undo book settings",exact:true});await undo.waitFor();await capture("20-undo");
          const first=(await page.locator("[data-gallery-photo] .tile-image").first().boundingBox())!;assert.ok(first.y<=(viewport.width===390?557:388));assert.ok(first.y+first.height<viewport.height);
          await page.getByRole("link",{name:"Memories",exact:true}).click();await undo.waitFor();await page.getByRole("button",{name:"By day",exact:true}).click();await page.getByRole("textbox",{name:"Search memories",exact:true}).fill("");await capture("22-undo");
          const memory=(await page.locator("[data-memory-card]").first().boundingBox())!;assert.ok(memory.y+memory.height<=viewport.height);
          await undo.click();await undo.waitFor({state:"hidden"});undone=true;assert.deepEqual((await readBook(owner,bayside))!.scene.pages,before.scene.pages);
        }finally{
          if(change&&!undone){await page.goto(`${bookRoute}?view=book`);const undo=page.getByRole("button",{name:"Undo book settings",exact:true});await undo.waitFor();await undo.click();await undo.waitFor({state:"hidden"});}
        }
      });
      await runCase("23-24",async()=>{
        await page.goto("/photos");const gallery=page.getByRole("region",{name:"Photos",exact:true});await gallery.locator("[data-gallery-photo]").first().waitFor();await capture("23");
        assert.equal(await gallery.locator("[data-gallery-photo]").count(),(await readAccountGallery(owner)).total);
        assert.equal(await page.getByRole("link",{name:"Add photos",exact:true}).count(),1);assert.equal(await page.getByRole("button",{name:"Add photos",exact:true}).count(),0);
        await gallery.getByRole("link",{name:"Shared with me",exact:true}).waitFor();await gallery.getByRole("link",{name:"Add place details",exact:true}).waitFor();
        const firstTile=(await gallery.locator("[data-gallery-photo]").first().boundingBox())!;assert.ok(firstTile.y+firstTile.height<=viewport.height,"The first library photo and its actions must fit in the first viewport");
        const atTop=await page.evaluate(()=>scrollY===0);
        await gallery.getByRole("button",{name:"Select",exact:true}).click();await gallery.locator("[data-gallery-photo]").first().getByRole("button",{name:"Select photo",exact:true}).click();
        const toolbar=gallery.getByRole("toolbar",{name:"Selected photo actions"});await toolbar.getByText("1 selected",{exact:true}).waitFor();await capture("24");
        if(atTop){const heading=(await gallery.getByRole("heading",{name:"All photos",exact:true}).boundingBox())!;const header=(await page.locator(".horizontal-header").boundingBox())!;assert.ok(heading.y>=header.y+header.height,"Selecting from the very top keeps the library heading visible");}
        await toolbar.getByRole("button",{name:"Clear selection",exact:true}).click();await toolbar.waitFor({state:"hidden"});
        const uploadGallery=await readAccountGallery(owner);
        const recordedUpload=uploadGallery.photos.find(photo=>photo.upload)?.upload;assert.ok(recordedUpload);
        await page.goto("/photos");
        const groupBy=page.getByRole("combobox",{name:"Group photos by"});await groupBy.selectOption("upload");
        const uploadGroup=page.locator(`[data-gallery-group="${recordedUpload.id}"]`);
        await uploadGroup.getByRole("heading",{name:recordedUpload.archiveNames.join(", ")||"Upload",exact:true}).waitFor();
        assert.equal(await groupBy.inputValue(),"upload");
        assert.equal(await uploadGroup.locator("[data-gallery-photo]").count(),uploadGallery.photos.filter(photo=>photo.upload?.id===recordedUpload.id).length);
        await page.goto(`/photos?batch=${fixture.batches.bayside}`);await page.locator("[data-gallery-photo]").first().waitFor();assert.equal(await page.locator("[data-gallery-photo]").count(),9);await capture("23-scoped");
      });
      await runCase("25-26",async()=>{
        const asset=fixture.photos[0].id;const expected=await readReuseDestinations(owner,[asset]);
        await page.goto("/photos");const tile=page.locator(`[data-gallery-photo="${asset}"]`).first();const add=tile.getByRole("button",{name:"Add",exact:true});
        await add.click();const dialog=page.getByRole("dialog",{name:"Use 1 photo",exact:true});await dialog.waitFor();
        await dialog.getByRole("button",{name:/Bayside weekend Already added/}).waitFor();assert.ok(expected.some(entry=>entry.project===bayside&&entry.add===0));await capture("25");
        await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});assert.equal(await add.evaluate(node=>document.activeElement===node),true);
        const original=(await readAccountGallery(owner,tram)).photos.map(photo=>photo.id).sort();
        if(original.includes(asset))throw new Error("The matched tram book must not already include the Bayside photo");
        let change:string|undefined;
        try {
          await add.click();const destination=dialog.getByRole("button",{name:/Swanston Street Add 1/});await destination.waitFor();
          const pending=page.waitForResponse(response=>response.url().endsWith("/api/library")&&response.request().method()==="POST"&&response.request().postDataJSON()?.op==="attach");
          await destination.click();const response=await pending;assert.ok(response.ok());change=(await response.json()).change;assert.ok(change);
          await page.getByRole("link",{name:"View book",exact:true}).click();const current=(await readBook(owner,tram))!;const occurrence=bookOccurrences(current.scene).byAsset[asset]?.find(item=>item.role==="interior");assert.ok(occurrence);
          await page.locator(`[data-frame-asset="${asset}"][data-frame-page="${occurrence.page}"][aria-pressed="true"]`).waitFor();await capture("26");
          await page.goBack();await tile.waitFor();
        }finally{if(change)await undoLibraryAttachment(owner,tram,change);}
        assert.deepEqual((await readAccountGallery(owner,tram)).photos.map(photo=>photo.id).sort(),original);
      });
      await runCase("25-26-new",async()=>{
        const asset=fixture.photos[15].id;const usageBefore=(await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n;
        await page.goto("/photos");await page.getByRole("button",{name:"Select",exact:true}).click();const tile=page.locator(`[data-gallery-photo="${asset}"]`);await tile.getByRole("button",{name:"Select photo",exact:true}).click();
        const toolbar=page.getByRole("toolbar",{name:"Selected photo actions"});await toolbar.getByText("1 selected",{exact:true}).waitFor();await toolbar.getByRole("button",{name:"Use in book",exact:true}).click();
        const dialog=page.getByRole("dialog",{name:"Use 1 photo",exact:true});await dialog.getByRole("button",{name:/Melbourne in spring Already added/}).waitFor();await dialog.getByRole("button",{name:/Bayside weekend Add 1/}).waitFor();await capture("25-matched");
        let created:string|undefined;
        try{
          const pending=page.waitForResponse(response=>response.url().endsWith("/api/library")&&response.request().postDataJSON()?.op==="makeBookFromPhotos");await dialog.getByRole("button",{name:"Make a new book",exact:true}).click();const saved=await pending;assert.ok(saved.ok());created=(await saved.json()).project;assert.ok(created);
          await page.waitForURL(url=>url.pathname===`/projects/${created}`);const book=(await readBook(owner,created))!;assert.deepEqual((await readAccountGallery(owner,created)).photos.map(photo=>photo.id),[asset]);const printed=bookOccurrences(book.scene).byAsset[asset]?.find(item=>item.role==="interior");assert.ok(printed);
          const selected=page.locator(`[data-frame-asset="${asset}"][data-frame-page="${printed.page}"][aria-pressed="true"]`);await selected.waitFor();await capture("26-new-default");
          await page.goBack();await toolbar.getByText("1 selected",{exact:true}).waitFor();assert.equal(await tile.locator(".tile-image").getAttribute("aria-pressed"),"true");await page.goForward();await selected.waitFor();
          // The reference uses a specific title, square paper and no extra
          // closing leaf. Match those through actual optional book settings,
          // after recording the untouched automatically prepared new book.
          // Delay only the actual refreshed project response. The title save
          // still commits; opening settings against the prior print revision
          // during this interval must be impossible.
          const projectPath=`/projects/${created}`,workspace=`/api/projects/${created}/workspace`;
          const isRefresh=(request:Request)=>new URL(request.url()).pathname===projectPath&&request.method()==="GET"&&request.headers().rsc==="1";
          const isOperation=(request:Request,type:string)=>new URL(request.url()).pathname===workspace&&request.method()==="POST"&&request.postDataJSON()?.type===type;
          let releaseRefresh!:()=>void;const refreshGate=new Promise<void>(resolve=>{releaseRefresh=resolve;});
          const projectRequests=(url:URL)=>url.pathname===projectPath;
          let previewRequests=0;const countPreviews=(request:Request)=>{if(isOperation(request,"previewBookSettings"))previewRequests++;};
          await page.route(projectRequests,async route=>{if(isRefresh(route.request()))await refreshGate;await route.continue();});
          page.on("request",countPreviews);
          let titleRevision:number;
          try{
            await page.getByRole("button",{name:/^Edit book title,/u}).click();const title=page.getByRole("textbox",{name:"Book title",exact:true});await title.fill("Swanston Street");
            const savedTitle=page.waitForResponse(response=>isOperation(response.request(),"renameBook"));
            const refreshRequested=page.waitForRequest(isRefresh);
            await title.press("Enter");const renamed=await savedTitle;assert.ok(renamed.ok());const receipt=await renamed.json();titleRevision=receipt.revision;
            assert.equal(receipt.title,"Swanston Street");assert.ok(Number.isInteger(titleRevision));await refreshRequested;
            await page.getByRole("button",{name:"Edit book title, Swanston Street",exact:true}).waitFor();
            const current=(await readBook(owner,created))!;assert.equal(current.book.title,"Swanston Street");assert.equal(current.book.revision,titleRevision);
            assert.ok(await page.locator("#book-settings").isDisabled(),"Size must wait for the accepted title revision to reach the displayed book");
            await capture("26-title-refresh-wait");
            assert.equal(previewRequests,0,"No proposal may use the previous print revision while the title refresh is held");
          }finally{
            releaseRefresh();
            // Wait for the actual held callback(s) to continue before removing
            // interception. This is the sole page route in this harness;
            // removing its protocol pattern first can handle a request twice.
            await page.unrouteAll({behavior:"wait"});
            page.off("request",countPreviews);
          }
          const readyPreview=page.waitForResponse(response=>isOperation(response.request(),"previewBookSettings"));
          await page.locator("#book-settings").click();const settings=page.getByRole("dialog",{name:"Book settings",exact:true});
          const initialPreview=await readyPreview;const proposal=await initialPreview.json();assert.ok(initialPreview.ok(),JSON.stringify(proposal));
          assert.equal(initialPreview.request().postDataJSON().revision,titleRevision);assert.equal(proposal.revision,titleRevision);
          await settings.getByText("Preview ready",{exact:true}).waitFor();
          await writeFile(`${path}/26-title-settings-revision.json`,JSON.stringify({titleRevision,previewRevision:proposal.revision,heldRefresh:true,previewRequestsBeforeRefresh:previewRequests},null,2));
          await settings.getByRole("combobox",{name:"Book size",exact:true}).selectOption("21x21");await settings.getByText("Pages and paper",{exact:true}).click();await settings.getByLabel("Include closing page",{exact:true}).uncheck();
          if(await settings.getByLabel("Include memory map and places",{exact:true}).isChecked())await settings.getByLabel("Include memory map and places",{exact:true}).uncheck();
          const applied=page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().postDataJSON()?.input?.op==="settingsApply");await settings.getByRole("button",{name:/^Apply(?: changes)?$/u}).click();assert.ok((await applied).ok());await settings.waitFor({state:"hidden"});
          const matched=(await readBook(owner,created))!;assert.equal(matched.book.size,"21x21");assert.equal(matched.scene.pages.length,2);assert.equal(matched.book.title,"Swanston Street");const occurrence=bookOccurrences(matched.scene).byAsset[asset]?.find(item=>item.role==="interior");assert.ok(occurrence);
          await capture("26-new-edited");
          const fresh=await context.newPage();
          try{
            await fresh.goto(occurrenceLink(created,occurrence));await fresh.locator(`[data-frame-asset="${asset}"][data-frame-page="${occurrence.page}"][aria-pressed="true"]`).waitFor();
            if(viewport.width===1440){
              const solitary=fresh.locator(".book-spread.book-solitary");await solitary.waitFor();
              const paper=await solitary.evaluate(wrapper=>{
                const leaves=[...wrapper.querySelectorAll<HTMLElement>(".book-leaf:has(svg)")].filter(leaf=>{const bounds=leaf.getBoundingClientRect();return bounds.width>0&&bounds.height>0;});
                const stage=wrapper.getBoundingClientRect(),leaf=leaves[0]?.getBoundingClientRect();
                return {count:leaves.length,wrapperShadow:getComputedStyle(wrapper).boxShadow,leafShadow:leaves[0]?getComputedStyle(leaves[0]).boxShadow:null,
                  centreOffset:leaf?Math.abs(leaf.x+leaf.width/2-stage.x-stage.width/2):null,width:leaf?.width};
              });
              assert.equal(paper.count,1);assert.equal(paper.wrapperShadow,"none");assert.ok(paper.leafShadow&&paper.leafShadow!=="none");
              assert.ok(paper.centreOffset!==null&&paper.centreOffset<=2);assert.ok(paper.width!==undefined&&Math.abs(paper.width-486)<=4);
              await writeFile(`${path}/26-solitary-paper.json`,JSON.stringify(paper,null,2));
            }
            await capture("26-new-matched",fresh,"owner returning in a fresh tab");
          }finally{await fresh.close();}
        }finally{if(created)await archiveProject(owner,created,true);}
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,usageBefore);
      });
      await runCase("27",async()=>{
        const source=await readAccountGallery(owner,bayside);const priorUsage=(await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n;
        await page.goto("/photos");await page.getByLabel("Filter by book",{exact:true}).selectOption(bayside);const make=page.getByRole("button",{name:`Make book from ${source.total}`,exact:true});await make.waitFor();await capture("27");
        let created:string|undefined;
        try{const pending=page.waitForResponse(response=>response.url().endsWith("/api/library")&&response.request().method()==="POST"&&response.request().postDataJSON()?.op==="snapshotMakeBook");await make.click();const response=await pending;assert.ok(response.ok());created=(await response.json()).project;assert.ok(created);await page.waitForURL(url=>url.pathname.startsWith("/projects/"));
          assert.deepEqual((await readAccountGallery(owner,created)).photos.map(photo=>photo.id).sort(),source.photos.map(photo=>photo.id).sort());await page.locator("#book-pages").waitFor();await capture("27-destination");await page.goBack();assert.equal(await page.getByLabel("Filter by book",{exact:true}).inputValue(),bayside);await capture("27-back");
        }finally{if(created)await archiveProject(owner,created,true);}
        assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,priorUsage);
      });
      await runCase("34",async()=>{
        await page.goto("/");await page.getByRole("heading",{name:"My books",exact:true}).waitFor();await page.locator(".book-card").first().waitFor();await page.mouse.move(0,0);await capture("34");
        const card=await readBookShelfCard(owner,bayside);assert.ok(card);assert.ok((await page.locator(`a[href="/projects/${bayside}"]`).first().innerText()).includes(`${card.pages} pages`));
        const search=page.getByRole("searchbox",{name:"Find books",exact:true});await search.fill("Brighton Beach");await page.locator(`a[href="/projects/${bayside}"]`).waitFor();await search.fill("");
        const check=page.locator(".book-card").first().getByRole("button",{name:/^Select /u});
        if(viewport.width===1440){
          const cover=page.locator(".book-card").first().locator(".cover");await cover.hover();
          assert.deepEqual(await check.evaluate(node=>({opacity:getComputedStyle(node).opacity,pointerEvents:getComputedStyle(node).pointerEvents})),{opacity:"1",pointerEvents:"auto"});
          assert.ok(await cover.evaluate(node=>node.closest(".book-card")?.hasAttribute("data-mouse-hover")));
          await capture("34-hover");await page.mouse.move(0,0);
        }
        if(viewport.width===390){
          const cover=page.locator(".book-card").first().locator("a").first();const destination=(await cover.getAttribute("href"))!;
          await check.scrollIntoViewIfNeeded();const corner=(await check.boundingBox())!;const point={x:corner.x+corner.width/2,y:corner.y+corner.height/2};
          const neutral=await check.evaluate((button,position)=>({opacity:getComputedStyle(button).opacity,pointerEvents:getComputedStyle(button).pointerEvents,
            coverHit:document.elementFromPoint(position.x,position.y)?.closest("a")?.getAttribute("href")}),point);
          const media=await check.evaluate((button,position)=>({hover:matchMedia("(hover: hover)").matches,anyHover:matchMedia("(any-hover: hover)").matches,coarse:matchMedia("(pointer: coarse)").matches,
            cardHover:button.closest(".book-card")?.matches(":hover"),keyboardFocus:button.closest(".book-card")?.querySelector(":focus-visible")?.outerHTML.slice(0,150),
            hit:document.elementFromPoint(position.x,position.y)?.outerHTML.slice(0,150)}),point);
          await writeFile(`${path}/34-neutral-hit.json`,JSON.stringify({neutral,media,point},null,2));
          assert.deepEqual(neutral,{opacity:"0",pointerEvents:"none",coverHit:destination},"The hidden check must leave a normal corner tap on the actual book jacket");
          await page.evaluate(()=>{
            const key="refinement-shelf-pointer-evidence";sessionStorage.removeItem(key);
            for(const type of ["pointerdown","click"])document.addEventListener(type,event=>{
              const hit=event.target instanceof Element?event.target:null,card=hit?.closest(".book-card"),check=card?.querySelector(".tile-select");
              const entry={type,pointerType:event instanceof PointerEvent?event.pointerType:null,target:hit?.outerHTML.slice(0,150),
                mouseHover:card?.hasAttribute("data-mouse-hover"),checkOpacity:check&&getComputedStyle(check).opacity,checkPointerEvents:check&&getComputedStyle(check).pointerEvents};
              sessionStorage.setItem(key,JSON.stringify([...JSON.parse(sessionStorage.getItem(key)||"[]"),entry]));
            },{capture:true,once:true});
          });
          try{await page.touchscreen.tap(point.x,point.y);await page.waitForURL(url=>url.pathname===destination);}
          finally{
            const events=await page.evaluate(()=>{const key="refinement-shelf-pointer-evidence",record=sessionStorage.getItem(key);sessionStorage.removeItem(key);return JSON.parse(record||"[]");});
            await writeFile(`${path}/34-neutral-tap.json`,JSON.stringify(events,null,2));
          }
          await page.goBack();await page.getByRole("heading",{name:"My books",exact:true}).waitFor();await cover.waitFor();
          assert.equal(await cover.getAttribute("href"),destination);
          // A keyboard user can still tab from the cover and its real actions
          // to the check, which becomes both visible and operable on focus.
          await cover.focus();const handle=await check.elementHandle();assert.ok(handle);
          for(let i=0;i<6&&!await check.evaluate(node=>document.activeElement===node);i++)await page.keyboard.press("Tab");
          assert.ok(await check.evaluate(node=>document.activeElement===node&&node.matches(":focus-visible")));
          assert.deepEqual(await check.evaluate(node=>({opacity:getComputedStyle(node).opacity,pointerEvents:getComputedStyle(node).pointerEvents})),{opacity:"1",pointerEvents:"auto"});
          await capture("34-keyboard");
        }
        await page.getByRole("button",{name:"Select books",exact:true}).click();const checkHandle=await check.elementHandle();assert.ok(checkHandle);
        await page.waitForFunction(node=>getComputedStyle(node).opacity==="1",checkHandle);
        if(viewport.width===390)await check.tap();else await check.click();
        const selection=page.getByRole("toolbar",{name:"Selected book actions"});await selection.getByText("1 selected",{exact:true}).waitFor();assert.ok(await selection.getByRole("button",{name:"Archive",exact:true}).isEnabled());await capture("34-selecting");
        const geometry=await selection.evaluate(bar=>{
          const bounds=bar.getBoundingClientRect();
          return {bar:{x:bounds.x,y:bounds.y,right:bounds.right,bottom:bounds.bottom},buttons:[...bar.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].map(button=>{
            const b=button.getBoundingClientRect();const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
            return {name:button.getAttribute("aria-label")??button.innerText,x:b.x,y:b.y,right:b.right,bottom:b.bottom,hit:Boolean(hit&&(hit===button||button.contains(hit)))};
          })};
        });
        await writeFile(`${path}/34-toolbar-geometry.json`,JSON.stringify(geometry,null,2));
        assert.ok(geometry.bar.x>=0&&geometry.bar.y>=0&&geometry.bar.right<=viewport.width&&geometry.bar.bottom<=viewport.height,"The shelf selection toolbar must stay within the viewport");
        assert.ok(geometry.buttons.every(button=>button.x>=0&&button.y>=0&&button.right<=viewport.width&&button.bottom<=viewport.height&&button.hit),"Every visible shelf selection action must accept its actual pointer hit");
        const clear=selection.getByRole("button",{name:"Clear book selection",exact:true});if(viewport.width===390)await clear.tap();else await clear.click();await selection.waitFor({state:"hidden"});
        await page.waitForFunction(node=>document.activeElement===node,checkHandle);
      });
      await runCase("41",async()=>{
        const asset=fixture.photos[3].id;const before=await readBoard(owner,bayside);const beforeScene=(await readBook(owner,bayside))!.scene.pages;const sourceMemory=before.memories.find(memory=>memory.photos.some(photo=>photo.id===asset))!;const destinationMemory=before.memories.find(memory=>memory.day!==sourceMemory.day&&memory.location!==sourceMemory.location)!;assert.ok(sourceMemory&&destinationMemory);
        await page.goto(`${bookRoute}?view=memories`);await page.getByRole("button",{name:"By place",exact:true}).click();await page.getByRole("button",{name:"Organise",exact:true}).click();
        const source=page.locator(`[data-board-photo="${asset}"] .board-picture`);await source.waitFor();await page.reload();await source.waitFor();
        await source.scrollIntoViewIfNeeded();await source.evaluate(node=>node.scrollIntoView({block:"center"}));const bounds=(await source.boundingBox())!;const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
        const cdp=viewport.width===390?await context.newCDPSession(page):undefined;let down=false;
        const touch=(type:"touchStart"|"touchMove"|"touchEnd"|"touchCancel",x=0,y=0)=>cdp?.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchEnd"||type==="touchCancel"?[]:[{x,y,id:0,radiusX:4,radiusY:4}]});
        async function move(x:number,y:number){if(cdp)await touch("touchMove",x,y);else await page.mouse.move(x,y,{steps:8});}
        async function park(x:number,y:number){if(cdp)await touch("touchMove",x,y);else await page.mouse.move(x,y);}
        let moved=false,undone=false;
        const approaches:unknown[]=[];
        try{
          if(cdp){await touch("touchStart",x,y);down=true;await page.waitForTimeout(280);await move(x,y+12);} else {await page.mouse.move(x,y);await page.mouse.down();down=true;await move(x+12,y);}
          await page.locator("[data-photo-drag-preview]").waitFor();const heading=page.locator(`[data-memory-card="${destinationMemory.id}"] .board-heading`);
          // Lifting a photo reveals the Unplaced tray and animates the existing
          // cards. Measure the actual settled destination rather than aiming at
          // a position that belonged to a different visit during that movement.
          const settleCards=()=>page.waitForFunction(()=>[...document.querySelectorAll("[data-board-shift]")]
            .every(node=>node.getAnimations().every(animation=>animation.playState!=="running")),undefined,{timeout:4000});
          await settleCards();
          const preview=page.locator('[data-memory-card^="new-memory-preview"]').filter({hasText:destinationMemory.location}).filter({hasText:sourceMemory.day!});
          const header=(await page.locator(".horizontal-header").boundingBox())!;const headerBottom=header.y+header.height+8;
          const fits=(box:{y:number;height:number}|null)=>Boolean(box&&box.y>=headerBottom&&box.y+box.height<=viewport.height-12);
          const inspectDrop=(point:{x:number;y:number})=>preview.evaluate((node,position)=>{
            const bounds=node.getBoundingClientRect();const hit=document.elementFromPoint(position.x,position.y);
            return {id:node.getAttribute("data-memory-card"),opacity:Number(getComputedStyle(node).opacity),hit:Boolean(hit&&node.contains(hit)),y:bounds.y,height:bounds.height};
          },point);
          let parked:{x:number;y:number}|undefined;
          for(let index=0;index<30;index++){
            const provisional=await preview.isVisible()?await preview.boundingBox():null;
            if(provisional&&fits(provisional)){
              // Edge autoscroll continues until the pointer leaves the edge.
              // Park in the actual card before waiting for it to paint.
              const target={x:provisional.x+provisional.width/2,y:Math.min(provisional.y+provisional.height/2,viewport.height-92)};
              if(target.y>provisional.y+4){
                await park(target.x,target.y);await settleCards();
                if(await preview.isVisible()){
                  const state=await inspectDrop(target);approaches.push({provisional,target,state});
                  if(state.opacity===1&&state.hit&&fits(state)){parked=target;break;}
                }else approaches.push({provisional,target,visible:false});
                continue;
              }
            }
            if(provisional&&!fits(provisional)){
              approaches.push({provisional});await move(viewport.width/2,provisional.y<headerBottom?10:viewport.height-12);await page.waitForTimeout(130);continue;
            }
            const destination=await heading.boundingBox();
            if(!destination||destination.y<=140||destination.y+destination.height>=viewport.height-90){
              approaches.push({destination});
              await move(viewport.width/2,destination&&destination.y<=140?10:viewport.height-12);await page.waitForTimeout(130);continue;
            }
            const target={x:destination.x+Math.min(120,destination.width/2),y:destination.y+destination.height/2};
            await move(target.x,target.y);await settleCards();
            approaches.push({destination,target,visible:await preview.isVisible()});
          }
          assert.ok(parked,"The intended cross-day destination must become fully visible and accept the held pointer");
          const provisional=await inspectDrop(parked);assert.ok(provisional.opacity===1&&provisional.hit&&fits(provisional),"The complete painted destination must be visible during the actual drag");
          assert.ok((await preview.innerText()).includes(sourceMemory.day!));assert.ok((await preview.innerText()).includes(destinationMemory.location));await capture("41",page,"owner",true);
          const released=await inspectDrop(parked);assert.equal(released.id,provisional.id);
          assert.ok(released.opacity===1&&released.hit&&fits(released)&&Math.abs(released.y-provisional.y)<=1&&Math.abs(released.height-provisional.height)<=1,
            "Capturing the settled preview must not move the indicated drop target");
          const moveResponse=page.waitForResponse(response=>response.url().endsWith(`/api/projects/${bayside}/workspace`)&&response.request().method()==="POST"
            &&response.request().postDataJSON()?.type==="board"&&response.request().postDataJSON()?.input?.op==="move");
          if(cdp)await touch("touchEnd");else await page.mouse.up();down=false;
          const actualMove=await moveResponse;moved=actualMove.ok();const actualInput=actualMove.request().postDataJSON().input;
          await writeFile(`${path}/41-drop.json`,JSON.stringify({parked,provisional,status:actualMove.status(),target:actualInput.target,assets:actualInput.assets},null,2));
          assert.ok(actualMove.ok());assert.equal(actualInput.target.kind,"memory");assert.equal(actualInput.target.memory,destinationMemory.id);assert.deepEqual(actualInput.assets,[asset]);
          await page.getByText("Place updated.",{exact:true}).waitFor();assert.ok((await readBoard(owner,bayside)).memories.some(memory=>memory.day===sourceMemory.day&&memory.location===destinationMemory.location&&memory.photos.some(photo=>photo.id===asset)));const movedScene=(await readBook(owner,bayside))!.scene.pages;await capture("41-after");
          await page.getByRole("button",{name:"Undo",exact:true}).click();await page.getByText("Change undone.",{exact:true}).waitFor();undone=true;assert.ok((await readBoard(owner,bayside)).memories.find(memory=>memory.id===sourceMemory.id)?.photos.some(photo=>photo.id===asset));
          const restoredScene=(await readBook(owner,bayside))!.scene.pages;await writeFile(`${path}/41-scene.json`,JSON.stringify({before:beforeScene,moved:movedScene,restored:restoredScene},null,2));assert.deepEqual(restoredScene,beforeScene);await capture("41-undo");
        }finally{
          await writeFile(`${path}/41-approaches.json`,JSON.stringify(approaches,null,2));
          if(down){await page.screenshot({path:`${path}/41-held-failure.png`}).catch(()=>{});if(cdp)await touch("touchCancel");else{await page.keyboard.press("Escape");await page.mouse.up();}}
          if(moved&&!undone){await page.getByRole("button",{name:"Undo",exact:true}).click();await page.getByText("Change undone.",{exact:true}).waitFor();}
        }
      });
      await runCase("52",async()=>{
        await page.goto("/photos?view=shared");await page.getByText("Photos other people share with you will appear here.",{exact:true}).waitFor();await capture("52");
        const received=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390});await authenticate(received,sessions[1].token);
        await received.tracing.start({screenshots:true,snapshots:true,sources:false});
        try{
          const viewer=await received.newPage();await viewer.goto("/photos?view=shared");
          const image=viewer.getByRole("button",{name:/Open shared photo/}).first();await image.waitFor();await capture("52-populated",viewer,"recipient");
          const opener=await image.elementHandle();assert.ok(opener);await image.click();
          const dialog=viewer.getByRole("dialog",{name:"Photo viewer",exact:true});await dialog.waitFor();
          assert.equal(await dialog.getByRole("button",{name:"Change capture place",exact:true}).count(),0);await capture("52-photo",viewer,"recipient");
          await dialog.getByRole("button",{name:"Close photo",exact:true}).click();await dialog.waitFor({state:"hidden"});
          // Focus restoration is deliberately deferred until the native dialog
          // has unmounted. Wait for the exact original DOM element.
          await viewer.waitForFunction(node=>document.activeElement===node,opener);
          assert.equal(await image.evaluate(node=>node===document.activeElement),true);await capture("52-return",viewer,"recipient");
        }finally{await received.tracing.stop({path:`${path}/52-recipient-trace.zip`});await received.close();}
      });
      await context.tracing.stop({path:`${path}/browse-trace.zip`});await context.close();
    }
  }finally{await browser.close();await pool.query("DELETE FROM session WHERE id=ANY($1::text[])",[sessions.map(session=>session.id)]);await writeFile(`${evidence}/results.json`,JSON.stringify(results,null,2));}
  if(results.some(result=>(result as {result:string}).result==="FAIL"))process.exitCode=1;
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
