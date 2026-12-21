import { z } from "zod";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import type { Tx } from "@7book/db";
import { bookVenueRelations } from "./memory-venues";
import { venueIdentity, venuePairKey } from "@7book/clustering/venue";
import { sharedCountry } from "@7book/book/country-region";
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
  trip?: string | null;
  place_regions?: string[];
  google_place_id?: string | null;
  place_identity?: string | null;
  place_id?: string | null;
};
type Evidence = ReturnType<typeof normalizeMetadata>;
export type PlaceEvidence = Evidence & { calendarPlace?: { name: string; point: Place | null; regions: string[] } };
export type MemoryPlace = Place & { name: string | null; photos: number; regions: string[] };
export type Destination = { name: string | null; googlePlaceId: string | null; photos: number };

export function memoryDestinations(evidence: PlaceEvidence[], confirmed: Destination[] = []) {
  const named = new Map<string, Destination>();
  const labelKey = (value: string) => value.trim().normalize("NFC").toLowerCase();
  const knownIds = new Map(evidence.flatMap(({ label, googlePlaceId, placeConflict }) => label && googlePlaceId && !placeConflict
    ? [[labelKey(label), googlePlaceId] as const] : []));
  function add(name: string | null, googlePlaceId: string | null, photos: number) {
    if (!name && !googlePlaceId) return;
    const id = googlePlaceId || (name && knownIds.get(labelKey(name))) || null;
    const key = id ? "id:" + id : "name:" + labelKey(name!);
    const previous = named.get(key);
    named.set(key, { name: previous?.name || name, googlePlaceId: id, photos: (previous?.photos ?? 0) + photos });
  }
  for (const place of confirmed) add(place.name, place.googlePlaceId, place.photos);
  for (const photo of evidence) {
    if (!photo.placeConflict) add(photo.label || placeEvidence(photo)?.name || null, photo.googlePlaceId, 1);
  }
  return [...named.values()].sort((a, b) => b.photos - a.photos || (a.name ?? a.googlePlaceId ?? "").localeCompare(b.name ?? b.googlePlaceId ?? ""));
}

export function destinationNames(places: Destination[]) {
  return [...new Set(places.flatMap(({ name }) => name || []))].join(", ");
}

export function nearbyCapture(left: Evidence, right: Evidence) {
  if (!left.localDate || !right.localDate || left.dateConflict || right.dateConflict) return false;
  if (left.instant && right.instant) return Math.abs(Date.parse(left.instant) - Date.parse(right.instant)) <= 3 * 3_600_000;
  if (left.localDate !== right.localDate) return false;
  return !left.localDateTime || !right.localDateTime ||
    Math.abs(Date.parse(left.localDateTime + "Z") - Date.parse(right.localDateTime + "Z")) <= 3 * 3_600_000;
}

export function independentLocation(raw: RawMetadata, overrides: RawMetadata) {
  const corrections = raw["7book:Corrections"] as RawMetadata | undefined;
  return !["latitude", "longitude", "placeLabel", "googlePlaceId"].some((field) =>
    Object.hasOwn(overrides, field) || corrections && Object.hasOwn(corrections, field));
}

export function calendarApplies(raw: RawMetadata, overrides: RawMetadata, metadata: Evidence, reviewAutomaticPlace = false) {
  if (metadata.dateConflict || metadata.placeConflict ||
    (!reviewAutomaticPlace && (metadata.placeSource === "Your correction" || metadata.label))) return false;
  if (!Object.keys(overrides).length) return true;
  const original = normalizeMetadata(raw);
  return original.instant === metadata.instant && original.localDateTime === metadata.localDateTime;
}

export function placeEvidence(photo: PlaceEvidence) {
  if (photo.placeConflict) return null;
  const calendar = photo.placeSource === "Your correction" || photo.label ? undefined : photo.calendarPlace;
  const place = photo.venuePoint ?? photo.place ?? calendar?.point;
  return place ? { latitude: place.latitude, longitude: place.longitude, name: photo.label || calendar?.name || null,
    regions: photo.placeRegions.length ? photo.placeRegions : calendar?.regions ?? [] } : null;
}

export async function memoryEvidence(tx: Tx, project: string, memory?: string, trip?: string, independent = false, excludingAsset?: string) {
  const { rows: [book] } = await tx.query<{ owner: string; pipeline_version: number }>("SELECT owner,pipeline_version FROM project WHERE id=$1", [project]);
  const { rows } = await tx.query<{ asset: string; memory: string; raw: RawMetadata | null; overrides: RawMetadata }>(`SELECT ma.asset,ma.memory,md.raw,pa.overrides
    FROM memory_asset ma JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
    JOIN memory assigned ON assigned.id=ma.memory
    JOIN asset a ON a.id=ma.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    LEFT JOIN asset_metadata md ON md.asset=a.id
    WHERE ma.project=$1 AND NOT ma.excluded AND ($2::uuid IS NULL OR ma.memory=$2)
      AND ($3::uuid IS NULL OR assigned.trip=$3) AND ma.asset IS DISTINCT FROM $4::uuid
    ORDER BY ma.asset`, [project, memory ?? null, trip ?? null, excludingAsset ?? null]);
  if (book?.pipeline_version === 2) {
    const effective = new Map((await effectivePhotoPlacement(tx, book.owner, project, rows.map(({ asset }) => asset))).map((row) => [row.asset, row]));
    return Map.groupBy(rows.flatMap(({ asset, memory, raw }) => {
      const placement = effective.get(asset);
      if (!placement || independent && placement.mode !== "manual") return [];
      const meta = normalizeMetadata({ ...raw, "7book:Corrections": {} });
      const venue = placement.latitude != null && placement.longitude != null ? { latitude: placement.latitude, longitude: placement.longitude } : null;
      return [{ ...meta, memory, localDate: placement.local_day, localDateTime: placement.local_time, instant: placement.instant,
        dateConflict: false, placeConflict: false, label: placement.label, placeIdentity: placement.place_id, googlePlaceId: placement.google_place_id,
        place: venue, venuePoint: venue, calendarPlace: undefined } satisfies PlaceEvidence & { memory: string }];
    }), (row) => row.memory);
  }
  const grouped = Map.groupBy(rows.filter(({ raw, overrides }) => !independent || independentLocation(raw ?? {}, overrides)).map(({ memory, raw, overrides }): PlaceEvidence & { memory: string } =>
    ({ memory, ...normalizeMetadata(raw ?? {}, overrides) })), (row) => row.memory);
  if (independent) return grouped;
  const relations = await bookVenueRelations(tx, project);
  if (![...relations.values()].includes("same")) return grouped;
  for (const photos of grouped.values()) {
    const identified = photos.filter((photo) => venueIdentity(photo) && !photo.placeConflict);
    const unique = [...new Set(identified.map((photo) => venueIdentity(photo)!))].sort();
    const groups: string[][] = [];
    for (const id of unique) {
      const matching = groups.filter((group) => group.some((other) => relations.get(venuePairKey(id, other)) === "same"));
      const together = [id, ...matching.flat()];
      if (together.some((a) => together.some((b) => relations.get(venuePairKey(a, b)) === "different"))) continue;
      for (const group of matching) groups.splice(groups.indexOf(group), 1);
      groups.push(together);
    }
    for (const group of groups.filter((items) => items.length > 1)) {
      const aliases = identified.filter((photo) => group.includes(venueIdentity(photo)!));
      const main = aliases.find(({ label }) => label) ?? aliases[0];
      for (const photo of aliases) {
        if (photo.placeIdentity || main.placeIdentity) { photo.placeIdentity = venueIdentity(main) ?? null; photo.googlePlaceId = null; }
        else photo.googlePlaceId = main.googlePlaceId;
        photo.label = main.label;
      }
    }
  }
  return grouped;
}

export function rankMemoryPlaces(evidence: PlaceEvidence[]) {
  const places = evidence.flatMap((photo) => placeEvidence(photo) ?? []);
  const named = new Map<string, MemoryPlace>();
  for (const place of places) {
    if (!place.name) continue;
    const key = `${place.name.normalize("NFC").toLowerCase()}:${place.latitude.toFixed(2)}:${place.longitude.toFixed(2)}`;
    const same = named.get(key);
    if (same) same.photos++;
    else named.set(key, { ...place, photos: 1 });
  }
  const unknown = new Map<string, MemoryPlace>();
  const cell = (latitude: number, longitude: number) => `${Math.floor(latitude * 250)}:${Math.floor((longitude + 180) * 250) % 90_000}`;
  const cells = Map.groupBy(named.values(), (place) => cell(place.latitude, place.longitude));
  for (const place of places) {
    if (place.name) continue;
    let nearest: MemoryPlace | undefined;
    let distance = .2;
    const latitude = Math.floor(place.latitude * 250);
    const longitude = Math.floor((place.longitude + 180) * 250);
    const reach = Math.min(90, Math.ceil(.5 / Math.max(.006, Math.cos(place.latitude * Math.PI / 180))));
    for (let y = latitude - 1; y <= latitude + 1; y++) for (let x = longitude - reach; x <= longitude + reach; x++) {
      for (const candidate of cells.get(`${y}:${(x + 90_000) % 90_000}`) ?? []) {
        const gap = distanceKm(place, candidate);
        if (gap <= distance) { distance = gap; nearest = candidate; }
      }
    }
    if (nearest) { nearest.photos++; continue; }
    const key = `${place.latitude.toFixed(2)}:${place.longitude.toFixed(2)}`;
    const same = unknown.get(key);
    if (same) same.photos++;
    else unknown.set(key, { ...place, photos: 1 });
  }
  return [...named.values(), ...unknown.values()].sort((a, b) => b.photos - a.photos || Number(Boolean(b.name)) - Number(Boolean(a.name))
    || (a.name ?? "").localeCompare(b.name ?? "") || a.latitude - b.latitude || a.longitude - b.longitude);
}

export function primaryTripRegion(evidence: PlaceEvidence[], representative: { regions: string[]; photos: number }[] = []) {
  const regions = [...representative, ...evidence.flatMap((photo) => {
    const place = placeEvidence(photo);
    return place?.regions.length ? [{ regions: place.regions, photos: 1 }] : [];
  })];
  const mapped = evidence.filter((photo) => !photo.placeConflict && (photo.place || photo.googlePlaceId || photo.label || placeEvidence(photo))).length;
  const votesNeeded = Math.ceil(Math.max(mapped, regions.reduce((sum, place) => sum + place.photos, 0)) * .7);
  const votes = new Map<string, { count: number; specificity: number }>();
  for (const path of regions) for (const [index, name] of path.regions.entries()) {
    const rank = path.regions.length - index;
    const prior = votes.get(name);
    votes.set(name, { count: (prior?.count ?? 0) + path.photos, specificity: Math.max(prior?.specificity ?? 0, rank) });
  }
  const winner = [...votes].filter(([, value]) => value.count >= votesNeeded)
    .sort((a, b) => b[1].specificity - a[1].specificity || b[1].count - a[1].count || a[0].localeCompare(b[0]))[0]?.[0];
  return winner ? (`Trip to ${winner}`).slice(0, 100) : null;
}

export function summarizeMemory(memory: MemoryPosition, evidence: PlaceEvidence[]) {
  if (memory.place_id) {
    const place = point(memory.latitude, memory.longitude, true);
    const day = memory.start_date;
    const time = evidence.flatMap((photo) => photo.localDate === day && photo.localDateTime ? [photo.localDateTime] : []).sort()[0] ?? null;
    const googlePlaceId = memory.google_place_id ?? null;
    return { day, end: day, time, place, googlePlaceId, venuePoint: place, inferred: false, location: memory.location, nearbyLocation: null,
      places: place ? [{ ...place, name: memory.location || null, photos: evidence.length, regions: memory.place_regions ?? [] }] : [],
      destinations: [{ name: memory.location || null, googlePlaceId, photos: evidence.length }] };
  }
  const dates = evidence.filter(({ localDate, dateConflict }) => localDate && !dateConflict);
  const observedDays = dates.flatMap(({ localDate }) => localDate ?? []).sort();
  const day = memory.date_confirmed ? memory.start_date ?? memory.end_date : observedDays[0] ?? memory.start_date ?? memory.end_date;
  const end = memory.date_confirmed ? memory.end_date : observedDays.at(-1) ?? memory.end_date;
  const time = dates.flatMap((date) => date.localDate === day && date.localDateTime ? [date.localDateTime] : []).sort()[0] ?? null;
  const places = evidence.flatMap((photo) => {
    const place = placeEvidence(photo);
    return place ? [{ place, label: place.name }] : [];
  });
  const first = places[0]?.place;
  const center = first ? places.reduce(({ latitude, longitude }, { place }) => ({
    latitude: latitude + place.latitude / places.length,
    longitude: longitude + ((place.longitude - first.longitude + 540) % 360 - 180) / places.length,
  }), { latitude: 0, longitude: first.longitude }) : null;
  const closest = center ? places.reduce((best, item) =>
    distanceKm(center, item.place) < distanceKm(center, best.place) ? item : best).place : null;
  const inferred = !memory.location_confirmed && closest && places.every(({ place }) => distanceKm(closest, place) <= 2)
    ? point(closest.latitude, closest.longitude, true) : null;
  const nearbyLocation = inferred && places.length >= 2 && places.every(({ place }) => distanceKm(inferred, place) <= .2) ? inferred : null;
  const ranked = rankMemoryPlaces(evidence);
  const mainVenue = ranked.find(({ name }) => name);
  const mode = ranked.length > 1 && ranked[0].photos > places.length / 2 ? ranked[0] : undefined;
  const primary = mainVenue ?? mode ?? inferred;
  const place: Place | null = memory.location_confirmed ? point(memory.latitude, memory.longitude, true)
    : primary ? point(primary.latitude, primary.longitude, true) : null;
  const destinations = memoryDestinations(evidence, memory.location_confirmed ? [{
    name: memory.location || null, googlePlaceId: memory.google_place_id ?? null, photos: 0,
  }] : undefined);
  const location = memory.location_confirmed && memory.location
    ? memory.location : destinationNames(destinations) || (destinations.length ? "" : memory.location);
  const googlePlaceId = memory.location_confirmed ? memory.google_place_id ?? null : destinations[0]?.googlePlaceId ?? null;
  const venuePoint = !googlePlaceId || memory.location_confirmed ? place
    : rankMemoryPlaces(evidence.filter((photo) => photo.googlePlaceId === googlePlaceId))[0] ?? null;
  return { day, end, time, place, googlePlaceId, venuePoint, inferred: Boolean(inferred || mainVenue), location, nearbyLocation, places: ranked, destinations };
}

export function orderMemories<T extends MemoryPosition>(memories: T[], evidence: Map<string, PlaceEvidence[]>, order: MemoryOrder) {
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
      : nullable(a.day, b.day) || nullable(a.time, b.time) || (a.memory.place_id && b.memory.place_id ? 0 : byPosition)) || a.memory.id.localeCompare(b.memory.id);
  });
  const trips = Map.groupBy(ordered.filter(({ memory }) => memory.trip), ({ memory }) => memory.trip!);
  const details = new Map([...trips].map(([id, summaries]) => {
    const photos = summaries.flatMap(({ memory }) => evidence.get(memory.id) ?? []);
    const confirmed = summaries.filter(({ memory }) => memory.location_confirmed);
    const tripDestinations = memoryDestinations(photos, confirmed.map(({ memory }) => ({
      name: memory.location || null, googlePlaceId: memory.google_place_id ?? null, photos: 0,
    })));
    const tripPlaces = rankMemoryPlaces(photos);
    for (const { memory, place } of confirmed) {
      if (place && memory.location && !tripPlaces.some((stop) => stop.name === memory.location && distanceKm(stop, place) < .1)) {
        tripPlaces.push({ ...place, name: memory.location, regions: memory.place_regions ?? [], photos: 0 });
      }
    }
    const knownStops = summaries.filter(({ memory, location, place, places, destinations }) =>
      place || places.length || destinations.length || memory.location_confirmed && location);
    const paths = knownStops.map(({ memory, places }) =>
      memory.place_regions?.length ? memory.place_regions : places.find(({ regions }) => regions.length)?.regions ?? []);
    const sharedRegion = paths[0]?.find((region) => paths.every((path) => path.some((name) =>
      name.localeCompare(region, undefined, { sensitivity: "base" }) === 0)));
    const coordinates = knownStops.flatMap(({ place, places }) => places.length ? places : place ? [place] : []);
    const melbourne = knownStops.length > 1 && knownStops.every(({ place, places }) => place || places.length) &&
      coordinates.every((point) => distanceKm(point, { latitude: -37.814, longitude: 144.9633 }) <= 42);
    const region = melbourne && (!sharedRegion || /^(?:Greater Melbourne|Victoria|Australia)$/iu.test(sharedRegion))
      ? "Melbourne" : sharedRegion ?? (knownStops.every(({ place, places }) => place || places.length) ? sharedCountry(coordinates) : null);
    return [id, { tripName: region?.slice(0, 100) || null, tripPlaces, tripDestinations }];
  }));
  const seen = new Set<string>();
  return ordered.flatMap((item) => {
    const trip = item.memory.trip;
    if (!trip) return [{ ...item, tripName: null, tripPlaces: [] as MemoryPlace[], tripDestinations: [] as Destination[] }];
    if (seen.has(trip)) return [];
    seen.add(trip);
    return trips.get(trip)!.map((summary) => ({ ...summary, ...details.get(trip)! }));
  });
}
