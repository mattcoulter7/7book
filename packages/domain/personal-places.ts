import { createHash } from "node:crypto";
import { pool, type Tx } from "@7book/db";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import { v2Owner } from "./photo-placement";

export const personalPlaceRadiusMeters = 35;
export type PersonalPlace = { id: string; name: string; point: Place | null; regions: string[]; assets: string[] };
export type PersonalPlaceMatch = Place & { placeLabel: string; detail?: string; specific: true; regions: string[]; source: "personal"; distanceMeters?: number };

const words = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();

export async function readPersonalPlaces(owner: string, db: Pick<Tx, "query"> = pool): Promise<PersonalPlace[]> {
  if (await v2Owner(db, owner)) {
    const { rows } = await db.query<{ id: string; name: string; latitude: number | null; longitude: number | null; regions: string[]; assets: string[] }>(`SELECT p.id,p.label AS name,p.latitude,p.longitude,p.regions,
      coalesce(array_agg(DISTINCT d.asset) FILTER (WHERE a.id IS NOT NULL),'{}') AS assets
      FROM place p LEFT JOIN photo_place_decision d ON d.place_id=p.id AND d.owner=p.owner AND d.mode='manual'
      LEFT JOIN asset a ON a.id=d.asset AND a.deleted_at IS NULL WHERE p.owner=$1 AND p.label IS NOT NULL
      AND EXISTS(SELECT 1 FROM photo_place_decision choice WHERE choice.place_id=p.id AND choice.mode='manual')
      GROUP BY p.id ORDER BY p.label,p.id`, [owner]);
    return rows.map(({ id, name, latitude, longitude, regions, assets }) => ({ id, name, point: point(latitude, longitude, true), regions, assets }));
  }
  const { rows } = await db.query<{ asset: string; raw: RawMetadata; overrides: RawMetadata }>(`SELECT a.id AS asset,md.raw,'{}'::jsonb AS overrides
    FROM asset a JOIN asset_metadata md ON md.asset=a.id
    WHERE a.owner=$1 AND a.deleted_at IS NULL AND a.state='ready'
      AND coalesce(md.corrections->>'placeLabel',md.raw->'7book:Corrections'->>'placeLabel') <> ''
    UNION ALL SELECT a.id,md.raw,pa.overrides FROM project_asset pa
    JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.state='ready' AND a.deleted_at IS NULL
    JOIN asset_metadata md ON md.asset=a.id
    WHERE pa.owner=$1 AND pa.included AND pa.overrides->>'placeLabel' <> '' ORDER BY asset`, [owner]);
  const evidence = rows.flatMap(({ asset, raw, overrides }) => {
    const metadata = normalizeMetadata(raw, overrides);
    if (!metadata.label?.trim() || metadata.placeEvidence === "reference" || metadata.automaticPlaceSource) return [];
    return [{ name: metadata.label.trim(), point: metadata.venuePoint ?? (metadata.placeConflict ? null : metadata.place),
      regions: metadata.placeRegions, assets: [asset] }];
  });
  const { rows: memories } = await db.query<{ name: string; latitude: number | null; longitude: number | null; regions: string[]; assets: string[] }>(`SELECT
    m.location AS name,m.latitude,m.longitude,m.place_regions AS regions,
    coalesce(array_agg(DISTINCT a.id) FILTER (WHERE a.id IS NOT NULL),'{}') AS assets
    FROM memory m JOIN project p ON p.id=m.project AND p.owner=$1 AND p.archived_at IS NULL
    LEFT JOIN memory_asset ma ON ma.memory=m.id AND NOT ma.excluded
    LEFT JOIN asset a ON a.id=ma.asset AND a.owner=$1 AND a.deleted_at IS NULL AND a.state='ready'
    WHERE m.location_confirmed AND btrim(m.location)<>'' GROUP BY m.id`, [owner]);
  for (const memory of memories) evidence.push({ name: memory.name, point: point(memory.latitude, memory.longitude, true),
    regions: memory.regions, assets: memory.assets });

  const groups = new Map<string, PersonalPlace[]>();
  for (const item of evidence) {
    const label = words(item.name);
    const same = groups.get(label) ?? [];
    const existing = same.find((place) => item.point && place.point
      ? distanceKm(item.point, place.point) * 1000 <= personalPlaceRadiusMeters
      : !item.point && !place.point);
    if (existing) {
      existing.assets = [...new Set([...existing.assets, ...item.assets])];
      existing.regions = [...new Set([...existing.regions, ...item.regions])];
    } else {
      const id = createHash("sha256").update(JSON.stringify([label, item.point?.latitude.toFixed(5), item.point?.longitude.toFixed(5)])).digest("hex");
      same.push({ id, ...item, assets: [...new Set(item.assets)] });
      groups.set(label, same);
    }
  }
  return [...groups.values()].flat().sort((a, b) => b.assets.length - a.assets.length || a.name.localeCompare(b.name));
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
