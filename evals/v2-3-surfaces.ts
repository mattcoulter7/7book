import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium,type Page} from "playwright";
import {pool,transaction} from "@7book/db";
import {authenticate,origin} from "./wave31-fixture";
import {readBook} from "@7book/domain/books";
import {readPlaceDirectory} from "@7book/domain/personal-places";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const existing=JSON.parse(await readFile(`${process.env.SEVEN_V22_EVIDENCE??".local/v22-ingestion-evidence"}/fixture.json`,"utf8"));
  const knownPlace=(await readPlaceDirectory(existing.owner)).find(place=>place.visits?.some(visit=>visit.project===existing.project));
  assert.ok(knownPlace);
  const emptyAccounts=[{owner:randomUUID(),token:randomUUID()},{owner:randomUUID(),token:randomUUID()}],ownerToken=randomUUID();
  await transaction(async tx=>{
    for(const {owner} of emptyAccounts){
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-surface',$1::uuid::text,'Empty fixture',true)",[owner]);
      await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[owner,"Empty fixture",owner+"@example.test"]);
      await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    }
    for(const {owner,token} of [...emptyAccounts,{owner:existing.owner,token:ownerToken}])await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,owner]);
  });
  const evidence=".local/v23-ui-evidence/surfaces",results:unknown[]=[];
  const browser=await chromium.launch();
  try{
    for(const [width,height] of [[1440,900],[390,844]]){
      const {owner:empty,token}=emptyAccounts[width===1440?0:1];
      const folder=`${evidence}/${width}`;await mkdir(folder,{recursive:true});
      const context=await browser.newContext({baseURL:origin,viewport:{width,height},hasTouch:width===390,reducedMotion:"reduce"});
      await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(90_000);
      const capture=async(name:string,check=true)=>{
        await page.evaluate(()=>document.fonts.ready);
        await page.evaluate(async()=>{await Promise.all([...document.images].filter(image=>{const bounds=image.getBoundingClientRect();return bounds.width>0&&bounds.bottom>0&&bounds.top<innerHeight}).map(image=>image.decode().catch(()=>{})));});
        await page.screenshot({path:`${folder}/${name}.png`,fullPage:true});
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1);
        assert.equal(overflow,false,`${name} at ${width}`);
        await page.addScriptTag({path:".local/wave31-axe/package/axe.min.js"});
        const violations=await page.evaluate(async()=>((await (window as any).axe.run()).violations as any[]).map(({id,nodes})=>({id,targets:nodes.map(({target}:any)=>target)})));
        results.push({width,name,overflow,violations});
        if(check)assert.deepEqual(violations,[],`${name} accessibility`);
      };
      await page.goto("/photos");
      await page.getByRole("link",{name:"Add place details",exact:true}).click();
      await page.getByLabel("Choose place details",{exact:true}).waitFor({state:"attached"});
      await capture("place-details-empty");
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1",[empty])).rows[0].n,0);
      await page.goto("/");await page.getByRole("heading",{name:/From photos/}).waitFor();
      assert.ok(await page.locator(".welcome-hero img").evaluate(async(node:HTMLImageElement)=>{await node.decode();return node.naturalWidth>0}));
      await capture("start");
      await page.getByRole("link",{name:"Add my photos",exact:true}).click();
      await page.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true}).waitFor();
      await capture("upload");
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1 AND NOT library_import",[empty])).rows[0].n,0);
      await authenticate(context,ownerToken);
      await page.goto("/photos");await page.locator("[data-gallery-photo]").first().waitFor();await capture("library");
      await page.getByRole("button",{name:"Select",exact:true}).click();
      await page.locator("[data-gallery-photo]").first().getByRole("button",{name:"Select photo",exact:true}).click();
      await page.getByRole("toolbar",{name:"Selected photo actions"}).waitFor();await capture("library-selection");
      await page.getByRole("button",{name:"Clear selection",exact:true}).click();
      await page.goto("/places");await capture("directory");
      await page.waitForFunction(()=>[...document.querySelectorAll<HTMLImageElement>(".personal-place-link img")].every(image=>!image.complete||image.naturalWidth>0));
      await page.getByRole("button",{name:"Saved",exact:true}).click();await capture("directory-saved");
      await page.getByRole("button",{name:"All places",exact:true}).click();
      await page.locator(`a[href*="place=${knownPlace.id}"]`).click();
      await page.getByText("Visits in your books",{exact:true}).waitFor();await capture("directory-place");
      await page.goBack();await page.getByRole("textbox",{name:"Search your places"}).waitFor();
      await page.getByRole("link",{name:"Add place details",exact:true}).click();
      await page.getByRole("link",{name:"Back to Your places",exact:true}).click();
      await page.getByRole("heading",{name:"Your places",exact:true}).waitFor();
      await page.goto("/reports?period=all");await page.getByRole("heading",{name:"Downloads",exact:true}).waitFor();await capture("reports");
      await page.locator(".profile-toggle").click();await capture("profile-menu");
      await page.getByRole("link",{name:"Privacy & data",exact:true}).click();await capture("privacy");
      for(const [route,name] of [["/profile","profile"],["/archive","archive"],["/connected-accounts","connections"],["/how-it-works","guide"],["/help","help"],["/photos?view=shared","received"]]){await page.goto(route);await capture(name,false);}
      await context.tracing.stop({path:`${folder}/trace.zip`});await context.close();
    }
    const countBefore=(await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[existing.owner])).rows[0].n;
    const reusedBooks=[];
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390});await authenticate(context,ownerToken);
      const page=await context.newPage();await page.goto("/photos");await page.getByLabel("Filter by book",{exact:true}).selectOption(existing.project);
      await page.screenshot({path:`${evidence}/${viewport.width}/reuse.png`});
      await page.getByRole("button",{name:"Make a book from results",exact:true}).click();
      await page.waitForURL(url=>url.pathname.startsWith("/projects/"));const book=page.url().split("/projects/")[1].split("?")[0];
      const current=await readBook(existing.owner,book);assert.ok(current&&current.visits.length);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[existing.owner])).rows[0].n,countBefore);
      await page.screenshot({path:`${evidence}/${viewport.width}/reused-book.png`,fullPage:true});await context.close();reusedBooks.push(book);
    }
    console.log(JSON.stringify({emptyOwners:emptyAccounts.map(({owner})=>owner),reusedBooks,results:results.length}));
  }finally{
    await browser.close();await writeFile(`${evidence}/results.json`,JSON.stringify(results,null,2));
  }
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
