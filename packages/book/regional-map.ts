import { geoMercator, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import land from "world-atlas/land-50m.json";
import melbourne from "./data/melbourne.geojson.json";
import type { FeatureCollection, GeoJsonProperties, Geometry, Point } from "geojson";
import type { ScenePath } from "./types";

type Coordinate = { latitude: number; longitude: number };
export type MapRegion = FeatureCollection<Geometry, GeoJsonProperties> & {
  version: string; bounds: [number, number, number, number]; name: string; attribution: string;
};
const world = feature(land as unknown as Parameters<typeof feature>[0], "land") as unknown as FeatureCollection;
export const mapAttribution = "Vicmap © State of Victoria · CC BY 4.0 · Natural Earth";
export const localMap = { ...melbourne, name: "Melbourne", attribution: mapAttribution } as unknown as MapRegion;
export const mapWater = "#a9e0e6";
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
export function withinRegion(point: Coordinate, region: MapRegion) {
  const [west, south, east, north] = region.bounds;
  return point.longitude >= west && point.longitude <= east && point.latitude >= south && point.latitude <= north;
}

export function regionalMap(points: Coordinate[], panel = { x: 42, y: 101, w: 636, h: 392 }, regions = [localMap]) {
  const fit = mapBounds(points);
  if (!fit) return null;
  const [lon, lat] = fit.centre;
  const matched = regions.filter((region) => points.some((point) => withinRegion(point, region)));
  const nearby = matched.find((region) => withinRegion({ longitude: lon, latitude: lat }, region));
  const widthRadians = fit.width * Math.PI / 180;
  const heightRadians = Math.max(.001, mercator(fit.bounds[3]) - mercator(fit.bounds[1]));
  const padding = Math.min(48, Math.min(panel.w, panel.h) * .12);
  const scale = Math.min((panel.w - padding) / widthRadians, (panel.h - padding) / heightRadians);
  const projection = geoMercator().rotate([-lon, 0]).center([0, lat])
    .scale(scale).translate([panel.x + panel.w / 2, panel.y + panel.h / 2])
    .clipExtent([[panel.x, panel.y], [panel.x + panel.w, panel.y + panel.h]]);
  const path = geoPath(projection);
  const shapes: ScenePath[] = [{ path: path(world) ?? "", fill: "#f0eade" }];
  if (nearby && fit.width <= .65 && fit.height <= .48) {
    const regionalLand = nearby.features.flatMap((item) => {
      const geo = item.properties?.kind === "land" ? path(item) : null;
      return geo ? [{ path: geo, fill: "#f0eade" }] : [];
    });
    if (regionalLand.length) {
      const [west, south, east, north] = nearby.bounds;
      const footprint = path({ type: "Polygon", coordinates: [[[west, south], [west, north],
        [east, north], [east, south], [west, south]]] });
      if (footprint) shapes.push({ path: footprint, fill: mapWater }, ...regionalLand);
    }
  }
  const regionalFeatures = matched.flatMap((region) => region.features);
  if (fit.width < 12) {
    for (const item of regionalFeatures.filter((item) => item.properties?.kind === "road")) {
      const geo = path(item); if (geo) shapes.push({ path: geo, fill: "none", stroke: "#a7afb9" });
    }
  }
  const textPoints: { name: string; x: number; y: number }[] = [];
  for (const item of regionalFeatures) {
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
    source: matched.length ? matched.map((region) => region.version).join(" + ") : "natural-earth-50m",
    attribution: matched.length ? [...new Set(matched.map((region) => region.attribution))].join(" · ") : "Map data from Natural Earth",
    local: matched.length > 0, area: nearby?.name, bounds: fit.bounds, width: fit.width,
    view: { longitude: lon, latitude: lat, scale } };
}

const keyFor = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

export function mapPlaces(query: string, regions = [localMap]) {
  const needle = keyFor(query);
  return regionPlaces(regions).filter((item) => keyFor(item.placeLabel).includes(needle)).slice(0, 12);
}

export function regionPlaces(regions: MapRegion[]) {
  return regions.flatMap((region) => region.features).filter((item) => item.properties?.kind === "place").map((item) => {
    const [longitude, latitude] = (item.geometry as Point).coordinates;
    return { placeLabel: String(item.properties?.name), latitude, longitude };
  });
}
export const interactiveWorld = world;
