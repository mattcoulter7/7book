import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {chromium,firefox,webkit,type Page} from "playwright";
import {pool} from "@7book/db";
import {authenticate,origin} from "./wave31-fixture";

const viewports=[{width:320,height:800},{width:390,height:844},{width:768,height:1024},{width:1024,height:768},{width:1440,height:900},{width:1920,height:1080}];
type Rect={x:number;y:number;width:number;height:number};
function intersects(a:Rect,b:Rect){return Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)>1&&Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)>1}
async function geometry(page:Page){
  return page.evaluate(()=>{
    return {headers:[...document.querySelectorAll(".gallery-day")].map(element=>{const {x,y,width,height}=element.getBoundingClientRect();return {x,y:y+scrollY,width,height}}),tiles:[...document.querySelectorAll("[data-gallery-photo]")].map(item=>{const {x,y,width,height}=item.getBoundingClientRect();return {id:item.getAttribute("data-gallery-photo"),x,y:y+scrollY,width,height}}),scroll:scrollY,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};
  });
}
async function settle(page:Page){await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const {owner,project}=JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json","utf8"));
  const token=randomUUID(),folder=".local/v23-ui-evidence/gallery-matrix";
  await mkdir(folder,{recursive:true});
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,owner]);
  const results=[];
  for(const engine of [chromium,firefox,webkit]){
    const browser=await engine.launch();
    try{
      const context=await browser.newContext({baseURL:origin,viewport:viewports[1],hasTouch:true,reducedMotion:"reduce"});
      await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(60_000);
      await Promise.all([page.waitForResponse(response=>response.url().includes("/api/activity?snapshot=1")&&response.ok()),page.goto(`/projects/${project}?view=photos`,{waitUntil:"domcontentloaded"})]);
      await page.locator("[data-gallery-photo]").first().waitFor();
      await page.getByRole("button",{name:"Filter photos",exact:true}).click();
      await page.getByLabel("Group photos by").selectOption("date");
      for(const viewport of engine===chromium?viewports:[viewports[1]]){
        await page.setViewportSize(viewport);await settle(page);
        const first=page.locator("[data-gallery-photo]").first().getByRole("button",{name:"Select photo",exact:true});
        await first.scrollIntoViewIfNeeded();await settle(page);
        const before=await geometry(page);assert.ok(before.headers.length&&before.tiles.length);
        assert.ok(before.overflow<=1,`${engine.name()} ${viewport.width} document overflow`);
        for(const head of before.headers)for(const tile of before.tiles)assert.equal(intersects(head,tile),false,"Date header intersects tile");
        for(const [index,tile] of before.tiles.entries())for(const other of before.tiles.slice(index+1))assert.equal(intersects(tile,other),false,"Photo tiles overlap");
        if(viewport.width<=390)await first.tap();else {await first.focus();await page.keyboard.press("Space");}
        const toolbar=page.getByRole("toolbar",{name:"Selected photo actions"});
        try{await toolbar.waitFor();}catch(error){await page.screenshot({path:`${folder}/${engine.name()}-${viewport.width}-selection-failure.png`});throw error;}
        await settle(page);
        const selected=await geometry(page);
        assert.deepEqual(selected.tiles.map(({id,x,y,width,height})=>[id,Math.round(x),Math.round(y-selected.tiles[0].y),Math.round(width),Math.round(height)]),before.tiles.map(({id,x,y,width,height})=>[id,Math.round(x),Math.round(y-before.tiles[0].y),Math.round(width),Math.round(height)]),"Selection changed relative gallery geometry");
        assert.ok(Math.abs(selected.tiles[0].y-selected.scroll-(before.tiles[0].y-before.scroll))<=2,"Selection must preserve the selected tile's viewport anchor when the inline toolbar enters");
        const bar=(await toolbar.boundingBox())!;assert.ok(bar.x>=0&&bar.x+bar.width<=viewport.width+1&&bar.y>=0&&bar.y+bar.height<=viewport.height+1);
        const design=await page.evaluate(()=>{
          const check=document.querySelector<HTMLElement>("[data-gallery-photo] .tile-select[aria-pressed=true]")!;
          return {shape:getComputedStyle(check,"::before").borderRadius,fill:getComputedStyle(check,"::before").backgroundColor,toolbar:getComputedStyle(document.querySelector(".gallery-selection-bar")!).backgroundColor};
        });
        assert.deepEqual(design,{shape:"5px",fill:"rgb(247, 214, 107)",toolbar:"rgb(39, 34, 56)"});
        await page.screenshot({path:`${folder}/${engine.name()}-${viewport.width}-selection.png`});
        await toolbar.getByRole("button",{name:"Clear selection",exact:true}).click();await toolbar.waitFor({state:"detached"});
        results.push({browser:engine.name(),viewport,groups:before.headers.length,tiles:before.tiles.length,selectionStable:true,overflow:before.overflow});
      }
      await context.tracing.stop({path:`${folder}/${engine.name()}.zip`});
    }finally{await browser.close()}
  }
  await writeFile(`${folder}/results.json`,JSON.stringify(results,null,2));
  console.log(JSON.stringify({galleryCases:results.length}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
