import { z } from "zod";
import { pool } from "@7book/db";
import { distanceKm } from "@7book/clustering";
import type { Place } from "@7book/clustering/metadata";
import { normalizedVenue } from "@7book/clustering/place-resolution";
import { placesAtPin, searchGeoapify, usesGeoapify } from "./geoapify";

export type ProviderPlace = {
  id: string; label: string; point: Place | null; source: "personal" | "geoapify" | "overture" | "osm";
  externalId: string; kind: "private" | "venue" | "site"; contained?: boolean; address?: string; incomplete?: boolean; indexVersion?:string;
};
export type PlaceQuery = { owner: string; project?: string | null; point: Place | null; sign: string | null; address?: string | null; radius?: number; context?: boolean };
export interface PlaceProvider {
  lookup(query: PlaceQuery, signal: AbortSignal): Promise<ProviderPlace[]>;
}

export const personalPlaceProvider: PlaceProvider = {
  async lookup({ owner, project, point, sign }) {
    const { rows } = await pool.query<{ id: string; label: string; latitude: number | null; longitude: number | null; kind: ProviderPlace["kind"] }>(
      `SELECT id,label,latitude,longitude,kind FROM place WHERE owner=$1 AND label IS NOT NULL
        AND EXISTS(SELECT 1 FROM photo_place_decision d WHERE d.place_id=place.id AND d.mode='manual' AND d.source<>'conversion-copied'
          AND (d.project IS NULL OR d.project=$5::uuid))
        AND (($2::float8 IS NOT NULL AND latitude BETWEEN $2-.002 AND $2+.002
          AND (abs(longitude-$3::float8)<=.02 OR abs(longitude-$3::float8)>=359.98))
             OR ($4::text IS NOT NULL AND lower(label)=lower($4)))
        ORDER BY id LIMIT 24`, [owner, point?.latitude ?? null, point?.longitude ?? null, sign, project ?? null]);
    return rows.flatMap((row) => {
      const venuePoint = row.latitude != null && row.longitude != null ? { latitude: row.latitude, longitude: row.longitude } : null;
      if (!(point && venuePoint && distanceKm(point, venuePoint) <= .035) && !(sign && normalizedVenue(sign) === normalizedVenue(row.label))) return [];
      return [{ id: row.id, externalId: row.id, label: row.label, point: venuePoint, source: "personal" as const, kind: row.kind }];
    }).slice(0, 8);
  },
};

export const geoapifyPlaceProvider: PlaceProvider = {
  async lookup({ owner, point, sign, context }, signal) {
    if (context || !usesGeoapify() || process.env.SEVEN_V2_PUBLIC_LOOKUP !== "1") return [];
    const rows = point ? await placesAtPin(point, signal, true, owner) : sign ? await searchGeoapify(sign, undefined, signal, true, false, owner) : [];
    return rows.flatMap((row) => row.specific && row.providerId ? [{
      id: "geoapify:" + row.providerId, externalId: row.providerId, label: row.placeLabel,
      point: { latitude: row.latitude, longitude: row.longitude }, source: "geoapify" as const, kind: "venue" as const, address: row.detail,
    }] : []);
  },
};

const spatialResult = z.object({ available: z.boolean(), matches: z.array(z.object({
  id: z.string().min(1), label: z.string().min(1), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
  source: z.enum(["overture", "osm"]), kind: z.enum(["venue", "site"]), contained: z.boolean().optional(), address: z.string().optional(),
})).max(12), truncated: z.boolean().optional(), releases:z.array(z.string()).max(128).optional() });

export const spatialPlaceProvider: PlaceProvider = {
  async lookup({ point, sign, address, radius, context }, signal) {
    if ((!point && !(context && sign)) || process.env.SEVEN_V2_SPATIAL_LOOKUP !== "1") return [];
    const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/place-lookup", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ latitude: point?.latitude ?? null, longitude: point?.longitude ?? null,
        ...(context ? { name: sign, address, radius: radius ?? 75 } : {}) }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) throw new Error("Regional place index unavailable");
    const data = spatialResult.parse(await response.json());
    return data.available ? data.matches.map((row) => ({ id: row.source + ":" + row.id, externalId: row.id, label: row.label,
      point: { latitude: row.latitude, longitude: row.longitude }, source: row.source, kind: row.kind, contained: row.contained, address: row.address, incomplete: data.truncated,
      ...(context&&data.releases?.length?{indexVersion:data.releases.sort().join(",")}:{}) })) : [];
  },
};
