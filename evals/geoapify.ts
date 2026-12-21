import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@7book/db";
import { placesAtPin, searchGeoapify } from "@7book/domain/geoapify";
import { geoapifyPlaceProvider } from "@7book/domain/place-providers";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/wave31_ux");
  process.env.GEOAPIFY_API_KEY = "fixture-no-live-requests";
  process.env.GEOAPIFY_DAILY_LIMIT = "2";
  process.env.SEVEN_V2_PUBLIC_LOOKUP = "1";
  await pool.query("TRUNCATE geoapify_usage, geoapify_cache");
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.geoapify.com");
    assert.equal(url.searchParams.has("filter"), url.pathname === "/v2/places");
    calls++;
    const place = { name: "Fixture Brooklyn Park", city: "New York", country: "United States",
      lat: 40.691, lon: -73.99, categories: ["leisure.park"], place_id: "fixture-brooklyn-park" };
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
    process.env.GEOAPIFY_DAILY_LIMIT = "4";
    const owners = [randomUUID(), randomUUID()];
    for (const owner of owners) await pool.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'geoapify-fixture',$1::uuid::text,'Provider fixture',true)", [owner]);
    const resolve = (owner: string) => geoapifyPlaceProvider.lookup({ owner, point: pin, sign: "Fixture Brooklyn Park" }, new AbortController().signal);
    const [candidate] = await resolve(owners[0]);
    assert.equal(candidate.id, "geoapify:fixture-brooklyn-park");
    assert.deepEqual(candidate.point, { latitude: 40.691, longitude: -73.99 });
    assert.deepEqual(await resolve(owners[0]), [candidate]);
    assert.equal(calls, 3);
    assert.deepEqual(await resolve(owners[1]), [candidate]);
    assert.equal(calls, 4);
    assert.equal((await pool.query("SELECT count(*)::int FROM geoapify_cache WHERE owner=ANY($1::uuid[])", [owners])).rows[0].count, 2);
    console.log("Geoapify worldwide search, concurrent deduplication, shared pin caching, and quota exhaustion passed.");
  } finally {
    globalThis.fetch = original;
    await pool.query("TRUNCATE geoapify_usage, geoapify_cache");
  }
}
main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
