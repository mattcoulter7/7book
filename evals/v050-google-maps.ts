import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { pool } from "@7book/db";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import { authenticate, origin, seed } from "./wave31-fixture";
import { googleMapsFixture, googleMapsScript, waitForPhotoImage } from "./google-maps-fixture";

async function openPhotoFilters(page:Page) {
  await page.locator('button[aria-label="Filter photos"]:not([disabled])').waitFor();
  const filters=page.getByRole("button",{name:"Filter photos",exact:true});
  if(await filters.getAttribute("aria-expanded")!=="true")await filters.click();
  await page.locator('button[aria-label="Filter photos"][aria-expanded="true"]').waitFor();
}

async function main() {
  const fixture = await seed();
  const { rows: [{ owner }] } = await pool.query<{owner:string}>("SELECT owner FROM project WHERE id=$1", [fixture.one]);
  const placement = async () => (await effectivePhotoPlacement(pool, owner, fixture.one, [fixture.assets[0]]))[0];
  await mkdir(".local/v050-evidence", { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await authenticate(context, fixture.token);
    await context.route(googleMapsScript, (route) => route.fulfill({ contentType: "text/javascript", body: googleMapsFixture() }));
    await context.route("**/api/map?lat=*", (route) => route.fulfill({ json: null }));
    await context.route("**/api/map?q=*", (route) => route.fulfill({ json: [
      { placeLabel: "Fixture Google Café", latitude: -37.831, longitude: 144.979 },
    ] }));
    const page = await context.newPage();
    const galleryReady = () => page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/library" && url.searchParams.get("project") === fixture.one && response.ok();
    });
    await pool.query(`UPDATE asset_metadata SET raw=raw||'{"Composite:GPSLatitude":-37.831,"Composite:GPSLongitude":144.979}'::jsonb WHERE asset=$1`, [fixture.assets[0]]);
    const firstGallery = galleryReady();
    await page.goto(`${origin}/projects/${fixture.one}?view=photos`);
    await firstGallery;
    await page.getByRole("button",{name:"Select",exact:true}).tap();
    await page.getByRole("button", { name: "Select photo", exact: true }).tap();
    await page.getByRole("button", { name: "Set place", exact: true }).tap();
    const dialog = page.getByRole("dialog", { name: "Change selected photos" });
    const text = dialog.getByRole("combobox", { name: "Find a place" });
    await dialog.getByRole("button", { name: "Set test map pin" }).waitFor();
    await text.fill("coffee near here");
    const result = dialog.getByRole("option", { name: /Fixture Google Café/ });
    await result.waitFor();
    const name = await result.getByText("Fixture Google Café", { exact: true }).boundingBox();
    const address = await result.getByText("24 Fixture Walk", { exact: true }).boundingBox();
    assert.ok(name && address && address.y >= name.y + name.height);
    await page.screenshot({ path: ".local/v050-evidence/google-map-results-390.png" });
    await text.press("ArrowDown");
    await text.press("Enter");
    await dialog.getByText("Fixture Google Café · 24 Fixture Walk").waitFor();
    assert.equal(await page.evaluate(() => "googleMapMoved" in window), true);
    assert.equal(await dialog.getByRole("textbox", { name: "Place name" }).count(), 0);
    for (const name of ["Use 7book map", "Search places", "Enter coordinates", "Look up pin address"]) {
      assert.equal(await dialog.getByText(name, { exact: true }).count(), 0);
    }
    const saved = page.waitForResponse((response) => response.url().endsWith(`/api/projects/${fixture.one}/workspace`) && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Use this place", exact: true }).tap();
    assert.equal((await saved).status(), 200);
    const cafe = await placement();
    assert.equal(cafe.mode, "manual");
    assert.equal(cafe.google_place_id, "fixture-cafe");
    assert.deepEqual([cafe.label, cafe.latitude, cafe.longitude], ["Fixture Google Café", -37.831, 144.979]);
    assert.ok(cafe.local_day);

    const refreshedGallery = galleryReady();
    await page.reload();
    await refreshedGallery;
    await page.getByRole("button",{name:"Select",exact:true}).tap();
    await page.getByRole("button", { name: "Select photo", exact: true }).tap();
    await page.getByRole("button", { name: "Set place", exact: true }).tap();
    await dialog.getByRole("button", { name: "Set test map pin" }).tap();
    await dialog.getByText("24 Fixture Walk, Fixture Bay", { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => window.innerWidth >= document.documentElement.scrollWidth - 1));
    await page.screenshot({ path: ".local/v050-evidence/google-map-picker-390.png" });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await page.reload();
    await openPhotoFilters(page);
    await page.getByLabel("Photo search filters", { exact: true }).click();
    await page.getByRole("button", { name: "Search an area", exact: true }).click();
    const place = page.getByRole("combobox", { name: "Find a place" });
    await place.fill("coffee near here");
    const areaSuggestion = page.getByRole("option", {name:/Fixture Google Café/});
    await areaSuggestion.waitFor();
    await areaSuggestion.tap();
    await page.getByRole("button", { name: "Search this area", exact: true }).tap();
    await page.getByText("1 photo in this map area", { exact: true }).waitFor();
    const photoMap = page.getByRole("region", { name: "Photos on Google Maps", exact: true });
    await photoMap.getByRole("button", { name: "Photo pin", exact: true }).tap();
    await photoMap.getByRole("button", { name: "Open photo 1 at this location", exact: true }).waitFor();
    await waitForPhotoImage(page, ".photo-location-map .board-strip img");
    await photoMap.scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".local/v050-evidence/google-photo-map-390.png", style: "nextjs-portal { display:none }" });
    await photoMap.getByRole("button", { name: "Open photo 1 at this location", exact: true }).tap();
    await page.getByRole("dialog", { name: "Photo viewer", exact: true }).waitFor();

    // Save a venue that exists only in Google Places, over a previous GPS correction.
    await context.route("**/api/map?q=*", (route) => route.fulfill({ json: [] }));
    const viewer = page.getByRole("dialog", { name: "Photo viewer", exact: true });
    await viewer.getByRole("button", { name: "Change capture place" }).tap();
    await viewer.getByRole("combobox", { name: "Find a place" }).fill("Nimbo");
    await viewer.getByRole("option", { name: /Nimbo Melbourne/ }).tap();
    const venueSaved = page.waitForResponse((response) => response.url().endsWith(`/api/projects/${fixture.one}/workspace`) && response.request().method() === "POST");
    const mapRefreshed = page.waitForResponse((response) => response.url().includes("/api/photos/map?") && response.request().method() === "GET");
    await viewer.getByRole("button", { name: "Use this place" }).tap();
    assert.equal((await venueSaved).status(), 200);
    assert.equal((await mapRefreshed).status(), 200);
    const savedVenue = await placement();
    assert.deepEqual([savedVenue.mode, savedVenue.google_place_id, savedVenue.label, savedVenue.latitude, savedVenue.longitude], ["manual", "fixture-nimbo", null, null, null]);
    assert.equal(savedVenue.local_day, cafe.local_day);
    assert.notEqual(savedVenue.place_id, cafe.place_id);
    // Finish the photo-viewer journey before reloading the map. Reloading its
    // deep link legitimately resolves the venue for the viewer as well.
    await viewer.getByRole("button", {name:"Close photo",exact:true}).tap();
    await viewer.waitFor({state:"hidden"});
    await page.waitForURL(url=>!url.searchParams.has("photo"));
    const reloadedGallery=galleryReady();
    await page.reload();
    await reloadedGallery;
    assert.equal(await viewer.count(),0);
    await openPhotoFilters(page);
    const mapTools=page.locator("details.gallery-extra-tools");
    if (!(await mapTools.evaluate((details:HTMLDetailsElement)=>details.open))) await mapTools.locator("summary").tap();
    await page.getByRole("button", { name: "Photo map with Google Maps", exact: true }).tap();
    await photoMap.getByText("1 photo with a location · Google Maps", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => (window as Window & { googlePlaceResolved?: number }).googlePlaceResolved), 1);
    await photoMap.getByRole("button", { name: "Photo pin", exact: true }).tap();
    await photoMap.getByRole("button", { name: "Open photo 1 at this location", exact: true }).scrollIntoViewIfNeeded();
    await photoMap.locator(".board-strip img").first().evaluate((img: HTMLImageElement) => img.decode());
    await page.screenshot({ path: ".local/v050-evidence/google-venue-photo-map-390.png", style: "nextjs-portal { display:none }" });
    await photoMap.getByRole("button", { name: "Open photo 1 at this location", exact: true }).tap();
    await viewer.getByText(/Nimbo Melbourne/).first().waitFor();
    await viewer.getByRole("button", { name: "Photo information" }).tap();
    await viewer.getByText("-37.8300, 144.9800", { exact: true }).waitFor();
    await page.screenshot({ path: ".local/v050-evidence/google-venue-photo-info-390.png", style: "nextjs-portal { display:none }" });
    await viewer.getByRole("button", { name: "Change capture place" }).tap();
    await viewer.getByText("Nimbo Melbourne", { exact: true }).last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".local/v050-evidence/google-venue-reopened-390.png", style: "nextjs-portal { display:none }" });

    const fallback = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await authenticate(fallback, fixture.token);
    await fallback.route(googleMapsScript, (route) => route.abort());
    const offline = await fallback.newPage();
    await offline.goto(`${origin}/projects/${fixture.one}?view=photos`);
    await openPhotoFilters(offline);
    await offline.getByLabel("Photo search filters", { exact: true }).click();
    await offline.getByRole("button", { name: "Search an area", exact: true }).click();
    await offline.getByText("The map is unavailable.", { exact: true }).waitFor();
    assert.equal(await offline.getByRole("button", { name: "Search the visible map", exact: true }).count(), 0);
    for (const policy of ["privacy", "terms"]) {
      await offline.goto(`${origin}/legal/${policy}`);
      await offline.getByRole("heading", { name: "Google Maps", exact: true }).waitFor();
      await offline.getByRole("link", { name: policy === "privacy" ? "Google Privacy Policy" : "Google Maps Additional Terms" }).waitFor();
    }
    console.log("Google Maps suggestions, keyboard selection, durable place ID, automatic pin lookup and area search passed.");
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
