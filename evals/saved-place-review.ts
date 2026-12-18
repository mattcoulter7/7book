import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit, type BrowserType } from "playwright";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { googleMapsFixture, googleMapsScript } from "./google-maps-fixture";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/saved-place-evidence";
const venue = "Fixture Garden Cafe";

async function check(engine: BrowserType, widths: number[]) {
  const { project, assets, memories, token } = await seed();
  const [memory] = memories;
  const [reference, candidate, bridge, distant, other] = assets.slice(6, 11);
  const trip = randomUUID();
  await transaction(async (tx) => {
    const visible = [reference, candidate, bridge, distant, other];
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, visible]);
    await tx.query("UPDATE project SET map=false WHERE id=$1", [project]);
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Old trip title','time')", [trip, project]);
    await tx.query("UPDATE memory SET trip=$2,location='' WHERE id=$1", [memory, trip]);
    await tx.query(`UPDATE asset_metadata SET raw=jsonb_build_object('ExifIFD:DateTimeOriginal',
      CASE WHEN asset=$2 THEN '2025:02:01 12:00:00' ELSE '2025:06:01 12:00:00' END)
      WHERE asset=ANY($1::uuid[])`, [visible, distant]);
    await tx.query("UPDATE project_asset SET overrides=jsonb_build_object('placeLabel','Coast Jetty') WHERE project=$1 AND asset=$2", [project, other]);
    // A bridge is visually close to the candidate, while the earlier anchor
    // has a conflicting look. The bridge must never copy a copied place.
    for (const [asset, values] of [[reference, [1, 0]], [candidate, [.80, .60]], [bridge, [.40, Math.sqrt(.84)]]] as const) {
      const vector = "[" + [...values, ...Array(766).fill(0)].join(",") + "]";
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        SELECT asset,$2,$3,checksum,$4::vector FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
      [asset, embeddingSpace, lock.preprocessingVersion, vector]);
    }
    await tx.query("DELETE FROM memory_asset WHERE memory=$1 AND asset=$2", [memory, bridge]);
  });
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ viewport: { width: widths[0], height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    await context.route(googleMapsScript, (route) => route.fulfill({
      contentType: "application/javascript", body: googleMapsFixture({ place: venue, overlays: true }),
    }));
    const page = await context.newPage();
    const book = origin + "/projects/" + project;
    const workspace = origin + "/api/projects/" + project + "/workspace";
    const focused = book + "?view=review&photo=" + candidate;
    const suggestions = async (asset: string) => (await page.request.get(workspace + "?review=1&focus=" + asset)).json();
    assert.equal((await suggestions(candidate)).suggestions, 0);
    await page.goto(book + "?photo=" + reference);
    await page.getByRole("button", { name: "Change capture place", exact: true }).click();
    const search = page.getByRole("combobox", { name: "Find a place" });
    await search.fill("Fixture cafe");
    await search.press("Enter");
    await page.getByRole("button", { name: "Use this place", exact: true }).click();
    await page.getByText(venue, { exact: true }).first().waitFor();
    const saved = (await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [project, reference])).rows[0].overrides;
    assert.equal(saved.googlePlaceId, "fixture-cafe");
    assert.equal(saved.placeEvidence, "confirmed");
    assert.equal(saved.latitude, undefined);
    assert.equal((await suggestions(distant)).suggestions, 0);
    assert.equal((await suggestions(bridge)).suggestions, 0);

    await page.goto(focused);
    await page.getByRole("button", { name: "Show saved place", exact: true }).click();
    await page.getByRole("heading", { name: venue, exact: true }).waitFor();
    const pin = page.getByRole("link", { name: "Check pin on Google Maps" });
    assert.match((await pin.getAttribute("href"))!, /query_place_id=fixture-cafe/);
    await page.getByRole("button", { name: "Open reference photo 1" }).waitFor();
    if (engine === chromium) {
      await page.getByRole("article", { name: "Photo to review" })
        .screenshot({ path: evidence + "/resolved-suggestion.png" });
    }
    await page.getByRole("button", { name: "Apply suggestion", exact: true }).click();
    await page.getByText("Change applied.").waitFor();
    assert.equal((await suggestions(candidate)).suggestions, 0);
    assert.equal((await suggestions(bridge)).suggestions, 0);
    await page.reload();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("button", { name: "Show saved place", exact: true }).click();
    await page.getByRole("heading", { name: venue, exact: true }).waitFor();
    assert.equal((await suggestions(candidate)).suggestions, 1);

    const board = book + "?view=memories";
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
      await page.goto(board);
      const card = page.locator(`[data-memory-card="${memory}"]`);
      await card.scrollIntoViewIfNeeded();
      await card.getByRole("heading", { name: "Coast Jetty, " + venue, exact: true }).waitFor();
      await page.getByRole("heading", { name: "Photo trip", exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (engine === chromium) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `${evidence}/destinations-${width}.png` });
      }
    }
    await page.goto(board + "&memory=" + memory);
    await page.getByRole("heading", { name: "Coast Jetty, " + venue, exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /Edit memory title/ }).count(), 0);
  } finally { await browser.close(); }
}

async function main() {
  await mkdir(evidence, { recursive: true });
  await check(chromium, [390, 768, 1024, 1440, 1920]);
  await check(firefox, [1440]);
  await check(webkit, [390]);
  console.log("Saved Places, refreshed suggestions, reference provenance, Undo and memory headings passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
