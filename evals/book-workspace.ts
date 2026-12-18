import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { photoReview } from "@7book/domain/photo-review";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/workspace-evidence";
const widths = [[1440, 900], [390, 844], [768, 1024], [1024, 768], [1920, 1080]];

async function capture(page: Page, name: string) {
  await page.waitForLoadState("load");
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll(".book-leaf image")].map(async (node) => {
      const image = new Image();
      image.src = node.getAttribute("href")!;
      await image.decode().catch(() => {});
    }));
    await Promise.all([...document.querySelectorAll<HTMLImageElement>(".review-picture img, .review-filmstrip img, .board-picture img, .tile-image img")].filter((image) => {
      const box = image.getBoundingClientRect();
      return box.width && box.height && box.top < innerHeight && box.bottom > 0 && box.left < innerWidth && box.right > 0;
    }).map((image) => image.decode().catch(() => {})));
  });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  await page.screenshot({ path: `${output}/${name}.png`, style: "nextjs-portal { display: none }" });
}

async function main() {
  await mkdir(output, { recursive: true });
  const { token, project, assets, memories } = await seed();
  const trip = randomUUID();
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  await transaction(async (tx) => {
    await tx.query("UPDATE project SET title='A weekend in Melbourne',size='a4-landscape',map=true WHERE id=$1", [project]);
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, assets.slice(0, 54)]);
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES($1,$2,'Trip to the lookout','place')", [trip, project]);
    for (const [index, label, latitude, longitude] of [
      [0, "St Kilda Foreshore", -37.8678, 144.9748],
      [1, "1000 Steps", -37.8895, 145.3163],
      [2, "Southbank Promenade", -37.8212, 144.9636],
    ] as const) {
      await tx.query("UPDATE memory SET trip=$2,location=$3,location_confirmed=true,latitude=$4,longitude=$5,date_confirmed=true,start_date='2025-06-01',end_date='2025-06-01' WHERE id=$1",
        [memories[index], trip, label, latitude, longitude]);
      await tx.query(`UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset IN
        (SELECT asset FROM memory_asset WHERE memory=$1)`, [memories[index], {
        "Composite:GPSLatitude": latitude, "Composite:GPSLongitude": longitude,
        "7book:Corrections": { placeLabel: label, latitude, longitude },
      }]);
    }
    await tx.query("UPDATE asset SET width=806,height=264 WHERE id=$1", [assets[6]]);
    await tx.query("UPDATE asset_metadata SET raw=raw||$2 WHERE asset=$1", [assets[4], {
      "Composite:GPSLatitude": -37.8136, "Composite:GPSLongitude": 144.9631,
    }]);
  });
  const data = await readBook(owner, project);
  assert.ok(data);
  const { scene } = data;
  const map = scene.pages.find(({ label }) => label === "Memory map");
  const directory = scene.pages.filter(({ label }) => label === "Places in this book");
  const collage = scene.pages.find(({ memory, frames }) => memory === memories[0] && frames.length > 1);
  assert.ok(map && directory.length === 2 && collage);
  for (const name of ["St Kilda Foreshore", "1000 Steps", "Southbank Promenade"]) {
    assert.ok(directory.some((page) => page.text.some(({ text }) => text === name)));
  }
  assert.equal(collage.label, "St Kilda Foreshore");
  const caption = collage.text.map(({ text }) => text).join(" ");
  assert.ok(caption.startsWith("St Kilda Foreshore"));
  assert.ok(caption.includes("Melbourne") && caption.includes("2025-06-01"));
  const review = await photoReview(owner, project);
  const unknown = review.queue.findIndex(({ title }) => title === "Place unknown");
  const low = review.queue.findIndex(({ title }) => title === "Low print resolution");
  assert.ok(unknown >= 0 && low > unknown && review.queue[0].change.kind !== "exception");
  const path = `${origin}/projects/${project}`;
  const bookUrl = (page: number) => `${path}?view=book&page=${page}#book-pages`;
  for (const [engine, browserType, sizes] of [["chromium", chromium, widths],
    ["firefox", firefox, [widths[0]]], ["webkit", webkit, [widths[1]]]] as const) {
    const browser = await browserType.launch();
    try {
      for (const [width, height] of sizes) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce",
          hasTouch: width === 390, recordVideo: engine === "chromium" && width === 1440 ? { dir: output } : undefined });
        await authenticate(context, token);
        const page = await context.newPage();
        page.setDefaultTimeout(45_000);
        await page.goto(bookUrl(map.number), { waitUntil: "domcontentloaded" });
        await page.getByRole("img", { name: /Memory map/ }).first().waitFor();
        assert.equal(await page.getByRole("img", { name: /Memory map/ }).count(), 2);
        const [a, b] = await page.locator(".book-leaf").all();
        assert.ok(Math.abs((await a.boundingBox())!.height - (await b.boundingBox())!.height) < 1);
        if (engine === "chromium") await capture(page, `map-${width}`);
        if (engine !== "chromium" || width !== 1440 && width !== 390) {
          await context.close();
          continue;
        }

        await page.goto(bookUrl(collage.number), { waitUntil: "domcontentloaded" });
        const target = page.getByRole("button", { name: /Position photo in book/ }).first();
        await target.waitFor();
        await page.waitForLoadState("load");
        const original = await page.locator(".book-leaf svg svg[viewBox]").evaluateAll((frames) => frames.map((frame) => frame.getAttribute("viewBox")));
        if (width === 1440) {
          const rect = (await target.boundingBox())!;
          const horizontal = (await target.getAttribute("aria-keyshortcuts"))?.includes("ArrowLeft");
          await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
          await page.mouse.down();
          await page.mouse.move(rect.x + rect.width * (horizontal ? .7 : .5), rect.y + rect.height * (horizontal ? .5 : .7), { steps: 9 });
          await page.waitForFunction((before) => [...document.querySelectorAll(".book-leaf svg svg[viewBox]")]
            .some((frame, index) => frame.getAttribute("viewBox") !== before[index]), original);
          await capture(page, "dragging-crop-1440");
          await page.mouse.up();
        } else {
          const touch = await context.newCDPSession(page);
          const rect = (await target.boundingBox())!;
          const horizontal = (await target.getAttribute("aria-keyshortcuts"))?.includes("ArrowLeft");
          const point = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
          await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
          for (let step = 1; step <= 4; step++) {
            await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{
              x: point.x - (horizontal ? step * 4 : 0), y: point.y - (horizontal ? 0 : step * 4),
            }] });
          }
          await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await touch.detach();
        }
        try { await page.getByText("Crop saved.", { exact: true }).waitFor({ timeout: 45_000 }); }
        catch (error) {
          await capture(page, `crop-error-${width}`);
          throw error;
        }
        const hydrated = page.waitForResponse((response) => response.url().endsWith("/workspace?venues=1"));
        await page.reload({ waitUntil: "load" });
        await hydrated;
        await target.waitFor();
        const saved = await page.locator(".book-leaf svg svg[viewBox]").evaluateAll((frames) => frames.map((frame) => frame.getAttribute("viewBox")));
        assert.notDeepEqual(saved, original);
        await capture(page, `collage-${width}`);
        if (width === 1440) {
          await page.route("**/workspace", async (route) => {
            if (route.request().method() !== "POST" || route.request().postDataJSON()?.input?.op !== "focal") return route.continue();
            await route.fulfill({ status: 503, json: { message: "The crop could not be saved." } });
          }, { times: 1 });
          await target.press((await target.getAttribute("aria-keyshortcuts"))!.split(" ")[0]);
          await page.getByRole("alert").filter({ hasText: "The crop could not be saved." }).waitFor();
          await page.reload({ waitUntil: "load" });
          await page.getByRole("alert").filter({ hasText: "There’s an unsaved crop change." }).waitFor();
          await page.getByRole("button", { name: "Retry crop" }).click();
          await page.getByText("Crop saved.", { exact: true }).waitFor();
          await page.getByRole("button", { name: "Undo crop" }).click();
          await page.getByText("Saving crop…", { exact: true }).waitFor({ state: "hidden" });
          await page.waitForFunction((before) => [...document.querySelectorAll(".book-leaf svg svg[viewBox]")]
            .every((frame, index) => frame.getAttribute("viewBox")!.split(" ").every((value, part) =>
              Math.abs(Number(value) - Number(before[index]?.split(" ")[part])) < .01)), saved);
          await page.getByLabel("Book size").selectOption("8x6");
          await page.getByText("Small landscape · 8 × 6 inches · 300 PPI target", { exact: true }).waitFor();
          const rehydrated = page.waitForResponse((response) => response.url().endsWith("/workspace?venues=1"));
          await page.reload({ waitUntil: "load" });
          await rehydrated;
          assert.equal(await page.getByLabel("Book size").inputValue(), "8x6");
          await page.getByLabel("Book size").selectOption("a5-portrait");
          await page.getByText("A5 portrait · 14.8 × 21 cm · 300 PPI target", { exact: true }).waitFor();
          await capture(page, "a5-proof-1440");
          await page.getByLabel("Book size").selectOption("a4-landscape");
          await page.getByText("A4 landscape · 29.7 × 21 cm · 300 PPI target", { exact: true }).waitFor();
        }

        const tabs = page.getByRole("navigation", { name: "Book workspace" });
        await tabs.getByRole("link", { name: /Memories/ }).click();
        const memorySearch = page.getByRole("combobox", { name: "Search memories" });
        await memorySearch.fill("nonexistent memory");
        await page.getByText("No matching memories.", { exact: true }).waitFor();
        await memorySearch.fill("1000 steps");
        const results = page.getByRole("listbox", { name: "Matching memories" });
        await results.waitFor();
        assert.equal(await results.getByRole("option").count(), 1);
        const [searchBox, resultBox] = await Promise.all([memorySearch.boundingBox(), results.boundingBox()]);
        assert.ok(searchBox && resultBox && Math.abs(searchBox.x - resultBox.x) < 2 && resultBox.y >= searchBox.y + searchBox.height);
        await capture(page, `memory-search-${width}`);
        if (width === 390) await results.getByRole("option").tap();
        else { await memorySearch.press("ArrowDown"); await memorySearch.press("Enter"); }
        await page.waitForFunction((id) => document.activeElement?.closest("#memory-" + id) !== null &&
          document.activeElement?.closest("#memory-" + id) !== undefined, memories[1]);
        const index = page.getByRole("slider", { name: "Jump to a trip or memory" });
        await index.press("End");
        const last = await index.inputValue();
        assert.equal(last, await index.getAttribute("max"));
        const offset = await page.evaluate(() => window.scrollY);
        assert.ok(offset > 200);
        await capture(page, `memories-${width}`);
        await tabs.getByRole("link", { name: "Action required" }).click();
        const strip = page.getByRole("navigation", { name: "Browse review photos" });
        await page.getByRole("button", { name: "Review later" }).click();
        const chosen = strip.locator('[aria-current="true"]');
        const selected = await chosen.getAttribute("aria-label");
        assert.match(selected ?? "", /^2 of /);
        await tabs.getByRole("link", { name: /Memories/ }).click();
        await page.waitForFunction((before) => Math.abs(window.scrollY - before) < 6, offset);
        await tabs.getByRole("link", { name: "Action required" }).click();
        await page.waitForFunction((label) => document.querySelector(".review-filmstrip [aria-current]")?.getAttribute("aria-label") === label, selected);
        await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".review-picture img, .review-filmstrip [aria-current] img")]
          .filter((image) => image.complete && image.naturalWidth > 0).length === 2);
        await strip.scrollIntoViewIfNeeded();
        await capture(page, `review-${width}`);
        await chosen.press("ArrowRight");
        assert.match(await strip.locator('[aria-current="true"]').getAttribute("aria-label") ?? "", /^3 of /);
        await page.goto(`${path}?view=memories&memory=${memories[0]}`, { waitUntil: "domcontentloaded" });
        await page.getByRole("link", { name: "Go to trip" }).click();
        await page.getByRole("heading", { name: "Melbourne", exact: true }).waitFor();
        await page.goto(origin + "/photos", { waitUntil: "load" });
        const group = page.getByLabel("Group photos by");
        await page.getByRole("button", { name: "Filter photos" }).click();
        const filter = page.getByLabel("Filter by photo details", { exact: true });
        await filter.waitFor();
        await group.selectOption("book");
        await page.getByRole("region", { name: "A weekend in Melbourne", exact: true }).waitFor();
        await group.selectOption("place");
        await page.getByRole("region", { name: "St Kilda Foreshore", exact: true }).waitFor();
        await group.selectOption("memory");
        await filter.selectOption("missing-coordinates");
        const unassigned = page.getByRole("region", { name: "No memory", exact: true });
        const thumbnail = unassigned.locator(".tile-image img").first();
        await thumbnail.scrollIntoViewIfNeeded();
        await thumbnail.evaluate((image: HTMLImageElement) => image.decode());
        await capture(page, `library-${width}`);
        console.log(`${engine} ${width}: crop persistence, sizes, trip navigation, review cursor and library filters passed`);
        await context.close();
      }
    } finally { await browser.close(); }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
