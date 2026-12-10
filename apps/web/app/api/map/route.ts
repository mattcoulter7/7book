import { requireAccount } from "@7book/domain/auth";
import { interactiveWorld, localMap, mapAttribution, mapPlaces } from "@7book/book/regional-map";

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
  if (url.searchParams.has("q")) {
    const query = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
    return Response.json(query.length < 2 ? [] : mapPlaces(query), { headers });
  }
  return Response.json({ world: interactiveWorld, local: localMap, attribution: mapAttribution, tiles: Boolean(process.env.MAP_PMTILES_URL) }, { headers });
}
