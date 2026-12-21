import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMetadata } from "./metadata";
import { matchPhotoSidecars, parseSidecar } from "../domain/metadata";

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

test("Takeout filenames preserve the duplicate index when the JSON title uses the original name", () => {
  const filename = "IMG_8673.JPG";
  const photos = [{ filename, asset: "original" }, { filename: "IMG_8673(1).JPG", asset: "numbered" }];
  const sidecars = ["IMG_8673.JPG.json", "IMG_8673.JPG.supplemental-metadata.json", "IMG_8673.JPG(1).json",
    "IMG_8673.JPG.supplemental-metadata(1).json", "IMG_8673(1).JPG.supplemental-metadata.json"]
    .map((name) => ({ filename: name, title: filename }));
  assert.deepEqual([...matchPhotoSidecars(photos, sidecars).values()], ["original", "original", "numbered", "numbered", "numbered"]);
  assert.equal(matchPhotoSidecars(photos.slice(0, 1), sidecars).get(sidecars[2].filename), null);
});

test("clipped Takeout names use a matching title to resolve collisions and leave ambiguous matches alone", () => {
  const prefix = "x".repeat(46);
  const filename = prefix + "-a.jpg";
  const photos = [{ filename, asset: "a" }, { filename: prefix + "-b.jpg", asset: "b" }];
  const clipped = prefix + ".json";
  assert.equal(matchPhotoSidecars(photos, [{ filename: clipped }]).get(clipped), null);
  assert.equal(matchPhotoSidecars(photos.slice(0, 1), [{ filename: clipped }]).get(clipped), null);
  assert.equal(matchPhotoSidecars(photos, [{ filename: clipped, title: filename }]).get(clipped), "a");
  assert.equal(matchPhotoSidecars(photos.slice(1), [{ filename: clipped, title: filename }]).get(clipped), null);
  const short = "x".repeat(38) + ".jpg";
  const suffix = short + ".sup(2).json";
  assert.equal(matchPhotoSidecars([{ filename: short.replace(".jpg", "(2).jpg"), asset: "a" }],
    [{ filename: suffix, title: short }]).get(suffix), "a");
});

test("Takeout accepts useful capture evidence and rejects album, download-only and malformed JSON", () => {
  const text = JSON.stringify({ photoTakenTime: { timestamp: "1789372800" }, creationTime: { timestamp: "1796900000" } });
  const sidecar = parseSidecar("IMG_8673.JPG.supplemental-metadata.json", "\uFEFF" + text);
  assert.equal(sidecar.capture, new Date(1789372800 * 1000).toISOString());
  assert.throws(() => parseSidecar("metadata.json", '{"title":"Album","date":{"timestamp":"1796900000"}}'));
  assert.throws(() => parseSidecar("photo.jpg.json", '{"creationTime":{"timestamp":"1796900000"}}'));
  assert.throws(() => parseSidecar("photo.jpg.json", '{"photoTakenTime":{"timestamp":""},"geoData":{"latitude":"","longitude":145}}'));
  assert.throws(() => parseSidecar("photo.jpg.json", "{"));
  const raw = { "7book:Sidecars": { first: sidecar, second: sidecar }, "7book:Corrections": { day: "2026-09-25" } };
  const metadata = normalizeMetadata(raw);
  assert.equal(metadata.times.length, 1);
  assert.equal(metadata.localDate, "2026-09-25");
  assert.equal(metadata.dateSource, "Your correction");
});

test("Takeout uses the local capture day when the photo has a reliable location", () => {
  const capture = "2026-09-14T21:00:00.000Z";
  const location = { latitude: -37.8, longitude: 144.9 };
  const sidecar = { source: "Google Photos", capture };
  const raw = { "7book:Sidecars": { date: sidecar, gps: { source: "Google Photos", ...location } } };
  const meta = normalizeMetadata(raw);
  assert.equal(meta.localDate, "2026-09-15");
  assert.equal(meta.instant, capture);
  assert.equal(meta.offset, "+10:00");
  assert.equal(meta.inferredZone, "Australia/Melbourne");
  assert.equal(normalizeMetadata({ "7book:Sidecars": { date: sidecar } }).localDate, "2026-09-14");
});

test("GPS supplies the capture zone and explicit offsets resolve daylight-saving folds", () => {
  const place = { "Composite:GPSLatitude": -37.81, "Composite:GPSLongitude": 144.96 };
  const at = (wall: string, offset?: string) => ({
    ...place, "ExifIFD:DateTimeOriginal": wall, "ExifIFD:OffsetTimeOriginal": offset,
  });
  for (const wall of ["2026:04:05 02:30:00", "2026:10:04 02:30:00"]) {
    assert.equal(normalizeMetadata(at(wall)).instant, null);
  }
  const explicit = at("2026:04:05 02:30:00", "+11:00");
  assert.equal(Date.parse(normalizeMetadata(explicit).instant!), Date.parse("2026-04-04T15:30:00Z"));
  assert.equal(Date.parse(normalizeMetadata(at("2026:04:06 14:00:00")).instant!), Date.parse("2026-04-06T04:00:00Z"));
  const beforeMidnight = normalizeMetadata({ ...at("2026:04:06 01:00:00"), "Composite:GPSDateTime": "2026:04:05 15:00:00Z" });
  assert.equal(beforeMidnight.localDate, "2026-04-06");
  assert.equal(Date.parse(beforeMidnight.instant!), Date.parse("2026-04-05T15:00:00Z"));
});
