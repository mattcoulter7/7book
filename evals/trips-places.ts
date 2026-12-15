import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { editBoard } from "@7book/domain/board";
import { readBook } from "@7book/domain/books";
import { reconcileBookVenues, saveVenueDecisions } from "@7book/domain/memory-venues";
import { comparePlaceDetails } from "@7book/clustering/venue";
import { authenticate, origin, seed } from "./wave31-fixture";
import { googleMapsFixture } from "./google-maps-fixture";

const evidence = ".local/trips-places-evidence";
const cafe = "Fixture Coffee";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: `${evidence}/${name}.png`, style: "nextjs-portal { display: none }" });
}

async function mergeFixture() {
  const { project, assets } = await seed();
  const [first, second, protectedMemory] = [randomUUID(), randomUUID(), randomUUID()];
  const photos = assets.slice(72, 75);
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  await transaction(async (tx) => {
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, photos]);
    await tx.query(`INSERT INTO memory(id,project,title,position,start_date,end_date,grouping,protected,automatic_picks)
      SELECT id,$1,'Untitled memory',20+i,'2025-06-06','2025-06-06','similarity',i=3,true
      FROM unnest($2::uuid[]) WITH ORDINALITY x(id,i)`, [project, [first, second, protectedMemory]]);
    await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
      SELECT memory,$1,asset,'suggested',asset FROM unnest($2::uuid[],$3::uuid[]) x(memory,asset)`,
    [project, [first, second, protectedMemory], photos]);
    for (const [index, photo] of photos.entries()) await tx.query(`UPDATE project_asset SET overrides=$3
      WHERE project=$1 AND asset=$2`, [project, photo, { day: "2025-06-06", googlePlaceId: index === 1 ? "cafe-alias" : "cafe" }]);
    await tx.query("UPDATE memory SET context_note='Preserve this note.' WHERE id=$1", [protectedMemory]);
  });
  const reference = { address: "100 Dock Road, Southbank", point: { latitude: -37.82, longitude: 144.96 } };
  const relation = comparePlaceDetails({ ...reference, id: "cafe", label: cafe },
    { ...reference, id: "cafe-alias", label: cafe + ", Southbank" });
  assert.equal(relation, "same");
  const change = await saveVenueDecisions(owner, project, [{ first: "cafe", second: "cafe-alias", relation }]);
  assert.equal(change.merged, 1);
  const placement = async () => (await pool.query<{ memory: string }>(`SELECT memory FROM memory_asset WHERE project=$1
    AND asset=ANY($2::uuid[]) ORDER BY array_position($2::uuid[],asset)`, [project, photos])).rows.map(({ memory }) => memory);
  assert.deepEqual(await placement(), [first, first, protectedMemory]);
  assert.equal((await pool.query("SELECT context_note FROM memory WHERE id=$1", [protectedMemory])).rows[0].context_note, "Preserve this note.");
  await editBoard(owner, project, { op: "undo", change: change.undo! });
  assert.deepEqual(await placement(), [first, second, protectedMemory]);
  const repeated = await transaction((tx) => reconcileBookVenues(tx, project));
  assert.equal(repeated.merged, 0);
}

async function main() {
  await mkdir(evidence, { recursive: true });
  await mergeFixture();
  const { project, memories, token } = await seed();
  const [first, second, stackMemory] = memories;
  const trip = randomUUID();
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  const { rows: stack } = await pool.query<{ asset: string }>("SELECT asset FROM memory_asset WHERE memory=$1 ORDER BY asset LIMIT 2", [stackMemory]);
  await transaction(async (tx) => {
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Photo trip','place')", [trip, project]);
    await tx.query(`UPDATE memory SET trip=$1,place_regions='["Melbourne","Victoria","Australia"]',
      location_confirmed=true WHERE id=ANY($2::uuid[])`, [trip, [first, second]]);
    await tx.query("UPDATE memory_asset SET stack=$2 WHERE memory=$1 AND asset=ANY($3::uuid[])", [stackMemory, stack[0].asset, stack.map(({ asset }) => asset)]);
  });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: evidence } });
    await authenticate(context, token);
    await context.addInitScript({ content: "window.google = { maps: { __ib__: () => {} } };\n" + googleMapsFixture({ place: cafe }) });
    const page = await context.newPage();
    page.setDefaultTimeout(35000);
    assert.ok((await page.request.get(`${origin}/api/map?config=1&picker=1`)).ok());
    const base = `${origin}/projects/${project}?view=memories`;
    await page.goto(base);
    const branch = page.locator(`[data-memory-trip="${trip}"]`);
    await branch.getByRole("heading", { name: "Melbourne", exact: true }).waitFor();
    assert.equal(await page.locator(`[data-memory-card="${stackMemory}"] [data-board-photo]`).count(), 2);
    const rename = branch.getByRole("textbox", { name: "Trip name" });
    for (let attempt = 0; attempt < 3 && !(await rename.isVisible()); attempt++) {
      await branch.getByRole("button", { name: /Edit trip name/ }).click();
      if (await rename.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) break;
    }
    await rename.fill("Kate’s 30th Birthday");
    const saved = page.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST"
      && response.request().postDataJSON()?.input?.op === "renameTrip");
    await rename.press("Enter");
    assert.ok((await saved).ok());
    await branch.getByRole("heading", { name: "Kate’s 30th Birthday" }).waitFor();
    await page.reload();
    await branch.getByRole("heading", { name: "Kate’s 30th Birthday" }).waitFor();
    await page.waitForFunction(() => Boolean(document.querySelector<HTMLElement>("[data-board-view]")?.style
      .getPropertyValue("--memory-jump-offset")));
    await capture(page, "renamed-trip");

    const source = page.locator(`[data-memory-card="${first}"]`);
    const destination = page.locator(`[data-memory-card="${second}"]`);
    const moving = source.locator("[data-board-photo]").nth(2);
    const movingId = await moving.getAttribute("data-board-photo");
    const lead = destination.locator("[data-board-photo]").first();
    await lead.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    const leadId = await lead.getAttribute("data-board-photo");
    const start = (await moving.locator(".board-picture").boundingBox())!;
    const end = (await lead.boundingBox())!;
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
    assert.ok(y > 0 && y < 900 && end.y > 0 && end.y + end.height / 2 < 900, JSON.stringify({ start, end }));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 10, y, { steps: 4 });
    await page.locator("[data-photo-drag-preview]").waitFor();
    await page.mouse.move(end.x + 19, end.y + end.height / 2, { steps: 16 });
    await destination.locator(`[data-board-photo="${movingId}"][data-incoming-photo]`).waitFor();
    await page.waitForFunction(({ id, left }) => {
      const tile = document.querySelector(`[data-board-photo="${id}"]`);
      return Boolean(tile && tile.getBoundingClientRect().left > left + 10);
    }, { id: leadId, left: end.x });
    await capture(page, "dragging-between-memories");
    await page.mouse.up();
    const undoMove = page.locator(".board-toast").getByRole("button", { name: "Undo", exact: true });
    await undoMove.waitFor();
    const { rows: [moved] } = await pool.query("SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [project, movingId]);
    assert.equal(moved.memory, second);
    await undoMove.click();
    await source.locator(`[data-board-photo="${movingId}"]`).waitFor();
    await page.reload();
    await source.locator(`[data-board-photo="${movingId}"]`).waitFor();

    await page.goto(base + "&memory=" + first);
    const picker = page.getByRole("button", { name: "Edit place" });
    async function choose() {
      const expanded = page.getByRole("button", { name: "Edit place", expanded: true });
      for (let attempt = 0; attempt < 3 && !(await expanded.isVisible()); attempt++) {
        await picker.click();
        if (await expanded.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) break;
      }
      await expanded.waitFor();
      await page.getByRole("button", { name: "Set test map pin" }).waitFor();
      const search = page.getByRole("combobox", { name: "Find a place" });
      await search.fill(cafe);
      await search.press("Enter");
      await page.getByRole("button", { name: "Use this place", exact: true }).click();
      await page.getByRole("group", { name: "Apply place to photos" }).waitFor();
    }
    const savedPlaces = async () => (await pool.query(`SELECT pa.overrides->>'placeLabel' AS label
      FROM project_asset pa JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset WHERE ma.memory=$1`, [first])).rows;
    await choose();
    const before = await savedPlaces();
    await page.getByRole("button", { name: "Memory only", exact: true }).click();
    await page.getByRole("group", { name: "Apply place to photos" }).waitFor({ state: "detached" });
    assert.deepEqual(await savedPlaces(), before);
    await choose();
    await capture(page, "apply-place-to-memory");
    await page.setViewportSize({ width: 390, height: 844 });
    const scope = page.getByRole("group", { name: "Apply place to photos" });
    await scope.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
    const scopeBounds = (await scope.boundingBox())!;
    assert.ok(scopeBounds.y >= 0 && scopeBounds.y + scopeBounds.height <= 844);
    assert.equal(await page.getByRole("button", { name: "Memory only", exact: true }).evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.getByRole("button", { name: "Update photos too" }).evaluate((node) => node === document.activeElement), true);
    await capture(page, "apply-place-to-memory-390");
    await page.getByRole("button", { name: "Update photos too", exact: true }).click();
    await page.getByText("Photo places updated in this book.").waitFor();
    assert.ok((await savedPlaces()).every(({ label }) => label === cafe));
    await page.getByRole("button", { name: "Undo photo places" }).click();
    await page.getByText("Photo places updated in this book.").waitFor({ state: "detached" });
    assert.deepEqual(await savedPlaces(), before);
    const book = await readBook(owner, project);
    const memoryPage = book?.scene.pages.find(({ memory }) => memory === first);
    assert.ok(memoryPage);
    assert.ok(memoryPage.text.some(({ text }) => text.includes(cafe) && text.includes("Kate’s 30th Birthday")));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/projects/${project}?view=book&page=${memoryPage.number}#book-pages`);
    await page.getByText(/Kate’s 30th Birthday.*Fixture Coffee/).first().waitFor();
    await capture(page, "memory-caption");
    await transaction(async (tx) => {
      await tx.query("UPDATE project SET title='New Zealand and the flight home',map=true WHERE id=$1", [project]);
      await tx.query("UPDATE memory SET included=id=ANY($2::uuid[]) WHERE project=$1", [project, memories.slice(0, 5)]);
      for (const [index, name, latitude, longitude] of [
        [0, "Auckland", -36.85, 174.76], [1, "Rotorua", -38.14, 176.25], [2, "Christchurch", -43.53, 172.64],
        [3, "Queenstown", -45.03, 168.66], [4, "Melbourne Airport", -37.67, 144.84],
      ] as const) await tx.query("UPDATE memory SET location=$2,location_confirmed=true,latitude=$3,longitude=$4 WHERE id=$1",
        [memories[index], name, latitude, longitude]);
    });
    const map = (await readBook(owner, project))!.scene.pages.find(({ label }) => label === "Memory map")!;
    assert.ok(map.mapSource!.bounds[0] > 160);
    await page.goto(`${origin}/projects/${project}?view=book&page=${map.number}#book-pages`);
    await page.getByText("Outside main map", { exact: true }).waitFor();
    await capture(page, "new-zealand-map");
    await context.close();
  } finally { await browser.close(); }
  console.log("Same-place consolidation and undo, stack previews, trip renaming and both memory place scopes passed.");
}

main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
