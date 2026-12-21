import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { authenticate, origin, seed } from "./wave31-fixture";
import { pool, transaction } from "@7book/db";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { calendarEventsForDay, connectGoogleCalendar, disconnectGoogleCalendar, startGoogleCalendar } from "@7book/domain/google-calendar";
import { processGoogleCalendarPlaces } from "@7book/domain/google-calendar-places";
import { createProject } from "@7book/domain/projects";
import { editLibrary } from "@7book/domain/library";

const cafe = "Fixture Garden Cafe";
const evidence = ".local/v050-evidence";

async function main() {
  const fixture = await seed();
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  const photos = fixture.assets.slice(6, 9);
  await transaction(async (tx) => {
    for (const [index, asset] of photos.entries()) {
      await tx.query("UPDATE asset SET created_at=now()-($2::int * interval '1 minute') WHERE id=$1", [asset, index]);
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [asset, {
        "ExifIFD:DateTimeOriginal": "2025:06:01 12:00:00", "ExifIFD:OffsetTimeOriginal": "+10:00",
      }]);
      const checksum = createHash("sha256").update(asset).digest("hex");
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',preprocess_version,storage_key,width,height,$2 FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, checksum]);
      if (index === 0) await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        VALUES ($1,$2,$3,$4,$5,0)`, [asset, rubric, editorialVersion, checksum, { score: 75, venueText: cafe }]);
    }
  });
  let exchanges = 0, revoked = 0, comparisons = 0, eventQueries = 0;
  let disconnectDuringLookup = false;
  const originalFetch = globalThis.fetch;
  process.env.MAP_REVERSE_GEOCODER_URL = "http://calendar-fixture.test/reverse";
  process.env.LITELLM_URL = "http://calendar-fixture.test";
  process.env.LITELLM_KEY = "calendar-evidence-fixture";
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "https://oauth2.googleapis.com") {
      if (url.pathname === "/revoke") { revoked++; return Response.json({}); }
      exchanges++;
      return Response.json({ access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600,
        scope: "https://www.googleapis.com/auth/calendar.readonly" });
    }
    if (url.origin === "https://www.googleapis.com") {
      if (url.pathname === "/calendar/v3/users/me/calendarList") return Response.json({ items: [{ id: "work-calendar" }] });
      assert.equal(url.pathname, "/calendar/v3/calendars/work-calendar/events");
      eventQueries++;
      assert.equal(url.searchParams.get("singleEvents"), "true");
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-access");
      if (disconnectDuringLookup) await disconnectGoogleCalendar(owner);
      return Response.json({ items: [{ summary: "Private lunch fixture", location: `${cafe}, Melbourne`,
        start: { dateTime: "2025-06-01T01:30:00Z" }, end: { dateTime: "2025-06-01T02:30:00Z" } }] });
    }
    if (url.hostname === "calendar-fixture.test" && url.pathname === "/search") return Response.json([{ name: cafe, category: "amenity", type: "cafe",
      display_name: `${cafe}, Melbourne`, lat: "-37.83", lon: "144.98", address: { city: "Melbourne", state: "Victoria", country: "Australia" } }]);
    if (url.hostname === "calendar-fixture.test" && url.pathname === "/v1/chat/completions") {
      const payload = String(init?.body);
      assert.equal(payload.includes("Private lunch fixture"), false);
      assert.ok(payload.includes("cafe or restaurant"));
      comparisons++;
      return Response.json({ choices: [{ message: { content: JSON.stringify({ evidence: comparisons === 1 ? "venue-scene" : "contradiction" }) } }] });
    }
    throw new Error("Unexpected remote Calendar fixture call");
  };
  const browser = await chromium.launch();
  try {
    await mkdir(evidence, { recursive: true });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    await page.goto(origin + "/connected-accounts");
    await page.getByRole("button", { name: "Connect Google Calendar", exact: true }).waitFor();
    const connection = await page.request.post(origin + "/api/calendar/google/connection", { headers: { origin }, form: { action: "connect" }, maxRedirects: 0 });
    assert.equal(connection.status(), 303);
    const google = new URL(connection.headers().location);
    assert.equal(google.origin, "https://accounts.google.com");
    assert.equal(google.searchParams.get("scope"), "https://www.googleapis.com/auth/calendar.readonly");
    const state = google.searchParams.get("state")!;
    assert.equal(await connectGoogleCalendar(fixture.memories[0], "wrong-account-code", state), false);
    assert.equal(exchanges, 0);
    assert.equal(await connectGoogleCalendar(owner, "fixture-code", state), true);
    assert.equal(await connectGoogleCalendar(owner, "already-used-code", state), false);
    const { rows: [stored] } = await pool.query("SELECT refresh_secret FROM google_calendar_connection WHERE owner=$1", [owner]);
    assert.ok(stored.refresh_secret && !stored.refresh_secret.includes("fixture-refresh"));
    await page.reload();
    await page.getByText("Connected · read-only access").waitFor();
    await page.getByText("How 7book uses Calendar data").tap();
    await page.screenshot({ path: `${evidence}/calendar-connected-390.png` });
    for (let i = 0; i < 3; i++) await processGoogleCalendarPlaces();
    const { rows: [first, second, third] } = await pool.query(`SELECT place.state,place.name FROM unnest($1::uuid[]) WITH ORDINALITY input(asset,position)
      JOIN google_calendar_photo_place place ON place.asset=input.asset ORDER BY input.position`, [photos]);
    assert.deepEqual([first, second, third], [{ state: "matched", name: cafe }, { state: "suggested", name: cafe }, { state: "none", name: null }]);
    const memory = await page.request.get(`${origin}/api/projects/${fixture.project}/workspace?memory=${fixture.memories[0]}`);
    const detail = await memory.json();
    assert.ok(detail.context.places.every(({ name }: { name: string }) => name !== cafe));
    await page.goto(origin + `/projects/${fixture.project}?view=review`);
    await page.getByRole("heading", { name: cafe, exact: true }).waitFor();
    await page.getByRole("button", { name: "Apply suggestion" }).tap();
    await page.getByText("Change applied.", { exact: true }).waitFor();
    const updated = await (await page.request.get(`${origin}/api/projects/${fixture.project}/workspace?memory=${fixture.memories[0]}`)).json();
    assert.equal(updated.context.places[0].name, cafe);
    await page.goto(origin + `/photos?photo=${photos[1]}`);
    await page.getByRole("button", { name: "Change capture place" }).tap();
    await page.getByText(`Calendar suggestion · ${cafe}`).waitFor();
    await page.screenshot({ path: `${evidence}/calendar-place-suggestion.png` });
    const accepted = page.waitForResponse((response) => response.url().endsWith("/api/library") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Accept Calendar place", exact: true }).tap();
    assert.equal((await accepted).status(), 200);
    await page.locator(".photo-caption").getByText(cafe).waitFor();
    await pool.query("UPDATE asset_metadata SET raw=raw||'{\"ExifIFD:DateTimeOriginal\":\"2025:06:02 12:00:00\"}'::jsonb WHERE asset=$1", [photos[0]]);
    assert.equal((await pool.query("SELECT 1 FROM google_calendar_photo_place WHERE asset=$1", [photos[0]])).rowCount, 0);
    disconnectDuringLookup = true;
    await pool.query("DELETE FROM google_calendar_photo_place WHERE asset=$1 AND owner=$2", [photos[2], owner]);
    await processGoogleCalendarPlaces();
    assert.equal(revoked, process.env.GOOGLE_CALENDAR_SHARED_PROJECT === "1" ? 0 : 1);
    assert.equal(comparisons, 2);
    assert.equal((await pool.query("SELECT 1 FROM google_calendar_photo_place WHERE owner=$1", [owner])).rowCount, 0);
    await page.goto(origin + `/photos?photo=${photos[1]}`);
    await page.locator(".photo-caption").getByText(cafe).waitFor();
    await page.goto(origin + "/connected-accounts");
    await page.getByRole("button", { name: "Connect Google Calendar", exact: true }).waitFor();
    if (process.env.GOOGLE_CALENDAR_SHARED_PROJECT === "1") {
      await page.getByText("How 7book uses Calendar data", { exact: true }).tap();
      await page.getByText(/Removing the Google app there can affect other services/).waitFor();
    }
    console.log("Calendar consent, owner-bound state, encrypted credentials, timed venue matching, review and disconnect passed.");
    // A photo reused in a new place-day book still needs to serve the legacy
    // book's review. Both workers must reuse its authorised Calendar day fetch.
    disconnectDuringLookup = false;
    await pool.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [photos[0], {
      "ExifIFD:DateTimeOriginal": "2025:06:01 12:00:00", "ExifIFD:OffsetTimeOriginal": "+10:00",
    }]);
    await pool.query(`INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true))
      ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
    const placeDayBook = await createProject(owner, { title: "Shared Calendar asset" });
    await editLibrary(owner, placeDayBook, { op: "attach", assets: [photos[0]] });
    assert.equal((await pool.query("SELECT 1 FROM place_resolution_input WHERE asset=$1", [photos[0]])).rowCount, 1);
    const newState = new URL(await startGoogleCalendar(owner)).searchParams.get("state")!;
    assert.equal(await connectGoogleCalendar(owner, "fixture-code-2", newState), true);
    const { rows: [sharedConnection] } = await pool.query("SELECT owner,id AS connection,refresh_secret FROM google_calendar_connection WHERE owner=$1", [owner]);
    const beforeLookup = eventQueries;
    const [firstDay, secondDay] = await Promise.all([calendarEventsForDay(sharedConnection, "2025-06-01"), calendarEventsForDay(sharedConnection, "2025-06-01")]);
    assert.deepEqual(firstDay, secondDay);
    assert.equal(eventQueries, beforeLookup + 1);
    await processGoogleCalendarPlaces();
    assert.equal(eventQueries, beforeLookup + 1);
    assert.deepEqual((await pool.query("SELECT state,name FROM google_calendar_photo_place WHERE asset=$1", [photos[0]])).rows, [{ state: "matched", name: cafe }]);
    disconnectDuringLookup = true;
    assert.deepEqual(await calendarEventsForDay(sharedConnection, "2025-06-02"), []);
    assert.equal((await pool.query("SELECT 1 FROM google_calendar_photo_place WHERE owner=$1", [owner])).rowCount, 0);
    console.log("Shared v1/v2 Calendar event lookup, legacy result, and in-flight disconnect passed.");
  } finally { await browser.close(); globalThis.fetch = originalFetch; }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
