import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { orderMemories, summarizeMemory } from "./memory-order";

const memory = (id: string, position: number, day: string, place = "Museum", coordinates?: { latitude: number; longitude: number }) => ({
  id, position, place_id: place, start_date: day, end_date: day, date_confirmed: true, location: place, location_confirmed: true,
  latitude: coordinates?.latitude ?? null, longitude: coordinates?.longitude ?? null,
});
const captured = (capture?: string, point?: { latitude: number; longitude: number }) => normalizeMetadata({
  "ExifIFD:DateTimeOriginal": capture, "Composite:GPSLatitude": point?.latitude, "Composite:GPSLongitude": point?.longitude,
});

test("oldest first uses place-day dates and capture time only within the same day", () => {
  const memories = [memory("latest", 1, "2025-01-13"), memory("second", 2, "2025-01-12"), memory("first", 3, "2025-01-12"), memory("earliest", 4, "2025-01-10")];
  const evidence = new Map([
    ["first", [captured("2025-01-12T09:30:00+11:00"), captured("2025-01-05T09:00:00+11:00")]],
    ["second", [captured("2025-01-12T11:00:00+11:00")]],
  ]);
  assert.deepEqual(orderMemories(memories, evidence, { kind: "date" }).map(({ memory }) => memory.id), ["earliest", "first", "second", "latest"]);
  assert.deepEqual(orderMemories(memories, evidence, { kind: "manual" }).map(({ memory }) => memory.id), ["latest", "second", "first", "earliest"]);
  assert.equal(summarizeMemory(memories[2], evidence.get("first")!).day, "2025-01-12");
});

test("distance uses the chosen canonical place instead of conflicting photo GPS", () => {
  const near = { latitude: -37.8136, longitude: 144.9631 };
  const far = { latitude: -33.8688, longitude: 151.2093 };
  const a = memory("near", 3, "2025-01-02", "Museum", near);
  const b = memory("far", 1, "2025-01-03", "Gallery", far);
  const privatePlace = memory("private", 2, "2025-01-03", "Home");
  const evidence = new Map([[a.id, [captured(), captured(undefined, far)]], [b.id, [captured(undefined, near)]],
    [privatePlace.id, [captured(undefined, near), captured(undefined, far)]]]);
  const sorted = orderMemories([b, privatePlace, a], evidence, { kind: "distance", origin: { ...near, label: "Melbourne" } });
  assert.deepEqual(sorted.map(({ memory }) => memory.id), ["near", "far", "private"]);
  assert.deepEqual(sorted.map(({ distance }) => distance === null ? null : Math.round(distance)), [0, 713, null]);
  assert.equal(sorted[0].inferred, false);
  assert.deepEqual(summarizeMemory(a, evidence.get(a.id)!).place, near);
  assert.equal(summarizeMemory(privatePlace, evidence.get(privatePlace.id)!).place, null);
  assert.equal(summarizeMemory(privatePlace, []).location, "Home");
});

test("repeated places on different days stay separate and do not reorder neighbours", () => {
  const first = memory("morning", 1, "2025-01-03", "St Kilda Foreshore");
  const middle = memory("stairs", 2, "2025-01-04", "1000 Steps");
  const returning = memory("return", 3, "2025-01-05", "St Kilda Foreshore");
  const ordered = orderMemories([returning, middle, first], new Map(), { kind: "date" });
  assert.deepEqual(ordered.map(({ memory }) => memory.id), ["morning", "stairs", "return"]);
  assert.deepEqual(ordered.map(({ location }) => location), ["St Kilda Foreshore", "1000 Steps", "St Kilda Foreshore"]);
});
