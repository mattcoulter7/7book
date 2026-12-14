import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { calendarCandidates, calendarWindow } from "./calendar-place-evidence";
import { primaryTripRegion, rankMemoryPlaces, type PlaceEvidence } from "./memory-order";

test("Calendar only uses timed events and keeps the overlapping event for a repeated venue", () => {
  const photo = normalizeMetadata({ "ExifIFD:DateTimeOriginal": "2025:06:01 12:00:00", "ExifIFD:OffsetTimeOriginal": "+10:00" });
  const window = calendarWindow(photo)!;
  assert.equal(window.explicit, "2025-06-01T02:00:00.000Z");
  const events = calendarCandidates([
    { summary: "Brunch", location: "Garden Cafe", start: { dateTime: "2025-06-01T11:30:00+10:00" }, end: { dateTime: "2025-06-01T12:30:00+10:00" } },
    { summary: "Coffee", location: "Garden Cafe", start: { dateTime: "2025-06-01T12:04:00+10:00" }, end: { dateTime: "2025-06-01T12:34:00+10:00" } },
    { status: "cancelled", location: "Theater", start: { dateTime: "2025-06-01T11:30:00+10:00" }, end: { dateTime: "2025-06-01T12:30:00+10:00" } },
    { location: "Museum" },
  ], window, photo.localDateTime);
  assert.equal(events.length, 1);
  assert.equal(events[0].inside, true);
  assert.equal(events[0].scene, "cafe or restaurant");
});

test("date-only captures and ambiguous daylight-saving folds leave the Calendar place unresolved", () => {
  assert.equal(calendarWindow(normalizeMetadata({ "ExifIFD:DateTimeOriginal": "2025:03:01" })), null);
  const fold = normalizeMetadata({ "ExifIFD:DateTimeOriginal": "2025:11:02 01:30:00" });
  assert.equal(calendarWindow(fold, "America/New_York"), null);
  assert.deepEqual(calendarCandidates([{ location: "Gallery", start: { dateTime: "2025-11-02T00:00:00-04:00", timeZone: "America/New_York" },
    end: { dateTime: "2025-11-02T03:00:00-05:00" } }], calendarWindow(fold)!, fold.localDateTime), []);
});

test("place counts rank venues, and trip naming prefers the smallest well-represented region", () => {
  const base = normalizeMetadata({});
  const atVenue = (name: string, latitude: number, locality: string): PlaceEvidence => ({ ...base,
    calendarPlace: { name, point: { latitude, longitude: 144.14 }, regions: [locality, "Hepburn Shire", "Victoria", "Australia"] } });
  const garden = atVenue("Wombat Hill Botanic Gardens", -37.346, "Daylesford");
  const lake = atVenue("Lake Daylesford", -37.351, "Daylesford");
  const spa = atVenue("Hepburn Bathhouse", -37.315, "Hepburn Springs");
  const drive = { ...base, place: { latitude: -37.7, longitude: 144.9 } };
  const photos = [garden, garden, garden, lake, lake, spa, drive];
  assert.deepEqual(rankMemoryPlaces(photos).slice(0, 2).map(({ name, photos }) => [name, photos]),
    [["Wombat Hill Botanic Gardens", 3], ["Lake Daylesford", 2]]);
  assert.equal(primaryTripRegion(photos), "Trip to Daylesford");
  assert.equal(primaryTripRegion([garden, spa]), "Trip to Hepburn Shire");
  assert.equal(primaryTripRegion([garden, drive, drive, drive]), null);
});
