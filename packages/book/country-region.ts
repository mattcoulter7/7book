import { geoContains } from "d3-geo";
import { feature } from "topojson-client";
import countries from "world-atlas/countries-110m.json";
import type { FeatureCollection } from "geojson";
import type { Place } from "@7book/clustering/metadata";

const regions = (feature(countries as unknown as Parameters<typeof feature>[0], "countries") as unknown as FeatureCollection).features;

export function sharedCountry(points: Place[]) {
  if (!points.length) return null;
  const region = regions.find((shape) => points.every(({ longitude, latitude }) => geoContains(shape, [longitude, latitude])));
  return typeof region?.properties?.name === "string" ? region.properties.name : null;
}
