import { geoMercator, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import land from "world-atlas/land-50m.json";
import melbourne from "./data/melbourne.geojson.json";
import type { FeatureCollection, GeoJsonProperties, Geometry, Point } from "geojson";
import type { ScenePath } from "./types";

type Coordinate = { latitude: number; longitude: number };
const world = feature(land as unknown as Parameters<typeof feature>[0], "land") as unknown as FeatureCollection;
export const localMap = melbourne as unknown as FeatureCollection<Geometry, GeoJsonProperties> & { version: string; bounds: [number, number, number, number] };
export const mapAttribution = "Vicmap © State of Victoria · CC BY 4.0 · Natural Earth";
const cap = (y: number) => Math.max(-80, Math.min(80, y));
const wrap = (x: number) => ((x + 540) % 360) - 180;

export function mapBounds(points: Coordinate[]) {
  if (!points.length) return null;
  const longitudes = points.map((point) => ((point.longitude % 360) + 360) % 360).sort((a, b) => a - b);
  let maxGap = -1;
  let split = 0;
  for (let i = 0; i < longitudes.length; i++) {
    const next = longitudes[(i + 1) % longitudes.length] + (i === longitudes.length - 1 ? 360 : 0);
    if (next - longitudes[i] > maxGap) { maxGap = next - longitudes[i]; split = i; }
  }
  const west = longitudes[(split + 1) % longitudes.length];
  const span = 360 - maxGap;
  const south = Math.min(...points.map((point) => cap(point.latitude)));
  const north = Math.max(...points.map((point) => cap(point.latitude)));
  const width = Math.min(360, Math.max(points.length === 1 ? .16 : .12, span * 1.32));
  const height = Math.max(.11, (north - south) * 1.36);
  const centre = [wrap(west + span / 2), (north + south) / 2] as [number, number];
  return { centre, width, height, span, bounds: [centre[0] - width / 2, cap(centre[1] - height / 2),
    centre[0] + width / 2, cap(centre[1] + height / 2)] as [number, number, number, number] };
}

const mercator = (lat: number) => Math.log(Math.tan(Math.PI / 4 + cap(lat) * Math.PI / 360));
export function regionalMap(points: Coordinate[], panel = { x: 42, y: 101, w: 636, h: 392 }) {
  const fit = mapBounds(points);
  if (!fit) return null;
  const [lon, lat] = fit.centre;
  const [west, south, east, north] = localMap.bounds;
  const local = points.some((point) => point.longitude >= west && point.longitude <= east && point.latitude >= south && point.latitude <= north);
  const widthRadians = fit.width * Math.PI / 180;
  const heightRadians = Math.max(.001, mercator(fit.bounds[3]) - mercator(fit.bounds[1]));
  const scale = Math.min((panel.w - 62) / widthRadians, (panel.h - 62) / heightRadians);
  const projection = geoMercator().rotate([-lon, 0]).center([0, lat])
    .scale(scale).translate([panel.x + panel.w / 2, panel.y + panel.h / 2])
    .clipExtent([[panel.x, panel.y], [panel.x + panel.w, panel.y + panel.h]]);
  const path = geoPath(projection);
  const useLocalLand = local && fit.width <= .65 && fit.height <= .48;
  const shapes: ScenePath[] = [{ path: path(world) ?? "", fill: "#c7dcc6" }];
  if (useLocalLand) {
    shapes.length = 0;
    for (const item of localMap.features.filter((item) => item.properties?.kind === "land")) {
      const geo = path(item); if (geo) shapes.push({ path: geo, fill: "#d9e4ca" });
    }
  }
  if (local && fit.width < 12) {
    for (const item of localMap.features.filter((item) => item.properties?.kind === "road")) {
      const geo = path(item); if (geo) shapes.push({ path: geo, fill: "none", stroke: "#fff9ec" });
    }
  }
  const textPoints: { name: string; x: number; y: number }[] = [];
  for (const item of localMap.features) {
    if (item.properties?.kind !== "place" || typeof item.properties?.name !== "string") continue;
    const [x, y] = projection((item.geometry as Point).coordinates as [number, number]) ?? [-1, -1];
    if (x < panel.x + 34 || x > panel.x + panel.w - 74 || y < panel.y + 14 || y > panel.y + panel.h - 12) continue;
    if (textPoints.some((mark) => Math.abs(mark.x - x) < 88 && Math.abs(mark.y - y) < 24)) continue;
    if (points.some((point) => {
      const coords = projection([point.longitude, cap(point.latitude)]);
      return coords && Math.abs(coords[0] - x) < 40 && Math.abs(coords[1] - y) < 23;
    })) continue;
    textPoints.push({ name: item.properties.name, x, y });
    if (textPoints.length >= 14) break;
  }
  return { project: (point: Coordinate) => projection([point.longitude, cap(point.latitude)]), shapes, labels: textPoints,
    source: local ? localMap.version : "natural-earth-50m", attribution: local ? mapAttribution : "Map data from Natural Earth",
    local, bounds: fit.bounds, width: fit.width };
}

export function mapPlaces(query: string) {
  const needle = query.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return localMap.features.filter((item) => item.properties?.kind === "place" && String(item.properties.name).toLowerCase().includes(needle))
    .slice(0, 12).map((item) => {
      const [longitude, latitude] = (item.geometry as Point).coordinates;
      return { placeLabel: String(item.properties?.name), latitude, longitude };
    });
}
export const interactiveWorld = world;
