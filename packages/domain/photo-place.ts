import { z } from "zod";
import { distanceKm } from "@7book/clustering";
import type { Place } from "@7book/clustering/metadata";
import { mapRegions } from "@7book/book/map-source";
import { regionPlaces } from "@7book/book/regional-map";

const label = z.string().trim().min(1).max(100).refine((value) => !/[<>\p{Cc}]/u.test(value));
const reverseResult = z.object({
  name: label.or(z.literal("")).optional(),
  category: z.string().optional(),
  type: z.string().optional(),
  address: z.record(z.string(), z.string()).optional(),
});
const venueCategories = new Set(["amenity", "leisure", "natural", "tourism", "historic", "waterway", "man_made", "shop"]);

export function placeFromReverseResult(raw: unknown) {
  const result = reverseResult.safeParse(raw);
  if (!result.success) return null;
  const { address = {}, category, name } = result.data;
  const locality = [address.town, address.village, address.city, address.suburb, address.hamlet, address.municipality]
    .map((value) => label.safeParse(value)).find((value) => value.success)?.data;
  const venue = category && venueCategories.has(category) ? name : undefined;
  const place = venue || locality;
  return place ? { name: place, locality: locality ?? place } : null;
}

export async function resolvePhotoPlace(point: Place) {
  const endpoint = process.env.MAP_REVERSE_GEOCODER_URL?.trim();
  if (endpoint) {
    try {
      const url = new URL(endpoint);
      if (!["https:", "http:"].includes(url.protocol) || url.hostname === "nominatim.openstreetmap.org") throw new Error("Invalid endpoint");
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("lat", String(point.latitude));
      url.searchParams.set("lon", String(point.longitude));
      const response = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: "error", headers: { accept: "application/json" } });
      if (response.ok) {
        const resolved = placeFromReverseResult(await response.json());
        if (resolved) return resolved;
      }
    } catch {
      // Continue with local place names when the configured source is unavailable.
    }
  }
  const nearest = regionPlaces(await mapRegions()).map((item) => ({ name: item.placeLabel, distance: distanceKm(point, item) }))
    .filter((place) => place.distance <= 2).sort((a, b) => a.distance - b.distance)[0];
  return nearest ? { name: nearest.name, locality: nearest.name } : null;
}
