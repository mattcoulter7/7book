import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { authenticate, origin, seed } from "./wave31-fixture";

const providerScript = /^https:\/\/maps\.googleapis\.com\/maps\/api\/js\?/u;
const sdk = `(() => {
const maps = window.google.maps;
const resolve = maps.__ib__;
const spot = { lat: () => -37.83, lng: () => 144.98 };
class Map {
  constructor(element) {
    this.element = element;
    const fixture = document.createElement('button');
    fixture.type = 'button';
    fixture.textContent = 'Set test map pin';
    fixture.style.cssText = 'margin: 100px auto; display: block';
    fixture.onclick = () => this.click?.({ latLng: spot });
    if (element.getAttribute('aria-label') !== 'Map with photo pins') element.appendChild(fixture);
  }
  addListener(kind, callback) { if (kind === 'click') this.click = callback; return { remove() {} }; }
  setCenter() { window.googleMapMoved = true; }
  setZoom() {}
  getZoom() { return 12; }
  fitBounds() {}
  getCenter() { return spot; }
}
class Size { constructor(width,height) { this.width=width;this.height=height; } }
class LatLngBounds { extend() {} }
class Marker {
  constructor(options) {
    if (!options.map) return;
    this.button = document.createElement('button');
    this.button.type = 'button';
    this.button.textContent = 'Photo pin';
    this.button.style.cssText = 'margin: 100px auto; display: block';
    options.map.element.append(this.button);
  }
  addListener(type, listener) { if (type === 'click' && this.button) this.button.onclick = listener; return { remove() {} }; }
  setMap(map) { if (!map) this.button?.remove(); }
  setPosition() {}
}
class Place {
  static async searchByText(input) {
    window.googlePlaceQuery = input;
    return { places: [{ id: 'fixture-cafe', displayName: 'Fixture Google Café', formattedAddress: '24 Fixture Walk', location: spot, attributions: [] }] };
  }
}
class Geocoder {
  async geocode(input) {
    window.googleGeocodeRequest = input;
    return { results: [{ formatted_address: '24 Fixture Walk, Fixture Bay' }] };
  }
}
maps.importLibrary = async () => ({ Map, Marker, Place, Geocoder, LatLngBounds, Size });
resolve();
})();`;

async function main() {
  const fixture = await seed();
  await mkdir(".local/v050-evidence", { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await authenticate(context, fixture.token);
    await context.route(providerScript, (route) => route.fulfill({ contentType: "text/javascript", body: sdk }));
    await context.route("**/api/map?lat=*", (route) => route.fulfill({ json: null }));
    await context.route("**/api/map?q=*", (route) => route.fulfill({ json: [
      { placeLabel: "Fixture Google Café", latitude: -37.831, longitude: 144.979 },
    ] }));
    const page = await context.newPage();
    await pool.query(`UPDATE asset_metadata SET raw=raw||'{"Composite:GPSLatitude":-37.831,"Composite:GPSLongitude":144.979}'::jsonb WHERE asset=$1`, [fixture.assets[0]]);
    await page.goto(`${origin}/projects/${fixture.one}`);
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
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/library") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Use this place", exact: true }).tap();
    assert.equal((await saved).status(), 200);
    const { rows: [{ overrides }] } = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [fixture.one, fixture.assets[0]]);
    assert.deepEqual(overrides, { latitude: -37.831, longitude: 144.979, placeLabel: "Fixture Google Café", googlePlaceId: "fixture-cafe" });

    await page.reload();
    await page.getByRole("button", { name: "Select photo", exact: true }).tap();
    await page.getByRole("button", { name: "Set place", exact: true }).tap();
    await dialog.getByRole("button", { name: "Set test map pin" }).tap();
    await dialog.getByText("24 Fixture Walk, Fixture Bay", { exact: true }).waitFor();
    assert.ok(await page.evaluate(() => window.innerWidth >= document.documentElement.scrollWidth - 1));
    await page.screenshot({ path: ".local/v050-evidence/google-map-picker-390.png" });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await page.reload();
    await page.getByLabel("Photo search filters", { exact: true }).click();
    await page.getByRole("button", { name: "Search an area", exact: true }).click();
    const place = page.getByRole("combobox", { name: "Find a place" });
    await place.fill("coffee near here");
    await place.press("Enter");
    await page.getByRole("button", { name: "Search this area", exact: true }).tap();
    await page.getByText("1 matching photo", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Photo map with Google Maps", exact: true }).tap();
    const photoMap = page.getByRole("region", { name: "Photos on Google Maps", exact: true });
    await photoMap.getByRole("button", { name: "Photo pin", exact: true }).tap();
    await photoMap.getByRole("button", { name: "Open photo 1 at this location", exact: true }).waitFor();
    await photoMap.locator(".board-strip img").first().evaluate((img: HTMLImageElement) => img.decode());
    await photoMap.scrollIntoViewIfNeeded();
    await page.screenshot({ path: ".local/v050-evidence/google-photo-map-390.png", style: "nextjs-portal { display:none }" });
    await photoMap.getByRole("button", { name: "Open photo 1 at this location", exact: true }).tap();
    await page.getByRole("dialog", { name: "Photo viewer", exact: true }).waitFor();

    const fallback = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await authenticate(fallback, fixture.token);
    await fallback.route(providerScript, (route) => route.abort());
    const offline = await fallback.newPage();
    await offline.goto(`${origin}/projects/${fixture.one}`);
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
