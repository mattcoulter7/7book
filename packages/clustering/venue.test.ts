import test from "node:test";
import assert from "node:assert/strict";
import { comparePlaceDetails, compareVenues, venuePairKey } from "./venue";

const garden = { id: "garden", label: "Royal Botanic Gardens", address: "Birdwood Ave, Melbourne", point: { latitude: -37.83, longitude: 144.98 } };

test("Place Details distinguishes a refreshed ID, duplicate listing and different storefront", () => {
  assert.equal(comparePlaceDetails(garden, { ...garden, address: "" }), "same");
  assert.equal(comparePlaceDetails(garden, { ...garden, id: "garden-alias", label: "Róyal Botanic Gardens" }), "same");
  assert.equal(comparePlaceDetails(garden, { ...garden, id: "garden-gate", address: "Anderson St",
    point: { latitude: -37.834, longitude: 144.98 } }), "uncertain");
  assert.equal(comparePlaceDetails(garden, { id: "shop", label: "Milksha", address: "18 Swanston St",
    point: { latitude: -37.82, longitude: 144.98 } }), "different");
});

test("two pin coordinates at the same named venue cannot override the place identity check", () => {
  const a = { googlePlaceId: "north", label: garden.label, place: garden.point };
  const b = { ...a, googlePlaceId: "south", place: { latitude: -37.835, longitude: 144.98 } };
  assert.equal(compareVenues(a, b), "uncertain");
  assert.equal(compareVenues(a, b, new Map([[venuePairKey("north", "south"), "same"]])), "same");
});
