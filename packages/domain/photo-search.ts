import { BookError } from "@7book/contracts";
import { setImmediate as yieldSearch } from "node:timers/promises";
import type { PhotoSearch, SearchArea, SearchFacet } from "@7book/contracts/photo-search";
import { embeddingSpace, lock } from "@7book/ai";
import { photoTags } from "@7book/ai/photo-tags";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type Place, type RawMetadata } from "@7book/clustering/metadata";
import { pool } from "@7book/db";
import { readAccountGallery } from "./account-gallery";
import { calendarApplies } from "./memory-order";

type SearchRow = {
  id: string | null; owner_access: boolean; name: string; note: string; width: number | null; height: number | null;
  title: string | null; raw: RawMetadata | null; overrides: RawMetadata | null; result: Record<string, unknown> | null;
  memory_place: string | null; memory_latitude: number | null; memory_longitude: number | null;
  calendar_name: string | null; latitude: number | null; longitude: number | null; regions: string[] | null;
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

function searchData(row: SearchRow) {
  const raw = row.raw ?? {}, overrides = row.overrides ?? {};
  const meta = row.owner_access ? normalizeMetadata(raw, overrides) : null;
  const calendar = row.calendar_name && meta && calendarApplies(raw, overrides, meta);
  const place = meta && !meta.placeConflict ? meta.place ?? (calendar ? point(row.latitude, row.longitude, true) : null) : null;
  const memoryPin = point(row.memory_latitude, row.memory_longitude, true);
  const memoryPlace = place && memoryPin && distanceKm(place, memoryPin) <= .2 ? row.memory_place : null;
  const date = meta?.localDate && new Date(meta.localDate + "T12:00:00Z");
  const fields: Record<SearchFacet["kind"], string[]> = {
    tag: photoTags(row.result), person: meta?.people ?? [],
    place: [meta?.label, memoryPlace, calendar ? row.calendar_name : null, ...(calendar ? row.regions ?? [] : [])]
      .filter((label): label is string => Boolean(label)),
    date: date ? [month.format(date), longDate.format(date), meta.localDate!] : [],
  };
  const shape = row.width && row.height ? row.width === row.height ? "square" : row.width > row.height ? "landscape" : "portrait" : "";
  const exif = row.owner_access ? [raw["IFD0:Make"], raw["IFD0:Model"], raw["ExifIFD:LensModel"]] : [];
  const wording = [shape, row.result?.shotType, ...Object.values(fields).flat(),
    ...(row.owner_access ? [row.title, row.name, row.note, ...exif] : [])].filter((value): value is string => typeof value === "string");
  return { id: row.id!, fields, wording: key(wording.join(" ")), place };
}

async function similarToWords(owner: string, ids: string[], text: string, requestSignal: AbortSignal) {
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
    WHERE a.owner=$1 AND a.deleted_at IS NULL AND a.id=ANY($4) AND e.embedding <=> $5::vector <= 1-$6::double precision
    ORDER BY e.embedding <=> $5::vector,a.id LIMIT 121`,
  [owner, lock.preprocessingVersion, embeddingSpace, ids, JSON.stringify(vector), threshold]);
  return rows.map(({ id }) => id);
}

export async function readPhotoSearch(viewer: string, input: PhotoSearch, signal: AbortSignal) {
  const { project, memory, reuse, text, visual, facets, area, details, ready } = input;
  const args = [viewer, project ?? null, memory ?? null, Boolean(reuse)];
  const access = `WITH scope AS (SELECT $1::uuid AS owner,true AS owner_access WHERE $2::uuid IS NULL UNION ALL
      SELECT p.owner,p.owner=$1 AS owner_access FROM project p JOIN app_profile author ON author.id=p.owner AND author.enabled
      LEFT JOIN project_share shared ON shared.project=p.id AND shared.viewer=$1
      WHERE p.id=$2 AND p.archived_at IS NULL AND (p.owner=$1 OR (NOT $4 AND NOT p.library_import
        AND (shared.role='edit' OR shared.role='view' AND $3::uuid IS NULL))))`;
  const { rows } = await pool.query<SearchRow & { scope_owner: string }>(`${access}
    SELECT scope.owner AS scope_owner,scope.owner_access,g.* FROM scope LEFT JOIN LATERAL (
      SELECT a.id,a.name,a.context_note AS note,a.width,a.height,md.raw,pa.overrides,m.title,editorial.result,
        m.location AS memory_place,m.latitude AS memory_latitude,m.longitude AS memory_longitude,
        calendar.name AS calendar_name,calendar.latitude,calendar.longitude,calendar.regions
      FROM asset a LEFT JOIN project_asset pa ON pa.project=$2 AND pa.asset=a.id AND pa.owner=scope.owner AND pa.included
      LEFT JOIN asset_metadata md ON md.asset=a.id AND scope.owner_access
      LEFT JOIN memory_asset ma ON ma.project=$2 AND ma.asset=a.id
      LEFT JOIN memory m ON m.id=ma.memory
      LEFT JOIN google_calendar_photo_place calendar ON calendar.asset=a.id AND calendar.owner=scope.owner
        AND calendar.state='matched' AND scope.owner_access
      LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND result ? 'score'
        ORDER BY created_at DESC LIMIT 1) editorial ON true
      WHERE a.owner=scope.owner AND a.deleted_at IS NULL AND (scope.owner_access AND NOT $5 OR a.state='ready')
        AND ($2::uuid IS NULL OR $4=(pa.asset IS NULL)) AND ($3::uuid IS NULL OR ma.memory=$3)
    ) g ON true`, [...args, Boolean(ready)]);
  if (!rows.length) throw new BookError("PHOTO_SEARCH_SCOPE", "These photos are unavailable.", 404);
  const needle = key(text), terms = needle.split(/[\s,]+/u).filter(Boolean);
  const suggestions = new Map<string, SearchFacet & { count: number }>();
  const matching: string[] = [];
  for (const [index, row] of rows.entries()) {
    if (index > 0 && index % 256 === 0) await yieldSearch();
    if (signal.aborted) return { ids: [], suggestions: [] };
    if (!row.id) continue;
    const photo = searchData(row);
    if (area && (!photo.place || !insidePhotoSearchArea(photo.place, area))) continue;
    if (!facets.every(({ kind, label }) => photo.fields[kind].some((value) => key(value) === key(label)))) continue;
    if (!visual) for (const [kind, values] of Object.entries(photo.fields) as [SearchFacet["kind"], string[]][]) {
      if (kind === "date" && !needle) continue;
      for (const label of new Set(values)) {
        if (label.length > 140 || needle && !key(label).includes(needle)) continue;
        const id = kind + ":" + key(label);
        const item = suggestions.get(id);
        if (item) item.count++;
        else if (!facets.some((facet) => facet.kind === kind && key(facet.label) === key(label))) suggestions.set(id, { label, kind, count: 1 });
      }
    }
    if (visual || terms.every((term) => photo.wording.includes(term))) matching.push(photo.id);
  }
  const ownerAccess = rows[0].owner_access;
  let ids = visual ? await similarToWords(rows[0].scope_owner, matching, text, signal) : needle || facets.length || area ? matching : [];
  if (visual && project) {
    const { rows: permitted } = await pool.query<{ id: string | null }>(`${access}
      SELECT authorized.id FROM scope LEFT JOIN LATERAL (
        SELECT a.id FROM asset a LEFT JOIN project_asset pa ON pa.project=$2 AND pa.asset=a.id AND pa.owner=scope.owner AND pa.included
        LEFT JOIN memory_asset ma ON ma.project=$2 AND ma.asset=a.id
        WHERE a.owner=scope.owner AND a.id=ANY($5::uuid[]) AND a.deleted_at IS NULL AND $4=(pa.asset IS NULL)
          AND ($3::uuid IS NULL OR ma.memory=$3) AND (scope.owner_access AND NOT $6 OR a.state='ready')
      ) authorized ON true`, [...args, ids, Boolean(ready)]);
    if (!permitted.length) throw new BookError("PHOTO_SEARCH_SCOPE", "These photos are unavailable.", 404);
    const allowed = new Set(permitted.map(({ id }) => id));
    ids = ids.filter((id) => allowed.has(id));
  }
  const byKind = Map.groupBy([...suggestions.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)), (item) => item.kind);
  const recommended = (["person", "tag", "place", "date"] as const).flatMap((kind) => (byKind.get(kind) ?? []).slice(0, needle ? 4 : 2));
  const limited = Boolean(visual && ids.length > 120);
  if (limited) ids = ids.slice(0, 120);
  const gallery = details && ownerAccess ? await readAccountGallery(viewer, project, reuse, ids) : undefined;
  return { ids, suggestions: recommended, gallery, limited };
}
