import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, firefox, webkit } from "playwright";
import { lock, embeddingSpace } from "@7book/ai";
import { pool, transaction } from "@7book/db";
import { readActivity } from "@7book/domain/activity";
import { readBook } from "@7book/domain/books";
import { photoReview, processPhotoReviewWork, refreshPhotoReviewActivity, saveSuggestionPreference } from "@7book/domain/photo-review";
import { authenticate, origin, seed } from "./wave31-fixture";

const date = "2025:05:06 12:00:00";
const park = "Fixture Palace Garden";
const castle = "Fixture Castle";
const pier = "Fixture Harbour Pier";
const evidence = ".local/place-conflict-evidence";

async function main() {
  const { project, token, memories: [garden, disputed], assets } = await seed();
  const [subject, safe, similar] = assets.slice(80, 83);
  const cameraLatitude = Number((51.5 + parseInt(project.slice(0, 4), 16) / 1e6).toFixed(6));
  const gardenLatitude = Number((cameraLatitude + .0003).toFixed(6));
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  const trip = randomUUID();
  await transaction(async (tx) => {
    await tx.query("UPDATE project SET map=false,include_cover=false WHERE id=$1", [project]);
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, [subject, safe, similar]]);
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES($1,$2,'Fixture weekend','time')", [trip, project]);
    await tx.query("UPDATE memory SET location='',hero=NULL,trip=$2 WHERE id=ANY($1::uuid[])", [[garden, disputed], trip]);
    await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
      VALUES ($1,$3,$4,'confirmed',$4),($2,$3,$5,'confirmed',$5)`, [garden, disputed, project, safe, subject]);
    await tx.query("DELETE FROM selection_item WHERE memory=ANY($1::uuid[])", [[garden, disputed]]);
    await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned)
      VALUES ($1,$3,$3,1,true),($2,$4,$4,1,true)`, [garden, disputed, safe, subject]);
    await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=ANY($1::uuid[])", [[subject, safe], {
      "ExifIFD:DateTimeOriginal": date, "Composite:GPSLatitude": cameraLatitude, "Composite:GPSLongitude": -.14,
    }]);
    await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [similar, { "ExifIFD:DateTimeOriginal": date,
      "7book:Corrections": { placeLabel: pier, latitude: 53.34, longitude: -6.26, placeEvidence: "confirmed" },
    }]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative
      WHERE asset=ANY($1::uuid[]) AND purpose='preview'`, [[subject, similar], lock.preprocessingVersion]);
    await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
      SELECT asset,$3,$2,checksum,$4::vector FROM asset_derivative WHERE asset=ANY($1::uuid[]) AND purpose='analysis'`,
    [[subject, similar], lock.preprocessingVersion, embeddingSpace, JSON.stringify([1, ...Array(767).fill(0)])]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,'fixture','place-review',checksum,$2,1 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
    [subject, { score: 82, venueText: castle }]);
    await tx.query(`INSERT INTO photo_review_scan(project,scanned_at,revision)
      SELECT p.id,now(),p.revision FROM project p WHERE p.id<>$1 ON CONFLICT(project) DO UPDATE SET scanned_at=now(),revision=excluded.revision`, [project]);
  });
  await saveSuggestionPreference(owner, project, { type: "gps", enabled: true });
  await saveSuggestionPreference(owner, project, { type: "text", enabled: true });
  await saveSuggestionPreference(owner, project, { type: "similar", enabled: true });
  const realFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.geoapify.com") return realFetch(input, init);
    providerCalls++;
    if (url.pathname.endsWith("/search")) {
      assert.equal(url.searchParams.get("text"), castle);
      return Response.json({ results: [{ name: castle, lat: 55.95, lon: -3.19, city: "Edinburgh", country: "United Kingdom", result_type: "amenity" }] });
    }
    assert.equal(url.pathname, "/v2/places");
    return Response.json({ features: [{ properties: { name: park, lat: gardenLatitude, lon: -.14, city: "London", country: "United Kingdom" } }] });
  };
  const signal = new AbortController().signal;
  try {
    await processPhotoReviewWork(signal);
    assert.ok((await readActivity(owner, project)).some((item) => item.label === "Finding places for photos" && item.status === "In progress"));
    for (let attempt = 0; attempt < 12; attempt++) await processPhotoReviewWork(signal);
    await delay(5100);
    for (let attempt = 0; attempt < 6; attempt++) await processPhotoReviewWork(signal);
    await refreshPhotoReviewActivity(pool, project);
    assert.equal(providerCalls, 2);
    assert.ok((await readActivity(owner, project)).some((item) => item.label === "Applying automatic suggestions" && item.status === "Ready"));
    const review = await photoReview(owner, project, undefined, undefined, undefined, subject);
    assert.equal(review.card?.type, "placeConflict");
    assert.deepEqual(new Set(review.card?.choices?.map(({ type }) => type)), new Set(["gps", "text", "similar"]));
    assert.equal((await pool.query("SELECT overrides->>'placeLabel' AS label FROM project_asset WHERE project=$1 AND asset=$2", [project, subject])).rows[0].label, null);
    const { rows: [stored] } = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [project, safe]);
    assert.equal(stored.overrides.placeLabel, park);
    assert.equal(stored.overrides.latitude, undefined);
    assert.equal(stored.overrides.placeDetails.latitude, gardenLatitude);
    await pool.query("UPDATE photo_review_scan SET scanned_at='-infinity' WHERE project=$1", [project]);
    await processPhotoReviewWork(signal);
    for (const [table, id] of [["memory", garden], ["memory_trip", trip]]) {
      const { rows: [{ saved_places }] } = await pool.query(`SELECT saved_places FROM ${table} WHERE id=$1`, [id]);
      assert.ok(saved_places.some(({ name, latitude }: { name: string; latitude: number }) => name === park && latitude === gardenLatitude));
    }
    const book = await readBook(owner, project);
    const scenePage = book?.scene.pages.find(({ memory }) => memory === garden);
    assert.ok(scenePage);
    assert.equal(scenePage.label, park);
    assert.ok(scenePage.text.some(({ text }) => text.startsWith(park)));
    await transaction(async (tx) => {
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative
        WHERE asset=$1 AND purpose='preview'`, [safe, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,'fixture','place-review',checksum,$2,1 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
      [safe, { score: 80, venueText: castle }]);
    });
    const existing = await photoReview(owner, project, undefined, undefined, undefined, safe);
    assert.equal(existing.card?.type, "placeConflict");
    assert.ok(existing.card.choices?.some(({ label, evidence }) => label === park && evidence.includes("automatically")));
    assert.equal(providerCalls, 2);
    const [confirmedOnly, nearbyOnly, firstPeer, secondPeer, thirdPeer] = assets.slice(90, 95);
    const [confirmedMemory, nearbyMemory] = [randomUUID(), randomUUID()];
    await transaction(async (tx) => {
      const group = [confirmedOnly, nearbyOnly, firstPeer, secondPeer, thirdPeer];
      await tx.query("UPDATE project_asset SET included=true WHERE project=$1 AND asset=ANY($2::uuid[])", [project, group]);
      await tx.query(`INSERT INTO memory(id,project,position,title,location,location_confirmed,latitude,longitude)
        VALUES ($1,$3,30,'Confirmed memory',$4,true,$5,-.14),($2,$3,31,'Nearby photos','',false,NULL,NULL)`,
      [confirmedMemory, nearbyMemory, project, park, gardenLatitude]);
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
        SELECT CASE WHEN id=ANY($3::uuid[]) THEN $1::uuid ELSE $2::uuid END,$4,id,'confirmed',id FROM unnest($5::uuid[]) id`,
      [confirmedMemory, nearbyMemory, [confirmedOnly, firstPeer], project, group]);
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=ANY($1::uuid[])", [[confirmedOnly, nearbyOnly], {
        "ExifIFD:DateTimeOriginal": "2024:06:01 12:00:00",
      }]);
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=ANY($1::uuid[])", [[firstPeer, secondPeer, thirdPeer], {
        "ExifIFD:DateTimeOriginal": "2024:06:01 12:00:00",
        "7book:Corrections": { placeLabel: park, latitude: gardenLatitude, longitude: -.14, placeEvidence: "confirmed" },
      }]);
    });
    await saveSuggestionPreference(owner, project, { type: "memory", enabled: true });
    await saveSuggestionPreference(owner, project, { type: "place", enabled: true });
    await pool.query("UPDATE photo_review_scan SET scanned_at='-infinity' WHERE project=$1", [project]);
    for (let attempt = 0; attempt < 10; attempt++) await processPhotoReviewWork(signal);
    assert.deepEqual((await pool.query(`SELECT asset,overrides->>'automaticPlaceSource' AS source
      FROM project_asset WHERE project=$1 AND asset=ANY($2) ORDER BY overrides->>'automaticPlaceSource'`, [project, [confirmedOnly, nearbyOnly]])).rows,
    [{asset: confirmedOnly, source: "memory"}, {asset: nearbyOnly, source: "place"}]);
    if (process.argv.includes("--backend-only")) return;

    await mkdir(evidence, { recursive: true });
    const route = `${origin}/projects/${project}`;
    const focused = route + "?view=review&photo=" + subject;
    for (const [engine, widths] of [[chromium, [320, 390, 768, 1024, 1440, 1920]], [firefox, [1440]], [webkit, [390]]] as const) {
      const browser = await engine.launch();
      try {
        for (const width of widths) {
          const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, hasTouch: width === 390, reducedMotion: "reduce" });
          await authenticate(context, token);
          const page = await context.newPage();
          let placeRequests = 0;
          await page.route(/\/api\/map\?|api\.geoapify\.com|maps\.googleapis\.com/, async (outgoing) => {
            placeRequests++;
            await outgoing.abort();
          });
          await page.goto(focused);
          await page.getByRole("heading", { name: "Places disagree" }).waitFor();
          await page.getByRole("button", { name: /Use Fixture Castle \(Place from text/ }).waitFor();
          if (engine === chromium && width === 390) {
            await page.getByRole("button", { name: /^Activity/ }).tap();
            await page.getByRole("complementary", { name: "Activity" }).getByText("Applying automatic suggestions").waitFor();
            await page.getByRole("button", { name: "Close activity" }).tap();
            const filter = page.getByRole("combobox", { name: "Suggestion type" });
            let reviewRequests = 0;
            await page.route("**/workspace?review=1*", async (request) => {
              reviewRequests++;
              await delay(250);
              await request.continue();
            });
            await filter.focus();
            await page.evaluate(() => {
              window.dispatchEvent(new Event("focus"));
              window.dispatchEvent(new Event("7book-photo-activity"));
            });
            await delay(4200);
            assert.equal(reviewRequests, 0);
            assert.equal(await filter.isDisabled(), false);
            await page.evaluate(() => (document.activeElement as HTMLElement).blur());
            const refresh = page.waitForRequest((request) => request.url().includes("workspace?review=1"));
            await page.evaluate(() => window.dispatchEvent(new Event("7book-photo-activity")));
            await refresh;
            assert.equal(await filter.isDisabled(), false);
            await page.getByRole("heading", { name: "Places disagree" }).waitFor();
          }
          if (engine === chromium && (width === 390 || width === 1440)) {
            await page.evaluate(() => document.fonts.ready);
            if (width === 390) await page.getByRole("heading", { name: "Places disagree" }).scrollIntoViewIfNeeded();
            await page.screenshot({ path: `${evidence}/conflict-${width}.png` });
          }
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
          await page.goto(route + "?view=book&page=" + scenePage.number);
          await page.getByRole("heading", { name: new RegExp(park) }).waitFor();
          await page.reload();
          await page.getByRole("heading", { name: new RegExp(park) }).waitFor();
          assert.equal(placeRequests, 0);
          if (width === 390 || width === 1440) {
            await page.goto(origin + "/how-it-works");
            await page.getByRole("heading", { name: "How it works" }).waitFor();
            await page.getByRole("list", { name: "After a correction" }).waitFor();
            await page.getByText("Suggestions in older books", { exact: true }).click();
            const suggestions = page.getByRole("table");
            await suggestions.waitFor();
            assert.equal(await suggestions.getByRole("row").count(), 13);
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            if (engine === chromium) await page.screenshot({ path: `${evidence}/guide-${width}.png`, fullPage: true });
          }
          await context.close();
        }
      } finally { await browser.close(); }
    }

    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      await authenticate(context, token);
      const page = await context.newPage();
      await page.goto(focused);
      await page.getByRole("button", { name: /Use Fixture Castle \(Place from text/ }).press("Enter");
      await page.getByText("Change applied.", { exact: true }).waitFor();
      const { rows: [selected] } = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [project, subject]);
      assert.equal(selected.overrides.placeLabel, castle);
      assert.equal(selected.overrides.placeDetails.latitude, 55.95);
      await page.getByRole("button", { name: "Undo", exact: true }).press("Enter");
      await page.getByRole("heading", { name: "Places disagree" }).waitFor();
      await context.close();
    } finally { await browser.close(); }
    await pool.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [similar, { "ExifIFD:DateTimeOriginal": date,
      "7book:Corrections": { placeLabel: park.toUpperCase(), latitude: gardenLatitude + .06, longitude: -.14, placeEvidence: "confirmed" },
    }]);
    const combined = await photoReview(owner, project, undefined, undefined, undefined, subject);
    assert.equal(combined.card?.choices?.length, 2);
    assert.ok(combined.card.choices.some(({ sources }) => sources?.includes("gps") && sources.includes("similar")));
    await pool.query("DELETE FROM asset_analysis WHERE asset=$1", [subject]);
    const agreeing = await photoReview(owner, project, undefined, undefined, undefined, subject);
    assert.equal(agreeing.counts.placeConflict ?? 0, 0);

    const [unnamed, reference, named] = assets.slice(96, 99);
    const legacyMemory = randomUUID();
    await transaction(async (tx) => {
      await tx.query("UPDATE project_asset SET included=true WHERE project=$1 AND asset=ANY($2::uuid[])", [project, [unnamed, reference, named]]);
      await tx.query("INSERT INTO memory(id,project,position,title) VALUES($1,$2,32,'Reference visit')", [legacyMemory, project]);
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
        SELECT $1,$2,id,'confirmed',id FROM unnest($3::uuid[]) id`, [legacyMemory, project, [unnamed, reference]]);
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [unnamed, { "ExifIFD:DateTimeOriginal": "2022:06:01 12:00:00" }]);
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [reference, { "ExifIFD:DateTimeOriginal": "2022:06:01 12:00:00",
        "Composite:GPSLatitude": cameraLatitude, "Composite:GPSLongitude": -.14,
        "7book:Corrections": { googlePlaceId: "legacy-fixture-pin", placeEvidence: "confirmed" },
      }]);
    });
    const cached = await photoReview(owner, project, undefined, undefined, undefined, unnamed);
    assert.ok(cached.card?.lookupKey);
    assert.equal(cached.lookupOptions[cached.card.lookupKey][0].label, park);
    await pool.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2", [project, named, {
      googlePlaceId: "legacy-fixture-pin", placeLabel: "Fixture saved venue",
    }]);
    const reused = await photoReview(owner, project, undefined, undefined, undefined, unnamed);
    assert.equal(reused.card?.title, "Fixture saved venue");
    assert.equal(reused.card.lookupKey, undefined);
    assert.equal(providerCalls, 2);
    console.log("Saved photo, memory and trip locations, lookup-free captions, Activity, three conflicting sources and keyboard resolution with undo passed.");
  } finally { globalThis.fetch = realFetch; }
}
main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
