import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { BookError, id } from "@7book/contracts";
import { googlePhotoUrl, normalizeMetadata, parseCapture, point } from "@7book/clustering/metadata";
import { pool, transaction, type Tx } from "@7book/db";
import { queueGrouping } from "./memory-grouping";
import { schedulePlaceEvidence } from "./place-work";

const sidecarName = /\.(?:json|xmp)$/iu;
const filenameKey = (filename: string) => filename.normalize("NFC").toLowerCase();

export function originalTakeoutFilename(filename: string) {
  const match = /^(.+?)(\(\d+\))?[-_](?:edited|modifi[ée]|modificato|bearbeitet|editad[oa]|bewerkt|redigerad|redigert|muokattu)(\(\d+\))?(\.[^.]+)$/iu.exec(filename.normalize("NFC"));
  return match && !(match[2] && match[3]) ? match[1] + (match[2] ?? match[3] ?? "") + match[4] : null;
}

export function photoSidecarNames(filename: string) {
  const name = filename.normalize("NFC");
  const extension = /\.[^.]+$/u.exec(name)?.[0] ?? "";
  const stem = name.slice(0, name.length - extension.length);
  const number = /\(\d+\)$/u.exec(stem)?.[0] ?? "";
  const original = stem.slice(0, stem.length - number.length) + extension;
  const exact = new Set([filenameKey(stem + ".xmp"), filenameKey(name + ".xmp")]);
  const clipped = new Set<string>();
  for (const [media, suffix] of [[name, ""], [original, number]]) {
    for (const ending of ["", ".supplemental-metadata"]) {
      const base = media + ending;
      exact.add(filenameKey(base + suffix + ".json"));
      // Takeout clips the base before appending the duplicate number and .json.
      const alias = filenameKey(base.slice(0, 46) + suffix + ".json");
      (media.length <= 46 ? exact : clipped).add(alias);
    }
  }
  return { original: filenameKey(original), exact, clipped };
}

export function aliasesForImport(filename: string) {
  return [filename, originalTakeoutFilename(filename)].flatMap((name) => {
    if (!name) return [];
    const { exact, clipped } = photoSidecarNames(name);
    return [...exact, ...clipped];
  });
}

export function matchPhotoSidecars(photos: { filename: string; asset: string }[], sidecars: { filename: string; title?: string }[]) {
  type Candidate = { asset: string; name: string; original: string; fullName: boolean };
  const candidates = new Map<string, Candidate[]>(sidecars.map(({ filename }) => [filenameKey(filename), []]));
  for (const { filename, asset } of photos) {
    const { exact, clipped, original } = photoSidecarNames(filename);
    const name = filenameKey(filename);
    for (const alias of new Set([...exact, ...clipped])) {
      candidates.get(alias)?.push({ asset, name, original, fullName: exact.has(alias) });
    }
  }
  return new Map(sidecars.map(({ filename, title }) => {
    const options = candidates.get(filenameKey(filename)) ?? [];
    const titleKey = title ? filenameKey(title) : null;
    const named = options.filter((photo) => photo.name === titleKey);
    // A clip that removed part of the media name needs the original title as evidence.
    const eligible = named.length ? named : options.filter((photo) => titleKey ? photo.original === titleKey : photo.fullName);
    const assets = new Set(eligible.map((photo) => photo.asset));
    return [filename, assets.size === 1 ? eligible[0].asset : null];
  }));
}

export function directoryName(relative: string, filename: string) {
  if (relative === "undefined" || relative === "null") return "";
  const parts = relative.replaceAll("\\", "/").split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === "..") || parts.length > 24) return "";
  if (parts.at(-1) === filename) parts.pop();
  return parts.join("/").normalize("NFC").slice(0, 1000);
}

export function parseSidecar(filename: string, text: string) {
  if (!sidecarName.test(filename)) throw new BookError("SIDECAR_TYPE", "Choose a supplemental JSON or XMP file.");
  if (/\.json$/iu.test(filename)) {
    const numeric = z.union([z.number(), z.string().trim().regex(/^[+-]?\d+(?:\.\d+)?$/u)]).transform(Number);
    const coordinates = z.object({ latitude: numeric, longitude: numeric }).optional().catch(undefined);
    let json: unknown;
    try { json = JSON.parse(text.replace(/^\uFEFF/u, "")); }
    catch { throw new BookError("SIDECAR_JSON", "This JSON file could not be read."); }
    const data = z.object({ title: z.string().max(255).optional().catch(undefined),
      photoTakenTime: z.object({ timestamp: numeric }).optional().catch(undefined),
      geoData: coordinates, geoDataExif: coordinates,
      people: z.array(z.unknown()).max(200).optional().catch(undefined), url: z.unknown().optional(),
    }).parse(json);
    const seconds = data.photoTakenTime?.timestamp;
    const instant = seconds && Number.isSafeInteger(seconds) && seconds >= -4_000_000_000 && seconds < 7_258_118_400
      ? new Date(seconds * 1000).toISOString() : null;
    const capture = parseCapture(instant, "Google Photos")?.instant ?? null;
    const geoData = point(data.geoData?.latitude, data.geoData?.longitude);
    const geoDataExif = point(data.geoDataExif?.latitude, data.geoDataExif?.longitude);
    const places = geoDataExif ?? geoData;
    const people = data.people?.flatMap((person) => {
      const result = z.object({ name: z.string().trim().min(1).max(150).regex(/^[^\p{Cc}]+$/u) }).safeParse(person);
      return result.success ? [result.data.name.normalize("NFC")] : [];
    });
    const url = googlePhotoUrl(data.url);
    if (!capture && !places && !people?.length && !url) throw new BookError("SIDECAR_EMPTY", "This JSON file has no supported photo metadata.");
    return { source: "Google Photos", title: data.title, capture, ...places, ...(geoData ? { geoData } : {}),
      ...(geoDataExif ? { geoDataExif } : {}), ...(people?.length ? { people } : {}), ...(url ? { url } : {}) };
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
  await schedulePlaceEvidence(tx, owner, [asset]);
  const { rows } = await tx.query<{ project: string }>(`SELECT pa.project FROM project_asset pa JOIN project p ON p.id=pa.project
    WHERE pa.asset=$1 AND pa.owner=$2 AND pa.included AND NOT p.library_import
      AND (p.pipeline_version=2 OR (NOT EXISTS (SELECT 1 FROM memory_asset ma JOIN memory m ON m.id=ma.memory WHERE ma.project=pa.project AND ma.asset=pa.asset
        AND (ma.provenance<>'suggested' OR ma.excluded OR ma.focal_x<>0.5 OR ma.focal_y<>0.5 OR m.protected OR m.context_note<>'' OR NOT m.automatic_picks OR NOT m.included))
      AND NOT EXISTS (SELECT 1 FROM clustering_exception e WHERE e.project=pa.project AND e.asset=pa.asset AND e.resolution IS NOT NULL)))
    ORDER BY pa.project`, [asset, owner]);
  for (const { project } of rows) await queueGrouping(tx, project, asset);
}

export const extractorVersion = 2;
const extractedMetadata = z.object({ metadata: z.record(z.string(), z.unknown()) });

export async function reextractMetadata(limit: number, after: string | null, write: boolean) {
  const { rows } = await pool.query<{ id: string; owner: string; original_key: string }>(`SELECT a.id,a.owner,a.original_key
    FROM asset a JOIN asset_metadata md ON md.asset=a.id WHERE a.state='ready' AND a.deleted_at IS NULL
      AND md.extractor_version<$1 AND ($2::uuid IS NULL OR a.id>$2) ORDER BY a.id LIMIT $3`, [extractorVersion, after, limit]);
  const report = { examined: rows.length, changed: 0, unchanged: 0, conflicted: 0, failed: 0, next: rows.at(-1)?.id ?? null, written: write };
  for (const asset of rows) {
    try {
      const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({ original: asset.original_key, prefix: "metadata", operation: "metadata" }),
      });
      if (!response.ok) throw new Error("Metadata scan failed");
      const { metadata } = extractedMetadata.parse(await response.json());
      await transaction(async (tx) => {
        const { rows: [record] } = await tx.query<{ raw: Record<string, unknown>; sidecars: Record<string, unknown>; corrections: Record<string, unknown> }>(
          `SELECT md.raw,md.sidecars,md.corrections FROM asset_metadata md JOIN asset a ON a.id=md.asset
           WHERE md.asset=$1 AND a.deleted_at IS NULL AND md.extractor_version<$2 FOR UPDATE OF md`, [asset.id, extractorVersion]);
        if (!record) return;
        const raw = { ...metadata, "7book:Sidecars": record.sidecars, "7book:Corrections": record.corrections,
          "7book:PreviousExtraction": Object.fromEntries(Object.entries(record.raw).filter(([key]) => !key.startsWith("7book:"))) };
        const normalized = normalizeMetadata(raw);
        const changed = !isDeepStrictEqual(normalized, normalizeMetadata(record.raw));
        if (write) {
          await tx.query("UPDATE asset_metadata SET extractor_version=$2,raw=$3,normalized=$4 WHERE asset=$1", [asset.id, extractorVersion, raw, normalized]);
          if (changed) await regroupAsset(tx, asset.id, asset.owner);
        }
        if (changed) report.changed++; else report.unchanged++;
        if (normalized.dateConflict || normalized.placeConflict) report.conflicted++;
      });
    } catch { report.failed++; }
  }
  return report;
}

export async function refreshMetadata(tx: Tx, asset: string, sidecar: Record<string, unknown> = {}, replacement?: Record<string, unknown>) {
  const { rows: [row] } = await tx.query<{ raw: Record<string, unknown>; sidecars: Record<string, unknown>; corrections: Record<string, unknown> }>(
    "SELECT raw,sidecars,corrections FROM asset_metadata WHERE asset=$1 FOR UPDATE", [asset]);
  if (!row) return false;
  const sidecars = { ...row.sidecars, ...sidecar };
  for (const key of Object.keys(sidecar)) if (sidecar[key] === null) delete sidecars[key];
  const corrections = replacement ?? row.corrections;
  if (isDeepStrictEqual(row.sidecars, sidecars) && isDeepStrictEqual(row.corrections, corrections)) return false;
  const raw = { ...row.raw, "7book:Sidecars": sidecars, "7book:Corrections": corrections };
  const normalized = normalizeMetadata(raw);
  await tx.query("UPDATE asset_metadata SET raw=$2,normalized=$3,sidecars=$4,corrections=$5 WHERE asset=$1",
    [asset, raw, normalized, sidecars, corrections]);
  return !isDeepStrictEqual(normalized, normalizeMetadata(row.raw));
}

export async function reconcileSidecars(tx: Tx, batch: string, owner: string, directory: string,
  only?: string[], incoming?: { filename: string; data: Record<string, unknown> }, completedName?: string) {
  batch = await metadataBatch(tx, batch);
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["sidecars:" + batch + ":" + directory]);
  const { rows } = await tx.query<{ filename: string; asset: string | null; data: Record<string, unknown>; related_assets: string[] }>(
    "SELECT filename,asset,data,related_assets FROM imported_sidecar WHERE batch=$1 AND directory=$2 ORDER BY filename", [batch, directory]);
  const aliases = only && new Set(only);
  const { rows: photos } = await tx.query<{ filename: string; asset: string }>(
    `SELECT DISTINCT n.filename,n.asset FROM imported_photo_name n JOIN import_batch source ON source.id=$1
    JOIN import_batch peer ON peer.id=n.batch AND peer.owner=source.owner AND peer.project=source.project
    WHERE n.directory=$2 AND (peer.id=source.id OR peer.metadata_group=source.metadata_group)`, [batch, directory]);
  if (completedName && aliases) {
    const family = filenameKey(originalTakeoutFilename(completedName) ?? completedName);
    for (const { filename } of photos) {
      const original = originalTakeoutFilename(filename);
      if (original && filenameKey(original) === family) for (const alias of aliasesForImport(filename)) aliases.add(alias);
    }
  }
  const scoped = aliases ? rows.filter(({ filename }) => aliases.has(filenameKey(filename))) : rows;
  if (!scoped.length) return;
  const byAsset = Map.groupBy(photos, (photo) => photo.asset);
  const byName = Map.groupBy(photos, (photo) => filenameKey(photo.filename));
  const titleKey = (value: unknown) => typeof value === "string" ? filenameKey(value) : undefined;
  const descriptors = scoped.map(({ filename, data }) => {
    const title = incoming?.filename === filename ? incoming.data.title ?? data.title : data.title;
    return { filename, title: typeof title === "string" ? title : undefined };
  });
  const matches = matchPhotoSidecars(photos, descriptors);
  const variants = photos.flatMap((photo) => {
    const filename = originalTakeoutFilename(photo.filename);
    return filename ? [{ filename, asset: photo.asset }] : [];
  });
  const matchedVariants = matchPhotoSidecars(variants, descriptors);
  const patches = new Map<string, Record<string, unknown>>();
  function record(asset: string, key: string, data: unknown) {
    const patch = patches.get(asset) ?? {};
    patch[key] = data;
    patches.set(asset, patch);
  }
  for (const file of scoped) {
    const asset = matches.get(file.filename) ?? null;
    const key = batch + "/" + directory + "/" + file.filename;
    let data = file.data;
    if (incoming?.filename === file.filename) {
      const newTitle = titleKey(incoming.data.title);
      // Carry prior fields forward only when the update still describes the same photo.
      if ((asset && asset === file.asset) || newTitle === undefined || newTitle === titleKey(file.data.title)) {
        const supplied = Object.entries(incoming.data).filter(([, value]) => value != null);
        data = { ...file.data, ...Object.fromEntries(supplied) };
        if (Array.isArray(file.data.people) && Array.isArray(incoming.data.people)) {
          data.people = [...new Set([...file.data.people, ...incoming.data.people])].slice(0, 200);
        }
      } else data = incoming.data;
    }
    const named = asset ? byAsset.get(asset) : undefined;
    const primary = named?.find((photo) => photoSidecarNames(photo.filename).exact.has(filenameKey(file.filename))) ?? named?.[0];
    const edited = data.source === "Google Photos" ? matchedVariants.get(file.filename) : null;
    const original = primary && originalTakeoutFilename(primary.filename);
    const editedName = edited ? variants.find((variant) => variant.asset === edited)?.filename : undefined;
    const family = data.source === "Google Photos" && (edited || original) ? filenameKey(original ?? primary?.filename ?? editedName ?? file.filename) : null;
    const originalAssets = original ? [...new Set(byName.get(filenameKey(original))?.map((photo) => photo.asset))] : [];
    const related = [...new Set([edited, originalAssets.length === 1 ? originalAssets[0] : null].filter((id): id is string => Boolean(id && id !== asset)))].sort();
    for (const previous of [file.asset, ...file.related_assets]) if (previous && previous !== asset && !related.includes(previous)) record(previous, key, null);
    const changed = file.asset !== asset || !isDeepStrictEqual(file.data, data) || !isDeepStrictEqual(file.related_assets, related);
    for (const current of [asset, ...related]) if (current) record(current, key, family ? { ...data, variantKey: JSON.stringify([batch, directory, family]) } : data);
    if (changed) await tx.query(
      "UPDATE imported_sidecar SET asset=$4,data=$5,related_assets=$6 WHERE batch=$1 AND directory=$2 AND filename=$3",
      [batch, directory, file.filename, asset, data, related]);
    if (!asset && related.length) matches.set(file.filename, related[0]);
  }
  for (const asset of [...patches.keys()].sort()) {
    if (await refreshMetadata(tx, asset, patches.get(asset))) {
      await regroupAsset(tx, asset, owner);
      await tx.query(`UPDATE memory SET refresh_picks_at=now() WHERE id IN (SELECT memory FROM memory_asset WHERE asset=$1)`, [asset]);
    }
  }
  return matches;
}

export async function metadataBatch(tx: Tx, batch: string) {
  const { rows: [row] } = await tx.query<{ id: string }>(`SELECT peer.id FROM import_batch source JOIN import_batch peer ON
    peer.project=source.project AND peer.owner=source.owner AND peer.metadata_group=source.metadata_group
    WHERE source.id=$1 ORDER BY peer.created_at,peer.id LIMIT 1`, [batch]);
  return row?.id ?? batch;
}

export async function receiveSidecar(owner: string, project: string, input: unknown) {
  const { batch, relative, filename, text } = z.object({ batch: id, relative: z.string().max(1024),
    filename: z.string().max(255).regex(/^[^/\\\p{Cc}]+$/u), text: z.string().max(200_000),
  }).parse(input);
  const data = parseSidecar(filename, text);
  const directory = directoryName(relative, filename);
  return transaction(async (tx) => {
    const { rows: [record] } = await tx.query<{ id: string }>(`INSERT INTO import_batch(project,owner,client_key)
      SELECT id,owner,$3 FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT conversion_draft ON CONFLICT(project,client_key)
      DO UPDATE SET closed_at=NULL WHERE import_batch.canceled_at IS NULL RETURNING id`, [project, owner, batch]);
    if (!record) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    const matchingBatch = await metadataBatch(tx, record.id);
    await tx.query(`INSERT INTO imported_sidecar(batch,directory,filename,data) VALUES ($1,$2,$3,$4)
      ON CONFLICT(batch,directory,filename) DO NOTHING`, [matchingBatch, directory, filename, data]);
    const matches = await reconcileSidecars(tx, matchingBatch, owner, directory, [filenameKey(filename)], { filename, data });
    return { matched: Boolean(matches?.get(filename)) };
  });
}
