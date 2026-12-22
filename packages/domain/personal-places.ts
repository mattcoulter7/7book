import { createHash } from "node:crypto";
import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { distanceKm } from "@7book/clustering";
import { point, type Place } from "@7book/clustering/metadata";
import { effectivePhotoPlacement } from "./place-day";

export const personalPlaceRadiusMeters = 35;
export type PersonalPlace = { id: string; name: string; point: Place | null; regions: string[]; assets: string[] };
export type DirectoryVisit = { memory: string; project: string; book: string; day: string | null; photos: number; asset: string | null; assets: string[] };
export type DirectoryDay = { day: string | null; assets: string[]; visits: DirectoryVisit[] };
type PreferenceOrigin = "canonical" | "previous" | "imported" | "personal";
export type PlaceDirectoryEntry = PersonalPlace & { saved: boolean; nickname: string | null; preferenceId: string | null; preferenceRevision: number | null;
  origin: PreferenceOrigin; aliasIds: string[]; visits: DirectoryVisit[]; days: DirectoryDay[] };
type DirectoryPreference = { id: string; place_id: string | null; canonical: string | null; label: string; latitude: number | null; longitude: number | null;
  regions: string[]; favorite: boolean; nickname: string | null; origin: PreferenceOrigin; revision: number; provider_namespace: string | null; provider_id: string | null };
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
  const [effective, places, visits, savedContext, preferences] = await Promise.all([
    effectivePhotoPlacement(db, owner, null),
    db.query<{ id: string; name: string; latitude: number | null; longitude: number | null; regions: string[] }>(`SELECT p.id,p.label AS name,p.latitude,p.longitude,p.regions
      FROM place p WHERE p.owner=$1 AND p.label IS NOT NULL ORDER BY p.label,p.id`, [owner]),
    db.query<DirectoryVisit & { place: string }>(`SELECT m.place_id AS place,m.id AS memory,p.id AS project,p.title AS book,m.local_day::text AS day,
      count(ma.asset)::int AS photos,(array_agg(ma.asset ORDER BY (ma.asset=m.hero) DESC,ma.asset))[1] AS asset,array_agg(ma.asset ORDER BY ma.asset) AS assets
      FROM memory m JOIN project p ON p.id=m.project AND p.owner=$1 AND p.historical_archive=false AND p.archived_at IS NULL AND NOT p.conversion_draft
      JOIN visible_memory_asset ma ON ma.memory=m.id WHERE m.place_id IS NOT NULL GROUP BY p.id,m.id ORDER BY m.local_day DESC NULLS LAST,m.id`, [owner]),
    db.query<{ id: string; name: string; latitude: number | null; longitude: number | null; canonical: string | null }>(`SELECT o.id,o.name,o.latitude,o.longitude,
      (SELECT min(d.place_id::text)::uuid FROM context_decision_dependency dep JOIN photo_place_decision d ON d.id=dep.decision AND d.owner=o.owner
        JOIN place p ON p.id=d.place_id AND p.owner=o.owner AND lower(p.label)=lower(o.name)
        WHERE dep.observation=o.id AND d.place_id IS NOT NULL HAVING count(DISTINCT d.place_id)=1) AS canonical FROM context_observation o
      JOIN context_import i ON i.id=o.source AND i.owner=o.owner AND i.scope='library' AND i.state='active'
      WHERE o.owner=$1 AND o.kind IN ('saved','site','alias') AND o.status='active' AND o.name IS NOT NULL ORDER BY o.name,o.id`, [owner]),
    db.query<DirectoryPreference>(`SELECT p.*,coalesce(alias.place_id,p.place_id) AS canonical FROM place_directory_preference p
      LEFT JOIN place_alias alias ON alias.owner=p.owner AND alias.namespace=p.provider_namespace AND alias.external_id=p.provider_id
      WHERE p.owner=$1 ORDER BY p.updated_at DESC,p.id`, [owner]),
  ]);
  const libraryByPlace = Map.groupBy(effective.filter((item) => item.eligible && item.place_id), (item) => item.place_id!);
  const visitsByPlace = Map.groupBy(visits.rows, (item) => item.place);
  const contextByPlace = Map.groupBy(savedContext.rows.filter(item => item.canonical), item => item.canonical!);
  const contextById = new Map(savedContext.rows.map(item => [item.id, item]));
  const preferenceGroups = Map.groupBy(preferences.rows, item => item.canonical ?? contextById.get(item.id)?.canonical ?? item.id);
  const usedPreferences = new Set<string>();
  const result: PlaceDirectoryEntry[] = places.rows.flatMap((place) => {
    const bookVisits = (visitsByPlace.get(place.id) ?? []).map(({ place: _place, ...visit }) => visit);
    const library = libraryByPlace.get(place.id) ?? [];
    const context = contextByPlace.get(place.id) ?? [];
    const linked = preferenceGroups.get(place.id) ?? [];
    const preference = linked[0];
    const assets = [...new Set([...library.map(({ asset }) => asset), ...bookVisits.flatMap((item) => item.assets)])];
    if (!assets.length && !preference && !context.length) return [];
    for (const item of linked) usedPreferences.add(item.id);
    const days = directoryDays(library.map(({ asset, local_day }) => ({ asset, day: local_day })), bookVisits);
    return [{ id: place.id, name: place.name, point: point(place.latitude, place.longitude, true), regions: place.regions, assets, visits: bookVisits, days,
      ...directoryPreference(preference, context.length ? "imported" : "canonical", [...linked.map(item => item.id), ...context.map(item => item.id)]) }];
  });
  for (const source of savedContext.rows) {
    if (source.canonical && result.some(item => item.id === source.canonical)) continue;
    const preference = preferences.rows.find(item => item.id === source.id);
    if (preference) usedPreferences.add(preference.id);
    result.push({ id: source.id, name: source.name, point: point(source.latitude, source.longitude, true), regions: [], assets: [], visits: [], days: [],
      ...directoryPreference(preference, "imported", []) });
  }
  for (const preference of preferences.rows) {
    if (usedPreferences.has(preference.id) || preference.origin === "imported" && !preference.favorite && !preference.nickname) continue;
    result.push({ id: preference.id, name: preference.label, point: point(preference.latitude, preference.longitude, true), regions: preference.regions,
      assets: [], visits: [], days: [], ...directoryPreference(preference, preference.origin, []) });
  }
  return result.sort((left, right) => (right.days[0]?.day ?? "").localeCompare(left.days[0]?.day ?? "") || left.name.localeCompare(right.name));
}

function directoryPreference(preference: DirectoryPreference | undefined, origin: PreferenceOrigin, aliasIds: string[]) {
  return { saved: preference?.favorite ?? false, nickname: preference?.nickname ?? null, preferenceId: preference?.id ?? null, preferenceRevision: preference?.revision ?? null,
    origin: preference?.origin ?? origin, aliasIds };
}

export function directoryDays(library: { asset: string; day: string | null }[], visits: DirectoryVisit[]): DirectoryDay[] {
  const grouped = new Map<string | null, { assets: Set<string>; visits: DirectoryVisit[] }>();
  function get(day: string | null) {
    const value = grouped.get(day) ?? { assets: new Set<string>(), visits: [] };
    grouped.set(day, value);
    return value;
  }
  for (const photo of library) get(photo.day).assets.add(photo.asset);
  for (const visit of visits) {
    const group = get(visit.day);
    group.visits.push(visit);
    for (const asset of [visit.asset, ...visit.assets]) if (asset) group.assets.add(asset);
  }
  return [...grouped.entries()].map(([day, value]) => ({ day, assets: [...value.assets], visits: value.visits }))
    .sort((a, b) => (b.day ?? "").localeCompare(a.day ?? ""));
}

const revision = z.number().int().positive().nullable();
const location = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
export const directoryPreferenceInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("favorite"), place: id, favorite: z.boolean(), preference: id.nullable(), revision }),
  z.object({ op: z.literal("nickname"), place: id, nickname: z.string().trim().min(1).max(100).nullable(), preference: id.nullable(), revision }),
  z.object({ op: z.literal("save"), request: id, label: z.string().trim().min(1).max(200), point: location.nullable(), canonical: id.optional(), google: z.string().min(1).max(256).optional() }),
]).refine(input => input.op === "save" ? !(input.canonical && input.google) : (input.preference === null) === (input.revision === null));

export async function changeDirectoryPreference(owner: string, input: z.infer<typeof directoryPreferenceInput>) {
  return transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`directory-preference:${owner}`]);
    const entries = await readPlaceDirectory(owner, tx);
    let target = input.op === "save" ? input.canonical : input.place;
    if (input.op === "save" && input.google) {
      const { rows: [known] } = await tx.query<{ id: string }>(`SELECT p.id FROM place_directory_preference p
        WHERE owner=$1 AND provider_namespace='google' AND provider_id=$2 UNION ALL
        SELECT a.place_id FROM place_alias a WHERE owner=$1 AND namespace='google' AND external_id=$2 LIMIT 1`, [owner, input.google]);
      if (known) target = known.id;
    }
    const entry = target ? entries.find(item => item.id === target || item.aliasIds.includes(target!)) : undefined;
    const { rows: [canonical] } = await tx.query<{ id: string; label: string | null; latitude: number | null; longitude: number | null;
      regions: string[]; namespace: string | null; external_id: string | null }>(`SELECT p.id,p.label,p.latitude,p.longitude,p.regions,a.namespace,a.external_id FROM place p
      LEFT JOIN LATERAL (SELECT namespace,external_id FROM place_alias WHERE owner=p.owner AND place_id=p.id AND namespace IN ('google','geoapify','osm','overture')
        ORDER BY namespace,external_id LIMIT 1) a ON true WHERE p.owner=$1 AND p.id=$2`, [owner, entry?.id ?? target ?? null]);
    if (!entry && input.op !== "save" || !entry && input.op === "save" && input.canonical && !canonical) {
      throw new BookError("PLACE_NOT_FOUND", "This place is unavailable.", 404);
    }
    if (entry && input.op !== "save" && (input.preference !== entry.preferenceId || input.revision !== entry.preferenceRevision)) {
      if (input.op === "favorite" && input.favorite === entry.saved || input.op === "nickname" && input.nickname === entry.nickname) return entry;
      throw new BookError("PLACE_CHANGED", "This place changed. Open it again before editing.", 409);
    }
    if (input.op === "save" && !entry && !canonical) {
      const replay = entries.find(item => item.id === input.request);
      if (replay) return replay;
    }
    const { rows: [previous] } = entry ? await tx.query<DirectoryPreference>(`SELECT p.*,coalesce(alias.place_id,p.place_id) AS canonical FROM place_directory_preference p
      LEFT JOIN place_alias alias ON alias.owner=p.owner AND alias.namespace=p.provider_namespace AND alias.external_id=p.provider_id
      WHERE p.owner=$1 AND p.id=ANY($2::uuid[]) ORDER BY updated_at DESC,p.id LIMIT 1 FOR UPDATE OF p`, [owner, [entry.id, ...entry.aliasIds]]) : { rows: [] as DirectoryPreference[] };
    const favorite = input.op === "nickname" ? previous?.favorite ?? false : input.op === "save" || input.favorite;
    const nickname = input.op === "nickname" ? input.nickname : previous?.nickname ?? null;
    const key = previous?.id ?? entry?.id ?? canonical?.id ?? (input.op === "save" ? input.request : input.place);
    const label = entry?.name ?? canonical?.label ?? (input.op === "save" ? input.label : "Saved place");
    const coordinates = entry?.point ?? (canonical ? point(canonical.latitude, canonical.longitude, true) : input.op === "save" ? input.point : null);
    if (previous?.origin === "imported" && !favorite && !nickname) {
      await tx.query("DELETE FROM place_directory_preference WHERE owner=$1 AND id=$2", [owner, key]);
    } else {
      await tx.query(`INSERT INTO place_directory_preference(owner,id,place_id,origin,label,latitude,longitude,regions,provider_namespace,provider_id,favorite,nickname)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT(owner,id) DO UPDATE SET favorite=excluded.favorite,nickname=excluded.nickname,revision=place_directory_preference.revision+1,updated_at=now()`,
      [owner,key,canonical?.id ?? null, entry?.origin ?? (canonical ? "canonical" : "personal"), label,coordinates?.latitude ?? null,coordinates?.longitude ?? null,
        entry?.regions ?? canonical?.regions ?? [],canonical?.namespace ?? (input.op === "save" && input.google ? "google" : null),canonical?.external_id ?? (input.op === "save" ? input.google ?? null : null),favorite,nickname]);
    }
    const current = await readPlaceDirectory(owner, tx);
    const updated = current.find(item => item.id === key || item.aliasIds.includes(key) || item.id === entry?.id);
    // Removing an independently saved imported place can remove that entry
    // after its underlying grant has gone. Report the actual disappearance.
    return updated ?? null;
  });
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
