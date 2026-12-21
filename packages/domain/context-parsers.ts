import { createReadStream } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { fromBufferPromise } from "yauzl";
import { parser } from "stream-json";
import { pick } from "stream-json/filters/Pick";
import { streamArray } from "stream-json/streamers/StreamArray";
import { parse as csv } from "csv-parse/sync";
import { SaxesParser } from "saxes";
import { parse as html } from "parse5";
import { point, type Place } from "@7book/clustering/metadata";
import { maxContextBytes, maxSmallContextBytes, type ContextProduct } from "@7book/contracts/takeout";
import { parseCalendar } from "./context-calendar";
import { contextHash, instant, observation, textFragment, type ContextObservation, type ParsedContext } from "./context-types";

const record = (value: unknown): Record<string, any> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const number = (value: unknown) => typeof value === "number" ? value : typeof value === "string" && /^-?\d+(?:\.\d+)?$/u.test(value) ? Number(value) : NaN;
const epoch = (value: unknown) => {
  const at = number(value);
  return Number.isSafeInteger(at) && at >= -2208988800000 && at < 7258118400000 ? new Date(at).toISOString() : null;
};

function coordinates(value: unknown): Place | null {
  if (typeof value === "string") {
    const match = /^(?:geo:)?\s*(-?\d+(?:\.\d+)?)°?\s*,\s*(-?\d+(?:\.\d+)?)°?\s*$/u.exec(value);
    return match ? point(Number(match[1]), Number(match[2])) : null;
  }
  const data = record(value);
  if (typeof data.latLng === "string") return coordinates(data.latLng);
  if (data.latitudeE7 !== undefined || data.latE7 !== undefined) return point(number(data.latitudeE7 ?? data.latE7) / 1e7, number(data.longitudeE7 ?? data.lngE7) / 1e7);
  return point(number(data.latitude ?? data.lat), number(data.longitude ?? data.lng));
}

function span(row: Record<string, any>) {
  const duration = record(row.duration);
  const start = instant(row.startTime ?? duration.startTimestamp) ?? epoch(duration.startTimestampMs);
  const end = instant(row.endTime ?? duration.endTimestamp) ?? epoch(duration.endTimestampMs);
  return start && end && Date.parse(end) >= Date.parse(start) ? { start, end } : null;
}

function timelineRecord(value: unknown, origin: string): ContextObservation[] {
  const row = record(value);
  const legacy = record(row.placeVisit);
  const visit = record(row.visit);
  const candidate = record(visit.topCandidate);
  const location = record(legacy.location);
  const device = contextHash([origin, row.deviceTag ?? row.deviceId ?? "file"]);
  if (row.placeVisit || row.visit) {
    const time = span(row.placeVisit ? legacy : row);
    const pin = coordinates(row.placeVisit ? location : candidate.placeLocation);
    if (!time || !pin) return [];
    const probability = number(candidate.probability ?? visit.probability);
    const accuracy = number(candidate.accuracyMeters ?? location.accuracy ?? row.accuracy);
    const radius = Number.isFinite(accuracy) && accuracy >= 0 ? Math.min(accuracy, 100000) : 75;
    const validStop = Date.parse(time.end) - Date.parse(time.start) >= 60_000 && Date.parse(time.end) - Date.parse(time.start) <= 12 * 3_600_000 &&
      radius <= 200 && (!Number.isFinite(probability) || probability >= .5) && !/home|work/iu.test(String(candidate.semanticType ?? location.semanticType ?? ""));
    const name = textFragment(location.name ?? candidate.name ?? candidate.placeName);
    const address = textFragment(location.address ?? candidate.address, 250);
    const key = [device, time.start, "visit"];
    return [observation(validStop ? "stop" : "sample", key, { ...time, point: pin, radius, device, name, address, precision: "interval" }, key)];
  }
  if (row.activity || row.activitySegment || row.timelinePath) {
    const time = span(row.activitySegment ? record(row.activitySegment) : row);
    if (!time) return [];
    // Journeys and their points provide movement clues, never visits.
    const activity = record(row.activity ?? row.activitySegment);
    const pin = coordinates(activity.start ?? activity.startLocation ?? record(list(row.timelinePath)[0]).point);
    return [observation("movement", [device, time.start, "movement"], { ...time, point: pin, device, precision: "interval" })];
  }
  const at = instant(row.timestamp ?? row.time) ?? epoch(row.timestampMs);
  const pin = coordinates(row);
  if (at && pin) return [observation("sample", [device, at, "sample"], { start: at, end: at, precision: "instant", point: pin,
    radius: Number.isFinite(number(row.accuracy)) ? Math.max(0, Math.min(100000, number(row.accuracy))) : null, device })];
  return [];
}

async function timelineFile(path: string, origin: string, signal?: AbortSignal): Promise<ParsedContext> {
  const file = await open(path, "r");
  const first = Buffer.alloc(4096);
  let start: string;
  try { const { bytesRead } = await file.read(first, 0, first.length, 0); start = first.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/u, "").trimStart(); }
  finally { await file.close(); }
  const observations: ContextObservation[] = [];
  let skipped = 0;
  let records = 0;
  const source = createReadStream(path,{start:first.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf]))?3:0});
  const consume = async (items: AsyncIterable<{ value: unknown }>) => {
    for await (const item of items) {
      signal?.throwIfAborted();
      if (++records > 200_000) throw new Error("Timeline record limit");
      const parsed = timelineRecord(item.value, origin);
      if (!parsed.length) skipped++;
      observations.push(...parsed);
    }
  };
  if (start.startsWith("[")) await pipeline(source, parser(), streamArray(), consume, { signal });
  else if (start.startsWith("{")) await pipeline(source, parser(), pick({ filter: /^(semanticSegments|timelineObjects|locations)$/u, once: true }), streamArray(), consume, { signal });
  else { source.destroy(); throw new Error("Unsupported Timeline file"); }
  return { product: "timeline", format: start.startsWith("[") ? "phone segments" : "Timeline JSON", observations, skipped };
}

function mapLink(value: unknown) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !["www.google.com", "google.com", "maps.google.com", "maps.app.goo.gl"].includes(url.hostname)) return null;
    if (!url.pathname.startsWith("/maps") && !url.hostname.startsWith("maps.")) return null;
    const name = url.pathname.match(/\/place\/([^/]+)/u)?.[1];
    const pin = url.pathname.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/u);
    return { name: name ? textFragment(decodeURIComponent(name.replace(/\+/gu, " "))) : null,
      point: pin ? point(Number(pin[1]), Number(pin[2])) : coordinates(url.searchParams.get("q") ?? url.searchParams.get("query")) };
  } catch { return null; }
}

function reservationRecord(value: unknown) {
  const row = record(value);
  const start = instant(row.startTime);
  const end = start ? instant(row.endTime) ?? start : null;
  const name = textFragment(row.merchantName);
  const address = textFragment(row.address, 250);
  const status = row.canceled === true || row.canceled === "true" || /cancelled|canceled/iu.test(String(row.status ?? "")) ? "cancelled" : "active";
  const key = row.uniqueId && String(row.uniqueId).length <= 256 ? ["reservation", String(row.uniqueId)] : [name, address, start];
  if ((!start || !end || end < start || (!name && !address)) && !(status==="cancelled" && row.uniqueId && String(row.uniqueId).length<=256)) return null;
  if (start && end && end<start) return null;
  return observation("reservation", key, { start, end, precision: "interval", name, address, status,
    details: { modified: instant(row.lastModifiedTime) } }, ["reservation", key]);
}

function placeRecord(product: ContextProduct, value: unknown): ContextObservation | null {
  const row = record(value);
  const properties = record(row.properties);
  const fields = Object.fromEntries(Object.entries({ ...row, ...properties }).map(([key, value]) => [key.toLowerCase().trim(), value]));
  const location = record(properties.location ?? row.location);
  const linkValue = fields.google_maps_url ?? fields.item_content_url ?? fields.url ?? fields["maps url"];
  const link = mapLink(linkValue);
  if (typeof linkValue === "string" && !link && product === "saved") return null;
  const geometry = record(row.geometry);
  const array = list(geometry.coordinates);
  const pin = geometry.type === "Point" && array.length === 2 ? point(number(array[1]), number(array[0])) : coordinates(fields) ?? link?.point ?? null;
  const name = textFragment(location.name ?? fields.name ?? fields.title ?? fields.item_title ?? fields.label ?? link?.name);
  const address = textFragment(location.address ?? fields.address, 250);
  if ((!name && !address) || product === "saved" && !link && !pin) return null;
  const kind = product === "aliases" ? "alias" : "saved";
  return observation(kind, [product, name, address, pin], { point: pin, name, address }, ["place-hint", name, address, pin]);
}

function activityRecord(value: unknown): ContextObservation | null {
  const row = record(value);
  if (row.header !== "Maps" && !list(row.products).includes("Maps")) return null;
  const match = /^(?:Directions to|Searched for|Viewed area around)\s+(.+)$/iu.exec(String(row.title ?? ""));
  const at = instant(row.time);
  const name = textFragment(match?.[1]);
  if (!at || !name) return null;
  // A viewport is not a visited destination. Preserve only the literal query.
  const pin = /^Directions to/iu.test(String(row.title)) ? mapLink(row.titleUrl)?.point ?? null : null;
  return observation("direction", [name, at], { start: at, end: at, precision: "instant", name, point: pin }, ["map-request", name, at]);
}

function htmlActivity(text: string): unknown[] {
  const tree: any = html(text);
  const rows: unknown[] = [];
  const content = (node: any): string => node.nodeName === "#text" ? node.value : node.tagName==="br" ? "\n" :
    ["script", "style", "iframe", "object"].includes(node.tagName) ? "" : (node.childNodes ?? []).map(content).join(" ");
  function walk(node: any) {
    if (rows.length >= 20_000) throw new Error("Activity record limit");
    const classes = node.attrs?.find((attr: any) => attr.name === "class")?.value.split(/\s+/u) ?? [];
    if (classes.includes("outer-cell")) {
      const value = content(node);
      const title = /(?:Directions to|Searched for|Viewed area around)\s+[^\n]+/iu.exec(value)?.[0];
      const iso = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)/u.exec(value)?.[0];
      const zoned=/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},\s+\d{4},?\s+\d{1,2}:\d\d:\d\d\s+(?:AM|PM)\s+(?:UTC|GMT(?:[+-]\d{1,2}:?\d\d)?)\b/iu.exec(value)?.[0];
      const parsed=zoned?Date.parse(zoned):NaN;
      const time=iso??(Number.isFinite(parsed)?new Date(parsed).toISOString():null);
      // Localised human-readable timestamps are not safely interpretable without a zone.
      if (/\bMaps\b/u.test(value) && title && time) rows.push({ header: "Maps", title: title.trim(), time });
      return;
    }
    for (const child of node.childNodes ?? []) walk(child);
  }
  walk(tree);
  return rows;
}

function parseKml(text: string) {
  const observations: ContextObservation[] = [];
  let placemark: { name: string; coordinateText: string; geometry?: string } | null = null;
  const stack: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new Error("Unsafe map XML"); });
  parser.on("opentag", (tag) => {
    stack.push(tag.local.toLowerCase());
    if (stack.length > 64) throw new Error("Map nesting limit");
    if (tag.local.toLowerCase() === "placemark") placemark = { name: "", coordinateText: "" };
    if (placemark && ["point", "polygon", "linestring"].includes(stack.at(-1)!)) placemark.geometry = stack.at(-1);
  });
  parser.on("text", (value) => {
    if (!placemark) return;
    if (stack.at(-1) === "name" && stack.at(-2) === "placemark") placemark.name += value;
    if (stack.at(-1) === "coordinates") placemark.coordinateText += value;
    if (placemark.coordinateText.length > maxSmallContextBytes) throw new Error("Map coordinates limit");
  });
  parser.on("closetag", (tag) => {
    if (tag.local.toLowerCase() === "placemark" && placemark) {
      const name = textFragment(placemark.name);
      const points = placemark.coordinateText.trim().split(/\s+/u).slice(0, 1001).map((value) => {
        const [lng, lat] = value.split(","); return point(number(lat), number(lng));
      }).filter((value): value is Place => Boolean(value));
      if (name && placemark.geometry === "point" && points.length === 1) observations.push(observation("saved", [name, points[0]], { name, point: points[0] }));
      if (name && placemark.geometry === "polygon" && points.length >= 4 && points.length <= 1000) {
        const center = { latitude: points.reduce((sum, p) => sum + p.latitude, 0) / points.length, longitude: points.reduce((sum, p) => sum + p.longitude, 0) / points.length };
        observations.push(observation("site", [name, points], { name, point: center, details: { polygon: points } }));
      }
      if (name && placemark.geometry === "linestring" && points.length > 1 && points.length <= 1000) observations.push(observation("movement", [name, points], { name, point: points[0] }));
      placemark = null;
    }
    stack.pop();
  });
  parser.write(text).close();
  return observations;
}

async function kmz(data: Buffer, signal?: AbortSignal) {
  const archive = await fromBufferPromise(data, { autoClose: false, lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  const observations: ContextObservation[] = [];
  try {
    if (archive.entryCount > 200) throw new Error("Map archive limit");
    let expanded = 0;
    const seen = new Set<string>();
    for await (const entry of archive.eachEntry()) {
      signal?.throwIfAborted();
      expanded += entry.uncompressedSize;
      const name = entry.fileName.normalize("NFC");
      const mode = entry.externalFileAttributes >>> 16 & 0xf000;
      const key = name.replace(/\/$/u, "");
      if (expanded > maxSmallContextBytes || seen.has(key) || entry.generalPurposeBitFlag & 1 || ![0, 0x4000, 0x8000].includes(mode) ||
        /[\\\p{Cc}]/u.test(name) || name.length > 1024 || key.split("/").some((part) => !part || part === ".." || part === ".") ||
        ![0, 8].includes(entry.compressionMethod) || (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize > entry.compressedSize * 250)) throw new Error("Unsafe map archive");
      seen.add(key);
      if (!/\.kml$/iu.test(name)) continue;
      const stream = await archive.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      let checksum = 0;
      for await (const chunk of stream) { signal?.throwIfAborted(); chunks.push(chunk); checksum = crc32(chunk, checksum); }
      if (checksum !== entry.crc32) throw new Error("Invalid map archive checksum");
      observations.push(...parseKml(Buffer.concat(chunks).toString("utf8")));
    }
  } finally { archive.close(); }
  return observations;
}

export async function parseContextFile(product: ContextProduct, path: string, name: string, origin: string, signal?: AbortSignal): Promise<ParsedContext> {
  const size = (await stat(path)).size;
  if (size > (product === "timeline" ? maxContextBytes : maxSmallContextBytes)) throw new Error("Context file limit");
  if (product === "timeline") return timelineFile(path, origin, signal);
  const bytes = await readFile(path);
  signal?.throwIfAborted();
  const text = bytes.toString("utf8").replace(/^\uFEFF/u, "");
  if (product === "calendar") return parseCalendar(text);
  if (product === "mymaps" && /\.kml$|\.kmz$/iu.test(name)) return { product, format: /\.kmz$/iu.test(name) ? "KMZ" : "KML", observations: /\.kmz$/iu.test(name) ? await kmz(bytes, signal) : parseKml(text), skipped: 0 };
  const tabular = /\.csv$/iu.test(name);
  const markup = /\.html$/iu.test(name);
  const parsed: unknown = tabular ? csv(text, { columns: true, skip_empty_lines: true, trim: true, max_record_size: 16_384 }) : markup ? htmlActivity(text) : JSON.parse(text);
  const object = record(parsed);
  const rows = Array.isArray(parsed) ? parsed : list(product === "reservations" ? object.reservations : object.features ?? object.places ?? object.labels ?? object.items);
  if (rows.length > 20_000) throw new Error("Context record limit");
  const observations: ContextObservation[] = [];
  let skipped = 0;
  for (const row of rows) {
    const parsed = product === "reservations" ? reservationRecord(row) : product === "maps-activity" ? activityRecord(row) : placeRecord(product, row);
    if (parsed) observations.push(parsed); else skipped++;
  }
  return { product, format: tabular ? "CSV" : markup ? "inert HTML" : object.type === "FeatureCollection" ? "GeoJSON" : "JSON", observations, skipped };
}
