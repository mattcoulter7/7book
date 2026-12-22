import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, firefox, webkit } from "playwright";
import { pool } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { authenticate, origin } from "./wave31-fixture";
import type { Page } from "playwright";

const evidence = ".local/v22-navigation-evidence";
const screens = [{ width: 320, height: 800 }, { width: 390, height: 844 }, { width: 768, height: 1024 },
  { width: 1024, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }];

async function settleArtwork(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const node of document.querySelectorAll<SVGImageElement>(".book-leaf svg image")) {
      const image = new Image(); image.src = node.getAttribute("href")!; await image.decode();
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, project } = JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json", "utf8"));
  const data = await readBook(owner, project);
  assert.ok(data && data.visits.length > 0, "The proof uses actual dated place visits.");
  const index = bookOccurrences(data.scene);
  const secondary = Object.values(index.byAsset).flat().find((item) => item.role === "interior" && item.frame > 0 &&
    data.visits.some((visit) => visit.id === item.memory && data.visits.some((other) => other.id !== item.memory && other.placeId === visit.placeId && index.byMemory[other.id]?.length)));
  assert.ok(secondary, "Fixture must contain a secondary collage frame at a repeated place");
  const visit = data.visits.find((item) => item.id === secondary.memory)!;
  const other = data.visits.find((item) => item.id !== visit.id && item.placeId === visit.placeId && index.byMemory[item.id]?.length)!;
  const destination = index.byMemory[other.id][0];
  const token = randomUUID();
  await pool.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now()) ON CONFLICT DO NOTHING', [owner, "V2.2 navigation fixture", `${owner}@example.test`]);
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, owner]);
  await mkdir(evidence, { recursive: true });
  const results = [];
  for (const engine of process.argv.includes("--quick") ? [chromium] : [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    try {
      for (const viewport of process.argv.includes("--quick") ? [screens[4]] : engine === chromium ? screens : [screens[1]]) {
        const context = await browser.newContext({ baseURL: origin, viewport, hasTouch: viewport.width <= 390, timezoneId: "Australia/Sydney", reducedMotion: "reduce" });
        await authenticate(context, token);
        let page = await context.newPage();
        page.setDefaultTimeout(60_000);
        const suffix = `${engine.name()}-${viewport.width}`;
        try {
          await Promise.all([page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok()),
            page.goto(`/projects/${project}?view=book&page=${secondary.page}`, { waitUntil: "domcontentloaded" })]);
          await settleArtwork(page);
          const frame = page.locator(`[data-frame-asset="${secondary.asset}"][data-frame-page="${secondary.page}"]`);
          await frame.waitFor();
          if (viewport.width <= 390) await frame.tap();
          else { await frame.focus(); await page.keyboard.press("Enter"); }
          await page.getByRole("group", { name: "Selected photo" }).waitFor();
          assert.equal(await frame.getAttribute("aria-pressed"), "true");
          const originalAnchor=await page.evaluate(()=>scrollY);
          const originalFrameVisible=await frame.evaluate(node=>{
            const box=node.getBoundingClientRect();
            return box.top>=(document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0)-1&&box.bottom<=innerHeight+1;
          });
          await page.screenshot({ path: `${evidence}/${suffix}-frame.png`, fullPage: true });
          await page.getByRole("button", { name: "View photo", exact: true }).click();
          const viewer = page.getByRole("dialog", { name: "Photo viewer" });
          await viewer.waitFor();
          await viewer.locator("img.full-photo:not(.loading)").waitFor();
          await page.waitForFunction(()=>window.scrollY===0,undefined,{timeout:10_000});
          const headerBounds=await page.locator("header.site-header").boundingBox();
          assert.ok(headerBounds&&Math.abs(headerBounds.width-viewport.width)<=1,"Embedded photo keeps the full-width app header");
          await viewer.getByRole("button", { name: visit.title, exact: true }).click();
          const places = page.getByRole("dialog", { name: "Visits to this place" });
          await places.waitFor();
          assert.ok(await places.locator(`time[datetime="${visit.day}"]`).isVisible());
          assert.ok(await places.locator(`time[datetime="${other.day}"]`).isVisible());
          for (const image of await places.locator("img").all()) await image.evaluate((node: HTMLImageElement) => node.decode());
          await page.screenshot({ path: `${evidence}/${suffix}-visits.png` });
          await places.getByRole("link", { name: `Page ${destination.page}`, exact: true }).click();
          console.log(suffix, "destination URL", new URL(page.url()).search);
          await page.locator(`[data-frame-asset="${destination.asset}"][data-frame-page="${destination.page}"][aria-pressed="true"]`).waitFor();
          await page.goBack({ waitUntil: "commit" }); await places.waitFor();
          console.log(suffix, "Back restored place");
          await page.goBack({ waitUntil: "commit" }); await viewer.waitFor();
          console.log(suffix, "Back restored photo");
          await page.goBack({ waitUntil: "commit" }); await frame.waitFor();
          console.log(suffix, "Back restored frame");
          assert.equal(await frame.getAttribute("aria-pressed"), "true");
          await settleArtwork(page);
          await frame.evaluate((node) => { if (document.activeElement !== node) throw new Error("Frame focus was not restored"); });
          if(originalFrameVisible)assert.ok(Math.abs(await page.evaluate(()=>scrollY)-originalAnchor)<=2,"Back restores the original visible frame scroll position");
          assert.ok(await frame.evaluate(node=>{
            const header=document.querySelector(".horizontal-header");if(!header)return true;
            const rect=node.getBoundingClientRect(),top=header.getBoundingClientRect().bottom;
            return rect.top>=top-1&&rect.bottom<=innerHeight+1||rect.height>innerHeight-top&&rect.top<innerHeight&&rect.bottom>top;
          }),"The restored selected frame must be visible below the sticky header");
          await page.screenshot({ path: `${evidence}/${suffix}-returned.png` });
          // A direct entry must work without the in-app history or return state.
          // Dispose the prior page before opening an independently loaded link.
          await page.close();
          page = await context.newPage();
          page.setDefaultTimeout(60_000);
          await page.goto(occurrenceLink(project, secondary), { waitUntil: "domcontentloaded" });
          await page.locator(`[data-frame-asset="${secondary.asset}"][aria-pressed="true"]`).waitFor();
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
          await page.addScriptTag({ path: ".local/wave31-axe/package/axe.min.js" });
          const violations = await page.evaluate(async () => (await (window as any).axe.run()).violations.map(({ id, nodes }: any) => ({ id, targets: nodes.map(({ target }: any) => target) })));
          assert.deepEqual(violations, []);
          results.push({ engine: engine.name(), viewport, secondary, destination, violations });
          console.log(suffix, "passed");
        } catch (error) {
          console.log("Navigation failure", suffix, new URL(page.url()).search, await page.locator(".book-frame-select").evaluateAll((nodes) => nodes.map((node) => ({
            asset: node.getAttribute("data-frame-asset"), page: node.getAttribute("data-frame-page"), pressed: node.getAttribute("aria-pressed"),
          }))).catch(() => []));
          await page.screenshot({ path: `${evidence}/${suffix}-failure.png` }).catch(() => {});
          throw error;
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  }
  await writeFile(`${evidence}/results.json`, JSON.stringify(results, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
