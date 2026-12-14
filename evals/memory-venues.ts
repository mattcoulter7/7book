import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, firefox, webkit, type BrowserType } from "playwright";
import { pool, transaction } from "@7book/db";
import { refreshAutomaticPicks } from "@7book/domain/memories";
import { reconcileBookVenues } from "@7book/domain/memory-venues";
import { readBook } from "@7book/domain/books";
import { googleMapsFixture, googleMapsScript } from "./google-maps-fixture";
import { authenticate, origin, seed } from "./wave31-fixture";

const directory = ".local/memory-venue-evidence";
const locations = {
  maker: { label: "MAKER", address: "1 River Lane", latitude: -37.81, longitude: 144.96 },
  makerAlias: { label: "Maker", address: "1 River Lane", latitude: -37.81003, longitude: 144.96 },
  yochi: { label: "Yo-Chi", address: "15 Market Street", latitude: -37.8105, longitude: 144.9601 },
  milksha: { label: "Milksha", address: "25 Market Street", latitude: -37.8109, longitude: 144.9602 },
};

async function check(engine: BrowserType, widths: number[]) {
  const { project, assets, memories, token } = await seed();
  const [first, duplicate] = memories;
  const [a, b, c, d, unknown] = assets.slice(6, 11);
  const [aliasA, aliasB] = assets.slice(24, 26);
  const trip = randomUUID();
  const owner = (await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project])).rows[0].owner;
  await transaction(async (tx) => {
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, [a, b, c, d, unknown, aliasA, aliasB]]);
    await tx.query("UPDATE project SET map=false,pick_count=1 WHERE id=$1", [project]);
    await tx.query("UPDATE memory SET location='',pick_count=3 WHERE id=ANY($1::uuid[])", [[first, duplicate]]);
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'City visit','place')", [trip, project]);
    await tx.query("UPDATE memory SET trip=$2 WHERE id=$1", [first, trip]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1 AND asset=$2", [first, d]);
    await tx.query("UPDATE selection_item SET pinned=true WHERE memory=$1 AND asset=$2", [first, c]);
    for (const [asset, id] of [[a, "maker"], [b, "maker"], [c, "yochi"], [d, "milksha"], [aliasA, "maker"], [aliasB, "makerAlias"]]) {
      await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2",
        [project, asset, { googlePlaceId: id, placeLabel: "" }]);
    }
  });
  const initial = (await pool.query("SELECT asset,pinned FROM selection_item WHERE memory=$1 ORDER BY position", [first])).rows;
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ viewport: { width: widths[0], height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    await context.route(googleMapsScript, (route) => route.fulfill({
      contentType: "application/javascript", body: googleMapsFixture({ venueDetails: locations }),
    }));
    const page = await context.newPage();
    await page.goto(origin + "/projects/" + project + "?view=memories");
    const split = page.getByRole("button", { name: "Undo place split", exact: true });
    await split.waitFor();
    const cards = page.locator(`[data-memory-trip="${trip}"] [data-memory-card]`);
    await cards.nth(2).waitFor();
    assert.equal(await cards.count(), 3);
    assert.equal(await page.locator(`[data-memory-card="${duplicate}"] [data-board-photo]`).count(), 2);
    const assigned = (await pool.query<{ memory: string; asset: string }>(`SELECT memory,asset FROM memory_asset
      WHERE project=$1 AND asset=ANY($2::uuid[])`, [project, [a, b, c, d, unknown]])).rows;
    const venue = (asset: string) => assigned.find((row) => row.asset === asset)?.memory;
    assert.equal(venue(a), first);
    assert.equal(venue(b), first);
    assert.equal(venue(unknown), first);
    assert.equal(new Set([venue(a), venue(c), venue(d)]).size, 3);
    assert.equal((await pool.query("SELECT pinned FROM selection_item WHERE memory=$1 AND asset=$2", [venue(c), c])).rows[0].pinned, true);
    assert.equal((await pool.query("SELECT pick_count FROM memory WHERE id=$1", [venue(c)])).rows[0].pick_count, 3);
    await refreshAutomaticPicks(project);
    const book = await readBook(owner, project);
    assert.ok(book?.stories.some((story) => story.id === venue(d) && story.photos.some(({ id }) => id === d)));
    await page.reload();
    await page.locator(`[data-memory-card="${venue(d)}"]`).getByLabel("1 of 3 picked").waitFor();

    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
      for (const [memory, title] of [[first, "MAKER"], [venue(c), "Yo-Chi"], [venue(d), "Milksha"]]) {
        const card = page.locator(`[data-memory-card="${memory}"]`);
        await card.scrollIntoViewIfNeeded();
        await card.getByRole("heading", { name: title, exact: true }).waitFor();
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (engine === chromium) {
        await page.evaluate(() => document.fonts.ready);
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({ path: `${directory}/split-${width}.png`, fullPage: true });
      }
    }
    await page.reload();
    await cards.nth(2).waitFor();
    await split.press("Enter");
    await page.getByText("Memories restored.", { exact: true }).waitFor();
    await cards.nth(1).waitFor({ state: "detached" });
    assert.equal(await cards.count(), 1);
    assert.deepEqual((await pool.query("SELECT asset,pinned FROM selection_item WHERE memory=$1 ORDER BY position", [first])).rows, initial);
    await transaction(async (tx) => {
      await tx.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [project]);
      assert.equal((await reconcileBookVenues(tx, project)).split, 0);
    });
    await page.reload();
    assert.equal(await cards.count(), 1);
  } finally { await browser.close(); }
}

async function main() {
  await mkdir(directory, { recursive: true });
  await check(chromium, [390, 768, 1024, 1440, 1920]);
  await check(firefox, [1440]);
  await check(webkit, [390]);
  console.log("Saved venue split, duplicate listing, trip, picks, unknown photo, and persistent Undo passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
