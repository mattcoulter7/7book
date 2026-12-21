import assert from "node:assert/strict";
import test from "node:test";
import { placeDayKey, reliableCapture } from "./place-day";

test("the 39-photo batch yields three place-days and preserves independent return visits", () => {
  const saturday = "2025-02-01";
  const sunday = "2025-02-02";
  const placements = [
    ...Array.from({ length: 16 }, () => ({ place: "museum", day: saturday })),
    ...Array.from({ length: 3 }, () => ({ place: null, day: saturday })),
    ...Array.from({ length: 11 }, () => ({ place: "cafe", day: saturday })),
    ...Array.from({ length: 5 }, () => ({ place: "museum", day: saturday })),
    ...Array.from({ length: 4 }, () => ({ place: "museum", day: sunday })),
  ];
  const keys = placements.map(({ place, day }) => placeDayKey(place, day));
  assert.equal(keys.filter(Boolean).length, 36);
  assert.equal(new Set(keys.filter(Boolean)).size, 3);
  assert.equal(keys[0], keys[30]);
  assert.notEqual(keys[0], keys[38]);
  assert.notEqual(placeDayKey("cafe", sunday), placeDayKey("cafe", saturday));
  assert.equal(placeDayKey("cafe", null), null);
});

test("capture day can be known without a clock; a conflicting or UTC-only day is not invented", () => {
  assert.deepEqual(reliableCapture({ "ExifIFD:DateTimeOriginal": "2025:02:01" }).day, "2025-02-01");
  assert.equal(reliableCapture({ "ExifIFD:DateTimeOriginal": "2025:02:01" }).instant, null);
  assert.equal(reliableCapture({}).day, null);
  assert.equal(reliableCapture({ "Composite:GPSDateTime": "2025:02:01 23:59:00" }).day, null);
  assert.equal(reliableCapture({ "ExifIFD:DateTimeOriginal": "2025:02:01 10:00:00", "XMP-exif:DateTimeOriginal": "2025:02:02 10:00:00" }).day, null);
});

test("UTC sidecars need reliable geography, and a daylight-saving fold preserves the day without inventing an instant", () => {
  const sydney = { "Composite:GPSLatitude": -33.86, "Composite:GPSLongitude": 151.21 };
  const gps = reliableCapture({ ...sydney, "Composite:GPSDateTime": "2025:02:01 23:59:00" });
  assert.equal(gps.day, "2025-02-02");
  assert.equal(gps.localTime, "2025-02-02T10:59:00");
  const takeout = { "7book:Sidecars": { fixture: { source: "Google Photos", capture: "2025-02-01T23:59:00Z", latitude: 51.5, longitude: -.12 } } };
  assert.equal(reliableCapture(takeout).day, "2025-02-01");
  assert.equal(reliableCapture({ ...takeout, ...sydney }).day, null);
  const absent = { "7book:Sidecars": { fixture: { source: "Google Photos", capture: "2025-02-01T23:59:00Z" } } };
  assert.equal(reliableCapture(absent).day, null);
  const fold = reliableCapture({ ...sydney, "ExifIFD:DateTimeOriginal": "2025:04:06 02:30:00" });
  assert.equal(fold.day, "2025-04-06");
  assert.equal(fold.instant, null);
  const first = reliableCapture({ ...sydney, "ExifIFD:DateTimeOriginal": "2025:04:06 02:30:00", "ExifIFD:OffsetTimeOriginal": "+11:00" });
  const second = reliableCapture({ ...sydney, "ExifIFD:DateTimeOriginal": "2025:04:06 02:30:00", "ExifIFD:OffsetTimeOriginal": "+10:00" });
  assert.equal(first.day, second.day);
  assert.equal(Date.parse(second.instant!) - Date.parse(first.instant!), 3_600_000);
});
