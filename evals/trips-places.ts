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
import { googleMapsFixture, googleMapsScript } from "./google-maps-fixture";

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
    await context.route(googleMapsScript, (route) => route.fulfill({ contentType: "application/javascript", body: googleMapsFixture({ place: cafe }) }));
    const page = await context.newPage();
    page.setDefaultTimeout(35000);
    const base = `${origin}/projects/${project}?view=memories`;
    await page.goto(base);
    const branch = page.locator(`[data-memory-trip="${trip}"]`);
    await branch.getByRole("heading", { name: "Melbourne", exact: true }).waitFor();
    assert.equal(await page.locator(`[data-memory-card="${stackMemory}"] [data-board-photo]`).count(), 2);
    await branch.getByRole("button", { name: /Edit trip name/ }).click();
    const rename = branch.getByRole("textbox", { name: "Trip name" });
    await rename.fill("Kate’s 30th Birthday");
    await rename.press("Enter");
    await branch.getByRole("heading", { name: "Kate’s 30th Birthday" }).waitFor();
    await page.reload();
    await branch.getByRole("heading", { name: "Kate’s 30th Birthday" }).waitFor();
    await capture(page, "renamed-trip");

    await page.goto(base + "&memory=" + first);
    const picker = page.getByRole("button", { name: "Edit place" });
    async function choose() {
      await picker.click();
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
    await page.getByRole("button", { name: "Update photos too", exact: true }).click();
    await page.getByText("Photo places updated in this book.").waitFor();
    assert.ok((await savedPlaces()).every(({ label }) => label === cafe));
    await page.getByRole("button", { name: "Undo photo places" }).click();
    await page.getByText("Photo places updated in this book.").waitFor({ state: "detached" });
    assert.deepEqual(await savedPlaces(), before);
    const book = await readBook(owner, project);
    assert.ok(book?.scene.pages.find(({ memory }) => memory === first)?.text.some(({ text }) =>
      text.includes(cafe) && text.includes("Kate’s 30th Birthday")));
    await context.close();
  } finally { await browser.close(); }
  console.log("Same-place consolidation and undo, stack previews, trip renaming and both memory place scopes passed.");
}

main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
