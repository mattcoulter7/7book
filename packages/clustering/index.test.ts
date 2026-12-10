import assert from "node:assert/strict";
import { test } from "node:test";
import { interpret } from "./index";

test("grouping requires capture time and location independently", () => {
  const place = { "Composite:GPSLatitude": -33.87, "Composite:GPSLongitude": 151.21 };
  const time = { "ExifIFD:DateTimeOriginal": "2025:01:16 17:20:00", "ExifIFD:OffsetTimeOriginal": "+11:00" };
  const locations = interpret(place, {});
  const times = interpret(time, {});
  assert.equal(locations.capture, null);
  assert.deepEqual(locations.reasons, ["Missing capture time"]);
  assert.equal(times.capture, null);
  assert.deepEqual(times.reasons, ["Missing location"]);
  assert.equal(interpret({ ...place, ...time }, {}).capture?.at, Date.parse("2025-01-16T06:20:00Z"));
});

test("GPS supplies the capture zone and explicit offsets resolve daylight-saving folds", () => {
  const place = { "Composite:GPSLatitude": -37.81, "Composite:GPSLongitude": 144.96 };
  const at = (wall: string, offset?: string) => ({
    ...place, "ExifIFD:DateTimeOriginal": wall, "ExifIFD:OffsetTimeOriginal": offset,
  });
  for (const wall of ["2026:04:05 02:30:00", "2026:10:04 02:30:00"]) {
    assert.equal(interpret(at(wall), {}).capture, null);
  }
  const explicit = at("2026:04:05 02:30:00", "+11:00");
  assert.equal(interpret(explicit, {}).at, Date.parse("2026-04-04T15:30:00Z"));
  assert.equal(interpret(at("2026:04:06 14:00:00"), {}).at, Date.parse("2026-04-06T04:00:00Z"));
  const beforeMidnight = interpret({ ...at("2026:04:06 01:00:00"), "Composite:GPSDateTime": "2026:04:05 15:00:00Z" }, {});
  assert.equal(beforeMidnight.capture?.day, "2026-04-06");
  assert.equal(beforeMidnight.at, Date.parse("2026-04-05T15:00:00Z"));
});
