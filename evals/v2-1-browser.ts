import assert from "node:assert/strict";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import { chromium,firefox,webkit,type Page } from "playwright";
import { authenticate,origin } from "./wave31-fixture";
import { pool } from "@7book/db";

const evidence=".local/v21-browser-evidence";
const screens=[{width:320,height:800},{width:390,height:844},{width:768,height:1024},{width:1024,height:768},{width:1440,height:900},{width:1920,height:1080}];
async function assertLayout(page:Page) {
  const errors=await page.evaluate(()=>{
    const failures:string[]=[];
    if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1)failures.push("horizontal document overflow");
    for(const element of document.querySelectorAll<HTMLElement>(".source-options button,.source-options select,.source-options input")){
      const box=element.getBoundingClientRect();
      if(box.width && (box.left<0 || box.right>innerWidth+1))failures.push("clipped "+element.textContent);
    }
    return failures;
  });
  assert.deepEqual(errors,[]);
}
async function settle(page:Page) {
  await page.evaluate(async()=>{await document.fonts.ready;});
  for(const image of await page.locator("[data-gallery-photo] img").all()){
    await image.scrollIntoViewIfNeeded();
    await image.evaluate(async(node:HTMLImageElement)=>{await node.decode();});
  }
  await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const fixture=JSON.parse(await readFile(".local/v21-ingestion-evidence/fixture.json","utf8"));
  await mkdir(evidence,{recursive:true});
  const records:unknown[]=[];
  for(const engine of [chromium,firefox,webkit]){
    const browser=await engine.launch();
    try{
      for(const viewport of engine===chromium?screens:[screens[1]]){
        const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width<=390,reducedMotion:"reduce",timezoneId:"Australia/Sydney"});
        try{
          await authenticate(context,fixture.token);
          const page=await context.newPage();
          page.on("pageerror",(error)=>console.warn("Browser error",error.message));
          page.on("console",(message)=>{if(message.type()==="error")console.warn("Browser console",message.text().slice(0,350));});
          page.on("response",(response)=>{if(response.url().includes("/api/uploads/"))console.log("Transfer HTTP",response.status(),response.request().method());});
          page.setDefaultTimeout(60_000);
          await Promise.all([page.waitForResponse((response)=>response.url().includes("/api/activity?snapshot=1")&&response.ok(),{timeout:60_000}),
            page.goto("/projects/"+fixture.project+"?view=photos",{waitUntil:"domcontentloaded"})]);
          await page.getByRole("button",{name:"Add photos"}).waitFor();
          await page.evaluate(async()=>{await Promise.race([document.fonts.ready,new Promise((resolve)=>setTimeout(resolve,5000))]);});
          await page.getByRole("button",{name:"Add photos"}).click();
          await page.screenshot({path:evidence+"/open-"+engine.name()+"-"+viewport.width+".png"});
          await page.getByRole("button",{name:"Takeout context"}).click();
          await page.screenshot({path:evidence+"/debug-"+engine.name()+"-"+viewport.width+".png"});
          await page.getByLabel("Use context for").waitFor();
          assert.equal(await page.getByLabel("Use context for").inputValue(),"book");
          assert.equal(await page.getByRole("button",{name:"Choose Takeout files"}).isDisabled(),true);
          assert.equal(await page.getByLabel("Include Maps activity",{exact:false}).isChecked(),false);
          await assertLayout(page);
          await page.screenshot({path:evidence+"/"+engine.name()+"-"+viewport.width+"-chooser.png",fullPage:true});
          await page.addScriptTag({path:".local/wave31-axe/package/axe.min.js"});
          const axe=await page.evaluate(async()=> (await (window as any).axe.run()).violations.map(({id,impact,nodes}:any)=>({id,impact,nodes:nodes.map(({target}:any)=>target)})));
          assert.deepEqual(axe,[]);
          if(engine===chromium&&viewport.width===1440){
            const agree=page.getByLabel("Allow 7book to use the selected context",{exact:false});
            await agree.focus();await page.keyboard.press("Space");
            assert.ok(await agree.isChecked());
            const chooser=page.waitForEvent("filechooser");
            await page.getByRole("button",{name:"Choose Takeout files"}).click();
            await (await chooser).setFiles({name:"Timeline.json",mimeType:"application/json",buffer:Buffer.from(fixture.timeline)});
            await page.screenshot({path:evidence+"/upload-in-flight.png",fullPage:true});
            await page.getByRole("button",{name:"Remove Timeline"}).waitFor({timeout:90_000}).catch(async(error)=>{
              await page.screenshot({path:evidence+"/failed-upload.png",fullPage:true});throw error;
            });
            await page.getByText("1 additional photo placed",{exact:false}).waitFor({timeout:90_000});
            await page.reload();await page.getByRole("button",{name:"Remove Timeline"}).waitFor();await settle(page);
            await page.screenshot({path:evidence+"/uploaded.png",fullPage:true});
            await page.goto("/photos");
            await page.getByText("Timeline · Market day",{exact:true}).waitFor();
            await settle(page);await page.screenshot({path:evidence+"/library-scope.png",fullPage:true});
            await page.goto("/projects/"+fixture.project+"?view=photos");
            await page.getByRole("button",{name:"Remove Timeline"}).waitFor();
            await page.getByRole("button",{name:"Remove Timeline"}).click();
            await page.getByRole("group",{name:"Confirm context removal"}).waitFor();
            await settle(page);
            await page.screenshot({path:evidence+"/removal-confirm.png",fullPage:true});
            await page.getByRole("button",{name:"Keep source"}).click();
            await page.getByRole("button",{name:"Remove Timeline"}).click();
            await page.getByRole("button",{name:"Remove context",exact:true}).click();
            await page.getByText("Context removed.",{exact:false}).waitFor();
            await page.reload();assert.equal(await page.getByRole("button",{name:"Remove Timeline"}).count(),0);
            await page.goto("/connected-accounts");
            assert.equal(await page.getByRole("button",{name:/Connect Google Calendar/iu}).count(),0);
            await page.getByText("Add a Calendar export (.ics)",{exact:false}).waitFor();
            await page.screenshot({path:evidence+"/calendar-import.png",fullPage:true});
          }else{
            const trigger=page.getByRole("button",{name:"Add photos"});
            if(viewport.width<=390){await page.getByLabel("Allow 7book to use the selected context",{exact:false}).tap();assert.equal(await page.getByRole("button",{name:"Choose Takeout files"}).isEnabled(),true);}
            await page.keyboard.press("Escape");
            assert.equal(await trigger.getAttribute("aria-expanded"),"false");
          }
          records.push({browser:engine.name(),width:viewport.width,axe:[],geometry:"pass"});
        }finally{await context.close();}
      }
    }finally{await browser.close();}
  }
  await writeFile(evidence+"/results.json",JSON.stringify(records,null,2));
  console.log(JSON.stringify({matrix:records,upload:"real tus context upload, reload and removal"}));
}
main().catch((error)=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
