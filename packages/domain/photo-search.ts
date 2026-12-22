import { BookError } from "@7book/contracts";
import { setImmediate as yieldSearch } from "node:timers/promises";
import type { PhotoPersonOption, PhotoSearch, SearchArea, SearchFacet } from "@7book/contracts/photo-search";
import { embeddingSpace, lock } from "@7book/ai";
import { photoTags } from "@7book/ai/photo-tags";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import { pool, type Tx } from "@7book/db";
import { readAccountGallery } from "./account-gallery";
import { readReceivedPhotos } from "./photo-access";
import { effectivePhotoPlacement, type EffectivePlacement } from "./place-day";
import { galleryPageSize } from "@7book/contracts/photos";
import { requirePhotoUploadScope } from "./upload-receipt";
import { readPlaceDirectory } from "./personal-places";

type SearchRow = {
  id: string | null; owner_access: boolean; name: string; note: string; width: number | null; height: number | null;
  title: string | null; raw: RawMetadata | null; overrides: RawMetadata | null; result: Record<string, unknown> | null;
  memory_place: string | null; memory_latitude: number | null; memory_longitude: number | null;
  profiles: { key: string; name: string; id: string }[]; people_count: number;
};

const key = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
const longDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const month = new Intl.DateTimeFormat("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });

function ringContains([longitude, latitude]: [number, number], ring: [number, number][]) {
  const wrap = (value: number) => ((value - ring[0][0] + 540) % 360) - 180;
  const x = wrap(longitude);
  let inside = false;
  for (let i = 0, previous = ring.length - 1; i < ring.length; previous = i++) {
    const [a, y] = ring[i];
    const [b, priorY] = ring[previous];
    const left = wrap(a), right = wrap(b);
    const cross = (x - left) * (priorY - y) - (latitude - y) * (right - left);
    if (Math.abs(cross) < 1e-10 && x >= Math.min(left, right) && x <= Math.max(left, right)
      && latitude >= Math.min(y, priorY) && latitude <= Math.max(y, priorY)) return true;
    if ((y > latitude) !== (priorY > latitude) && x < left + (right - left) * (latitude - y) / (priorY - y)) inside = !inside;
  }
  return inside;
}

export function insidePhotoSearchArea(place: Place, area: SearchArea) {
  if (!area.boundary) return distanceKm(place, area) <= area.radius;
  const { latitude, longitude } = place;
  const [south, north, west, east] = area.boundary.bounds;
  if (latitude < south || latitude > north || (west <= east ? longitude < west || longitude > east : longitude < west && longitude > east)) return false;
  return !area.boundary.polygons?.length || area.boundary.polygons.some(([shell, ...holes]) =>
    ringContains([longitude, latitude], shell) && !holes.some((hole) => ringContains([longitude, latitude], hole)));
}

function searchData(row: SearchRow, placement?: EffectivePlacement) {
  const raw = row.raw ?? {}, overrides = row.overrides ?? {};
  const meta = row.owner_access ? normalizeMetadata(raw, overrides) : null;
  if (meta && placement) {
    meta.localDate = placement.local_day;
    meta.label = placement.label;
    meta.place = point(placement.latitude, placement.longitude, true);
    meta.placeConflict = false;
  }
  const place = meta && !meta.placeConflict ? meta.place : null;
  const memoryPin = point(row.memory_latitude, row.memory_longitude, true);
  const memoryPlace = place && memoryPin && distanceKm(place, memoryPin) <= .2 ? row.memory_place : null;
  const date = meta?.localDate && new Date(meta.localDate + "T12:00:00Z");
  const aliases = new Map(row.profiles.map((profile) => [profile.key, profile]));
  const identities: PhotoPersonOption[] = meta?.people.map((name) => {
    const original = name.normalize("NFC").toLowerCase();
    const profile = aliases.get(original);
    return profile ? { label: profile.name, personKey: profile.id, importedLabel: name }
      : { label: name, personKey: "imported:" + original };
  }) ?? row.profiles.map(({ id, name }) => ({ label: name, personKey: id }));
  const people = [...new Map(identities.map((person) => [person.personKey, person])).values()];
  const fields: Record<SearchFacet["kind"], string[]> = {
    tag: photoTags(row.result), person: people.map(({ label }) => label),
    place: [meta?.label, memoryPlace]
      .filter((label): label is string => Boolean(label)),
    date: date ? [month.format(date), longDate.format(date), meta.localDate!] : [],
  };
  const shape = row.width && row.height ? row.width === row.height ? "square" : row.width > row.height ? "landscape" : "portrait" : "";
  const exif = row.owner_access ? [raw["IFD0:Make"], raw["IFD0:Model"], raw["ExifIFD:LensModel"]] : [];
  const wording = [shape, row.result?.shotType, ...Object.values(fields).flat(), ...meta?.people ?? [],
    ...(row.owner_access ? [row.title, row.name, row.note, ...exif] : [])].filter((value): value is string => typeof value === "string");
  return { id: row.id!, fields, wording: key(wording.join(" ")), place, people, placeId: placement?.place_id };
}

async function similarToWords(owner: string | null, ids: string[], text: string, requestSignal: AbortSignal) {
  if (!ids.length) return [];
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(25_000)]);
  const result = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/text-embedding", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal,
  }).catch(() => null);
  const encoded = result?.ok ? await result.json().catch(() => null) : null;
  const vector: unknown = encoded?.vector;
  const threshold: unknown = encoded?.threshold;
  if (!Array.isArray(vector) || vector.length !== lock.embedding.dimension || !vector.every(Number.isFinite) ||
    typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
    throw new BookError("PHOTO_VISUAL_SEARCH", "Visual search is temporarily unavailable. You can still search by photo details.", 503);
  }
  const { rows } = await pool.query<{ id: string }>(`SELECT a.id FROM asset a
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$2
    JOIN asset_embedding e ON e.asset=a.id AND e.input_checksum=d.checksum AND e.preprocess_version=$2 AND e.space=$3
    WHERE ($1::uuid IS NULL OR a.owner=$1) AND a.deleted_at IS NULL AND a.id=ANY($4) AND e.embedding <=> $5::vector <= 1-$6::double precision
    ORDER BY e.embedding <=> $5::vector,a.id LIMIT 121`,
  [owner, lock.preprocessingVersion, embeddingSpace, ids, JSON.stringify(vector), threshold]);
  return rows.map(({ id }) => id);
}

export async function readPhotoSearch(viewer: string, input: PhotoSearch, signal: AbortSignal, db: Pick<Tx, "query"> = pool) {
  const { project, memory, reuse, text, visual, facets, area, details, ready, me, sharedLibrary,batch,place: placeScope } = input;
  if(batch){
    if(project||memory||reuse||sharedLibrary||placeScope)throw new BookError("UPLOAD_SCOPE","Open this upload in All photos.",409);
    await requirePhotoUploadScope(viewer,batch,db);
  }
  if (placeScope && (project || memory || reuse || sharedLibrary || batch)) throw new BookError("PHOTO_SEARCH_SCOPE", "Open this place in All photos.", 409);
  const place = placeScope ? (await readPlaceDirectory(viewer, db)).find(entry => entry.id === placeScope || entry.aliasIds.includes(placeScope)) : null;
  if (placeScope && !place) throw new BookError("PHOTO_SEARCH_SCOPE", "This place is unavailable.", 404);
  const args = [viewer, project ?? null, memory ?? null, Boolean(reuse), Boolean(ready), Boolean(sharedLibrary),batch??null];
  const access = `WITH scope AS (SELECT $1::uuid AS owner,true AS owner_access WHERE $2::uuid IS NULL UNION ALL
      SELECT DISTINCT g.owner,false AS owner_access FROM received_photo_access g
      JOIN app_profile author ON author.id=g.owner AND author.enabled
      WHERE $6 AND g.viewer=$1 AND g.owner<>$1 UNION ALL
      SELECT p.owner,p.owner=$1 AS owner_access FROM project p JOIN app_profile author ON author.id=p.owner AND author.enabled
      LEFT JOIN project_share shared ON shared.project=p.id AND shared.viewer=$1
      WHERE p.id=$2 AND p.archived_at IS NULL AND NOT p.conversion_draft AND NOT p.historical_archive AND (p.owner=$1 OR (NOT $4 AND NOT p.library_import
        AND (shared.role='edit' AND NOT EXISTS(SELECT 1 FROM project_history h WHERE h.project=p.id AND h.review_required) OR shared.role IN ('view','edit') AND $3::uuid IS NULL))))`;
  const { rows } = await db.query<SearchRow & { scope_owner: string }>(`${access}
    SELECT scope.owner AS scope_owner,scope.owner_access,g.* FROM scope LEFT JOIN LATERAL (
      SELECT a.id,a.name,a.context_note AS note,a.width,a.height,CASE WHEN scope.owner_access THEN md.raw END AS raw,pa.overrides,m.title,editorial.result,
        m.location AS memory_place,m.latitude AS memory_latitude,m.longitude AS memory_longitude,
        coalesce(person.profiles,'[]') AS profiles,coalesce(cardinality(md.people_keys),0) AS people_count
      FROM asset a LEFT JOIN project_asset pa ON pa.project=$2 AND pa.asset=a.id AND pa.owner=scope.owner AND pa.included
      LEFT JOIN asset_metadata md ON md.asset=a.id
      LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('key',b.person_key,'id',b.profile,'name',p.display_name)) AS profiles
        FROM photo_person_profile b JOIN app_profile p ON p.id=b.profile AND p.enabled
        WHERE b.owner=a.owner AND b.person_key=ANY(md.people_keys)) person ON true
      LEFT JOIN memory_asset ma ON ma.project=$2 AND ma.asset=a.id
      LEFT JOIN memory m ON m.id=ma.memory
      LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND result ? 'score'
        ORDER BY created_at DESC LIMIT 1) editorial ON true
      WHERE a.owner=scope.owner AND a.deleted_at IS NULL AND (scope.owner_access AND NOT $5 AND NOT $6 OR a.state='ready')
        AND (NOT $6 OR EXISTS(SELECT 1 FROM received_photo_access g WHERE g.viewer=$1 AND g.owner=a.owner AND g.asset=a.id))
        AND ($2::uuid IS NULL OR $4=(pa.asset IS NULL)) AND ($3::uuid IS NULL OR ma.memory=$3)
        AND ($7::uuid IS NULL OR EXISTS(SELECT 1 FROM imported_photo_name n WHERE n.batch=$7 AND n.asset=a.id))
        AND ($8::uuid[] IS NULL OR a.id=ANY($8::uuid[]))
    ) g ON true`, [...args, place?.assets ?? null]);
  if (!rows.length) throw new BookError("PHOTO_SEARCH_SCOPE", "These photos are unavailable.", 404);
  const scope = rows.find((row) => row.owner_access);
  const effective = new Map(scope ? (await effectivePhotoPlacement(db, scope.scope_owner,
    input.reuse ? null : input.project ?? null, rows.flatMap((row) => row.owner_access && row.id ? [row.id] : []))).map((row) => [row.asset, row]) : []);
  const needle = key(text), terms = needle.split(/[\s,]+/u).filter(Boolean);
  const suggestions = new Map<string, SearchFacet & { count: number }>();
  const knownPeople = new Map<string, PhotoPersonOption>();
  const selectedPeople = new Map(facets.filter(({ kind }) => kind === "person")
    .map((facet) => [facet.personKey ?? key(facet.label), facet]));
  const matchesPerson = (facet: SearchFacet, person: PhotoPersonOption) => facet.personKey
    ? facet.personKey === person.personKey : key(facet.label) === key(person.label) || key(facet.label) === key(person.importedLabel ?? "");
  const matching: string[] = [];
  let hasMe = false;
  for (const [index, row] of rows.entries()) {
    if (index > 0 && index % 256 === 0) await yieldSearch();
    if (signal.aborted) return { ids: [], suggestions: [] };
    if (!row.id) continue;
    const photo = searchData(row, effective.get(row.id));
    const linkedToMe = row.profiles.some(({ id }) => id === viewer);
    hasMe ||= linkedToMe;
    for (const person of photo.people) knownPeople.set(person.personKey, person);
    if (area && (!photo.place || !insidePhotoSearchArea(photo.place, area))) continue;
    if (me && !linkedToMe) continue;
    if (!facets.filter((facet) => facet.kind === "person").every((facet) => photo.people.some((person) => matchesPerson(facet, person)))) continue;
    if (![...Map.groupBy(facets.filter((facet) => facet.kind !== "person"), (facet) => facet.kind)].every(([kind, choices]) =>
      choices.some((facet) => facet.placeId ? photo.placeId === facet.placeId : photo.fields[kind].some((value) => key(value) === key(facet.label))))) continue;
    if (input.peopleMode === "only" && (selectedPeople.size || me)) {
      const actual = photo.people.length + (row.owner_access ? 0 : Math.max(0, row.people_count - row.profiles.length));
      const own = photo.people.find(({ personKey }) => personKey === viewer);
      const expected = selectedPeople.size + Number(Boolean(me) && !(own && [...selectedPeople.values()].some((facet) => matchesPerson(facet, own))));
      if (actual !== expected) continue;
    }
    if (!visual && needle) for (const person of photo.people) {
      if (!key(person.label).includes(needle) && !key(person.importedLabel ?? "").includes(needle)) continue;
      const id = "person:" + person.personKey;
      const entry = suggestions.get(id);
      if (entry) entry.count++;
      else if (![...selectedPeople.values()].some((facet) => matchesPerson(facet, person))) {
        suggestions.set(id, { kind: "person", label: person.label, personKey: person.personKey, count: 1 });
      }
    }
    if (!visual) for (const [kind, values] of Object.entries(photo.fields) as [SearchFacet["kind"], string[]][]) {
      if (kind === "person" || kind === "date" && !needle) continue;
      for (const label of new Set(values)) {
        if (label.length > 140 || needle && !key(label).includes(needle)) continue;
        const placeId = kind === "place" ? photo.placeId ?? undefined : undefined;
        const id = kind + ":" + (placeId ?? key(label));
        const item = suggestions.get(id);
        if (item) item.count++;
        else if (!facets.some((facet) => facet.kind === kind && (placeId ? facet.placeId === placeId : key(facet.label) === key(label)))) suggestions.set(id, { label, kind, placeId, count: 1 });
      }
    }
    if (visual || terms.every((term) => photo.wording.includes(term))) matching.push(photo.id);
  }
  const ownerAccess = rows[0].owner_access;
  let ids = visual ? await similarToWords(sharedLibrary ? null : rows[0].scope_owner, matching, text, signal)
    : needle || facets.length || area || me || sharedLibrary || batch || placeScope ? matching : [];
  if (visual && (project || sharedLibrary)) {
    const checkPeople = Boolean(me || selectedPeople.size);
    const { rows: permitted } = await db.query<{ id: string | null; people_count: number; profiles: SearchRow["profiles"] }>(`${access}
      SELECT authorized.* FROM scope LEFT JOIN LATERAL (
        SELECT a.id,coalesce(cardinality(md.people_keys),0) AS people_count,
          coalesce((SELECT jsonb_agg(jsonb_build_object('key',b.person_key,'id',b.profile,'name',p.display_name))
            FROM photo_person_profile b JOIN app_profile p ON p.id=b.profile AND p.enabled
            WHERE b.owner=a.owner AND b.person_key=ANY(md.people_keys)),'[]') AS profiles
        FROM asset a LEFT JOIN project_asset pa ON pa.project=$2 AND pa.asset=a.id AND pa.owner=scope.owner AND pa.included
        LEFT JOIN memory_asset ma ON ma.project=$2 AND ma.asset=a.id
        LEFT JOIN asset_metadata md ON md.asset=a.id AND $9
        WHERE a.owner=scope.owner AND a.id=ANY($8::uuid[]) AND a.deleted_at IS NULL
          AND ($2::uuid IS NULL OR $4=(pa.asset IS NULL)) AND ($3::uuid IS NULL OR ma.memory=$3)
          AND ($7::uuid IS NULL OR EXISTS(SELECT 1 FROM imported_photo_name n WHERE n.batch=$7 AND n.asset=a.id))
          AND (scope.owner_access AND NOT $5 AND NOT $6 OR a.state='ready')
          AND (NOT $6 OR EXISTS(SELECT 1 FROM received_photo_access g WHERE g.viewer=$1 AND g.owner=a.owner AND g.asset=a.id))
      ) authorized ON true`, [...args, ids, checkPeople]);
    if (!permitted.length) throw new BookError("PHOTO_SEARCH_SCOPE", "These photos are unavailable.", 404);
    const snapshot = new Map(rows.map((row) => [row.id, row]));
    const identities = (row: Pick<SearchRow, "profiles" | "people_count">) =>
      [String(row.people_count), ...row.profiles.map(({ id, key, name }) => JSON.stringify([id, key, name])).sort()].join("|");
    const allowed = new Set(permitted.flatMap((row) => {
      if (!row.id) return [];
      const previous = snapshot.get(row.id);
      return !checkPeople || previous && identities(previous) === identities(row) ? [row.id] : [];
    }));
    ids = ids.filter((id) => allowed.has(id));
  }
  if (visual && placeScope) {
    const current = (await readPlaceDirectory(viewer, db)).find(entry => entry.id === placeScope || entry.aliasIds.includes(placeScope));
    const permitted = new Set(current?.assets ?? []);
    ids = ids.filter(asset => permitted.has(asset));
  }
  const byKind = Map.groupBy([...suggestions.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)), (item) => item.kind);
  const recommended = (["person", "tag", "place", "date"] as const).flatMap((kind) => (byKind.get(kind) ?? []).slice(0, needle ? 4 : 2));
  const limited = Boolean(visual && ids.length > 120);
  if (limited) ids = ids.slice(0, 120);
  const gallery = details && ownerAccess && !sharedLibrary ? await readAccountGallery(viewer, project, reuse, ids, { after: input.after, limit: galleryPageSize,batch }, db) : undefined;
  const received = details && sharedLibrary ? await readReceivedPhotos(viewer, undefined, ids) : undefined;
  const omitVisualIdentities = visual && (sharedLibrary || !ownerAccess);
  const personOptions = [...knownPeople.values()].sort((a, b) => a.label.localeCompare(b.label));
  return { ids, suggestions: recommended, gallery, received, limited, hasMe: omitVisualIdentities ? undefined : hasMe,
    people: omitVisualIdentities ? undefined : [...new Set(personOptions.map(({ label }) => label))],
    personOptions: omitVisualIdentities ? undefined : personOptions.filter(({ personKey }) => personKey !== viewer) };
}
