import { z } from "zod";
import { distanceKm } from "@7book/clustering";
import type { Place } from "@7book/clustering/metadata";
import { mapRegions } from "@7book/book/map-source";
import { mapPlaces, regionPlaces } from "@7book/book/regional-map";
import { searchBoundary, type SearchBoundary } from "@7book/contracts/photo-search";
import { isAddressLabel } from "@7book/contracts/place-label";

import { matchPersonalPlaces, readPersonalPlaces } from "./personal-places";
import { placesAtPin, searchGeoapify, usesGeoapify } from "./geoapify";

const label = z.string().trim().min(1).max(100).refine((value) => !/[<>\p{Cc}]/u.test(value));
const reverseResult = z.object({
  name: label.or(z.literal("")).optional(),
  category: z.string().optional(),
  type: z.string().optional(),
  addresstype: z.string().optional(),
  display_name: z.string().max(700).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lon: z.coerce.number().min(-180).max(180).optional(),
  boundingbox: z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number(), z.coerce.number()]).optional(),
  geojson: z.object({ type: z.string(), coordinates: z.unknown() }).optional(),
  address: z.record(z.string(), z.string()).optional(),
});
const venueCategories = new Set(["amenity", "leisure", "natural", "tourism", "historic", "waterway", "man_made", "shop", "attraction", "office", "sport"]);
const venueTypes = new Set(["park", "garden", "beach", "reserve", "peak", "restaurant", "cafe", "pub", "hotel", "museum", "zoo", "attraction"]);
const regionLevels = ["hamlet", "suburb", "village", "town", "city", "municipality", "county", "state", "country"];

export function placeFromReverseResult(raw: unknown) {
  const result = reverseResult.safeParse(raw);
  if (!result.success) return null;
  const { address = {}, category, name, type, addresstype, display_name: addressText } = result.data;
  const locality = [address.town, address.village, address.city, address.suburb, address.hamlet, address.municipality]
    .map((value) => label.safeParse(value)).find((value) => value.success)?.data;
  const namedAddress = Object.entries(address).find(([key, value]) => venueTypes.has(key) && label.safeParse(value).success)?.[1];
  const candidate = (venueCategories.has(category ?? "") || venueTypes.has(type ?? "") || venueTypes.has(addresstype ?? "") ? name : undefined)
    || namedAddress;
  const venue = candidate && !isAddressLabel(candidate, addressText) ? candidate : undefined;
  const place = venue || locality;
  const regions = [...new Set(regionLevels.flatMap((key) => {
    const region = label.safeParse(address[key]);
    return region.success ? [region.data] : [];
  }))];
  return place ? { name: place, locality: locality ?? place, specific: Boolean(venue), address: addressText ?? null, regions } : null;
}

function geocoder(operation: "reverse" | "search") {
  const endpoint = process.env.MAP_REVERSE_GEOCODER_URL?.trim();
  if (!endpoint) return null;
  try {
    const url = new URL(endpoint);
    if (!["https:", "http:"].includes(url.protocol) || url.hostname === "nominatim.openstreetmap.org") return null;
    if (operation === "search") for (const filter of ["countrycodes", "viewbox", "bounded"]) url.searchParams.delete(filter);
    if (operation === "search") url.pathname = url.pathname.replace(/\/reverse(?:\.php)?\/?$/u, "/search");
    if (operation === "search" && !url.pathname.endsWith("/search")) return null;
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("addressdetails", "1");
    return url;
  } catch { return null; }
}

async function readGeocoder(url: URL, signal?: AbortSignal, retry = false): Promise<unknown> {
  const timeout = AbortSignal.timeout(4000);
  try {
    const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error", headers: { accept: "application/json" } });
    if (retry && (response.status === 429 || response.status >= 500)) throw new Error("Place lookup is temporarily unavailable.");
    return response.ok ? await response.json() : null;
  } catch (error) { if (retry) throw error; return null; }
}

type PlaceMatch = Place & { placeLabel: string; detail?: string; specific?: boolean; category?: string; regions?: string[]; boundary?: SearchBoundary; source?: "geoapify" | "personal"; distanceMeters?: number };
const matchingName = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().trim();

export async function searchPhotoPlaces(query: string, near?: Place, signal?: AbortSignal, retry = false, areas = false, autocomplete = false, owner?: string): Promise<PlaceMatch[]> {
  if (usesGeoapify()) {
    const personal = owner ? matchPersonalPlaces(await readPersonalPlaces(owner), query.split(",")[0], near) : [];
    const external = await searchGeoapify(query, near, signal, retry, autocomplete).catch((error) => { if (!personal.length) throw error; return []; });
    return [...personal, ...external.filter((entry) => !personal.some((saved) => matchingName(saved.placeLabel) === matchingName(entry.placeLabel)
      && distanceKm(saved, entry) <= .035)).map((entry) => ({ ...entry, distanceMeters: near ? distanceKm(near, entry) * 1000 : undefined }))];
  }
  const url = geocoder("search");
  const local = mapPlaces(query, await mapRegions());
  if (!url) return local;
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "8");
  if (areas) {
    url.searchParams.set("polygon_geojson", "1");
    url.searchParams.set("polygon_threshold", "0.0002");
  }
  if (near) {
    const longitudeSpan = Math.min(1, 0.1 / Math.max(.1, Math.cos(near.latitude * Math.PI / 180)));
    url.searchParams.set("viewbox", [Math.max(-180, near.longitude - longitudeSpan), Math.min(90, near.latitude + .1),
      Math.min(180, near.longitude + longitudeSpan), Math.max(-90, near.latitude - .1)].join(","));
  }
  const raw = await readGeocoder(url, signal, retry);
  if (!Array.isArray(raw)) return local;
  const found = raw.flatMap((item): PlaceMatch[] => {
    const match = reverseResult.safeParse(item);
    if (!match.success || match.data.lat === undefined || match.data.lon === undefined) return [];
    const resolved = placeFromReverseResult(item);
    const placeLabel = match.data.name || resolved?.name;
    if (!placeLabel) return [];
    const { boundingbox, geojson } = match.data;
    const polygons = geojson?.type === "Polygon" ? [geojson.coordinates] : geojson?.type === "MultiPolygon" ? geojson.coordinates : undefined;
    const outline = searchBoundary.safeParse({ bounds: boundingbox, polygons });
    const bounds = searchBoundary.safeParse({ bounds: boundingbox });
    const boundary = areas && (polygons || !resolved?.specific) ? outline.data ?? bounds.data : undefined;
    return [{ placeLabel, latitude: match.data.lat, longitude: match.data.lon,
      detail: match.data.display_name, specific: resolved?.specific, category: match.data.type ?? match.data.category, regions: resolved?.regions, boundary }];
  });
  return [...new Map([...found, ...local].map((item) => [`${item.placeLabel}:${item.latitude.toFixed(4)}:${item.longitude.toFixed(4)}`, item])).values()].slice(0, 8);
}

export async function lookupPlacesAtPin(point: Place, signal?: AbortSignal, retry = false, owner?: string) {
  const personal = owner ? matchPersonalPlaces(await readPersonalPlaces(owner), undefined, point, true) : [];
  const external = await placesAtPin(point, signal, retry).catch((error) => { if (!personal.length) throw error; return []; });
  return [...personal, ...external.filter((entry) => !personal.some((saved) => matchingName(saved.placeLabel) === matchingName(entry.placeLabel)
    && distanceKm(saved, entry) <= .035)).map((entry) => ({ ...entry, distanceMeters: distanceKm(point, entry) * 1000 }))];
}

export async function resolvePhotoPlace(point: Place, signal?: AbortSignal, retry = false, owner?: string) {
  if (usesGeoapify()) {
    const [place] = await lookupPlacesAtPin(point, signal, retry, owner);
    if (!place) return null;
    const locality = "locality" in place ? place.locality : undefined;
    const specific = place.specific && distanceKm(point, place) <= .05;
    return { name: specific ? place.placeLabel : locality ?? place.placeLabel, locality: locality ?? place.placeLabel,
      placeDetails: { ...(specific ? { latitude: place.latitude, longitude: place.longitude } : point), regions: place.regions },
      specific, address: place.detail ?? null, regions: place.regions, source: place.source, distanceMeters: place.distanceMeters };
  }
  const url = geocoder("reverse");
  if (url) {
    url.searchParams.set("lat", String(point.latitude));
    url.searchParams.set("lon", String(point.longitude));
    const reply = reverseResult.safeParse(await readGeocoder(url, signal, retry));
    const resolved = reply.success ? placeFromReverseResult(reply.data) : null;
    if (resolved && reply.success) {
      const { boundingbox, lat, lon } = reply.data;
      const contains = boundingbox && point.latitude >= boundingbox[0] && point.latitude <= boundingbox[1] &&
        point.longitude >= boundingbox[2] && point.longitude <= boundingbox[3];
      const close = lat !== undefined && lon !== undefined && distanceKm(point, { latitude: lat, longitude: lon }) <= .04;
      return resolved.specific && !contains && !close ? { ...resolved, name: resolved.locality, specific: false } : resolved;
    }
  }
  const nearest = regionPlaces(await mapRegions()).map((item) => ({ name: item.placeLabel, distance: distanceKm(point, item) }))
    .filter((place) => place.distance <= 2).sort((a, b) => a.distance - b.distance)[0];
  return nearest ? { name: nearest.name, locality: nearest.name, specific: false, address: null, regions: [nearest.name] } : null;
}
