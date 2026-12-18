import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMetadata } from "../clustering/metadata";
import { compareVenues, venuePairKey } from "../clustering/venue";
import { layoutBook } from "../book/layout";
import { staticMapRequest } from "./book-map-artwork";
import type { Story } from "../book/types";

const story: Story = { id: "fixture", title: "Melbourne", description: "", location: "Melbourne", dates: "2025-01-01", accent: 0,
  hero: null, coordinates: { latitude: -37.81, longitude: 144.96 }, photos: [] };

test("detailed map request covers a facing spread and preserves its Web Mercator projection", () => {
  const scene = layoutBook("Map", 1, [story], true, false);
  const maps = scene.pages.filter(({ mapSource }) => mapSource);
  assert.equal(maps.length, 2);
  const request = staticMapRequest(scene)!;
  assert.ok(request.width <= 4096 && request.height <= 4096);
  assert.ok(Math.abs(request.width / request.height - 2 * scene.width / scene.height) < .01);
  assert.equal(request.query.get("scaleFactor"), "2");
  const view = maps[0].mapSource!.view!;
  const zoom = Number(request.query.get("zoom"));
  const pxPerRadian = 512 * 2 ** zoom / (2 * Math.PI);
  assert.ok(Math.abs(pxPerRadian * scene.width * 4 / request.width - view.scale) / view.scale < 1e-6);
  assert.equal(staticMapRequest({ ...scene, revision: 2 })!.key, request.key);
});

test("migrated places retain reviewed relationships without an active Google ID", () => {
  const a = normalizeMetadata({}, { googlePlaceId: null, placeIdentity: "legacy-a", placeLabel: "Cafe", placeDetails: { latitude: -37.8, longitude: 144.9 } });
  const b = normalizeMetadata({}, { googlePlaceId: null, placeIdentity: "legacy-b", placeLabel: "Other label" });
  assert.equal(a.googlePlaceId, null);
  assert.ok(a.venuePoint);
  assert.equal(compareVenues(a, b, new Map([[venuePairKey("legacy-a", "legacy-b"), "same"]])), "same");
});
