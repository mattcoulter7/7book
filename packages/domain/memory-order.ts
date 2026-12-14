import { z } from "zod";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import type { Tx } from "@7book/db";

export const memoryOrder = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("date") }),
  z.object({ kind: z.literal("manual") }),
  z.object({ kind: z.literal("distance"), origin: z.object({
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), label: z.string().trim().max(100),
  }) }),
]);
export type MemoryOrder = z.infer<typeof memoryOrder>;
export type MemoryPosition = {
  id: string; position: number; start_date: string | null; end_date: string | null; date_confirmed: boolean;
  location: string; location_confirmed: boolean; latitude: number | null; longitude: number | null;
  trip?: string | null;
};
type Evidence = ReturnType<typeof normalizeMetadata>;

export async function memoryEvidence(tx: Tx, project: string, memory?: string) {
  const { rows } = await tx.query<{ memory: string; raw: RawMetadata | null; overrides: RawMetadata }>(`SELECT ma.memory,md.raw,pa.overrides
    FROM memory_asset ma JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
    JOIN asset a ON a.id=ma.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    LEFT JOIN asset_metadata md ON md.asset=a.id
    WHERE ma.project=$1 AND NOT ma.excluded AND ($2::uuid IS NULL OR ma.memory=$2) ORDER BY ma.asset`, [project, memory ?? null]);
  return Map.groupBy(rows.map(({ memory, raw, overrides }) => ({ memory, ...normalizeMetadata(raw ?? {}, overrides) })), (row) => row.memory);
}

export function summarizeMemory(memory: MemoryPosition, evidence: Evidence[]) {
  const dates = evidence.filter(({ localDate, dateConflict }) => localDate && !dateConflict);
  const observedDays = dates.flatMap(({ localDate }) => localDate ?? []).sort();
  const day = memory.date_confirmed ? memory.start_date ?? memory.end_date : observedDays[0] ?? memory.start_date ?? memory.end_date;
  const end = memory.date_confirmed ? memory.end_date : observedDays.at(-1) ?? memory.end_date;
  const time = dates.flatMap((date) => date.localDate === day && date.localDateTime ? [date.localDateTime] : []).sort()[0] ?? null;
  const places = evidence.flatMap(({ place, label, placeConflict }) => place && !placeConflict ? [{ place, label }] : []);
  const first = places[0]?.place;
  const center = first ? places.reduce(({ latitude, longitude }, { place }) => ({
    latitude: latitude + place.latitude / places.length,
    longitude: longitude + ((place.longitude - first.longitude + 540) % 360 - 180) / places.length,
  }), { latitude: 0, longitude: first.longitude }) : null;
  const closest = center ? places.reduce((best, item) =>
    distanceKm(center, item.place) < distanceKm(center, best.place) ? item : best).place : null;
  const inferred = !memory.location_confirmed && closest && places.every(({ place }) => distanceKm(closest, place) <= 2) ? closest : null;
  const nearbyLocation = inferred && places.length >= 2 && places.every(({ place }) => distanceKm(inferred, place) <= .2) ? inferred : null;
  const labels = [...new Set(places.flatMap(({ label }) => label ? [label] : []))];
  const place: Place | null = memory.location_confirmed ? point(memory.latitude, memory.longitude, true) : inferred;
  const location = memory.location_confirmed ? memory.location : inferred && labels.length === 1 ? labels[0] : memory.location;
  return { day, end, time, place, inferred: Boolean(inferred), location, nearbyLocation };
}

export function orderMemories<T extends MemoryPosition>(memories: T[], evidence: Map<string, Evidence[]>, order: MemoryOrder) {
  const nullable = (a: string | null, b: string | null) => a === null ? Number(b !== null) : b === null ? -1 : a.localeCompare(b);
  const ordered = memories.map((memory) => {
    const summary = summarizeMemory(memory, evidence.get(memory.id) ?? []);
    return { memory, ...summary, distance: order.kind === "distance" && summary.place ? distanceKm(order.origin, summary.place) : null };
  }).sort((a, b) => {
    if (order.kind === "distance" && a.distance !== b.distance) {
      return (a.distance ?? Infinity) - (b.distance ?? Infinity);
    }
    const byPosition = a.memory.position - b.memory.position;
    return (order.kind === "manual" ? byPosition || nullable(a.memory.start_date, b.memory.start_date)
      : nullable(a.day, b.day) || nullable(a.time, b.time) || byPosition) || a.memory.id.localeCompare(b.memory.id);
  });
  const trips = Map.groupBy(ordered.filter(({ memory }) => memory.trip), ({ memory }) => memory.trip!);
  const seen = new Set<string>();
  return ordered.flatMap((item) => {
    const trip = item.memory.trip;
    if (!trip) return [item];
    if (seen.has(trip)) return [];
    seen.add(trip);
    return trips.get(trip)!;
  });
}
