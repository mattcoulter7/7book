import assert from "node:assert/strict";
import { test } from "node:test";
import { insidePhotoSearchArea } from "./photo-search";
import type { SearchArea } from "@7book/contracts/photo-search";

test("photo area search covers boundaries, polygon holes and the antimeridian", () => {
  const area: SearchArea = { latitude: 0, longitude: 180, radius: 1, boundary: {
    bounds: [-2, 2, 178, -178], polygons: [[
      [[178, -2], [-178, -2], [-178, 2], [178, 2], [178, -2]],
      [[179.5, -.5], [-179.5, -.5], [-179.5, .5], [179.5, .5], [179.5, -.5]],
    ]],
  } };
  assert.ok(insidePhotoSearchArea({ latitude: 1, longitude: -179 }, area));
  assert.ok(insidePhotoSearchArea({ latitude: -2, longitude: 179 }, area));
  assert.ok(!insidePhotoSearchArea({ latitude: 0, longitude: 180 }, area));
  assert.ok(!insidePhotoSearchArea({ latitude: 1, longitude: 0 }, area));
  assert.ok(insidePhotoSearchArea({ latitude: 0, longitude: -179.995 }, { latitude: 0, longitude: 179.995, radius: 2 }));
  assert.ok(!insidePhotoSearchArea({ latitude: 0, longitude: -179.995 }, { latitude: 0, longitude: 179.995, radius: .5 }));
});
