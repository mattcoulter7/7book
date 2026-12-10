import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { localMap, type MapRegion } from "./regional-map";

const lon = z.number().min(-180).max(180);
const lat = z.number().min(-85).max(85);
const position = z.tuple([lon, lat]);
const line = z.array(position).min(2);
const ring = z.array(position).min(4);
const polygon = z.array(ring).min(1);
const label = z.string().trim().min(1).max(100).refine((text) => !/[<>\p{Cc}]/u.test(text));
const geometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: position }),
  z.object({ type: z.literal("LineString"), coordinates: line }),
  z.object({ type: z.literal("MultiLineString"), coordinates: z.array(line).min(1) }),
  z.object({ type: z.literal("Polygon"), coordinates: polygon }),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(polygon).min(1) }),
]);
const region = z.object({ type: z.literal("FeatureCollection"), version: label, name: label, attribution: label,
  bounds: z.tuple([lon, lat, lon, lat]).refine(([w, s, e, n]) => w < e && s < n),
  features: z.array(z.object({ type: z.literal("Feature"), geometry, properties: z.object({
    kind: z.enum(["land", "road", "place"]), name: label.optional(),
  }) }).refine(({ geometry, properties }) => properties.kind === "place" ? geometry.type === "Point" && Boolean(properties.name)
    : properties.kind === "land" ? geometry.type.endsWith("Polygon") : geometry.type.endsWith("LineString"))).max(100_000),
});

let configured: Promise<MapRegion[]> | undefined;
export function mapRegions(): Promise<MapRegion[]> {
  return configured ??= (async () => {
    const files = (process.env.MAP_REGION_FILES ?? "").split(",").map((path) => path.trim()).filter(Boolean);
    const regions: MapRegion[] = [];
    for (const path of files.slice(0, 4)) {
      try {
        if ((await stat(path)).size > 12_000_000) throw new Error("Regional map data is too large.");
        regions.push(region.parse(JSON.parse(await readFile(path, "utf8"))));
      } catch { console.warn("A configured regional map could not be loaded."); }
    }
    return [...regions, localMap];
  })();
}
