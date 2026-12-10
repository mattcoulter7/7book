import assert from "node:assert/strict";
import { test } from "node:test";
import { interpret } from "./index";

test("grouping requires capture time and location independently", () => {
  const place = { "Composite:GPSLatitude": -33.87, "Composite:GPSLongitude": 151.21 };
  const time = { "ExifIFD:DateTimeOriginal": "2025:01:16 17:20:00", "ExifIFD:OffsetTimeOriginal": "+11:00" };
  const locations = interpret(place, {}, "Australia/Sydney", true);
  const times = interpret(time, {}, "Australia/Sydney", true);
  assert.equal(locations.capture, null);
  assert.deepEqual(locations.reasons, ["Missing capture time"]);
  assert.equal(times.capture, null);
  assert.deepEqual(times.reasons, ["Missing location"]);
  assert.equal(interpret({ ...place, ...time }, {}, "Australia/Sydney", false).capture?.at, Date.parse("2025-01-16T06:20:00Z"));
});
