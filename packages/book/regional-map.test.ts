import assert from "node:assert/strict";
import { test } from "node:test";
import { mapBounds, mapPlaces, regionalMap } from "./regional-map";

test("Melbourne map frames the city, draws licensed roads and labels, and offers real places", () => {
  const map = regionalMap([{ longitude: 144.963, latitude: -37.814 }, { longitude: 144.985, latitude: -37.87 }]);
  assert.ok(map?.local);
  assert.ok(map.width < 1);
  assert.ok(map.shapes.some((path) => path.stroke));
  assert.ok(mapPlaces("St Kilda").length > 0);
  assert.match(map.attribution, /Vicmap/);
});

test("single pins and antimeridian trips fit without world zoom", () => {
  assert.equal(mapBounds([{ longitude: 144.96, latitude: -37.81 }])?.width, .16);
  const antimeridian = mapBounds([{ longitude: 179.8, latitude: 67 }, { longitude: -179.8, latitude: 68 }]);
  assert.ok(antimeridian && antimeridian.width < 1);
  assert.ok(Math.abs(antimeridian.centre[0]) > 179);
  assert.equal(mapBounds([]), null);
});
