import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMetadata } from "./metadata";
import { parseSidecar } from "../domain/metadata";

test("explicit EXIF and QuickTime offsets, date-only precision and metadata conflicts remain distinguishable", () => {
  const meta = normalizeMetadata({
    "ExifIFD:DateTimeOriginal": "2025:01:16 17:20:00", "ExifIFD:OffsetTimeOriginal": "+11:00",
    "ExifIFD:SubSecTimeOriginal": "123", "CreationTime": "2099:01:01 00:00:00",
  });
  assert.equal(meta.instant, "2025-01-16T06:20:00.123Z");
  assert.equal(normalizeMetadata({ "Keys:CreationDate": "2025:01:16 17:20:00+11:00" }).instant, "2025-01-16T06:20:00.000Z");
  const matching = normalizeMetadata({
    "ExifIFD:DateTimeOriginal": "2025:01:16 17:20:00",
    "XMP-exif:DateTimeOriginal": "2025-01-16T17:20:00+11:00",
  });
  assert.equal(matching.instant, "2025-01-16T06:20:00.000Z");
  assert.equal(matching.offset, "+11:00");
  const day = normalizeMetadata({ "IPTC:DateCreated": "2025:01:16" });
  assert.equal(day.precision, "day");
  assert.equal(day.instant, null);
  assert.equal(normalizeMetadata({ "ExifIFD:DateTimeOriginal": "2025:02:30 11:45:00" }).localDate, null);
  const sidecar = parseSidecar("beach.jpg.json", JSON.stringify({ title: "beach.jpg",
    photoTakenTime: { timestamp: "1737000000" }, creationTime: { timestamp: "2000000000" }, geoData: { latitude: 0, longitude: 145 } }));
  assert.equal(sidecar.capture, new Date(1737000000 * 1000).toISOString());
  assert.equal(sidecar.latitude, 0);
  const conflict = normalizeMetadata({ "ExifIFD:DateTimeOriginal": "2025:01:15 17:20:00",
    "ExifIFD:OffsetTimeOriginal": "+11:00", "7book:Sidecars": { example: sidecar } });
  assert.equal(conflict.dateConflict, true);
  assert.equal(normalizeMetadata({ "File:FileModifyDate": "2020:02:10 00:00:00" }).precision, "unknown");
});

test("XMP sidecar extraction accepts only bounded capture tags and excludes external entities", () => {
  const result = parseSidecar("beach.xmp", '<rdf:Description exif:DateTimeOriginal="2025-01-16T17:20:00+11:00" exif:GPSLatitude="37,30S" exif:GPSLongitude="145,15E"/>');
  assert.equal(result.capture, "2025-01-16T17:20:00+11:00");
  assert.equal(result.latitude, -37.5);
  assert.equal(result.longitude, 145.25);
  assert.throws(() => parseSidecar("beach.xmp", "<!DOCTYPE photo>"));
});
