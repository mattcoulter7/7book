import assert from "node:assert/strict";
import { test } from "node:test";
import { placeFromReverseResult } from "./photo-place";

test("coordinate lookup preserves venue names and never treats a street address as a venue", () => {
  const address = { city: "Queenstown", road: "Rees Street", house_number: "2" };
  assert.equal(placeFromReverseResult({
    name: "Patagonia Chocolates", category: "shop", type: "chocolate", display_name: "2 Rees Street, Queenstown", address,
  })?.name, "Patagonia Chocolates");
  assert.deepEqual(placeFromReverseResult({
    name: "2 Rees Street", category: "shop", type: "chocolate", display_name: "2 Rees Street, Queenstown", address,
  }), { name: "Queenstown", locality: "Queenstown", specific: false, address: "2 Rees Street, Queenstown", regions: ["Queenstown"] });
  assert.equal(placeFromReverseResult({
    category: "building", type: "house", name: "2 Rees Street", display_name: "2 Rees Street, Queenstown", address,
  })?.specific, false);
});
