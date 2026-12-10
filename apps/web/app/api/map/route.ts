import { requireAccount } from "@7book/domain/auth";
import { distanceKm } from "@7book/clustering";
import { point } from "@7book/clustering/metadata";
import { mapRegions } from "@7book/book/map-source";
import { interactiveWorld, mapPlaces, regionPlaces } from "@7book/book/regional-map";

export async function GET(request: Request) {
  if (!await requireAccount(request.headers).catch(() => null)) return new Response(null, { status: 401 });
  const url = new URL(request.url);
  const headers = { "cache-control": "private, no-store" };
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
  const regions = await mapRegions();
  if (url.searchParams.has("q")) {
    const query = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
    return Response.json(query.length < 2 ? [] : mapPlaces(query, regions), { headers });
  }
  if (url.searchParams.has("lat") && url.searchParams.has("lon")) {
    const coordinate = point(Number(url.searchParams.get("lat")), Number(url.searchParams.get("lon")), true);
    if (!coordinate) return Response.json(null, { headers });
    const nearest = regionPlaces(regions).map((place) => ({ place, distance: distanceKm(coordinate, place) }))
      .reduce<{ place: { placeLabel: string }; distance: number } | null>((closest, item) =>
        item.distance <= 2 && (!closest || item.distance < closest.distance) ? item : closest, null);
    return Response.json(nearest?.place ?? null, { headers });
  }
  const [w, s, e, n] = regions[0].bounds;
  const detailed = { type: "FeatureCollection", features: regions.flatMap((region) => region.features) };
  return Response.json({ world: interactiveWorld, local: detailed, centre: [(w + e) / 2, (s + n) / 2],
    attribution: [...new Set(regions.map((region) => region.attribution))].join(" · "), tiles: Boolean(process.env.MAP_PMTILES_URL) }, { headers });
}
