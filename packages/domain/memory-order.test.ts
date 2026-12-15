import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { orderMemories, summarizeMemory } from "./memory-order";

const memory = (id: string, position: number, start_date: string | null = null) => ({
  id, position, start_date, end_date: null, date_confirmed: false, location: "", location_confirmed: false, latitude: null, longitude: null,
});
const captured = (capture?: string, point?: { latitude: number; longitude: number }) => normalizeMetadata({
  "ExifIFD:DateTimeOriginal": capture, "Composite:GPSLatitude": point?.latitude, "Composite:GPSLongitude": point?.longitude,
});

test("oldest first uses photo evidence and puts unknown dates last", () => {
  const memories = [memory("unknown", 1), memory("second", 2), memory("first", 3), memory("earliest", 4, "2025-01-10")];
  const evidence = new Map([
    ["first", [captured("2025-01-12T09:30:00+11:00"), captured()]],
    ["second", [captured("2025-01-12T11:00:00+11:00")]],
  ]);
  assert.deepEqual(orderMemories(memories, evidence, { kind: "date" }).map(({ memory }) => memory.id), ["earliest", "first", "second", "unknown"]);
  assert.deepEqual(orderMemories(memories, evidence, { kind: "manual" }).map(({ memory }) => memory.id), ["unknown", "second", "first", "earliest"]);
  assert.equal(summarizeMemory({ ...memories[2], date_confirmed: true }, evidence.get("first")!).day, null);
});

test("a single geotag establishes an inferred location and conflicting locations stay unknown", () => {
  const near = { latitude: -37.8136, longitude: 144.9631 };
  const far = { latitude: -33.8688, longitude: 151.2093 };
  const a = memory("near", 3);
  const b = memory("far", 1);
  const conflict = memory("conflict", 2);
  const evidence = new Map([[a.id, [captured(), captured(undefined, near)]], [b.id, [captured(undefined, far)]],
    [conflict.id, [captured(undefined, near), captured(undefined, far)]]]);
  const sorted = orderMemories([b, conflict, a], evidence, { kind: "distance", origin: { ...near, label: "Melbourne" } });
  assert.deepEqual(sorted.map(({ memory }) => memory.id), ["near", "far", "conflict"]);
  assert.deepEqual(sorted.map(({ distance }) => distance === null ? null : Math.round(distance)), [0, 713, null]);
  assert.equal(sorted[0].inferred, true);
  assert.deepEqual(summarizeMemory({ ...a, location_confirmed: true, ...far }, evidence.get(a.id)!).place, far);
  assert.equal(summarizeMemory({ ...a, location_confirmed: true }, evidence.get(a.id)!).place, null);
  assert.equal(summarizeMemory({ ...a, location: "Mornington Peninsula" }, []).location, "Mornington Peninsula");
});

test("a Melbourne trip spans different suburbs even when their saved hierarchy only shares the state", () => {
  const stKilda = { ...memory("foreshore", 1), trip: "weekend", location: "St Kilda Foreshore", location_confirmed: true,
    latitude: -37.8678, longitude: 144.9748, place_regions: ["St Kilda", "City of Port Phillip", "Victoria", "Australia"] };
  const steps = { ...memory("stairs", 2), trip: "weekend", location: "1000 Steps", location_confirmed: true,
    latitude: -37.8895, longitude: 145.3163, place_regions: ["Ferntree Gully", "City of Knox", "Victoria", "Australia"] };
  const unlabeled = { ...memory("unlabeled", 3), trip: "weekend", location: "Untitled outing" };
  const trip = orderMemories([stKilda, steps, unlabeled], new Map(), { kind: "manual" });
  assert.deepEqual(trip.map(({ tripName }) => tripName), ["Trip to Melbourne", "Trip to Melbourne", "Trip to Melbourne"]);
  assert.deepEqual(trip.slice(0, 2).map(({ location }) => location), ["St Kilda Foreshore", "1000 Steps"]);
});
