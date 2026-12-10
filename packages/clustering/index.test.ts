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

test("daylight-saving gaps and folds need explicit confirmation, while EXIF offsets are preserved", () => {
  const place = { "Composite:GPSLatitude": -37.81, "Composite:GPSLongitude": 144.96 };
  const at = (wall: string, offset?: string) => ({
    ...place, "ExifIFD:DateTimeOriginal": wall, "ExifIFD:OffsetTimeOriginal": offset,
  });
  for (const wall of ["2026:04:05 02:30:00", "2026:10:04 02:30:00"]) {
    assert.equal(interpret(at(wall), {}, "Australia/Melbourne", true).capture, null);
  }
  const explicit = at("2026:04:05 02:30:00", "+11:00");
  assert.equal(interpret(explicit, {}, "America/New_York", true).at, Date.parse("2026-04-04T15:30:00Z"));
  assert.deepEqual(interpret(at("2026:04:06 14:00:00"), {}, "Invalid/Zone", true).reasons, ["Choose a valid camera timezone"]);
});
