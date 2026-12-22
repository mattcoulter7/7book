import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.ok(["/seven_latest_upgrade_browser","/seven_programme_upgrade_browser"].includes(new URL(process.env.DATABASE_URL!).pathname));
  const {rows:[fixture]}=await pool.query<{owner:string;project:string}>(
    `SELECT p.owner,p.id AS project FROM project p JOIN app_profile a ON a.id=p.owner JOIN memory m ON m.project=p.id
    WHERE a.issuer='v22-fixture' AND p.archived_at IS NULL AND NOT p.historical_archive
    GROUP BY p.id HAVING count(m.id)>1 AND bool_and(m.title='Museum') ORDER BY p.id LIMIT 1`);
  assert.ok(fixture,"Use the synthetic two-visit Museum fixture");
  const token=randomUUID();
  await pool.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now()) ON CONFLICT DO NOTHING',[fixture.owner,"Mobile memory fixture",fixture.owner+"@example.test"]);
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,fixture.owner]);
  const evidence=process.env.LATEST_BOARD_EVIDENCE??".local/latest-board-responsive";
  await mkdir(evidence,{recursive:true});
  const browser=await chromium.launch();
  const results=[];
  try {
    for(const width of [320,390]) {
      const context=await browser.newContext({baseURL:origin,viewport:{width,height:width===320?800:844},hasTouch:true,reducedMotion:"reduce"});
      await authenticate(context,token);
      await context.tracing.start({screenshots:true,snapshots:true});
      try {
        const page=await context.newPage();
        await page.goto(`/projects/${fixture.project}?view=memories`);
        await page.getByRole("button", { name: "Organise", exact: true }).click();
        const card=page.locator("[data-memory-card]").first();
        await card.waitFor();
        await page.evaluate(()=>document.fonts.ready);
        await card.scrollIntoViewIfNeeded();
        const geometry=await page.locator("[data-memory-card]").evaluateAll(cards=>cards.map(card=>{
          const title=card.querySelector<HTMLElement>(".board-title")!;
          const heading=title.querySelector<HTMLElement>("h3")!;
          const span=heading.querySelector("span")!;
          const range=document.createRange();
          range.selectNodeContents(span);
          const lines=new Set([...range.getClientRects()].filter(rect=>rect.width>0).map(rect=>Math.round(rect.top))).size;
          const titleBox=title.getBoundingClientRect();
          const actions=card.querySelector(".board-heading > .photo-actions")?.getBoundingClientRect();
          return {title:heading.textContent,lines,titleWidth:titleBox.width,actionsBelow:!actions||actions.top>=titleBox.bottom-1};
        }));
        await page.screenshot({path:`${evidence}/${width}.png`});
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:`${evidence}/${width}-full.png`,fullPage:true});
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth+1);
        const failed=geometry.some(g=>g.lines!==1||g.titleWidth<72||!g.actionsBelow)||overflow;
        results.push({width,geometry,overflow,result:failed?"FAIL":"PASS"});
      } finally {
        await context.tracing.stop({path:`${evidence}/${width}.zip`});
        await context.close();
      }
    }
  } finally {
    await browser.close();
    await writeFile(`${evidence}/results.json`,JSON.stringify(results,null,2));
  }
  assert.deepEqual(results.map(result=>result.result),["PASS","PASS"]);
  console.log(JSON.stringify(results));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
