import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit, type Page } from "playwright";
import { authenticate, origin } from "./wave31-fixture";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { readBoard } from "@7book/domain/board";
import { readBook } from "@7book/domain/books";
import { bookOccurrences } from "@7book/book/occurrences";
import { pool } from "@7book/db";

const evidence = ".local/v2-browser-evidence";
const viewports = [{width:320,height:800}, {width:390,height:844}, {width:768,height:1024}, {width:1024,height:768},
  {width:1440,height:900}, {width:1920,height:1080}];
async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const photos = page.locator("[data-gallery-photo] img, [data-memory-card] img, [data-board-photo] img");
  const original = await page.evaluate(() => window.scrollY);
  for (const photo of await photos.all()) {
    await photo.scrollIntoViewIfNeeded();
    await photo.evaluate(async (image: HTMLImageElement) => { await image.decode(); });
    assert.ok(await photo.evaluate((image: HTMLImageElement) => image.naturalWidth > 0));
  }
  await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), original);
}
async function openWorkspace(page: Page, url: string) {
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok(), { timeout: 60_000 }),
    page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 }),
  ]);
}
async function openOrganise(page: Page) {
  const button = page.getByRole("button", { name: "Organise", exact: true });
  if (await button.count()) await button.click();
  await page.locator('[data-board-view="expanded"]').waitFor();
}
async function verifyGeometry(page: Page) {
  const issues = await page.evaluate(() => {
    const errors: string[] = [];
    if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) errors.push("Document horizontal overflow");
    for (const group of document.querySelectorAll("[data-gallery-group]")) {
      const heading = group.querySelector(".gallery-day")?.getBoundingClientRect();
      const tile = group.querySelector("[data-gallery-photo]")?.getBoundingClientRect();
      if (heading && tile && heading.bottom > tile.top + 1) errors.push("Date heading intersects thumbnail");
    }
    for (const card of document.querySelectorAll("[data-memory-card]")) {
      const box = card.getBoundingClientRect();
      if (box.width && (box.left < 0 || box.right > document.documentElement.clientWidth + 1)) errors.push("Memory card exceeds viewport");
      const title = card.querySelector<HTMLElement>(".board-title");
      const name = title?.querySelector<HTMLElement>("h3 span, span");
      if (innerWidth <= 760 && title && name) {
        // Compact visit links are inline-flex and their text may be short.
        // Measure the allocated heading column, as for the expanded board.
        const titleRegion = (title.closest("h3") ?? title).getBoundingClientRect();
        const label = name.textContent?.trim() ?? "";
        const range = document.createRange();
        range.selectNodeContents(name);
        const lines = new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
        if (/^\S{1,8}$/u.test(label) && lines !== 1) errors.push(`Short memory name wraps into ${lines} fragments (${label})`);
        if (titleRegion.width < 72) errors.push(`Memory title has insufficient reading space (${Math.round(titleRegion.width)}px, ${label})`);
        const actionRegion = card.querySelector(".board-heading > .photo-actions") ?? card.querySelector('[data-visit-focus$=":memory"]')?.parentElement;
        const actions = actionRegion?.getBoundingClientRect();
        if (actions && actions.top < titleRegion.bottom - 1) errors.push(`Memory links squeeze the mobile title (${Math.round(actions.top)}px below header, title bottom ${Math.round(titleRegion.bottom)}px, ${label})`);
      }
    }
    return errors;
  });
  assert.deepEqual(issues, []);
}

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const fixture = JSON.parse(await readFile(".local/v2-ingestion-evidence/fixture.json", "utf8"));
  const { owner, token, project, assets } = fixture;
  if (!(await readBoard(owner, project)).memories.some((card) => card.location === "Café" && card.day === "2025-02-01"))
    await changePhotoPlacement(owner, project, { op: "namePlace", place: { label: "Café" }, assets: [assets[2]], request: randomUUID() });
  const initial = await readBoard(owner, project);
  assert.equal(initial.memories.length, 3);
  const cafe = initial.memories.find((card) => card.location === "Café")!;
  const sunday = initial.memories.find((card) => card.day === "2025-02-02")!;
  await mkdir(evidence, { recursive: true });
  const results: { browser: string; width: number; route: string; axe?: unknown }[] = [];
  const browserName=process.argv.find(arg=>arg.startsWith("--browser="))?.split("=")[1];
  for (const engine of process.argv.includes("--drag-only") ? [] : [chromium, firefox, webkit].filter(engine=>!browserName||engine.name()===browserName)) {
    const browser = await engine.launch();
    try {
      const screens = engine === chromium ? viewports : [{ width: 390, height: 844 }];
      for (const viewport of screens) {
        const context = await browser.newContext({ baseURL: origin, viewport, timezoneId: "Australia/Sydney",
          hasTouch: viewport.width <= 390, reducedMotion: "reduce" });
        try {
          await authenticate(context, token);
          const page = await context.newPage();
          page.setDefaultTimeout(45000);
          for (const route of ["memories", "photos", "book"]) {
            await openWorkspace(page, `/projects/${project}?view=${route}${route === "book" ? "&page=2" : ""}`);
            await page.getByRole("navigation", { name: "Book workspace" }).waitFor();
            await settle(page);
            assert.equal(await page.getByRole("navigation", { name: "Book workspace" }).getByRole("link").count(), 3);
            assert.equal(await page.getByText("Action required", { exact: true }).count(), 0);
            if (route === "memories") {
              assert.equal(await page.locator("[data-memory-card]").count(), 3);
              assert.equal(await page.getByRole("button", { name: "Regroup photos" }).count(), 0);
            }
            if (route === "photos") assert.equal(await page.locator("[data-gallery-photo]").count(), 4);
            await verifyGeometry(page);
            await page.screenshot({ path: `${evidence}/${engine.name()}-${viewport.width}-${route}.png`, fullPage: true });
            let axe: unknown;
            if (engine === chromium && [390,1440].includes(viewport.width)) {
              await page.addScriptTag({ path: ".local/wave31-axe/package/axe.min.js" });
              axe = await page.evaluate(async () => (await (window as any).axe.run()).violations.map(({ id, impact, nodes }: any) => ({ id, impact, nodes: nodes.map(({ target }: any) => target) })));
              assert.deepEqual(axe, []);
            }
            results.push({ browser: engine.name(), width: viewport.width, route, axe });
          }
          if (viewport.width === 390 || viewport.width === 1440) {
            await openWorkspace(page, `/projects/${project}?view=memories`);
            await settle(page);
            await page.waitForFunction(()=>document.querySelectorAll("[data-memory-card]").length===3);
            const search = page.getByRole("textbox", { name: "Search memories", exact: true });
            // A real click focuses and hydrates the controlled search before typing.
            // The header activity response alone can precede the board's event listeners.
            await search.click();
            await search.pressSequentially("no matching fixture visit",{delay:10});
            assert.equal(await search.inputValue(),"no matching fixture visit");
            await page.getByText("No matching memories.", { exact: true }).waitFor();
            assert.equal(await page.locator("[data-memory-card]").count(), 0);
            await search.fill(cafe.location!);
            await page.locator(`[data-memory-card="${cafe.id}"]`).waitFor();
            assert.deepEqual((await page.locator("[data-memory-card]").evaluateAll(cards => cards.map(card => card.getAttribute("data-memory-card")))).sort(),
              initial.memories.filter(card => card.location === cafe.location).map(card => card.id).sort(),
              "Searching a known place must retain its actual dated memories");
            await page.screenshot({ path: `${evidence}/${engine.name()}-${viewport.width}-memory-search.png` });
            if (viewport.width === 390) await page.getByRole("button", { name: "Clear memory search" }).tap();
            else await search.press("Escape");
            assert.equal(await search.inputValue(), "");
            await page.waitForFunction(() => document.querySelectorAll("[data-memory-card]").length === 3);
            assert.equal((await readBoard(owner, project)).memories.length, 3, "Browsing must not change memory membership");
            await openWorkspace(page, `/projects/${project}?view=photos`);
            await page.getByRole("button", { name: "Filter photos", exact: true }).click();
            const filter = page.getByLabel("Filter by photo details", { exact: true });
            const grouping = page.getByLabel("Group photos by", { exact: true });
            const printed = new Set(Object.keys(bookOccurrences((await readBook(owner, project))!.scene).byAsset));
            const unprinted = (assets as string[]).filter(id => !printed.has(id)).sort();
            await filter.selectOption("not-on-page");
            for (const group of ["place", "memory"]) {
              await grouping.selectOption(group);
              assert.equal(await filter.inputValue(), "not-on-page");
              await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll("[data-gallery-photo]")]
                .map(node => node.getAttribute("data-gallery-photo")).sort()) === JSON.stringify(expected), unprinted);
            }
            await filter.selectOption("all");
            await grouping.selectOption("date");
            await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll("[data-gallery-photo]")]
              .map(node => node.getAttribute("data-gallery-photo")).sort()) === JSON.stringify(expected), [...assets].sort());
            await page.screenshot({ path: `${evidence}/${engine.name()}-${viewport.width}-gallery-filter-cleared.png` });
          }
          if (viewport.width === 390) {
            await openWorkspace(page, `/projects/${project}?view=memories`);
            await openOrganise(page);
            const scrubber = page.getByRole("slider", { name: "Jump to a memory" });
            await scrubber.focus();
            await scrubber.press("End");
            assert.equal(await scrubber.inputValue(), "2");
            await scrubber.scrollIntoViewIfNeeded();
            const track = (await scrubber.boundingBox())!;
            assert.ok(await scrubber.evaluate(node=>{const box=node.getBoundingClientRect();return node.contains(document.elementFromPoint(box.left+box.width/2,box.top+8));}),"The memory scrubber must remain reachable below the header");
            await page.touchscreen.tap(track.x + track.width / 2, track.y + 8);
            await page.waitForTimeout(150);
            assert.equal(await scrubber.inputValue(), "0");
            await openWorkspace(page, `/projects/${project}?view=photos`);
            await settle(page);
            const asset = await page.locator("[data-gallery-photo]").first().getAttribute("data-gallery-photo");
            const check = page.locator(`[data-gallery-photo="${asset}"] .tile-select`);
            await page.getByRole("button", { name: "Select", exact: true }).tap();
            await page.getByRole("toolbar", { name: "Selected photo actions", exact: true }).waitFor();
            assert.equal(await check.evaluate(node => getComputedStyle(node).pointerEvents), "auto");
            // Keep the actual touch target away from fixed dev/Activity chrome.
            await check.evaluate((node) => node.scrollIntoView({ block: "center", inline: "center" }));
            await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
            assert.ok(await check.evaluate(node=>{const box=node.getBoundingClientRect();return node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));}),"Photo check must have a reachable touch target");
            await check.tap();
            try{await page.locator(`[data-gallery-photo="${asset}"] .tile-select[aria-pressed="true"]`).waitFor();}
            catch(error){await page.screenshot({path:`${evidence}/${engine.name()}-${viewport.width}-touch-failure.png`});throw error;}
            assert.equal(await check.getAttribute("aria-pressed"), "true");
            await check.tap();
            await page.locator(`[data-gallery-photo="${asset}"] .tile-select[aria-pressed="false"]`).waitFor();
            assert.equal(await check.getAttribute("aria-pressed"), "false");
            if (engine === webkit) {
              await openWorkspace(page, `/projects/${project}?view=memories`);
              await openOrganise(page);
              const tile = page.locator(`[data-board-photo="${assets[3]}"]`);
              await tile.getByRole("button", { name: /^Select / }).tap();
              await page.getByRole("button", { name: "Move selected photos" }).tap();
              await page.locator(`[data-memory-card="${cafe.id}"] .board-title`).tap();
              await page.getByText("Place updated.", { exact: true }).waitFor();
              assert.ok((await readBoard(owner, project)).memories.some((card) => card.location === "Café" && card.day === "2025-02-02"));
              await page.getByRole("button", { name: "Undo", exact: true }).tap();
              await page.getByText("Change undone.", { exact: true }).waitFor();
              await page.reload({ waitUntil: "domcontentloaded" });
              await openOrganise(page);
              await page.locator(`[data-memory-card="${sunday.id}"] [data-board-photo="${assets[3]}"]`).waitFor();
            }
          }
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  }
  if (results.length) await writeFile(evidence + "/matrix-results.json", JSON.stringify(results, null, 2));
  if (browserName) { console.log(JSON.stringify({browser:browserName,screenshots:results.length})); return; }
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440,height: 900 }, reducedMotion: "no-preference",
      recordVideo: { dir: evidence } });
    await authenticate(context, token);
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    await openWorkspace(page, `/projects/${project}?view=memories`);
    await openOrganise(page);
    await settle(page);
    const source = page.locator(`[data-board-photo="${assets[3]}"] .board-picture`);
    const target = page.locator(`[data-memory-card="${cafe.id}"] .board-heading`);
    await source.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(500);
    const from = (await source.boundingBox())!;
    assert.ok(from && from.width > 0 && from.height > 0);
    await source.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!node.contains(hit)) throw new Error(`Drag source is obscured by ${hit?.tagName} ${hit?.className}`);
    });
    await page.screenshot({ path: evidence + "/before-cross-day-drag.png" });
    await page.mouse.move(from.x + from.width/2, from.y + from.height/2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width/2 + 12, from.y + from.height/2, { steps: 5 });
    await page.locator("[data-photo-drag-preview]").waitFor({ state: "visible", timeout: 10000 });
    // The empty clear-place tray appears during pickup and shifts the destination.
    await page.waitForTimeout(300);
    const to = (await target.boundingBox())!;
    const sourceBefore = (await page.locator(`[data-memory-card="${sunday.id}"]`).boundingBox())!;
    await page.mouse.move(to.x + Math.min(120, to.width/2), to.y + to.height/2, { steps: 25 });
    const preview = page.locator('[data-memory-card^="new-memory-preview"]');
    await preview.waitFor({ state: "visible", timeout: 15000 });
    assert.match(await preview.innerText(), /Café.*2025-02-02/su);
    const sourceDuring = (await page.locator(`[data-memory-card="${sunday.id}"]`).boundingBox())!;
    assert.ok(sourceDuring.height < sourceBefore.height, "The source card shrinks before release");
    await page.screenshot({ path: evidence + "/active-cross-day-drag.png" });
    await page.mouse.up();
    await page.getByText("Place updated.", { exact: true }).waitFor();
    const moved = await readBoard(owner, project);
    assert.ok(moved.memories.some((card) => card.location === "Café" && card.day === "2025-02-02" && card.photos.some(({id}) => id === assets[3])));
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByText("Change undone.", { exact: true }).waitFor();
    await Promise.all([page.waitForResponse(response=>response.url().includes("/api/activity?snapshot=1")&&response.ok()),page.reload({waitUntil:"domcontentloaded"})]);
    await openOrganise(page);
    await page.locator(`[data-memory-card="${sunday.id}"] [data-board-photo="${assets[3]}"]`).waitFor();
    await settle(page);
    // A failed keyboard move must leave the source placement and the rendered cards intact.
    await page.route(`**/api/projects/${project}/workspace`, async (route) => {
      if (route.request().method() === "POST") await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ message: "Fixture connection interrupted." }) });
      else await route.continue();
    });
    const order=await page.locator("[data-memory-card]").evaluateAll(cards=>cards.map(card=>card.getAttribute("data-memory-card")));
    const direction=order.indexOf(cafe.id)<order.indexOf(sunday.id)?"ArrowUp":"ArrowDown";
    await source.focus();
    assert.ok(await source.evaluate(node=>document.activeElement===node),"Keyboard drag source must retain focus");
    await source.press("Space");
    try{await page.waitForFunction(()=>[...document.querySelectorAll('[role="status"]')].some(node=>node.textContent?.startsWith("Moving photos.")));}
    catch(error){await page.screenshot({path:evidence+"/keyboard-pickup-failure.png"});throw error;}
    await page.keyboard.press(direction);
    for (let step = 0; step < order.length && !await preview.count(); step++) await page.keyboard.press(direction);
    await preview.waitFor({ state: "visible" });
    assert.match(await preview.innerText(), /Café.*2025-02-02/su);
    await page.screenshot({ path: evidence + "/active-keyboard-drag.png" });
    await page.keyboard.press("Enter");
    await page.getByRole("alert").filter({ hasText: "Fixture connection interrupted" }).waitFor();
    await page.locator(`[data-memory-card="${sunday.id}"] [data-board-photo="${assets[3]}"]`).waitFor();
    assert.equal((await readBoard(owner, project)).memories.length, 3);
    await settle(page);
    await page.screenshot({ path: evidence + "/failed-keyboard-drag.png" });
    await page.unroute(`**/api/projects/${project}/workspace`);
    await page.reload();
    await openOrganise(page);
    await page.locator(`[data-memory-card="${sunday.id}"] [data-board-photo="${assets[3]}"]`).waitFor();
    await context.tracing.stop({ path: evidence + "/cross-day-drag.zip" });
    await context.close();
  } finally { await browser.close(); }
  await writeFile(evidence + "/results.json", JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ screenshots: results.length, axe: results.filter((item) => item.axe), drag: "preview, reload and undo checked" }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
