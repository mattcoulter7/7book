import { z } from "zod";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place } from "@7book/clustering/metadata";
import type { Tx } from "@7book/db";
import { effectivePhotoPlacement } from "./place-day";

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
  place_regions?: string[];
  google_place_id?: string | null;
  place_identity?: string | null;
  place_id?: string | null;
};
type Evidence = ReturnType<typeof normalizeMetadata>;
export type PlaceEvidence = Evidence;
export type MemoryPlace = Place & { name: string | null; photos: number; regions: string[] };
export type Destination = { name: string | null; googlePlaceId: string | null; photos: number };

export async function memoryEvidence(tx: Tx, project: string, memory?: string) {
  const { rows: [book] } = await tx.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1 AND NOT historical_archive", [project]);
  if (!book) return new Map<string, PlaceEvidence[]>();
  const { rows } = await tx.query<{ asset: string; memory: string; raw: Record<string, unknown> | null }>(`SELECT ma.asset,ma.memory,md.raw
    FROM memory_asset ma JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
    JOIN asset a ON a.id=ma.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    LEFT JOIN asset_metadata md ON md.asset=a.id
    WHERE ma.project=$1 AND NOT ma.excluded AND ($2::uuid IS NULL OR ma.memory=$2)
    ORDER BY ma.asset`, [project, memory ?? null]);
  const effective = new Map((await effectivePhotoPlacement(tx, book.owner, project, rows.map(({ asset }) => asset))).map((row) => [row.asset, row]));
  return Map.groupBy(rows.flatMap(({ asset, memory, raw }) => {
    const placement = effective.get(asset);
    if (!placement) return [];
    const meta = normalizeMetadata({ ...raw, "7book:Corrections": {} });
    const venue = placement.latitude != null && placement.longitude != null ? { latitude: placement.latitude, longitude: placement.longitude } : null;
    return [{ ...meta, memory, localDate: placement.local_day, localDateTime: placement.local_time, instant: placement.instant,
      dateConflict: false, placeConflict: false, label: placement.label, placeIdentity: placement.place_id, googlePlaceId: placement.google_place_id,
      place: venue, venuePoint: venue }];
  }), (row) => row.memory);
}

export function summarizeMemory(memory: MemoryPosition, evidence: PlaceEvidence[]) {
  const place = point(memory.latitude, memory.longitude, true);
  const day = memory.start_date;
  const time = evidence.flatMap((photo) => photo.localDate === day && photo.localDateTime ? [photo.localDateTime] : []).sort()[0] ?? null;
  const googlePlaceId = memory.google_place_id ?? null;
  return { day, end: day, time, place, googlePlaceId, venuePoint: place, inferred: false, location: memory.location,
    places: place ? [{ ...place, name: memory.location || null, photos: evidence.length, regions: memory.place_regions ?? [] }] : [],
    destinations: [{ name: memory.location || null, googlePlaceId, photos: evidence.length }] };
}

export function orderMemories<T extends MemoryPosition>(memories: T[], evidence: Map<string, PlaceEvidence[]>, order: MemoryOrder) {
  const nullable = (a: string | null, b: string | null) => a === null ? Number(b !== null) : b === null ? -1 : a.localeCompare(b);
  return memories.map((memory) => {
    const summary = summarizeMemory(memory, evidence.get(memory.id) ?? []);
    return { memory, ...summary, distance: order.kind === "distance" && summary.place ? distanceKm(order.origin, summary.place) : null };
  }).sort((a, b) => {
    if (order.kind === "distance" && a.distance !== b.distance) {
      return (a.distance ?? Infinity) - (b.distance ?? Infinity);
    }
    const byPosition = a.memory.position - b.memory.position;
    return (order.kind === "manual" ? byPosition || nullable(a.memory.start_date, b.memory.start_date)
      : nullable(a.day, b.day) || nullable(a.time, b.time) || 0) || a.memory.id.localeCompare(b.memory.id);
  });
}
