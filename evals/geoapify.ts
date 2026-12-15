import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@7book/db";
import { placesAtPin, searchGeoapify } from "@7book/domain/geoapify";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/wave31_ux");
  process.env.GEOAPIFY_API_KEY = "fixture-no-live-requests";
  process.env.GEOAPIFY_DAILY_LIMIT = "2";
  await pool.query("TRUNCATE geoapify_usage, geoapify_cache");
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.geoapify.com");
    assert.equal(url.searchParams.has("filter"), url.pathname === "/v2/places");
    calls++;
    const place = { name: "Fixture Brooklyn Park", city: "New York", country: "United States",
      lat: 40.691, lon: -73.99, categories: ["leisure.park"] };
    if (url.pathname === "/v2/places") return Response.json({ features: [{ properties: place }] });
    assert.equal(url.pathname, "/v1/geocode/autocomplete");
    return Response.json({ results: [{ ...place, result_type: "amenity" }] });
  };
  try {
    const query = "Brooklyn park " + randomUUID();
    const search = () => searchGeoapify(query, undefined, undefined, true, true);
    const results = await Promise.all([search(), search(), search()]);
    assert.equal(calls, 1);
    assert.ok(results.every(([place]) => place.placeLabel === "Fixture Brooklyn Park" && place.longitude === -73.99));
    const pin = { latitude: 40.691001, longitude: -73.99 };
    const [nearby] = await placesAtPin(pin, undefined, true);
    assert.ok(nearby.specific);
    assert.equal(nearby.placeLabel, "Fixture Brooklyn Park");
    await placesAtPin({ ...pin, latitude: 40.6910011 }, undefined, true);
    await assert.rejects(searchGeoapify("another lookup", undefined, undefined, true, true), { code: "PLACE_LIMIT" });
    assert.equal((await search())[0].placeLabel, "Fixture Brooklyn Park");
    assert.equal(calls, 2);
    console.log("Geoapify worldwide search, concurrent deduplication, shared pin caching, and quota exhaustion passed.");
  } finally {
    globalThis.fetch = original;
    await pool.query("TRUNCATE geoapify_usage, geoapify_cache");
  }
}
main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
