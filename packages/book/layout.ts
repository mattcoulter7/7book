import { localMap, mapWater, regionalMap, type MapRegion } from "./regional-map";
import { BookError } from "../contracts";
import { distanceKm } from "../clustering";
import { lineMetrics, measure } from "./fonts";
import { bookFormats, type BookDimensions, type BookSize } from "./formats";
import { ACCENTS, INK, PAPER, STYLE, type AssetGeometry, type CoverColor, type PageLayout, type PaperStyle, type PrintFont, type Page, type Rect, type Scene, type Story, type Warning } from "./types";
import { cropRegion, projectCropTransform } from "./occurrences";

const albumPaper = "#fffcf6";
const warmPaper = "#fffcf5";
const coverColors: Record<CoverColor, string> = { paper: "#fff4dc", plum: INK, butter: ACCENTS[1], coral: ACCENTS[0] };
const memoryPapers = ["#fff0e9", "#fff5d8", "#f3edff", "#eaf6ef"];
const memoryPaper = (accent: number) => memoryPapers[accent % memoryPapers.length] ?? albumPaper;

function printedDate(day: string, includeYear: boolean) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return day;
  const date = new Date(day + "T12:00:00Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return day;
  return new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", ...(includeYear ? { year: "numeric" } : {}), timeZone: "UTC" }).format(date);
}

function pageMargins({ width, height }: BookDimensions, side: Page["side"], warm = false) {
  const edge = warm ? Math.min(width, height) * .052 : Math.min(32, Math.min(width, height) * .048);
  const binding = warm ? Math.min(width, height) * .072 : edge + Math.min(12, edge * .4);
  return { x: side === "right" ? binding : edge, w: width - binding - edge, edge };
}

function blank(number: number, label: string, background = PAPER): Page {
  return { number, side: number % 2 === 0 ? "left" : "right", label, background, text: [], frames: [], rectangles: [] };
}

function lines(text: string, width: number, size: number, font: PrintFont) {
  const result: string[] = [];
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/u)) {
      const trial = line ? line + " " + word : word;
      if (measure(trial, size, font) <= width) {
        line = trial;
        continue;
      }
      if (line) result.push(line);
      line = "";
      for (const { segment } of segments.segment(word)) {
        if (line && measure(line + segment, size, font) > width) {
          result.push(line);
          line = "";
        }
        line += segment;
      }
    }
    result.push(line);
  }
  return result;
}

function ellipsise(text: string, width: number, size: number, font: PrintFont) {
  const segments = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(({ segment }) => segment);
  while (segments.length && measure(segments.join("").trimEnd() + "…", size, font) > width) segments.pop();
  return segments.join("").trimEnd() + "…";
}

function ellipsiseIfNeeded(text: string, width: number, size: number) {
  return measure(text, size, "body") > width ? ellipsise(text, width, size, "body") : text;
}

function printNote(story: Story, page: Page, photos: AssetGeometry[], includeMemoryNote: boolean, dimensions: BookDimensions, caption?: Rect) {
  const notes = photos.flatMap((photo) => photo.note?.trim() ? [{ key: photo.id, text: photo.note.trim() }] : []);
  if (includeMemoryNote && story.note?.trim()) notes.push({ key: story.id, text: story.note.trim() });
  // Keep the same note when an earlier page changes the facing side.
  function rank(key: string) {
    let hash = 2166136261;
    for (const character of story.id + key) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return hash >>> 0;
  }
  const selected = notes.sort((a, b) => rank(a.key) - rank(b.key))[0]?.text;
  if (!selected) return;
  const warm = story.paperStyle === "warm";
  const { x, w, edge } = pageMargins(dimensions, page.side, warm);
  const size = Math.min(11, Math.max(8, dimensions.height * .023));
  const wrapped = lines(selected.replace(/\s+/gu, " "), w, size, "body");
  const { ascent, descent } = lineMetrics(size, "body");
  const height = ascent + descent;
  const displayed = wrapped.slice(0, 2);
  const bottom = warm && caption ? caption.y - edge * .35 : dimensions.height - edge;
  const start = bottom - displayed.length * height;
  displayed.forEach((line, index) => {
    const y = start + index * height;
    const text = index === 1 && wrapped.length > 2 ? ellipsise(line, w, size, "body") : ellipsiseIfNeeded(line, w, size);
    page.text.push({ x, y: y + ascent, size, font: "body", text, bounds: { x, y, w: measure(text, size, "body"), h: height } });
  });
  return start;
}

function frame(asset: AssetGeometry, bounds: Rect, fit: "fill" | "fit" = "fill") {
  const ratio = asset.width / asset.height;
  let rect = bounds;
  if (fit === "fit") {
    const w = Math.min(bounds.w, bounds.h * ratio);
    const h = w / ratio;
    rect = { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
  }
  const w = fit === "fit" ? asset.width : Math.min(asset.width, asset.height * rect.w / rect.h);
  const h = fit === "fit" ? asset.height : Math.min(asset.height, asset.width * rect.h / rect.w);
  const x = Math.max(0, Math.min(asset.width - w, asset.focalX * asset.width - w / 2));
  const y = Math.max(0, Math.min(asset.height - h, asset.focalY * asset.height - h / 2));
  return { ...rect, asset: asset.id, crop: { x, y, w, h }, width: asset.width, height: asset.height,
    ppi: Math.floor(72 * Math.min(w / rect.w, h / rect.h)), alt: asset.alt };
}

const aspect = (photo: AssetGeometry) => photo.width / photo.height;
const grade = (photo: AssetGeometry) => Math.max(0, Math.min(100, photo.score ?? 65));
const prominence = (photo: AssetGeometry) => .65 + grade(photo) * .01;
const collageRetention = .88;

function singleFrame(photo: AssetGeometry, bounds: Rect, retention = collageRetention) {
  const photoRatio = aspect(photo);
  const ratio = Math.max(photoRatio * retention, Math.min(photoRatio / retention, bounds.w / bounds.h));
  const w = Math.min(bounds.w, bounds.h * ratio);
  const h = Math.min(bounds.h, bounds.w / ratio);
  return { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
}

function collage(photos: AssetGeometry[], bounds: Rect, fit: Story["photoFit"], warm = false) {
  const gap = Math.max(4, Math.min(9, Math.min(bounds.w, bounds.h) * .016));
  const area = bounds.w * bounds.h;
  const priorities = photos.flatMap((photo, index) => photos.flatMap((other, lower) =>
    grade(photo) - grade(other) >= 20 ? [[index, lower] as const] : []));
  let best: { frames: ReturnType<typeof frame>[]; usable: boolean } | undefined;
  let highest = -Infinity;
  function consider(frames: ReturnType<typeof frame>[], leading: boolean, preserveWarnings = false) {
    const used = frames.map((image) => image.w * image.h);
    const balance = Math.min(...used) / (area / photos.length);
    const weightTotal = photos.reduce((sum, photo) => sum + prominence(photo), 0);
    const areaTotal = used.reduce((sum, value) => sum + value, 0);
    const mismatch = used.reduce((sum, value, index) =>
      sum + Math.abs(value / areaTotal - prominence(photos[index]) / weightTotal), 0);
    const inversions = priorities.filter(([high, low]) => used[high] <= used[low] * 1.02).length;
    const crop = frames.reduce((sum, image, index) => sum + 1 - retained(image, photos[index]), 0) / photos.length;
    const usable = areaTotal / area >= .56 && balance >= .26 &&
      frames.every((image, index) => Math.min(image.w, image.h) >= Math.min(bounds.w, bounds.h) * .1 &&
        retained(image, photos[index]) >= .48);
    const lead = leading && frames[0].h >= bounds.h * .95 && used[0] >= Math.max(...used) * .95 ? .12 : 0;
    const score = areaTotal / area + .18 * balance - .8 * crop - .5 * mismatch - .35 * inversions + lead;
    if (preserveWarnings && best?.usable && frames.some((image, index) => resolutionTier(image.ppi) > resolutionTier(best!.frames[index].ppi))) return;
    if (!best || usable && !best.usable || usable === best.usable && score > highest) {
      best = { frames, usable };
      highest = score;
    }
  }
  for (const rows of [true, false]) {
    const crossSize = rows ? bounds.w : bounds.h;
    const mainSize = rows ? bounds.h : bounds.w;
    for (let cuts = 0; cuts < 1 << (photos.length - 1); cuts++) for (const emphasis of [0, .1, .2, .3, .5, 1, 1.5, 2, 2.25, 2.5, 3, 4]) {
      const strips: AssetGeometry[][] = [[]];
      for (const [index, photo] of photos.entries()) {
        strips.at(-1)!.push(photo);
        if (cuts & (1 << index)) strips.push([]);
      }
      const weights = strips.map((strip) => strip.map((photo) =>
        (rows ? aspect(photo) : 1 / aspect(photo)) * prominence(photo) ** emphasis));
      const totals = weights.map((strip) => strip.reduce((sum, value) => sum + value, 0));
      const crossScale = totals.map((total, index) => (crossSize - gap * (strips[index].length - 1)) / total);
      const stripSize = crossScale.map((scale, index) => {
        const strip = strips[index];
        const average = strip.reduce((sum, photo) => sum + prominence(photo) ** emphasis, 0) / strip.length;
        return scale * average ** 2;
      });
      const scale = (mainSize - gap * (strips.length - 1)) / stripSize.reduce((sum, value) => sum + value, 0);
      const fill = fit !== "fit";
      let offset = rows ? bounds.y : bounds.x;
      const frames = weights.flatMap((strip, index) => {
        const size = (fill ? scale : Math.min(1, scale)) * stripSize[index];
        let cross = (rows ? bounds.x : bounds.y);
        const result = strip.map((weight, position) => {
          const width = weight * crossScale[index];
          const cell = rows ? { x: cross, y: offset, w: width, h: size } : { x: offset, y: cross, w: size, h: width };
          cross += width + gap;
          const photo = strips[index][position];
          return frame(photo, fill ? cell : singleFrame(photo, cell, 1), fit);
        });
        offset += size + gap;
        return result;
      });
      consider(frames, warm && photos.length === 3 && !rows);
    }
  }
  if (warm && photos.length === 3) {
    // The paper layout can give two nearly equal columns to a lead image and
    // a pair of companions. Aspect-weighted strips alone cannot express that
    // option for square images; evaluate it with the same retention and quality
    // criteria, without introducing a worse print-resolution tier.
    for (const fraction of [.52, .5, .55]) {
      const left = (bounds.w - gap) * fraction;
      const right = bounds.w - left - gap;
      const half = (bounds.h - gap) / 2;
      const x = bounds.x + left + gap;
      const cells = [{ x: bounds.x, y: bounds.y, w: left, h: bounds.h },
        { x, y: bounds.y, w: right, h: half }, { x, y: bounds.y + half + gap, w: right, h: half }];
      consider(cells.map((cell, index) => frame(photos[index], cell, fit)), true, true);
    }
  }
  return best!;
}

function retained(image: ReturnType<typeof frame>, photo: AssetGeometry) {
  return image.crop.w * image.crop.h / (photo.width * photo.height);
}

function featuredFrame(photo: AssetGeometry, dimensions: BookDimensions, spread = false) {
  if (grade(photo) < (spread ? 94 : 85)) return;
  const full = frame(photo, { x: 0, y: 0, w: dimensions.width * (spread ? 2 : 1), h: dimensions.height });
  if (full.ppi >= 240 && retained(full, photo) >= (spread ? .85 : .82)) return full;
}

function photoArea(page: Page, dimensions: BookDimensions, caption?: Rect, note?: number, warm = false) {
  const { x, w, edge } = pageMargins(dimensions, page.side, warm);
  const top = !warm && caption ? caption.y + caption.h + edge * .5 : edge;
  const bottom = note === undefined ? warm && caption ? caption.y - edge * .35 : dimensions.height - edge : note - edge * .5;
  return { x, y: top, w, h: bottom - top };
}

function centreCollage(frames: ReturnType<typeof frame>[], area: Rect) {
  const left = Math.min(...frames.map(({ x }) => x));
  const top = Math.min(...frames.map(({ y }) => y));
  const right = Math.max(...frames.map(({ x, w }) => x + w));
  const bottom = Math.max(...frames.map(({ y, h }) => y + h));
  return frames.map((item) => ({
    ...item, x: item.x + area.x + (area.w - right - left) / 2, y: item.y + area.y + (area.h - bottom - top) / 2,
  }));
}

function memoryCaption(story: Story, page: Page, first: boolean, dimensions: BookDimensions, edgeToEdge = false, singlePhoto = edgeToEdge) {
  const place = story.location || story.places?.find(({ name }) => name)?.name || story.destinations?.find(({ name }) => name)?.name || "";
  if (story.paperStyle === "warm") {
    const { x, w, edge } = pageMargins(dimensions, page.side, true);
    const short = Math.min(dimensions.width, dimensions.height);
    const size = Math.min(16, Math.max(9, short * .027));
    const small = Math.min(12, Math.max(8, short * .024));
    const baseline = dimensions.height - short * .028;
    const gap = edge * .8;
    const pageNumber = String(page.number);
    const numberWidth = measure(pageNumber, small, "body");
    const date = story.captions === false ? "" : printedDate(story.dates, story.captionYear !== false);
    const dateLabel = measure(date, small, "body") <= w * .36 ? date : ellipsise(date, w * .36, small, "body");
    const dateWidth = measure(dateLabel, small, "body");
    const name = story.captions === false ? "" : place;
    const placeWidth = w - numberWidth - dateWidth - gap * (Number(Boolean(name)) + Number(Boolean(dateLabel)));
    const label = measure(name, size, "story") <= placeWidth ? name : ellipsise(name, placeWidth, size, "story");
    const labelWidth = measure(label, size, "story");
    function line(text: string, left: number, y: number, font: PrintFont, fontSize: number) {
      if (!text) return;
      const { ascent, descent } = lineMetrics(fontSize, font);
      page.text.push({ x: left, y, size: fontSize, font, text, bounds: { x: left, y: y - ascent, w: measure(text, fontSize, font), h: ascent + descent } });
    }
    line(label, x, baseline, "story", size);
    const rightNumber = x + w - numberWidth;
    const dateX = singlePhoto ? rightNumber - gap - dateWidth : x + labelWidth + (label ? gap : 0);
    line(dateLabel, dateX, baseline, "body", small);
    const numberX = singlePhoto || !(label || dateLabel) ? rightNumber : dateX + dateWidth + (dateLabel ? gap : 0);
    line(pageNumber, numberX, baseline, "body", small);
    const details = first ? [...new Set([story.captionTitle, story.placeAttribution].filter((value): value is string => Boolean(value && value !== place)))] : [];
    const { ascent, descent } = lineMetrics(size, "story");
    const detailSize = Math.min(9, small);
    const detailHeight = lineMetrics(detailSize, "body").ascent + lineMetrics(detailSize, "body").descent;
    details.forEach((detail, index) => line(ellipsiseIfNeeded(detail, w, detailSize), x, baseline - ascent - edge * .4 - detailHeight * index, "body", detailSize));
    const y = Math.min(...page.text.flatMap(text => text.bounds ? [text.bounds.y] : []));
    return { x, y, w, h: baseline + descent - y };
  }
  if (!first) return undefined;
  const content = [...new Set((story.captions === false ? [story.captionTitle, story.placeAttribution] : place ? [place, story.chapter, story.dates, story.captionTitle, story.placeAttribution]
    : [story.chapter, story.dates, story.captionTitle, story.placeAttribution]).filter(Boolean))].join(" · ");
  if (!content) return undefined;
  const { x, w, edge } = pageMargins(dimensions, page.side);
  const size = Math.min(11, Math.max(8, dimensions.height * .023));
  const wrapped = lines(content, w, size, "body");
  const shown = wrapped.slice(0, 3).map((line, index) =>
    index === 2 && wrapped.length > 3 ? ellipsise(line, w, size, "body") : line);
  const { ascent, descent } = lineMetrics(size, "body");
  const lineHeight = ascent + descent;
  const h = lineHeight * shown.length;
  const bounds = { x, y: edgeToEdge ? dimensions.height - edge - h : edge,
    w: Math.max(...shown.map((line) => measure(line, size, "body"))), h };
  if (edgeToEdge && page.side === "right") bounds.x = x + w - bounds.w;
  shown.forEach((text, index) => {
    const y = bounds.y + index * lineHeight;
    page.text.push({ x: bounds.x, y: y + ascent, text, size, font: "body",
      bounds: { x: bounds.x, y, w: measure(text, size, "body"), h: lineHeight } });
  });
  return bounds;
}

export function checkStoryFit(story: Pick<Story, "id" | "title" | "description" | "location" | "dates">, _photoCount: number) {
  memoryCaption({ ...story, accent: 0, hero: null, photos: [], coordinates: null }, blank(1, story.title), true, bookFormats.legacy);
}

export function layoutMemory(story: Story, number: number, _strict = false,
  dimensions = bookFormats.legacy as BookDimensions, firstSide = blank(number, "").side): Page[] {
  const count = story.photos.length;
  if (count > 7 || new Set(story.photos.map((photo) => photo.id)).size !== count) {
    throw new BookError("INVALID_GEOMETRY", "This memory has an invalid photo selection.", 409);
  }
  const pages: Page[] = [];
  const remaining = story.photos.slice();
  const warm = story.paperStyle === "warm";
  const limit = story.pageLayout === "single" ? 1 : Math.min(dimensions.width, dimensions.height) < 425 ? 3 : 4;
  const featured = (photo: AssetGeometry, spread = false) =>
    story.photoFit === "fit" || photo.note?.trim() ? undefined : featuredFrame(photo, dimensions, spread);
  function newPage(): Page {
    const page = blank(number + pages.length, story.location || story.places?.find(({ name }) => name)?.name || story.destinations?.find(({ name }) => name)?.name || story.title, warm ? warmPaper : memoryPaper(story.accent));
    page.side = pages.length % 2 === 0 ? firstSide : firstSide === "left" ? "right" : "left";
    page.memory = story.id;
    if (story.googlePlaceId) page.googlePlaceId = story.googlePlaceId;
    return page;
  }
  function fullCaption(page: Page, first: boolean) {
    const caption = memoryCaption(story, page, first, dimensions, true);
    if (caption) page.overlays = [{ x: caption.x - 5, y: caption.y - 2, w: caption.w + 10, h: caption.h + 4, fill: page.background }];
  }
  while (remaining.length) {
    const page = newPage();
    const opening = pages.length === 0;
    const openingNote = opening && story.note?.trim();
    // Use one companion photo on a right-hand page to reach the next facing pair.
    // Leave a lone panorama inset if a spread would otherwise require a blank leaf.
    if (!openingNote && page.side === "right" && remaining.length > 1 && featured(remaining[0], true) && !featured(remaining[1], true)) {
      remaining.unshift(...remaining.splice(1, 1));
    }
    const first = remaining[0];
    const panorama = !openingNote && page.side === "left" && featured(first, true);
    const full = !openingNote && featured(first);
    if (panorama) {
      const half = panorama.crop.w / 2;
      page.frames = [{ ...panorama, w: dimensions.width, crop: { ...panorama.crop, w: half } }];
      fullCaption(page, opening);
      pages.push(page);
      const facing = newPage();
      facing.frames = [{ ...page.frames[0], crop: { ...page.frames[0].crop, x: panorama.crop.x + half } }];
      if (warm) fullCaption(facing, false);
      pages.push(facing);
      remaining.shift();
      continue;
    }
    if (full) {
      page.frames = [full];
      fullCaption(page, opening);
      pages.push(page);
      remaining.shift();
      continue;
    }
    const caption = memoryCaption(story, page, opening, dimensions);
    const nextFeature = remaining.findIndex((photo, index) => index > 0 && (featured(photo) || featured(photo, true)));
    const maximum = Math.min(limit, remaining.length, nextFeature < 0 ? limit : nextFeature);
    const captionLines = page.text.length;
    let used = 1;
    for (let count = maximum; count >= 1; count--) {
      page.text.length = captionLines;
      let currentCaption = caption;
      if (warm && count === 1) {
        page.text.length = 0;
        currentCaption = memoryCaption(story, page, opening, dimensions, false, true);
      }
      const note = printNote(story, page, remaining.slice(0, count), opening, dimensions, currentCaption);
      const area = photoArea(page, dimensions, currentCaption, note, warm);
      if (count > 1) {
        const candidate = collage(remaining.slice(0, count), area, story.photoFit, warm);
        if (!candidate.usable) continue;
        page.frames = story.photoFit === "fit" ? centreCollage(candidate.frames, area) : candidate.frames;
        used = count;
        break;
      }
      if (!warm && story.photoFit !== "fit" && note === undefined) {
        page.text.length = 0;
        page.frames = [frame(first, { x: 0, y: 0, w: dimensions.width, h: dimensions.height })];
        fullCaption(page, opening);
        break;
      }
      if (warm) {
        page.frames = [frame(first, area, story.photoFit)];
        break;
      }
      const ratio = Math.min(1, .62 + grade(first) / 200);
      const bounds = { x: area.x + area.w * (1 - ratio) / 2, y: area.y + area.h * (1 - ratio) / 2, w: area.w * ratio, h: area.h * ratio };
      page.frames = [frame(first, singleFrame(first, bounds, story.photoFit === "fit" ? 1 : collageRetention), story.photoFit)];
    }
    remaining.splice(0, used);
    pages.push(page);
  }
  // Choose the actual layout using the original Fill geometry. A deliberate
  // zoom is applied to those frames afterwards, preserving neighbouring photos,
  // page partitions and panoramic treatment while reporting the true print PPI.
  if (story.photoFit !== "fit") {
    const photos = new Map(story.photos.map(photo => [photo.id, photo]));
    return pages.map(page => ({ ...page, frames: page.frames.map(image => {
      const photo = photos.get(image.asset)!;
      const cropIntent = { x: photo.focalX, y: photo.focalY, zoom: photo.cropZoom ?? 1 };
      const projected = cropIntent.zoom === 1 ? image : { ...image, ...projectCropTransform(image, cropRegion(pages, page, image), cropIntent) };
      return { ...projected, cropIntent };
    }) }));
  }
  return pages;
}

// Distant, disconnected stops stay in the directory. A balanced multi-region
// trip still uses a map of all its stops.
function mainMapStops<T extends { latitude: number; longitude: number }>(stops: T[]) {
  if (stops.length < 4) return new Set(stops);
  const remaining = new Set(stops);
  const groups: T[][] = [];
  for (const stop of stops) {
    if (!remaining.delete(stop)) continue;
    const group = [stop];
    for (const member of group) {
      for (const candidate of remaining) {
        if (distanceKm(member, candidate) > 1400) continue;
        remaining.delete(candidate);
        group.push(candidate);
      }
    }
    groups.push(group);
  }
  const largest = groups.sort((a, b) => b.length - a.length)[0];
  return new Set(largest.length / stops.length >= .75 ? largest : stops);
}

function mapSpread(stories: Story[], regions: MapRegion[], dimensions: BookDimensions, firstSide: Page["side"]): Page[] {
  const { width, height } = dimensions;
  const mapMargin = pageMargins(dimensions, firstSide);
  const headingY = mapMargin.edge + 16;
  const panel = { x: 0, y: 0, w: width * 2, h: height };
  const mapPages = [blank(2, "Memory map", memoryPaper(3)), blank(3, "Memory map", memoryPaper(3))];
  const mappedMemories = new Set<string>();
  const byPlace = new Map<string, { latitude: number; longitude: number; name: string | null; photos: number; photo?: AssetGeometry; accent: number }>();
  const namedWithoutPin = new Map<string, { name: string; photos: number; photo?: AssetGeometry; accent: number }>();
  const placeKey = (name: string) => name.trim().normalize("NFC").toLowerCase();
  for (const story of stories) {
    const photo = story.photos.find(({ id }) => id === story.hero) ?? story.photos[0];
    const places = story.places?.length ? story.places : story.coordinates
      ? [{ ...story.coordinates, name: story.location || null, photos: Math.max(1, story.photos.length) }] : [];
    for (const place of places) {
      const name = place.name?.trim() || null;
      const key = [name ? placeKey(name) : "", place.latitude.toFixed(3), place.longitude.toFixed(3)].join(":");
      const previous = byPlace.get(key);
      mappedMemories.add(story.id);
      if (previous) {
        previous.photos += place.photos;
        previous.photo ??= photo;
      } else {
        byPlace.set(key, { ...place, name, photo, accent: story.accent });
      }
    }
    for (const { name, photos } of story.destinations ?? []) {
      if (!name) continue;
      const key = placeKey(name);
      const previous = namedWithoutPin.get(key);
      if (previous) previous.photos += photos;
      else namedWithoutPin.set(key, { name, photos, photo, accent: story.accent });
    }
  }
  const places = [...byPlace.values()];
  for (const { name } of places) if (name) namedWithoutPin.delete(placeKey(name));
  const entries = [...places, ...namedWithoutPin.values()];
  const mainStops = mainMapStops(places);
  const map = regionalMap([...mainStops], panel, regions);
  const outside = places.length - mainStops.size;
  const mapTitle = map?.area && map.width < 2 ? "Around " + map.area : "Places we remember";
  const [left, right] = mapPages;
  const title = measure(mapTitle, 15, "title") > mapMargin.w ? ellipsise(mapTitle, mapMargin.w, 15, "title") : mapTitle;
  left.text.push({ x: mapMargin.x, y: headingY, size: 15, font: "title", text: title });
  if (map) {
    for (const [index, page] of mapPages.entries()) {
      page.background = mapWater;
      page.mapSource = { version: map.source, bounds: map.bounds, view: map.view, basePaths: map.shapes.length };
      page.pathOffsetX = -index * width;
      page.paths = [...map.shapes];
    }
    const radius = places.length > 80 ? 6 : places.length > 25 ? 7 : 10;
    const spacing = radius * 2 + 2;
    const gutter = Math.min(12, mapMargin.edge / 2);
    const markers: { x: number; y: number }[] = [];
    const markerPaths: NonNullable<Page["paths"]>[] = [[], []];
    const labelAt = (x: number, y: number, text: string, size: number, color?: string, mapDetail?: boolean) => {
      const page = x < width ? left : right;
      page.text.push({ x: x % width, y, size, font: "body", text, color, mapDetail });
    };
    for (const [index, place] of places.entries()) {
      if (!mainStops.has(place)) continue;
      const anchor = map.project(place);
      if (!anchor) continue;
      const [x, y] = anchor;
      const preferred = { x, y: y - radius * 1.45 };
      const fits = (candidate: typeof preferred) =>
        candidate.x >= radius + 4 && candidate.x <= panel.w - radius - 4 &&
        candidate.y >= headingY + radius + 8 && candidate.y <= height - mapMargin.edge - radius * 2 - 12 &&
        Math.abs(candidate.x - width) >= radius + gutter &&
        markers.every((other) => Math.hypot(other.x - candidate.x, other.y - candidate.y) >= spacing);
      let marker = preferred;
      // Search the whole spread for the closest free pin position, including across the binding.
      const stepSize = spacing / 2;
      for (let ring = 1; !fits(marker) && ring <= Math.ceil(Math.hypot(panel.w, height) / stepSize); ring++) {
        const count = Math.max(8, Math.ceil(2 * Math.PI * ring));
        for (let step = 0; step < count; step++) {
          const angle = step * 2 * Math.PI / count;
          const candidate = { x: preferred.x + Math.sin(angle) * ring * stepSize, y: preferred.y - Math.cos(angle) * ring * stepSize };
          if (fits(candidate)) { marker = candidate; break; }
        }
      }
      markers.push(marker);
      const { x: mx, y: my } = marker;
      const r = radius;
      const label = String(index + 1);
      const size = label.length > 2 ? 6 : Math.min(8, radius);
      const color = ACCENTS[place.accent % ACCENTS.length] ?? ACCENTS[0];
      const pageIndex = Number(mx >= width);
      if (Math.hypot(mx - preferred.x, my - preferred.y) > 1) {
        const connector = { path: `M${x},${y}L${mx},${my + r * 1.45}`, fill: "none", stroke: "#716b72" };
        mapPages[pageIndex].paths!.push(connector);
        if (Number(x >= width) !== pageIndex) mapPages[1 - pageIndex].paths!.push(connector);
      }
      markerPaths[pageIndex].push({
        path: `M${mx},${my + r * 1.45}C${mx - r},${my + r * .45} ${mx - r},${my} ${mx - r},${my}a${r},${r} 0 1,1 ${r * 2},0C${mx + r},${my} ${mx + r},${my + r * .45} ${mx},${my + r * 1.45}Z`,
        fill: color, stroke: INK,
      });
      labelAt(mx - measure(label, size, "body") / 2, my + size * .34, label, size);
    }
    for (const [index, page] of mapPages.entries()) page.paths!.push(...markerPaths[index]);
    for (const place of map.labels) {
      const labelWidth = measure(place.name, 8, "body");
      if (place.y < headingY + 12 || place.y > height - mapMargin.edge - 18 ||
        place.x < 8 || place.x + labelWidth > panel.w - 8 ||
        place.x < width + gutter && place.x + labelWidth > width - gutter ||
        markers.some(({ x, y }) => x + radius + 3 > place.x && x - radius - 3 < place.x + labelWidth &&
          Math.abs(y - place.y) < radius + 10)) continue;
      labelAt(place.x, place.y, place.name, 8, "#544e5a", true);
    }
    const attribution = lines(map.attribution, mapMargin.w, 8, "body");
    const footerY = height - mapMargin.edge - (attribution.length - 1) * 9;
    left.overlays = [
      { x: mapMargin.x - 6, y: headingY - 16, w: Math.min(mapMargin.w, measure(title, 15, "title")) + 12, h: 22, fill: albumPaper },
      { x: mapMargin.x - 6, y: footerY - 10, w: Math.max(...attribution.map((line) => measure(line, 8, "body"))) + 12,
        h: attribution.length * 9 + 6, fill: albumPaper, mapDetail: true },
    ];
    attribution.forEach((text, index) => left.text.push({ x: mapMargin.x, y: footerY + index * 9, size: 8, font: "body", text, mapDetail: true }));
    if (outside) {
      const text = outside === 1 ? "1 distant stop in the directory" : `${outside} distant stops in the directory`;
      const margin = pageMargins(dimensions, "right");
      right.overlays = [{ x: margin.x - 6, y: height - margin.edge - 10, w: measure(text, 8, "body") + 12, h: 16, fill: albumPaper }];
      right.text.push({ x: margin.x, y: height - margin.edge, size: 8, font: "body", text });
    }
  } else {
    left.text.push({ x: mapMargin.x, y: headingY + 30, size: 11, font: "body", text: "There are no saved map locations yet." });
  }

  const directory: Page[] = [];
  const top = headingY + 14;
  const usableHeight = height - top - mapMargin.edge - 18;
  // Keep a complete facing directory spread, using additional facing pairs only
  // when the smallest readable layout cannot contain every stop.
  const maxRows = Math.max(1, Math.floor(usableHeight / 17));
  const maxColumns = Math.max(1, Math.floor(mapMargin.w / 125));
  const columns = Math.min(maxColumns, Math.max(mapMargin.w >= 300 ? 2 : 1, Math.ceil(entries.length / (2 * maxRows))));
  const pageCount = Math.max(2, Math.ceil(entries.length / (2 * columns * maxRows)) * 2);
  const perPage = Math.max(1, Math.ceil(entries.length / pageCount));
  const rows = Math.max(1, Math.ceil(perPage / columns));
  const rowHeight = Math.min(49, usableHeight / rows);
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    const start = pageIndex * perPage;
    const margin = pageMargins(dimensions, pageIndex % 2 === 0 ? firstSide : firstSide === "left" ? "right" : "left");
    const page = blank(4 + pageIndex, "Places in this book", albumPaper);
    const columnWidth = margin.w / columns;
    page.text.push({ x: margin.x, y: headingY, size: 15, font: "title", text: "Places in this book" });
    for (const [index, place] of entries.slice(start, start + perPage).entries()) {
      const x = margin.x + Math.floor(index / rows) * columnWidth;
      const y = top + index % rows * rowHeight;
      const color = ACCENTS[place.accent % ACCENTS.length] ?? ACCENTS[0];
      const label = String(start + index + 1);
      const pinned = "latitude" in place;
      const r = Math.min(9, rowHeight * .29);
      const size = rowHeight >= 38 ? 10 : rowHeight >= 18 ? 8 : 7.5;
      const lineHeight = size + 1;
      if (pinned) {
        page.dots ??= [];
        page.dots.push({ x: x + r, y: y + r, r, color });
        page.text.push({ x: x + r - measure(label, 7, "body") / 2, y: y + r + 2.5, size: 7, font: "body", text: label });
      }
      const thumb = Math.min(37, rowHeight - 5);
      const image = rowHeight >= 32 && columnWidth >= 160 && place.photo &&
        !page.frames.some(({ asset }) => asset === place.photo?.id) ? place.photo : undefined;
      const textStart = x + r * 2 + 4;
      if (image) page.frames.push(frame(image, { x: textStart, y, w: thumb, h: thumb }));
      const textX = textStart + (image ? thumb + 5 : 0);
      const textWidth = columnWidth - (textX - x) - 5;
      const name = place.name || "Saved map location";
      const wrapped = lines(name, textWidth, size, "body");
      const detail = !pinned ? rowHeight >= 18 ? "No map pin" : "" : !mainStops.has(place) ? "Outside main map"
        : rowHeight >= 24 && place.photos ? place.photos + (place.photos === 1 ? " photo" : " photos") : "";
      const maxLines = Math.min(2, Math.max(1, Math.floor((rowHeight - (detail ? 9 : 0)) / lineHeight)));
      const displayed = wrapped.slice(0, maxLines);
      displayed.forEach((line, lineIndex) => {
        const text = lineIndex === maxLines - 1 && wrapped.length > maxLines ? ellipsise(line, textWidth, size, "body") : line;
        page.text.push({ x: textX, y: y + size + lineIndex * lineHeight, size, font: "body", text });
      });
      if (detail) page.text.push({ x: textX, y: y + displayed.length * lineHeight + 7, size: 7, font: "body", text: detail });
    }
    const missing = stories.length - mappedMemories.size;
    if (!start && rowHeight < 18 && namedWithoutPin.size) page.text.push({
      x: margin.x, y: height - margin.edge - (missing ? 10 : 0), size: 8, font: "body", text: "Unnumbered places have no map pin",
    });
    if (!start && missing) page.text.push({ x: margin.x, y: height - margin.edge, size: 9, font: "body",
      text: missing + (missing === 1 ? " memory without map coordinates" : " memories without map coordinates") });
    directory.push(page);
  }
  return [...mapPages, ...directory];
}

export function layoutCover(title: string, cover?: AssetGeometry, strict = false, fit?: "fill" | "fit",
  dimensions: BookDimensions = bookFormats.legacy, options: { color?: CoverColor; paperStyle?: PaperStyle; dates?: string[] } = {}): Page {
  const color = options.color ?? "coral";
  const tint = color === "plum" ? "#fff5e0" : INK;
  const front = blank(1, "Title", coverColors[color]);
  if (options.paperStyle === "warm") {
    const short = Math.min(dimensions.width, dimensions.height);
    const edge = short * .055;
    const width = dimensions.width - edge * 2;
    const size = Math.min(42, Math.max(16, short * .078));
    const { ascent, descent } = lineMetrics(size, "story");
    const lineHeight = ascent + descent;
    const titleLines = lines(title, width, size, "story");
    const maximum = 3;
    if (strict && titleLines.length > maximum) throw new BookError("TEXT_OVERFLOW", "Shorten the book title to fit its cover.", 409);
    const displayed = titleLines.slice(0, maximum).map((line, index) => index === maximum - 1 && titleLines.length > maximum ? ellipsise(line, width, size, "story") : line);
    const dates = [...new Set(options.dates?.filter(Boolean) ?? [])].sort();
    const first = dates[0], last = dates.at(-1);
    const dateText = first && last ? dates.length > 1
      ? printedDate(first, first.slice(0, 4) !== last.slice(0, 4)) + " – " + printedDate(last, true)
      : printedDate(first, true) : undefined;
    const small = Math.min(12, Math.max(8, short * .028));
    const date = dateText ? ellipsiseIfNeeded(dateText, width, small) : undefined;
    const dateMetrics = lineMetrics(small, "body");
    const dateY = dimensions.height - short * .076;
    const titleBottom = date ? dateY - dateMetrics.ascent - edge * .35 : dimensions.height - edge;
    const titleTop = titleBottom - displayed.length * lineHeight;
    if (cover) front.frames.push(frame(cover, { x: edge, y: edge, w: width, h: Math.max(short * .2, titleTop - edge * 2) }, fit));
    displayed.forEach((text, index) => {
      const w = measure(text, size, "story");
      const x = (dimensions.width - w) / 2;
      const y = titleTop + index * lineHeight;
      front.text.push({ x, y: y + ascent, size, font: "story", color: tint, text, bounds: { x, y, w, h: lineHeight } });
    });
    if (date) {
      const w = measure(date, small, "body"), x = (dimensions.width - w) / 2;
      front.text.push({ x, y: dateY, size: small, font: "body", text: date, color: tint,
        bounds: { x, y: dateY - dateMetrics.ascent, w, h: dateMetrics.ascent + dateMetrics.descent } });
    }
    return front;
  }
  const { x, w: width, edge } = pageMargins(dimensions, "right");
  const size = Math.min(32, Math.max(15, Math.min(dimensions.width, dimensions.height) * .049));
  const { ascent, descent } = lineMetrics(size, "title");
  const height = ascent + descent;
  const titleLines = lines(title, width, size, "title");
  const maximum = cover ? 3 : Math.floor(dimensions.height * .6 / height);
  if (strict && (titleLines.length > maximum || titleLines.some((line) => measure(line, size, "title") > width))) {
    throw new BookError("TEXT_OVERFLOW", "Shorten the book title to fit its cover.", 409);
  }
  const top = cover ? edge : dimensions.height * .18;
  front.rectangles.push({ x, y: top, w: Math.min(40, width * .18), h: 4, fill: tint });
  for (const [index, original] of titleLines.slice(0, maximum).entries()) {
    const text = (index === maximum - 1 && titleLines.length > maximum) || measure(original, size, "title") > width
      ? ellipsise(original, width, size, "title") : original;
    const y = top + 12 + index * height;
    front.text.push({ x, y: y + ascent, text, size, font: "title", color: tint,
      bounds: { x, y, w: measure(text, size, "title"), h: height } });
  }
  if (cover) {
    const y = top + 12 + height * Math.min(titleLines.length, maximum) + edge * .68;
    front.frames.push(frame(cover, { x, y, w: width, h: dimensions.height - edge - y }, fit));
  } else {
    front.text.push({ x, y: dimensions.height - edge - 7, text: "7book", size: 12, font: "title", ...(color === "plum" ? { color: tint } : {}) });
  }
  return front;
}

export function layoutBook(title: string, revision: number, stories: Story[], withMap: boolean, strict = false,
  cover?: AssetGeometry, regions = [localMap],
  ends: { cover: boolean; closing: boolean; photoFit?: "fill" | "fit"; size?: BookSize; paperStyle?: PaperStyle; coverColor?: CoverColor; pageLayout?: PageLayout; captions?: boolean } = { cover: true, closing: true }): Scene {
  const format = ends.size ?? "legacy";
  const { width, height } = bookFormats[format];
  const dimensions = { width, height };
  const pages = ends.cover ? [layoutCover(title, cover, strict, ends.photoFit, dimensions,
    { color: ends.coverColor, paperStyle: ends.paperStyle, dates: stories.map(story => story.dates) })] : [];
  const side = (index: number) => (index + Number(ends.cover)) % 2 ? "right" as const : "left" as const;
  if (withMap) pages.push(...mapSpread(stories, regions, dimensions, side(pages.length)).map((page, index) => ({ ...page, number: pages.length + index + 1 })));
  const years = new Set(stories.map(story => /^\d{4}-\d{2}-\d{2}$/u.test(story.dates) ? story.dates.slice(0, 4) : null));
  const captionYear = !ends.cover || years.size !== 1 || years.has(null);
  for (const story of stories) pages.push(...layoutMemory({ ...story, paperStyle: ends.paperStyle ?? story.paperStyle,
    pageLayout: ends.pageLayout ?? story.pageLayout, captions: ends.captions ?? story.captions, captionYear }, pages.length + 1, strict, dimensions, side(pages.length)));
  if (ends.closing) {
    const closing = blank(pages.length + 1, "Closing", ACCENTS[2]);
    closing.rectangles.push({ x: width / 2 - 21, y: height / 2 - 20, w: 42, h: 5, fill: INK });
    closing.text.push({ x: (width - measure("7book", 26, "title")) / 2, y: height / 2 + 16, text: "7book", size: 26, font: "title" });
    pages.push(closing);
  }
  return { title, revision, style: ends.paperStyle === "warm" ? "7book-warm-paper1" : STYLE, width, height, format, pages: pages.map((page, index) => ({ ...page, side: side(index) })) };
}

function resolutionTier(ppi: number) { return ppi < 150 ? 3 : ppi < 200 ? 2 : ppi < 300 ? 1 : 0; }

export function resolutionWarnings(scene: Scene): Warning[] {
  return scene.pages.flatMap((page) => page.frames.filter((frame) => frame.ppi < 300).map((frame) => ({
    page: page.number, asset: frame.asset, ppi: frame.ppi,
    level: frame.ppi < 150 ? "strong" : frame.ppi < 200 ? "warning" : "note",
  })));
}
