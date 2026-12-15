import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { pool, transaction } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { decidePhotoReview, photoReview } from "@7book/domain/photo-review";
import { googleMapsFixture, googleMapsScript } from "./google-maps-fixture";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/location-review-evidence";
const measured = (latitude: number) => ({ "Composite:GPSLatitude": latitude, "Composite:GPSLongitude": 144.98 });
const shot = (day: number) => ({ "ExifIFD:DateTimeOriginal": "2025:06:0" + day + " 14:00:00" });
const fallsPin = { latitude: -37.820275, longitude: 176.288269 };
const variant = { "7book:Sidecars": { fixture: { source: "Google Photos", variantKey: "edited-same-photo" } } };
const vector = (cosine: number) => JSON.stringify([cosine, Math.sqrt(1 - cosine ** 2), ...Array(766).fill(0)]);

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
  await page.screenshot({ path: output + "/" + name + ".png", fullPage: name.startsWith("combined-maps") || name.startsWith("nearby-choice"), style: "nextjs-portal { display: none }" });
}

async function main() {
  await mkdir(output, { recursive: true });
  const { project, one, memories, assets, token } = await seed();
  const [fallsPhoto] = assets;
  const [subject, stacked, edited, mostSimilar, sameDay, signed, isolated, badPrior, gpsOnly, dateTarget, dateOriginal] = assets.slice(6, 17);
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  const scoped = [subject, stacked, edited, mostSimilar, sameDay, signed, isolated, badPrior, gpsOnly, dateTarget, dateOriginal];
  await transaction(async (tx) => {
    await tx.query("UPDATE project SET map=false WHERE id=$1", [project]);
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, scoped]);
    await tx.query("UPDATE memory SET included=id=$2,location='' WHERE project=$1", [project, memories[0]]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1", [memories[0]]);
    await tx.query("DELETE FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[])", [project, [edited, isolated, gpsOnly, dateOriginal]]);
    await tx.query("UPDATE memory_asset SET stack=$2 WHERE project=$1 AND asset=ANY($3::uuid[])", [project, subject, [subject, stacked]]);
    await tx.query("UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset=$1", [fallsPhoto,
      { "Composite:GPSLatitude": fallsPin.latitude, "Composite:GPSLongitude": fallsPin.longitude }]);
    await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned)
      SELECT $1,a,a,idx,false FROM unnest($2::uuid[]) WITH ORDINALITY AS p(a,idx)`, [memories[0], [subject, sameDay]]);
    for (const [asset, raw, cosine, score, venueText] of [
      [subject, { ...shot(4), ...variant }, 1, 60, null], [stacked, shot(4), .4, 55, null], [edited, { ...shot(4), ...variant }, .4, 54, null],
      [mostSimilar, { ...shot(2), ...measured(-37.83) }, .96, 80, null],
      [sameDay, { ...shot(4), ...measured(-37.90) }, .86, 92, null],
      [signed, shot(4), .4, 71, "Nimbo"], [isolated, shot(4), .86, 56, null],
      [badPrior, shot(4), .995, 88, null], [gpsOnly, { ...shot(7), ...measured(-37.68) }, .4, 81, null],
      [dateTarget, { "7book:Sidecars": { fixture: { source: "Google Photos", variantKey: "date-family" } } }, .3, 58, null],
      [dateOriginal, { ...shot(8), "7book:Sidecars": { fixture: { source: "Google Photos", variantKey: "date-family" } } }, .3, 62, null],
    ] as const) {
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [asset, raw]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
      [asset, rubric, editorialVersion, { score, venueText }]);
      const embedding = asset === isolated ? JSON.stringify([.86, -Math.sqrt(1 - .86 ** 2), ...Array(766).fill(0)])
        : asset === gpsOnly ? JSON.stringify([0, 0, 1, ...Array(765).fill(0)]) : vector(cosine);
      await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        SELECT asset,$2,$3,checksum,$4::vector FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
      [asset, embeddingSpace, lock.preprocessingVersion, embedding]);
    }
    await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2",
      [project, badPrior, { latitude: -35, longitude: 146, placeLabel: "Bad previously accepted suggestion" }]);
  });

  const focused = (asset: string) => photoReview(owner, project, undefined, undefined, undefined, asset);
  const correction = await focused(subject);
  const first = correction.card!;
  assert.equal(first.title, "Use this reference pin");
  assert.deepEqual(first.references, [mostSimilar]);
  assert.equal(first.affected, 3);

  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1", [project]);
  const saved = await decidePhotoReview(owner, project, { asset: subject, key: first.key, guard: first.guard, revision: correction.revision,
    decision: "apply", navigation: { focus: subject } });
  assert.equal(saved.next?.suggestions, 0);
  const changes = (await pool.query("SELECT asset,overrides FROM project_asset WHERE project=$1 AND asset=ANY($2::uuid[])", [project, [subject, stacked, edited]])).rows;
  assert.equal(changes.length, 3);
  assert.ok(changes.every(({ overrides }) => overrides.latitude === -37.83));
  assert.equal((await focused(isolated)).suggestions, 0);
  await decidePhotoReview(owner, project, { decision: "undo", ...saved.undo! });
  assert.equal((await focused(subject)).card?.key, first.key);
  const time = (await focused(dateTarget)).card!;
  assert.equal(time.change.kind, "date");
  const { undo: timeUndo } = await decidePhotoReview(owner, project, { asset: dateTarget, key: time.key, guard: time.guard, revision: correction.revision, decision: "apply" });
  assert.equal((await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [project, dateOriginal])).rows[0].overrides.capture, undefined);
  await decidePhotoReview(owner, project, { decision: "undo", ...timeUndo! });
  assert.deepEqual((await readBook(owner, project))!.coverPhotos.map(({ score }) => score), [92, 60]);

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    await context.route(googleMapsScript, (route) => route.fulfill({ contentType: "text/javascript",
      body: googleMapsFixture({ secondPlace: "Fixture Bakery", overlays: true, nearby: {
        longitude: fallsPin.longitude, minRadius: 185, places: [
          { id: "fixture-road", label: "4 Fixture Road", latitude: fallsPin.latitude + .001, longitude: fallsPin.longitude, types: ["street_address"] },
          { id: "fixture-trailhead", label: "Raparapahoe Falls Trail Head", latitude: fallsPin.latitude + .00157, longitude: fallsPin.longitude, types: ["hiking_area", "point_of_interest"] },
          { id: "fixture-falls", label: "Raparapahoe Falls", latitude: fallsPin.latitude + .00164, longitude: fallsPin.longitude, types: ["natural_feature"] },
        ],
      } }) }));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const url = origin + "/projects/" + project;
    const review = url + "?view=review";
    const card = page.getByRole("article", { name: "Photo to review" });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/projects/${one}?view=review&photo=${fallsPhoto}`, { waitUntil: "domcontentloaded" });
    const lookUp = () => card.getByRole("button", { name: "Look up places", exact: true }).click();
    const waterfall = card.getByRole("heading", { name: "Raparapahoe Falls", exact: true });
    await lookUp();
    await waterfall.waitFor();
    assert.deepEqual(await page.evaluate(() => Reflect.get(window, "googleNearbyRadii")), [35, 250]);
    await card.getByText("About 180 m from the camera pin", { exact: true }).waitFor();
    const landmarkLink = await card.getByRole("link", { name: "View suggested place on Google Maps" }).getAttribute("href");
    assert.equal(new URL(landmarkLink!).searchParams.get("query_place_id"), "fixture-falls");
    await capture(page, "nearby-falls-390");
    await page.setViewportSize({ width: 1440, height: 900 });
    await capture(page, "nearby-falls-1440");
    await card.getByRole("button", { name: "Apply suggestion" }).press("Enter");
    await page.getByText("Change applied.", { exact: true }).waitFor();
    await page.reload({ waitUntil: "domcontentloaded" });
    const fallsOverrides = async () => (await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2",
      [one, fallsPhoto])).rows[0].overrides;
    assert.equal((await fallsOverrides()).googlePlaceId, "fixture-falls");
    assert.equal((await fallsOverrides()).latitude, undefined);
    assert.equal((await fallsOverrides()).longitude, undefined);
    await page.getByRole("button", { name: "Undo", exact: true }).press("Enter");
    await lookUp();
    await waterfall.waitFor();
    assert.deepEqual(await fallsOverrides(), {});
    await card.getByRole("button", { name: "Try another suggestion" }).press("Enter");
    await card.getByRole("heading", { name: "Raparapahoe Falls Trail Head", exact: true }).waitFor();
    console.log("Nearby landmark fallback, ranking, GPS preservation and Undo passed.");
    if (process.argv.includes("--nearby-falls-only")) return;

    await page.goto(review + "&photo=" + subject);
    const pin = card.getByRole("link", { name: "Check pin on Google Maps" });
    await pin.waitFor();
    assert.match((await pin.getAttribute("href"))!, /-37.83/);
    await card.getByRole("heading", { name: "Use this reference pin" }).waitFor();
    await capture(page, "reference-pin-1440");
    await card.getByRole("button", { name: "Try another suggestion" }).click();
    await page.waitForFunction(() => document.querySelector(".review-place-pin a")?.getAttribute("href")?.includes("-37.9"));
    await card.getByRole("button", { name: "Dismiss suggestion" }).click();
    const viewer = page.getByRole("dialog", { name: "Photo viewer" });
    const placeSearch = viewer.getByRole("combobox", { name: "Find a place" });
    await placeSearch.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "combobox");
    assert.equal(await viewer.getByText("Nearby photos suggest this pin.", { exact: false }).count(), 0);
    await capture(page, "manual-place-1440");

    await page.goto(review + "&photo=" + signed);
    await lookUp();
    await card.getByRole("heading", { name: "Nimbo Melbourne" }).waitFor();
    assert.match(await page.evaluate(() => JSON.stringify(Reflect.get(window, "googlePlaceQuery"))), /-37.9/);
    await card.getByRole("button", { name: "Apply suggestion" }).click();
    await page.getByText("Change applied.", { exact: true }).waitFor();
    await page.reload();
    const sign = (await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [project, signed])).rows[0].overrides;
    assert.equal(sign.placeLabel, "Nimbo");
    assert.equal(sign.googlePlaceId, "fixture-nimbo");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await lookUp();
    await card.getByRole("heading", { name: "Nimbo Melbourne" }).waitFor();

    await page.goto(review);
    await lookUp();
    await card.getByRole("heading", { name: "Nimbo Melbourne" }).waitFor();
    const picked = page.getByRole("checkbox", { name: "Only review photos picked for the book" });
    await picked.check();
    await page.waitForFunction(() => !document.querySelector(".photo-review article[aria-busy=true]"));
    await lookUp();
    await card.getByRole("heading", { name: "Fixture Google Caf\u00e9" }).waitFor();
    assert.match((await card.getByRole("button", { name: "Open photo details" }).locator("img").getAttribute("src"))!, new RegExp(sameDay));
    await picked.uncheck();
    await lookUp();
    await card.getByRole("heading", { name: "Nimbo Melbourne" }).waitFor();

    await page.goto(url + "?view=book");
    await page.locator(".cover-picker summary").click();
    const covers = page.locator(".cover-picker .cover-option img");
    const order = await covers.evaluateAll((items) => items.map((item) => item.getAttribute("src")?.split("/").at(-2)));
    assert.deepEqual(order, [sameDay, subject]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(review + "&photo=" + gpsOnly);
    await lookUp();
    await card.getByRole("heading", { name: "Fixture Google Caf\u00e9" }).waitFor().catch(async (error) => {
      await capture(page, "nearby-choice-failed-390");
      console.error(await card.innerText(), await page.evaluate(() => Reflect.get(window, "googleNearbyRequest")));
      throw error;
    });
    await capture(page, "nearby-choice-390");
    await card.getByRole("button", { name: "Try another suggestion" }).click();
    await card.getByRole("heading", { name: "Fixture Bakery" }).waitFor();
    await page.reload();
    await lookUp();
    await card.getByRole("heading", { name: "Fixture Bakery" }).waitFor();
    assert.equal(await card.getByRole("heading", { name: /Fixture Walk/ }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "Try another suggestion" }).count(), 0);
    await card.getByRole("button", { name: "Dismiss suggestion" }).waitFor();

    for (const width of [1440, 390, 320, 768, 1024, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url);
      await page.getByRole("button", { name: "Photo map with Google Maps", exact: true }).click();
      await page.getByText("4 photos in this map area", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Similar photos", exact: true }).click();
      const graph = page.getByRole("group", { name: "Photos on the map" });
      await graph.waitFor();
      const enclosing = page.locator(".wave-gallery");
      assert.ok(await enclosing.evaluate((gallery) => {
        const bounds = gallery.getBoundingClientRect();
        return [...gallery.querySelectorAll(".interactive-map,.similarity-panel,.photo-map-frame")].every((node) => {
          const item = node.getBoundingClientRect();
          return item.left >= bounds.left - 1 && item.right <= bounds.right + 1;
        });
      }));
      const initial = await graph.getByRole("button", { name: /^View Coast photo/ }).count();
      assert.equal(initial, 4, "Only photos in the map area should be plotted.");
      await graph.scrollIntoViewIfNeeded();
      await graph.locator("img").evaluateAll((images) => Promise.allSettled(images.map((image) => (image as HTMLImageElement).decode())));
      if (width <= 390) {
        const plot = await graph.boundingBox();
        const zoom = await page.getByRole("group", { name: "Map zoom" }).boundingBox();
        assert.ok(plot && zoom && zoom.y >= plot.y + plot.height);
      }
      await capture(page, "combined-maps-" + width);
      await page.getByRole("button", { name: "Pan map north" }).click();
      await graph.waitFor({ state: "hidden" });
      await page.getByText("0 photos in this map area", { exact: true }).waitFor();
    }

    const offline = await browser.newContext();
    await authenticate(offline, token);
    await offline.route(googleMapsScript, (route) => route.abort());
    const unavailable = await offline.newPage();
    await unavailable.goto(review + "&photo=" + gpsOnly);
    await unavailable.getByRole("button", { name: "Look up places", exact: true }).click();
    await unavailable.getByText("Place lookup is unavailable. You can pick a place on the map.").waitFor();
    assert.equal(await unavailable.getByRole("button", { name: "Dismiss suggestion" }).count(), 0);
    await offline.close();
  } finally {
    await browser.close();
  }
  console.log("Location review, stack undo, picked scope, ranked cover, place matches and map synchronization passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
