import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { normalizeMetadata, parseCapture, point } from "@7book/clustering/metadata";
import { transaction, type Tx } from "@7book/db";
import { queueGrouping } from "./memory-grouping";

const sidecarName = /\.(?:json|xmp)$/iu;
export function directoryName(relative: string, filename: string) {
  if (relative === "undefined" || relative === "null") return "";
  const parts = relative.replaceAll("\\", "/").split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..") || parts.length > 24) return "";
  if (parts.at(-1) === filename) parts.pop();
  return parts.join("/").slice(0, 1000);
}

export function parseSidecar(filename: string, text: string) {
  if (!sidecarName.test(filename)) throw new BookError("SIDECAR_TYPE", "Choose a supplemental JSON or XMP file.");
  if (/\.json$/iu.test(filename)) {
    const numeric = z.union([z.number(), z.string()]).transform(Number);
    const coordinates = z.object({ latitude: numeric, longitude: numeric }).optional().catch(undefined);
    const data = z.object({ title: z.string().max(255).optional(),
      photoTakenTime: z.object({ timestamp: numeric }).optional().catch(undefined),
      geoData: coordinates, geoDataExif: coordinates,
    }).parse(JSON.parse(text));
    const seconds = data.photoTakenTime?.timestamp;
    const instant = seconds && Number.isSafeInteger(seconds) && seconds >= -4_000_000_000 && seconds < 7_258_118_400
      ? new Date(seconds * 1000).toISOString() : null;
    const { latitude, longitude } = data.geoData ?? {};
    const places = point(latitude, longitude) ?? point(data.geoDataExif?.latitude, data.geoDataExif?.longitude);
    return { source: "Google Photos", title: data.title, capture: instant, ...places };
  }
  if (/<!DOCTYPE|<!ENTITY/iu.test(text)) throw new BookError("SIDECAR_XML", "This XMP file could not be imported.");
  const tag = (name: string) => new RegExp(name + "=[\"']([^\"']{1,100})[\"']", "iu").exec(text)?.[1]
    ?? new RegExp("<" + name + ">([^<]{1,100})</" + name + ">", "iu").exec(text)?.[1];
  const coordinate = (value?: string) => {
    if (!value) return NaN;
    if (/^[+-]?\d+(?:\.\d+)?$/u.test(value)) return Number(value);
    const match = /^(\d+),(\d+(?:\.\d+)?)([NSEW])$/iu.exec(value);
    return match ? (+match[1] + +match[2] / 60) * (/[SW]/iu.test(match[3]) ? -1 : 1) : NaN;
  };
  const capture = tag("exif:DateTimeOriginal") ?? tag("photoshop:DateCreated") ?? tag("xmp:CreateDate");
  return { source: "XMP sidecar", capture: parseCapture(capture, "XMP") ? capture : null,
    ...point(coordinate(tag("exif:GPSLatitude")), coordinate(tag("exif:GPSLongitude"))) };
}

export async function regroupAsset(tx: Tx, asset: string, owner: string) {
  const { rows } = await tx.query<{ project: string }>(`SELECT pa.project FROM project_asset pa JOIN project p ON p.id=pa.project
    WHERE pa.asset=$1 AND pa.owner=$2 AND pa.included AND NOT p.library_import ORDER BY pa.project`, [asset, owner]);
  for (const { project } of rows) await queueGrouping(tx, project, asset);
}

export async function refreshMetadata(tx: Tx, asset: string, sidecar: Record<string, unknown> = {}, changes?: Record<string, unknown>) {
  const { rows: [row] } = await tx.query<{ raw: Record<string, unknown>; sidecars: Record<string, unknown>; corrections: Record<string, unknown> }>(
    "SELECT raw,sidecars,corrections FROM asset_metadata WHERE asset=$1 FOR UPDATE", [asset]);
  if (!row) return;
  const sidecars = { ...row.sidecars, ...sidecar };
  const corrections = { ...row.corrections, ...changes };
  const raw = { ...row.raw, "7book:Sidecars": sidecars, "7book:Corrections": corrections };
  await tx.query("UPDATE asset_metadata SET raw=$2,normalized=$3,sidecars=$4,corrections=$5 WHERE asset=$1",
    [asset, raw, normalizeMetadata(raw), sidecars, corrections]);
}

export async function reconcileSidecars(tx: Tx, batch: string, owner: string, directory: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["sidecars:" + batch + ":" + directory]);
  const { rows } = await tx.query<{ filename: string; asset: string | null; data: Record<string, unknown> }>(
    "SELECT filename,asset,data FROM imported_sidecar WHERE batch=$1 AND directory=$2 ORDER BY filename", [batch, directory]);
  for (const file of rows) {
    const cleaned = file.filename.replace(/(?:\.supplemental-metadata)?\.(?:json|xmp)$/iu, "");
    const title = typeof file.data.title === "string" ? file.data.title : cleaned;
    const { rows: matches } = await tx.query<{ asset: string }>(`SELECT DISTINCT asset FROM imported_photo_name
      WHERE batch=$1 AND directory=$2 AND (filename=$3 OR ($4 AND regexp_replace(filename,'\\.[^.]+$','')=$3)) LIMIT 2`,
    [batch, directory, title, /\.xmp$/iu.test(file.filename) && !/\.[a-z0-9]+$/iu.test(title)]);
    const asset = matches.length === 1 ? matches[0].asset : null;
    const key = batch + "/" + directory + "/" + file.filename;
    if (file.asset && file.asset !== asset) {
      await refreshMetadata(tx, file.asset, { [key]: null });
      await regroupAsset(tx, file.asset, owner);
    }
    if (asset) {
      await refreshMetadata(tx, asset, { [key]: file.data });
      if (asset !== file.asset) await regroupAsset(tx, asset, owner);
    }
    await tx.query("UPDATE imported_sidecar SET asset=$4 WHERE batch=$1 AND directory=$2 AND filename=$3", [batch, directory, file.filename, asset]);
  }
}

export async function receiveSidecar(owner: string, project: string, input: unknown) {
  const { batch, relative, filename, text } = z.object({ batch: id, relative: z.string().max(1024),
    filename: z.string().max(255).regex(/^[^/\\\p{Cc}]+$/u), text: z.string().max(200_000),
  }).parse(input);
  const data = parseSidecar(filename, text);
  const directory = directoryName(relative, filename);
  return transaction(async (tx) => {
    const { rows: [record] } = await tx.query<{ id: string }>(`INSERT INTO import_batch(project,owner,client_key)
      SELECT id,owner,$3 FROM project WHERE id=$1 AND owner=$2 ON CONFLICT(project,client_key)
      DO UPDATE SET closed_at=NULL RETURNING id`, [project, owner, batch]);
    if (!record) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    await tx.query(`INSERT INTO imported_sidecar(batch,directory,filename,data) VALUES ($1,$2,$3,$4)
      ON CONFLICT(batch,directory,filename) DO UPDATE SET data=excluded.data`, [record.id, directory, filename, data]);
    await reconcileSidecars(tx, record.id, owner, directory);
    const { rows: [result] } = await tx.query<{ matched: boolean }>(`SELECT asset IS NOT NULL AS matched FROM imported_sidecar
      WHERE batch=$1 AND directory=$2 AND filename=$3`, [record.id, directory, filename]);
    return result;
  });
}
