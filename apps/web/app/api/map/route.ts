import { BookError } from "@7book/contracts";
import { usesGeoapify } from "@7book/domain/geoapify";
import { requireAccount } from "@7book/domain/auth";
import { point } from "@7book/clustering/metadata";
import { lookupPlacesAtPin, resolvePhotoPlace, searchPhotoPlaces } from "@7book/domain/photo-place";
import { mapRegions } from "@7book/book/map-source";
import { interactiveWorld } from "@7book/book/regional-map";

export async function GET(request: Request) {
  const user = await requireAccount(request.headers).catch(() => null);
  if (!user) return new Response(null, { status: 401 });
  const url = new URL(request.url);
  const headers = { "cache-control": "private, no-store" };
  const placeProvider = usesGeoapify() ? "geoapify" : "google";
  if (url.searchParams.has("config")) {
    const googleMapsBrowserKey = process.env.GOOGLE_MAPS_BROWSER_KEY?.trim() || null;
    if (!url.searchParams.has("picker")) return Response.json({ googleMapsBrowserKey, placeProvider }, { headers });
    const [region] = await mapRegions();
    const [west, south, east, north] = region.bounds;
    return Response.json({ googleMapsBrowserKey, placeProvider, centre: [(west + east) / 2, (south + north) / 2] }, { headers });
  }
  if (url.searchParams.has("tiles")) {
    const source = process.env.MAP_PMTILES_URL;
    if (!source || request.headers.get("range")?.match(/^bytes=\d+-\d+$/u) === null) return new Response(null, { status: 404 });
    const response = await fetch(source, { headers: { range: request.headers.get("range") ?? "bytes=0-16383" },
      signal: AbortSignal.timeout(12_000) }).catch(() => null);
    if (!response || response.status !== 206) return new Response(null, { status: 503 });
    const outgoing = new Headers(headers);
    for (const name of ["content-range", "content-length", "content-type", "etag", "accept-ranges"]) {
      const value = response.headers.get(name); if (value) outgoing.set(name, value);
    }
    return new Response(response.body, { status: 206, headers: outgoing });
  }
  const coordinates = url.searchParams.has("lat") && url.searchParams.has("lon")
    ? point(Number(url.searchParams.get("lat")), Number(url.searchParams.get("lon")), true) : null;
  try {
    if (url.searchParams.has("q")) {
      const query = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
      return Response.json(query.length < 2 ? [] : await searchPhotoPlaces(query, coordinates ?? undefined, request.signal,
        placeProvider === "geoapify", url.searchParams.has("area"), url.searchParams.has("autocomplete"), user.id), { headers });
    }
    if (url.searchParams.has("nearby") && placeProvider === "geoapify") {
      return Response.json(coordinates ? await lookupPlacesAtPin(coordinates, request.signal, true, user.id) : [], { headers });
    }
    if (url.searchParams.has("lat") && url.searchParams.has("lon")) {
      const coordinate = point(Number(url.searchParams.get("lat")), Number(url.searchParams.get("lon")), true);
      if (!coordinate) return Response.json(null, { headers });
      const match = await resolvePhotoPlace(coordinate, request.signal, placeProvider === "geoapify", user.id);
      return Response.json(match ? { ...coordinate, placeLabel: match.name, ...("placeDetails" in match ? { placeDetails: match.placeDetails, source: match.source, distanceMeters: match.distanceMeters } : {}) } : null, { headers });
    }
  } catch (error) {
    if (error instanceof BookError) return Response.json({ message: error.message }, { status: error.status, headers });
    if (placeProvider === "geoapify") return Response.json({ message: "Place lookup is temporarily unavailable." }, { status: 503, headers });
    throw error;
  }
  const regions = await mapRegions();
  const [w, s, e, n] = regions[0].bounds;
  const detailed = { type: "FeatureCollection", features: regions.flatMap((region) => region.features) };
  return Response.json({ world: interactiveWorld, local: detailed, centre: [(w + e) / 2, (s + n) / 2],
    attribution: [...new Set(regions.map((region) => region.attribution))].join(" · "), tiles: Boolean(process.env.MAP_PMTILES_URL),
    googleMapsBrowserKey: process.env.GOOGLE_MAPS_BROWSER_KEY?.trim() || null }, { headers });
}
