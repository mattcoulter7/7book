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
    const fixture = document.createElement('p');
    fixture.textContent = 'Embedded map fixture';
    element.appendChild(fixture);
  }
  addListener() { return { remove() {} }; }
  setCenter() { window.googleMapMoved = true; }
  setZoom() {}
}
class Marker { addListener() { return { remove() {} }; } setMap() {} setPosition() {} }
class Place {
  static async searchByText(input) {
    window.googlePlaceQuery = input;
    return { places: [{ displayName: 'Fixture Google Café', formattedAddress: '24 Fixture Walk', location: spot, attributions: [] }] };
  }
}
class Geocoder {
  async geocode(input) {
    window.googleGeocodeRequest = input;
    return { results: [{ formatted_address: '24 Fixture Walk, Fixture Bay' }] };
  }
}
maps.importLibrary = async () => ({ Map, Marker, Place, Geocoder });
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
    const page = await context.newPage();
    await pool.query(`UPDATE asset_metadata SET raw=raw||'{"Composite:GPSLatitude":-37.831,"Composite:GPSLongitude":144.979}'::jsonb WHERE asset=$1`, [fixture.assets[0]]);
    await page.goto(`${origin}/projects/${fixture.one}`);
    await page.getByRole("button", { name: "Select photo", exact: true }).tap();
    await page.getByRole("button", { name: "Set place", exact: true }).tap();
    const dialog = page.getByRole("dialog", { name: "Change selected photos" });
    await dialog.getByText(/Google receives the map location/).waitFor();
    assert.equal(await page.evaluate(() => "google" in window), false);
    await dialog.getByRole("button", { name: "Look up on Google Maps", exact: true }).tap();
    await dialog.getByText("Embedded map fixture").waitFor();
    const text = dialog.getByRole("searchbox", { name: "Find a place" });
    await text.fill("coffee near here");
    assert.equal(await page.evaluate(() => "googlePlaceQuery" in window), false);
    await dialog.getByRole("button", { name: "Search places", exact: true }).tap();
    const result = dialog.getByRole("button", { name: /Fixture Google Café/ });
    await result.waitFor();
    await result.scrollIntoViewIfNeeded();
    const venue = await result.getByText("Fixture Google Café", { exact: true }).boundingBox();
    const address = await result.getByText("24 Fixture Walk", { exact: true }).boundingBox();
    assert.ok(venue && address && address.y >= venue.y + venue.height);
    await page.screenshot({ path: ".local/v050-evidence/google-map-results-390.png" });
    await result.tap();
    assert.equal(await page.evaluate(() => "googleMapMoved" in window), true);
    assert.equal(await dialog.getByRole("button", { name: "Save place", exact: true }).isEnabled(), false);
    assert.equal(await dialog.getByRole("textbox", { name: "Place name" }).inputValue(), "");

    await dialog.getByText("Enter coordinates", { exact: true }).tap();
    await dialog.getByRole("spinbutton", { name: "Latitude" }).fill("-37.831");
    await dialog.getByRole("spinbutton", { name: "Longitude" }).fill("144.979");
    await dialog.getByRole("button", { name: "Set map pin" }).tap();
    await dialog.getByRole("button", { name: "Look up pin address" }).tap();
    await dialog.getByText(/24 Fixture Walk, Fixture Bay/).waitFor();
    await dialog.getByRole("textbox", { name: "Place name" }).fill("Our coffee stop");
    assert.ok(await page.evaluate(() => Boolean(window.innerWidth >= document.documentElement.scrollWidth - 1)));
    await page.screenshot({ path: ".local/v050-evidence/google-map-picker-390.png" });
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/library") && response.request().method() === "POST");
    await dialog.getByRole("button", { name: "Save place", exact: true }).tap();
    assert.equal((await saved).status(), 200);
    const { rows: [{ overrides }] } = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [fixture.one, fixture.assets[0]]);
    assert.deepEqual(overrides, { latitude: -37.831, longitude: 144.979, placeLabel: "Our coffee stop" });

    await page.reload();
    await page.getByRole("button", { name: "Search photos", exact: true }).tap();
    await page.getByRole("button", { name: "Search an area", exact: true }).tap();
    await page.getByRole("button", { name: "Search the visible map", exact: true }).waitFor();
    await page.getByRole("button", { name: "Look up on Google Maps", exact: true }).tap();
    await page.getByRole("button", { name: "Search places", exact: true }).waitFor();
    const place = page.getByRole("searchbox", { name: "Find a place" });
    await place.fill("coffee near here");
    await place.press("Enter");
    await page.getByRole("button", { name: /Fixture Google Café/ }).tap();
    assert.equal(await page.getByRole("button", { name: "Search this area", exact: true }).count(), 0);
    await page.getByText("Enter coordinates", { exact: true }).tap();
    await page.getByRole("spinbutton", { name: "Latitude" }).fill("-37.831");
    await page.getByRole("spinbutton", { name: "Longitude" }).fill("144.979");
    await page.getByRole("button", { name: "Set map pin" }).tap();
    await page.getByRole("button", { name: "Search this area", exact: true }).tap();
    await page.getByText("1 matching photo", { exact: true }).waitFor();

    const fallback = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await authenticate(fallback, fixture.token);
    await fallback.route(providerScript, (route) => route.abort());
    const offline = await fallback.newPage();
    await offline.goto(`${origin}/projects/${fixture.one}`);
    await offline.getByRole("button", { name: "Search photos", exact: true }).click();
    await offline.getByRole("button", { name: "Search an area", exact: true }).click();
    await offline.getByRole("button", { name: "Look up on Google Maps", exact: true }).click();
    await offline.getByText(/Google Maps couldn’t open. Showing the 7book map/).waitFor();
    await offline.getByRole("button", { name: "Search the visible map", exact: true }).waitFor();
    assert.equal(await offline.getByRole("button", { name: "Search places", exact: true }).count(), 0);
    for (const policy of ["privacy", "terms"]) {
      const published = await browser.newPage();
      await published.goto(`${origin}/legal/${policy}`);
      await published.getByRole("heading", { name: "Google Maps", exact: true }).waitFor();
      await published.getByRole("link", { name: policy === "privacy" ? "Google Privacy Policy" : "Google Maps Additional Terms" }).waitFor();
      await published.close();
    }
    console.log("Google Maps lookup, independent pin corrections, photo area search, and offline map fallback passed with the browser SDK fixture.");
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
