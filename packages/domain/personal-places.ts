import { createHash } from "node:crypto";
import { pool, type Tx } from "@7book/db";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import { effectivePhotoPlacement } from "./place-day";

export const personalPlaceRadiusMeters = 35;
export type PersonalPlace = { id: string; name: string; point: Place | null; regions: string[]; assets: string[] };
export type DirectoryVisit = { memory: string; project: string; book: string; day: string | null; photos: number; asset: string | null };
export type PlaceDirectoryEntry = PersonalPlace & { saved?: boolean; visits?: DirectoryVisit[] };
export type PersonalPlaceMatch = Place & { placeLabel: string; detail?: string; specific: true; regions: string[]; source: "personal"; distanceMeters?: number };

const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();

export async function readPersonalPlaces(owner: string, db: Pick<Tx, "query"> = pool): Promise<PersonalPlace[]> {
    const { rows } = await db.query<{ id: string; name: string; latitude: number | null; longitude: number | null; regions: string[]; assets: string[] }>(`SELECT p.id,p.label AS name,p.latitude,p.longitude,p.regions,
      coalesce(array_agg(DISTINCT d.asset) FILTER (WHERE a.id IS NOT NULL),'{}') AS assets
      FROM place p LEFT JOIN photo_place_decision d ON d.place_id=p.id AND d.owner=p.owner AND d.mode='manual'
      LEFT JOIN asset a ON a.id=d.asset AND a.deleted_at IS NULL WHERE p.owner=$1 AND p.label IS NOT NULL
      AND EXISTS(SELECT 1 FROM photo_place_decision choice WHERE choice.place_id=p.id AND choice.mode='manual')
      GROUP BY p.id ORDER BY p.label,p.id`, [owner]);
    return rows.map(({ id, name, latitude, longitude, regions, assets }) => ({ id, name, point: point(latitude, longitude, true), regions, assets }));

}

/** Customer directory. Keep this read separate from the confirmed-place evidence used by resolution. */
export async function readPlaceDirectory(owner: string, db: Pick<Tx, "query"> = pool): Promise<PlaceDirectoryEntry[]> {
  const [effective, places, visits, savedContext] = await Promise.all([
    effectivePhotoPlacement(db, owner, null),
    db.query<{ id: string; name: string; latitude: number | null; longitude: number | null; regions: string[]; saved: boolean }>(`SELECT p.id,p.label AS name,p.latitude,p.longitude,p.regions,
      (p.source='manual' OR EXISTS(SELECT 1 FROM photo_place_decision d WHERE d.place_id=p.id AND d.owner=p.owner AND d.mode='manual')) AS saved
      FROM place p WHERE p.owner=$1 AND p.label IS NOT NULL ORDER BY p.label,p.id`, [owner]),
    db.query<DirectoryVisit & { place: string; assets: string[] }>(`SELECT m.place_id AS place,m.id AS memory,p.id AS project,p.title AS book,m.start_date::text AS day,
      count(ma.asset)::int AS photos,(array_agg(ma.asset ORDER BY (ma.asset=m.hero) DESC,ma.asset))[1] AS asset,array_agg(ma.asset ORDER BY ma.asset) AS assets
      FROM memory m JOIN project p ON p.id=m.project AND p.owner=$1 AND p.historical_archive=false AND p.archived_at IS NULL AND NOT p.conversion_draft
      JOIN visible_memory_asset ma ON ma.memory=m.id WHERE m.place_id IS NOT NULL GROUP BY p.id,m.id ORDER BY m.start_date DESC NULLS LAST,m.id`, [owner]),
    db.query<{ id: string; name: string; latitude: number | null; longitude: number | null }>(`SELECT o.id,o.name,o.latitude,o.longitude FROM context_observation o
      JOIN context_import i ON i.id=o.source AND i.owner=o.owner AND i.scope='library' AND i.state='active'
      WHERE o.owner=$1 AND o.kind IN ('saved','site','alias') AND o.status='active' AND o.name IS NOT NULL ORDER BY o.name,o.id`, [owner]),
  ]);
  const libraryByPlace = Map.groupBy(effective.filter((item) => item.eligible && item.place_id), (item) => item.place_id!);
  const visitsByPlace = Map.groupBy(visits.rows, (item) => item.place);
  const result: PlaceDirectoryEntry[] = places.rows.flatMap((place) => {
    const bookVisits = visitsByPlace.get(place.id) ?? [];
    const assets = [...new Set([...(libraryByPlace.get(place.id) ?? []).map(({ asset }) => asset), ...bookVisits.flatMap((item) => item.assets)])];
    if (!assets.length && !place.saved) return [];
    return [{ id: place.id, name: place.name, point: point(place.latitude, place.longitude, true), regions: place.regions, assets, saved: place.saved,
      visits: bookVisits.map(({ place: _place, assets: _assets, ...visit }) => visit) }];
  });
  for (const source of savedContext.rows) {
    const same = result.find((item) => words(item.name) === words(source.name) && item.point && source.latitude !== null && source.longitude !== null &&
      distanceKm(item.point, { latitude: source.latitude, longitude: source.longitude }) * 1000 <= personalPlaceRadiusMeters);
    if (same) same.saved = true;
    else result.push({ id: source.id, name: source.name, point: point(source.latitude, source.longitude, true), regions: [], assets: [], saved: true, visits: [] });
  }
  return result.sort((left, right) => (right.visits?.[0]?.day ?? "").localeCompare(left.visits?.[0]?.day ?? "") || left.name.localeCompare(right.name));
}

export function matchPersonalPlaces(places: PersonalPlace[], query?: string, near?: Place, atPin = false): PersonalPlaceMatch[] {
  const terms = words(query ?? "").split(/\s+/u).filter(Boolean);
  return places.flatMap((place): PersonalPlaceMatch[] => {
    if (!place.point || !terms.every(term => words(place.name + " " + place.regions.join(" ")).includes(term))) return [];
    const distanceMeters = near ? distanceKm(near, place.point) * 1000 : undefined;
    if (atPin && (distanceMeters === undefined || distanceMeters > personalPlaceRadiusMeters)) return [];
    return [{ ...place.point, placeLabel: place.name, detail: place.regions.join(", "), regions: place.regions,
      source: "personal", specific: true, distanceMeters }];
  }).sort((a, b) => (a.distanceMeters ?? 0) - (b.distanceMeters ?? 0)).slice(0, 8);
}
