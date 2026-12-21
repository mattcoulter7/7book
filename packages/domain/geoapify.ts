import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { BookError } from "@7book/contracts";
import { isAddressLabel } from "@7book/contracts/place-label";
import { searchBoundary } from "@7book/contracts/photo-search";
import { distanceKm } from "@7book/clustering";
import type { Place } from "@7book/clustering/metadata";
import { pool, type Tx } from "@7book/db";

export const usesGeoapify = () => process.env.MAP_PLACE_PROVIDER === "geoapify" ||
  (process.env.MAP_PLACE_PROVIDER !== "google" && Boolean(process.env.GEOAPIFY_API_KEY?.trim()));

const text = z.string().trim().min(1).max(350).refine((value) => !/[<>\p{Cc}]/u.test(value)).optional().catch(undefined);
const coordinates = z.number().finite();
const match = z.object({
  name: text, city: text, town: text, village: text, suburb: text, district: text, county: text,
  place_id: z.string().min(1).max(512).optional(),
  state: text, country: text, formatted: text, address_line1: text, result_type: text, category: text,
  categories: z.array(z.string()).optional(), lat: coordinates.min(-90).max(90), lon: coordinates.min(-180).max(180),
  bbox: z.object({ lon1: coordinates, lat1: coordinates, lon2: coordinates, lat2: coordinates }).optional().catch(undefined),
});

function normalize(raw: unknown, nearby: boolean) {
  const parsed = match.safeParse(raw);
  if (!parsed.success) return [];
  const value = parsed.data;
  const locality = value.city ?? value.town ?? value.village ?? value.suburb ?? value.district;
  const category = value.category ?? value.categories?.at(-1) ?? value.result_type;
  const specific = Boolean(value.name && !isAddressLabel(value.name, value.formatted) &&
    (nearby || value.result_type === "amenity" || category && /^(catering|entertainment|leisure|natural|tourism|heritage|commercial|sport|accommodation)(\.|$)/u.test(category)));
  const name = nearby ? specific ? value.name : undefined : value.name ?? value.address_line1 ?? locality ?? value.state ?? value.country;
  if (!name) return [];
  const bbox = value.bbox;
  const boundary = bbox && !specific ? searchBoundary.safeParse({ bounds: [bbox.lat1, bbox.lat2, bbox.lon1, bbox.lon2] }).data : undefined;
  const regions = [...new Set([value.suburb, value.district, locality, value.county, value.state, value.country]
    .filter((name): name is string => Boolean(name && name.length <= 100)))];
  return [{ placeLabel: name.slice(0, 100), latitude: value.lat, longitude: value.lon, detail: value.formatted,
    category, specific, locality, regions, boundary, providerId: value.place_id, source: "geoapify" as const }];
}

type Match = ReturnType<typeof normalize>[number];
type Operation = "autocomplete" | "search" | "reverse" | "nearby";

function dailyLimit() {
  const raw = Number(process.env.GEOAPIFY_DAILY_LIMIT ?? 2500);
  return Number.isInteger(raw) && raw >= 1 && raw <= 3000 ? raw : 2500;
}

export async function reserveGeoapifyCredits(db: Pick<Tx, "query">, credits: number, signal?: AbortSignal) {
  if (credits > dailyLimit()) throw new BookError("PLACE_LIMIT", "Today’s place lookup limit has been reached. Try again tomorrow (UTC).", 429);
  for (let attempt = 0; attempt < 5; attempt++) {
    const updated = await db.query(`INSERT INTO geoapify_usage(day,credits) VALUES ((now() AT TIME ZONE 'UTC')::date,$2)
      ON CONFLICT(day) DO UPDATE SET credits=geoapify_usage.credits+excluded.credits,last_request=clock_timestamp()
      WHERE geoapify_usage.credits+excluded.credits<=$1 AND geoapify_usage.last_request<=clock_timestamp()-interval '260 milliseconds' RETURNING credits`, [dailyLimit(), credits]);
    if (updated.rowCount) return;
    const { rows: [usage] } = await db.query<{ credits: number }>("SELECT credits FROM geoapify_usage WHERE day=(now() AT TIME ZONE 'UTC')::date");
    if ((usage?.credits ?? 0) + credits > dailyLimit()) throw new BookError("PLACE_LIMIT", "Today’s place lookup limit has been reached. Try again tomorrow (UTC).", 429);
    await delay(265, undefined, { signal });
  }
  throw new BookError("PLACE_BUSY", "Place lookup is busy. Try again shortly.", 503);
}

async function lookup(operation: Operation, params: Record<string, string>, signal?: AbortSignal, retry = false, ownerScope?: string): Promise<Match[]> {
  const apiKey = process.env.GEOAPIFY_API_KEY?.trim();
  if (!apiKey) {
    if (retry) throw new BookError("PLACE_UNAVAILABLE", "Place lookup hasn’t been connected.", 503);
    return [];
  }
  const target = operation === "nearby" ? "/v2/places" : "/v1/geocode/" + operation;
  const query = new URLSearchParams(params);
  query.sort();
  const queryKey = new URLSearchParams(query);
  const text = query.get("text");
  if (text) queryKey.set("text", text.toLowerCase().replace(/\s+/gu, " "));
  const prefix = ownerScope ? "v2:" + ownerScope + ":" : "v1:";
  const key = createHash("sha256").update(prefix + target + "?" + queryKey).digest("hex");
  const legacyKey = queryKey.toString() === query.toString() ? key
    : createHash("sha256").update(prefix + target + "?" + query).digest("hex");
  const url = new URL(target, "https://api.geoapify.com");
  query.set("apiKey", apiKey);
  url.search = query.toString();
  const client = await pool.connect();
  let locked = false;
  try {
    // Lock the same cache key across the web and worker before reserving a credit.
    await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", ["geoapify:" + key]);
    locked = true;
    signal?.throwIfAborted();
    const { rows: [known] } = await client.query<{ key: string; result: Match[] }>(
      "SELECT key,result FROM geoapify_cache WHERE key IN ($1,$2) AND owner IS NOT DISTINCT FROM $3::uuid AND expires_at>now() ORDER BY (key=$1) DESC LIMIT 1", [key, legacyKey, ownerScope ?? null]);
    if (known) {
      if (known.key !== key) await client.query(`INSERT INTO geoapify_cache(key,result,expires_at,owner)
        SELECT $1,result,expires_at,owner FROM geoapify_cache WHERE key=$2
        ON CONFLICT(key) DO UPDATE SET result=excluded.result,expires_at=excluded.expires_at`, [key, known.key]);
      return known.result;
    }
    await reserveGeoapifyCredits(client, 1, signal);
    const timeout = AbortSignal.timeout(4500);
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new BookError("PLACE_UNAVAILABLE", "Place lookup is temporarily unavailable.", 503);
    const body: unknown = await response.json();
    const shape = operation === "nearby" ? z.object({ features: z.array(z.object({ properties: z.unknown() })) })
      : z.object({ results: z.array(z.unknown()) });
    const parsed = shape.safeParse(body);
    if (!parsed.success) throw new BookError("PLACE_UNAVAILABLE", "Place lookup is temporarily unavailable.", 503);
    const rows = "features" in parsed.data ? parsed.data.features.map(({ properties }) => properties) : parsed.data.results;
    const results = rows.slice(0, 8).flatMap((row) => normalize(row, operation === "nearby"));
    await client.query(`INSERT INTO geoapify_cache(key,result,expires_at,owner) VALUES ($1,$2,now()+interval '180 days',$3)
      ON CONFLICT(key) DO UPDATE SET result=excluded.result,expires_at=excluded.expires_at`, [key, JSON.stringify(results), ownerScope ?? null]);
    return results;
  } catch (error) {
    if (retry) {
      if (error instanceof BookError) throw error;
      throw new BookError("PLACE_UNAVAILABLE", "Place lookup is temporarily unavailable.", 503);
    }
    return [];
  } finally {
    try { if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", ["geoapify:" + key]); }
    finally { client.release(); }
  }
}

export function searchGeoapify(query: string, near?: Place, signal?: AbortSignal, retry = false, autocomplete = false, ownerScope?: string) {
  return lookup(autocomplete ? "autocomplete" : "search", { text: query.trim().normalize("NFC"), format: "json", limit: "6",
    ...(near ? { bias: `proximity:${near.longitude.toFixed(5)},${near.latitude.toFixed(5)}` } : {}) }, signal, retry, ownerScope);
}

export async function placesAtPin(point: Place, signal?: AbortSignal, retry = false, ownerScope?: string) {
  const centre = `${point.longitude.toFixed(6)},${point.latitude.toFixed(6)}`;
  const nearby = await lookup("nearby", { categories: "catering,tourism,leisure,natural,entertainment,heritage,sport,accommodation",
    filter: "circle:" + centre + ",75", bias: "proximity:" + centre, limit: "8" }, signal, retry, ownerScope);
  if (nearby.length) return nearby.sort((a, b) => distanceKm(point, a) - distanceKm(point, b));
  const reverse = await lookup("reverse", { lat: point.latitude.toFixed(6), lon: point.longitude.toFixed(6), format: "json", limit: "1" }, signal, retry, ownerScope);
  return reverse.map((entry) => entry.specific || !entry.locality ? entry : { ...entry, placeLabel: entry.locality.slice(0, 100) });
}

export async function pruneGeoapifyCache() {
  await pool.query("DELETE FROM geoapify_cache WHERE expires_at<now()");
  await pool.query("DELETE FROM geoapify_usage WHERE day<current_date-35");
}
