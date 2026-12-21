import { createHash } from "node:crypto";
import { pool, type Tx } from "@7book/db";
import type { Scene } from "../book/types";
import { reserveGeoapifyCredits } from "./geoapify";

type Artwork = { key: string; width: number; height: number; bytes: number };
type CachedArtwork = Artwork & { retry_at: Date };

export function staticMapRequest(scene: Scene) {
  const view = scene.pages.find(({ label }) => label === "Memory map")?.mapSource?.view;
  if (!view) return;
  const spreadWidth = scene.width * 2;
  // Request 300 dpi at scale factor 2, bounded by the provider's maximum size.
  const resolution = Math.min(300 / 72 / 2, 2048 / Math.max(spreadWidth, scene.height));
  const width = Math.round(spreadWidth * resolution);
  const height = Math.round(scene.height * resolution);
  // Geoapify's Web Mercator viewport uses a 512 px world at zoom zero.
  const zoom = Math.log2(2 * Math.PI * view.scale * width / spreadWidth / 512);
  if (zoom < 1 || zoom > 20) return;
  const query = new URLSearchParams({
    style: "osm-bright-smooth", width: String(width), height: String(height), scaleFactor: "2", format: "png",
    center: `lonlat:${view.longitude.toFixed(7)},${view.latitude.toFixed(7)}`, zoom: zoom.toFixed(7), attribution: "default",
  });
  const key = createHash("sha256").update("book-map-v1:" + query).digest("hex");
  // The final pixel dimensions give a conservative tile-count estimate.
  const credits = 1 + Math.ceil((Math.ceil(width * 2 / 256) + 1) * (Math.ceil(height * 2 / 256) + 1) / 4);
  return { key, query, width: width * 2, height: height * 2, credits };
}

export async function addBookMapArtwork(project: string, scene: Scene, fetchArtwork = true, transaction?: Tx): Promise<Scene> {
  const request = staticMapRequest(scene);
  if (!request) return scene;
  const apiKey = process.env.GEOAPIFY_API_KEY?.trim();
  const client = transaction ?? await pool.connect();
  let locked = false;
  const cached = async () => (await client.query<CachedArtwork>(`SELECT key,width,height,coalesce(octet_length(png),0) AS bytes,retry_at
    FROM book_map_artwork WHERE project=$1 AND key=$2`, [project, request.key])).rows[0];
  const attach = (artwork: Artwork) => ({
    ...scene, pages: scene.pages.map((page) => page.mapSource?.view ? {
      ...page, mapSource: { ...page.mapSource, version: "geoapify-static-v1", artwork },
    } : page),
  });
  try {
    let existing = await cached();
    if (existing?.bytes) return attach({ key: existing.key, width: existing.width, height: existing.height, bytes: existing.bytes });
    if (!apiKey || !fetchArtwork || existing && existing.retry_at > new Date()) return scene;
    await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", ["book-map:" + project + ":" + request.key]);
    locked = true;
    existing = await cached();
    if (existing?.bytes) return attach({ key: existing.key, width: existing.width, height: existing.height, bytes: existing.bytes });
    if (existing && existing.retry_at > new Date()) return scene;
    await reserveGeoapifyCredits(client, request.credits);
    await client.query(`INSERT INTO book_map_artwork(project,key,width,height,retry_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes')
      ON CONFLICT(project,key) DO UPDATE SET retry_at=excluded.retry_at`, [project, request.key, request.width, request.height]);
    const url = new URL("https://maps.geoapify.com/v1/staticmap");
    url.search = request.query.toString();
    url.searchParams.set("apiKey", apiKey);
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error", cache: "no-store" });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) return scene;
    const png = Buffer.from(await response.arrayBuffer());
    if (png.length < 24 || png.length > 32_000_000 || png.readUInt32BE(0) !== 0x89504e47) return scene;
    const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
    if (width !== request.width || height !== request.height) return scene;
    await client.query("UPDATE book_map_artwork SET png=$3 WHERE project=$1 AND key=$2", [project, request.key, png]);
    return attach({ key: request.key, width, height, bytes: png.length });
  } catch (error) {
    console.warn("Detailed book map unavailable", error instanceof Error ? error.name : "Error");
    return scene;
  } finally {
    try { if (locked) await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", ["book-map:" + project + ":" + request.key]); }
    finally { if (!transaction) client.release(); }
  }
}

export async function readBookMapArtwork(viewer: string, project: string, key: string) {
  const { rows: [artwork] } = await pool.query<{ png: Buffer }>(`SELECT a.png FROM book_map_artwork a JOIN project p ON p.id=a.project
    JOIN app_profile owner ON owner.id=p.owner AND owner.enabled
    LEFT JOIN project_history h ON h.project=p.id AND h.review_required
    WHERE p.id=$1 AND a.key=$2 AND a.png IS NOT NULL AND p.archived_at IS NULL AND NOT p.historical_archive AND NOT p.conversion_draft
    AND (p.owner=$3 OR EXISTS (SELECT 1 FROM project_share WHERE project=p.id AND viewer=$3) AND (
      h.project IS NULL OR (
        EXISTS(SELECT 1 FROM jsonb_array_elements(h.prior_scene->'pages') page WHERE page->'mapSource'->'artwork'->>'key'=a.key)
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(h.prior_scene->'pages') page
          CROSS JOIN LATERAL jsonb_array_elements(page->'frames') frame
          WHERE NOT EXISTS(SELECT 1 FROM project_asset pa JOIN asset photo ON photo.id=pa.asset AND photo.owner=pa.owner AND photo.deleted_at IS NULL
            WHERE pa.project=p.id AND pa.owner=p.owner AND pa.included AND pa.asset::text=frame->>'asset'))
      )
    ))`, [project, key, viewer]);
  return artwork?.png;
}
