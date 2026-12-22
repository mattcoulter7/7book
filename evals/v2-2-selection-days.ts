import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { createProject } from "@7book/domain/projects";
import { editLibrary, undoLibraryAttachment } from "@7book/domain/library";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner } = JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json", "utf8"));
  const project = await createProject(owner, { title: "Unloaded capture day " + randomUUID().slice(0, 5) });
  const token = randomUUID(), newcomer = randomUUID();
  await transaction(async (tx) => {
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, owner]);
    // Deliberately queued fixtures have no reliable capture day or thumbnail.
    // This proves exact selection over a result larger than the current cursor.
    await tx.query(`WITH inserted AS (INSERT INTO asset(owner,sha256,original_key,bytes,name,state)
      SELECT $1,md5($2::text||':'||number),'day-selection/'||$2::text||'/'||number,100,'Queued photo '||number,'queued'
      FROM generate_series(1,601) number RETURNING id)
      INSERT INTO project_asset(project,owner,asset) SELECT $2::uuid,$1,id FROM inserted`, [owner, project]);
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,state,created_at) VALUES($1,$2,$3,$3,100,'Late photo','ready',clock_timestamp())`, [newcomer, owner, newcomer.replaceAll("-", "")]);
  });
  const evidence = ".local/v22-day-selection-evidence";
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    await authenticate(context, token);
    const page = await context.newPage();
    await Promise.all([page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok()), page.goto(`/projects/${project}?view=photos`)]);
    assert.equal(await page.locator("[data-gallery-photo]").count(), 600);
    await page.getByRole("button", { name: "Filter photos", exact: true }).click();
    await page.getByLabel("Group photos by").selectOption("date");
    const group = page.getByRole("checkbox", { name: "Toggle all Date unknown photos in these results" });
    const toolbar = page.getByRole("toolbar", { name: "Selected photo actions" });
    await page.getByRole("button",{name:"Select",exact:true}).click();
    await group.click(); await toolbar.getByText("601 selected · 1 hidden or outside the loaded photos", { exact: true }).waitFor();
    const attachment = await editLibrary(owner, project, { op: "attach", assets: [newcomer] });
    assert.ok(attachment && typeof attachment === "object" && attachment.change);
    try {
      await page.getByRole("navigation", { name: "Book workspace" }).locator('[data-project-photo-count="602"]').waitFor();
      await page.getByRole("heading", { name: "602 photos", exact: true }).waitFor();
      const lateTile = page.locator(`[data-gallery-photo="${newcomer}"]`);
      await lateTile.waitFor();
      await toolbar.getByText("601 selected · 2 hidden or outside the loaded photos", { exact: true }).waitFor();
      assert.equal(await lateTile.getByRole("button", { name: "Select photo", exact: true }).getAttribute("aria-pressed"), "false");
      await group.click(); await toolbar.getByText("602 selected · 2 hidden or outside the loaded photos", { exact: true }).waitFor();
      await page.screenshot({ path: `${evidence}/whole-unloaded-day.png` });
      for (const width of [1440, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const bar = (await toolbar.boundingBox())!;
        const activity = (await page.locator(".activity-trigger").boundingBox())!;
        assert.ok(bar.x >= 0 && bar.x + bar.width <= width + 1, `Selection toolbar is clipped at ${width}px`);
        assert.ok(bar.x + bar.width + 2 <= activity.x || activity.x + activity.width + 2 <= bar.x ||
          bar.y + bar.height + 2 <= activity.y || activity.y + activity.height + 2 <= bar.y,
          `Selection overlaps Activity at ${width}px: ${JSON.stringify({ bar, activity })}`);
      }
      const more=toolbar.locator("details"),summary=more.locator("summary"),menu=more.locator("div");
      await summary.click();await menu.waitFor();
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const menuGeometry=()=>menu.evaluate(node=>{
        const bounds=node.getBoundingClientRect(),header=document.querySelector(".horizontal-header")!.getBoundingClientRect();
        const previous=node.scrollTop,buttons=[...node.querySelectorAll("button:not(:disabled)")].map(button=>{
          const original=button.getBoundingClientRect();
          if(original.top<bounds.top)node.scrollTop+=original.top-bounds.top;
          else if(original.bottom>bounds.bottom)node.scrollTop+=original.bottom-bounds.bottom;
          const visible=button.getBoundingClientRect(),hit=document.elementFromPoint(visible.x+visible.width/2,visible.y+visible.height/2);
          return{label:button.textContent,x:visible.x,y:visible.y,bottom:visible.bottom,right:visible.right,hit:Boolean(hit&&(hit===button||button.contains(hit)))};
        });node.scrollTop=previous;
        return{bounds:{x:bounds.x,y:bounds.y,right:bounds.right,bottom:bounds.bottom},headerBottom:header.bottom,scrollTop:previous,
          viewport:{width:window.innerWidth,height:window.innerHeight},buttons,above:node.closest("details")?.hasAttribute("data-menu-above"),scrollHeight:node.scrollHeight,clientHeight:node.clientHeight};
      });
      const menuBefore=await menuGeometry();
      function assertMenuFits(geometry:Awaited<ReturnType<typeof menuGeometry>>){
        const {bounds,headerBottom,viewport,buttons}=geometry;
        assert.ok(bounds.x>=0&&bounds.right<=viewport.width&&bounds.y>=headerBottom&&bounds.bottom<=viewport.height,`More menu is clipped: ${JSON.stringify(geometry)}`);
        assert.ok(buttons.every(button=>button.hit&&button.y>=bounds.y&&button.bottom<=bounds.bottom&&button.x>=bounds.x&&button.right<=bounds.right),`Every More action must be reachable within the menu: ${JSON.stringify(geometry)}`);
      }
      await writeFile(`${evidence}/whole-unloaded-day-320-more.json`,JSON.stringify(menuBefore,null,2));
      await page.screenshot({path:`${evidence}/whole-unloaded-day-320-more.png`});assertMenuFits(menuBefore);
      const remove=toolbar.getByRole("button",{name:"Remove from book"});await remove.scrollIntoViewIfNeeded();
      const removeOpener=await remove.elementHandle();assert.ok(removeOpener);const previousScroll=await page.evaluate(()=>window.scrollY);
      await remove.click();
      const panel = page.getByRole("dialog", { name: "Change selected photos" });
      await panel.waitFor();
      assert.equal(await more.evaluate(node=>(node as HTMLDetailsElement).open),false);
      assert.equal(await menu.isVisible(),false);
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      const actionBounds = (await panel.boundingBox())!, barBounds = (await toolbar.boundingBox())!;
      const geometry={viewport:page.viewportSize(),actionBounds,barBounds,previousScroll,
        actionStyle:await panel.evaluate(node=>({bottom:getComputedStyle(node).bottom,maxHeight:getComputedStyle(node).maxHeight,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight}))};
      await writeFile(`${evidence}/whole-unloaded-day-320-geometry.json`,JSON.stringify(geometry,null,2));
      await page.screenshot({ path: `${evidence}/whole-unloaded-day-320.png` });
      assert.ok(actionBounds.y >= 0 && actionBounds.y + actionBounds.height <= 900 &&
        (actionBounds.y + actionBounds.height + 2 <= barBounds.y || barBounds.y + barBounds.height + 2 <= actionBounds.y),`Action panel overlaps selection or exceeds viewport: ${JSON.stringify(geometry)}`);
      await panel.getByRole("button", { name: "Cancel", exact: true }).click();
      await panel.waitFor({state:"hidden"});await page.waitForFunction(node=>document.activeElement===node,removeOpener);
      assert.ok(Math.abs(await page.evaluate(()=>window.scrollY)-previousScroll)<=2,"Cancel returns to the real selection action and preserves scroll");
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      assert.equal(await more.evaluate(node=>(node as HTMLDetailsElement).open),true);const menuAfter=await menuGeometry();assertMenuFits(menuAfter);
      assert.equal(menuAfter.scrollTop,menuBefore.scrollTop);assert.ok(Math.abs(menuAfter.bounds.y-menuBefore.bounds.y)<=2,"Cancel restores the same More menu position");
      await writeFile(`${evidence}/whole-unloaded-day-320-more-return.json`,JSON.stringify(menuAfter,null,2));
      await page.screenshot({path:`${evidence}/whole-unloaded-day-320-more-return.png`});await summary.click();
      await page.setViewportSize({ width: 1440, height: 900 });
      await group.click();await toolbar.waitFor({ state: "detached" });
    } finally { await undoLibraryAttachment(owner, project, attachment.change); }
    console.log(JSON.stringify({ project, firstPage: 600, selectedDay: 601, explicitNewcomer: 602, allDeselected: true }));
  } finally { await browser.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
