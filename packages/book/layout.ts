import { localMap, regionalMap, withinRegion, type MapRegion } from "./regional-map";
import { BookError } from "../contracts";
import { lineMetrics, measure } from "./fonts";
import { ACCENTS, HEIGHT, INK, PAPER, STYLE, WIDTH, type AssetGeometry, type Page, type Rect, type Scene, type Story, type Warning } from "./types";

function blank(number: number, label: string, background = PAPER): Page {
  return { number, side: number % 2 === 0 ? "left" : "right", label, background, text: [], frames: [], rectangles: [] };
}

function lines(text: string, width: number, size: number, font: "title" | "body") {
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

function ellipsise(text: string, width: number, size: number, font: "title" | "body") {
  const segments = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map(({ segment }) => segment);
  while (segments.length && measure(segments.join("").trimEnd() + "…", size, font) > width) segments.pop();
  return segments.join("").trimEnd() + "…";
}

function storyText(page: Page, story: Story, limit: number, strict = true) {
  const x = 42;
  let y = 65;
  const add = (text: string, size: number, gap: number, font: "title" | "body", width: number, field: string) => {
    if (!text) return;
    const wrapped = lines(text, width, size, font);
    const { ascent, descent } = lineMetrics(size, font);
    const height = ascent + descent;
    const number = Math.max(0, Math.floor((limit - y) / height));
    const overflows = wrapped.length > number || wrapped.some((line) => measure(line, size, font) > width);
    if (strict && overflows) {
      throw new BookError("TEXT_OVERFLOW", "Shorten the " + field + " in “" + story.title + "” to fit its page.", 409, { memory: story.id, field });
    }
    for (const [index, original] of wrapped.slice(0, number).entries()) {
      const line = (index === number - 1 && wrapped.length > number) || measure(original, size, font) > width
        ? ellipsise(original, width, size, font) : original;
      if (line) page.text.push({ x, y: y + ascent, size, font, text: line, bounds: { x, y, w: measure(line, size, font), h: height } });
      y += height;
    }
    y += gap;
  };
  if (story.chapter) add(ellipsiseIfNeeded(story.chapter, 620, 11), 11, 4, "body", 620, "trip name");
  add(story.dates, 11, 10, "body", 620, "dates");
  add(story.title || "Untitled memory", 36, 5, "title", 620, "title");
  add(story.location, 11, 13, "body", 620, "location");
  return y;
}

function ellipsiseIfNeeded(text: string, width: number, size: number) {
  return measure(text, size, "body") > width ? ellipsise(text, width, size, "body") : text;
}

function printNote(story: Story, page: Page, photos: AssetGeometry[], includeMemoryNote: boolean) {
  const notes = photos.flatMap((photo) => photo.note?.trim() ? [{ key: photo.id, text: photo.note.trim() }] : []);
  if (includeMemoryNote && story.note?.trim()) notes.push({ key: story.id, text: story.note.trim() });
  // Stable per spread so pagination and revision changes do not move a caption.
  function rank(key: string) {
    let hash = 2166136261;
    for (const character of story.id + page.side + key) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
    return hash >>> 0;
  }
  const selected = notes.sort((a, b) => rank(a.key) - rank(b.key))[0]?.text;
  if (!selected) return false;
  const wrapped = lines(selected.replace(/\s+/gu, " "), 620, 11, "body");
  const { ascent, descent } = lineMetrics(11, "body");
  const height = ascent + descent;
  wrapped.slice(0, 2).forEach((line, index) => {
    const y = 516 + index * height;
    const text = index === 1 && wrapped.length > 2 ? ellipsise(line, 620, 11, "body") : ellipsiseIfNeeded(line, 620, 11);
    page.text.push({ x: 45, y: y + ascent, size: 11, font: "body", text, bounds: { x: 45, y, w: measure(text, 11, "body"), h: height } });
  });
  return true;
}

export function checkStoryFit(story: Pick<Story, "id" | "title" | "description" | "location" | "dates">, photoCount: number) {
  return storyText(blank(2, story.title), { ...story, accent: 0, hero: null, photos: [], coordinates: null }, photoCount ? 320 : 510);
}

function frame(asset: AssetGeometry, bounds: Rect, fit: "fill" | "fit" = "fill") {
  const ratio = asset.width / asset.height;
  const desired = bounds.w / bounds.h;
  let rect = bounds;
  if (fit === "fit") {
    const w = Math.min(bounds.w, bounds.h * ratio);
    const h = w / ratio;
    rect = { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
  }
  const w = Math.min(asset.width, asset.height * rect.w / rect.h);
  const h = Math.min(asset.height, asset.width * rect.h / rect.w);
  const x = Math.max(0, Math.min(asset.width - w, asset.focalX * asset.width - w / 2));
  const y = Math.max(0, Math.min(asset.height - h, asset.focalY * asset.height - h / 2));
  return { ...rect, asset: asset.id, crop: { x, y, w, h }, width: asset.width, height: asset.height,
    ppi: Math.floor(72 * Math.min(w / rect.w, h / rect.h)), alt: asset.alt };
}

const collageGap = 12;
const aspect = (photo: AssetGeometry) => photo.width / photo.height;

function singleFrame(photo: AssetGeometry, bounds: Rect) {
  const width = Math.min(bounds.w, bounds.h * Math.max(.72, aspect(photo)));
  return { ...bounds, x: bounds.x + (bounds.w - width) / 2, w: width };
}

function collage(photos: AssetGeometry[], bounds: Rect) {
  if (photos.length === 1) return [singleFrame(photos[0], bounds)];
  let best: Rect[] = [];
  let highest = -Infinity;
  for (const rows of [true, false]) {
    for (let cuts = 0; cuts < 1 << (photos.length - 1); cuts++) {
      const strips: AssetGeometry[][] = [[]];
      for (const [index, photo] of photos.entries()) {
        strips.at(-1)!.push(photo);
        if (cuts & (1 << index)) strips.push([]);
      }
      const weights = strips.map((strip) => strip.map((photo) => Math.min(2.6, Math.max(.38, rows ? aspect(photo) : 1 / aspect(photo)))));
      const totals = weights.map((strip) => strip.reduce((sum, value) => sum + value, 0));
      const available = (rows ? bounds.h : bounds.w) - collageGap * (strips.length - 1);
      const natural = totals.map((total) => Math.max(.25, 1 / total));
      const totalSize = natural.reduce((sum, value) => sum + value, 0);
      let offset = rows ? bounds.y : bounds.x;
      const frames = weights.flatMap((strip, index) => {
        const size = available * natural[index] / totalSize;
        let cross = rows ? bounds.x : bounds.y;
        const space = (rows ? bounds.w : bounds.h) - collageGap * (strip.length - 1);
        const result = strip.map((weight) => {
          const width = space * weight / totals[index];
          const rect = rows ? { x: cross, y: offset, w: width, h: size } : { x: offset, y: cross, w: size, h: width };
          cross += width + collageGap;
          return rect;
        });
        offset += size + collageGap;
        return result;
      });
      const retention = frames.map((rect, index) => Math.min(rect.w / rect.h / aspect(photos[index]), aspect(photos[index]) * rect.h / rect.w));
      const balance = Math.min(...frames.map((rect) => rect.w * rect.h)) / (bounds.w * bounds.h / photos.length);
      const score = retention.reduce((sum, value) => sum + value, 0) / photos.length + .22 * Math.min(...retention) + .18 * balance;
      if (score > highest) { best = frames; highest = score; }
    }
  }
  return best;
}

export function layoutMemory(story: Story, number: number, strict = false): [Page, Page] {
  const accent = ACCENTS[story.accent % ACCENTS.length];
  const left = blank(number, story.title);
  const right = blank(number + 1, story.title, accent);
  left.side = "left";
  right.side = "right";
  left.memory = right.memory = story.id;
  left.rectangles.push({ x: 42, y: 42, w: 47, h: 5, fill: accent });
  const count = story.photos.length;
  if (count > 7 || new Set(story.photos.map((photo) => photo.id)).size !== count) {
    throw new BookError("INVALID_GEOMETRY", "This memory has an invalid photo selection.", 409);
  }
  const end = storyText(left, story, count ? 320 : 510, strict);
  if (!count) return [left, right];
  const hero = story.photos.find((photo) => photo.id === story.hero) ?? story.photos[0];
  const others = story.photos.filter((photo) => photo.id !== hero.id);
  const noteOnLeft = !others.length || story.id.charCodeAt(story.id.length - 1) % 2 === 0;
  const noteLeft = printNote(story, left, [hero], noteOnLeft);
  const noteRight = others.length && printNote(story, right, others, !noteOnLeft);
  const top = Math.max(162, end + 12);
  left.frames = [frame(hero, singleFrame(hero, { x: 42, y: top, w: 632, h: (noteLeft ? 504 : 534) - top }), story.photoFit)];
  if (others.length) right.frames = collage(others, { x: 44, y: 39, w: 632, h: noteRight ? 465 : 498 })
    .map((rect, index) => frame(others[index], rect, story.photoFit));
  return [left, right];
}

function mapSpread(stories: Story[], regions: MapRegion[]): Page[] {
  const left = blank(2, "Memory map", "#e5efe4");
  const right = blank(3, "Places in this book", "#e5efe4");
  const mapped = stories.flatMap((story, index) => story.places?.length ? story.places.map((place) => ({
    ...place, index: index + 1, label: place.name || story.title,
    key: `${place.name ?? story.id}:${place.latitude.toFixed(2)}:${place.longitude.toFixed(2)}`,
  })) : story.coordinates ? [{ ...story.coordinates, index: index + 1, photos: 1,
    label: story.location || story.title, key: story.location ? "place:" + story.location : "memory:" + story.id }] : []);
  const map = regionalMap(mapped, undefined, regions);
  const mapTitle = map?.area && map.width < 2 ? "Around " + map.area : "Places we remember";
  left.text.push({ x: 42, y: 75, size: 36, font: "title", text: measure(mapTitle, 36, "title") <= 636 ? mapTitle : "Places we remember" });
  right.text.push({ x: 48, y: 75, size: 34, font: "title", text: "Memory map" });
  if (!map) return [left, right];
  left.rectangles.push({ x: 42, y: 101, w: 636, h: 392, fill: "#b9dfe5" });
  left.mapSource = { version: map.source, bounds: map.bounds };
  left.paths = map.shapes;
  left.dots = [];
  for (const place of map.labels) left.text.push({ x: place.x, y: place.y, size: 9, font: "body", text: place.name });
  const markers: { x: number; y: number; ids: number[] }[] = [];
  for (const item of mapped) {
    const coordinate = map.project(item);
    if (!coordinate) continue;
    const [x, y] = coordinate;
    const overlap = markers.find((marker) => Math.hypot(marker.x - x, marker.y - y) < 18);
    if (overlap) { if (!overlap.ids.includes(item.index)) overlap.ids.push(item.index); }
    else markers.push({ x, y, ids: [item.index] });
  }
  for (const mark of markers) {
    const label = mark.ids.length === 1 ? String(mark.ids[0]) : "+" + mark.ids.length;
    const radius = label.length > 2 ? 12 : 9;
    left.dots.push({ x: mark.x, y: mark.y, r: radius, color: INK });
    left.text.push({ x: mark.x - measure(label, 8, "body") / 2, y: mark.y + 3, size: 8, text: label, font: "body", color: "#ffffff" });
  }
  const groups = Array.from(Map.groupBy(mapped, (item) => item.key).values());
  const countPhotos = (group: (typeof mapped)) => group.reduce((sum, item) => sum + item.photos, 0);
  const entries = groups.sort((a, b) => countPhotos(b) - countPhotos(a)).slice(0, 40);
  for (const [index, group] of entries.entries()) {
    const membership = [...new Set(group.map((item) => item.index))];
    const label = group[0].label;
    const x = index < 20 ? 48 : 365;
    const maximum = 275;
    const display = membership.slice(0, 6).join(", ") + (membership.length > 6 ? " +" + (membership.length - 6) : "") + "  " + label;
    right.text.push({ x, y: 115 + (index % 20) * 18, size: 11, font: "body", text: lines(display, maximum, 11, "body")[0] +
      (measure(display, 11, "body") > maximum ? "…" : "") });
  }
  const missing = stories.length - new Set(mapped.map((item) => item.index)).size;
  right.text.push({ x: 48, y: 513, size: 12, font: "body", text: missing + " memories without map coordinates" });
  if (groups.length > entries.length) {
    right.text.push({ x: 48, y: 489, size: 11, font: "body", text: (groups.length - entries.length) + " additional locations plotted" });
  }
  const insets = regions.map((region) => ({ region, nearby: mapped.filter((item) => withinRegion(item, region)) }));
  const largest = insets.sort((a, b) => b.nearby.length - a.nearby.length)[0];
  if (map.width > 18 && largest && largest.nearby.length > 1) {
    const { region, nearby } = largest;
    const inset = regionalMap(nearby, { x: 453, y: 306, w: 214, h: 177 }, [region]);
    if (inset) {
      left.paths.push({ path: "M448,289 H673 V488 H448 Z", fill: PAPER, stroke: INK },
        { path: "M453,306 H667 V483 H453 Z", fill: "#b9dfe5" }, ...inset.shapes);
      left.text.push({ x: 455, y: 302, size: 9, font: "body", text: lines(region.name + " detail", 208, 9, "body")[0] });
      for (const item of nearby) {
        const local = inset.project(item);
        if (local) {
          left.dots.push({ x: local[0], y: local[1], r: 6, color: INK });
          left.text.push({ x: local[0] - 2, y: local[1] + 2, size: 6, font: "body", text: String(item.index), color: PAPER });
        }
      }
    }
  }
  for (const [index, line] of lines(map.attribution, 636, 10, "body").entries()) {
    left.text.push({ x: 42, y: 517 + index * 10, size: 10, font: "body", text: line });
  }
  if (!map.local && map.width < 4) {
    left.text.push({ x: 42, y: 545, size: 10, font: "body", text: "Regional street detail is unavailable for this area." });
  }
  return [left, right];
}

export function layoutCover(title: string, cover?: AssetGeometry, strict = false, fit?: "fill" | "fit"): Page {
  const front = blank(1, "Title", INK);
  front.rectangles.push({ x: 44, y: 66, w: 72, h: 8, fill: ACCENTS[0] });
  if (cover) {
    front.rectangles.push({ x: 353, y: 0, w: 367, h: HEIGHT, fill: ACCENTS[0] });
    front.frames.push(frame(cover, { x: 374, y: 31, w: 315, h: 514 }, fit));
  }
  const size = cover ? 38 : 52;
  const width = cover ? 296 : 625;
  const { ascent, descent } = lineMetrics(size, "title");
  const height = ascent + descent;
  const titleLines = lines(title, width, size, "title");
  const maximum = Math.floor(390 / height);
  if (strict && (titleLines.length > maximum || titleLines.some((line) => measure(line, size, "title") > width))) {
    throw new BookError("TEXT_OVERFLOW", "Shorten the book title to fit its cover.", 409);
  }
  for (const [index, original] of titleLines.slice(0, maximum).entries()) {
    const text = (index === maximum - 1 && titleLines.length > maximum) || measure(original, size, "title") > width
      ? ellipsise(original, width, size, "title") : original;
    front.text.push({ x: 44, y: 97 + ascent + index * height, text, size, font: "title", color: PAPER });
  }
  front.text.push({ x: 44, y: 521, text: "7book", size: 23, font: "title", color: PAPER });
  return front;
}

export function layoutBook(title: string, revision: number, stories: Story[], withMap: boolean, strict = false,
  cover?: AssetGeometry, regions = [localMap], ends: { cover: boolean; closing: boolean; photoFit?: "fill" | "fit" } = { cover: true, closing: true }): Scene {
  const pages = ends.cover ? [layoutCover(title, cover, strict, ends.photoFit)] : [];
  if (withMap) pages.push(...mapSpread(stories, regions).map((page, index) => ({ ...page, number: pages.length + index + 1 })));
  for (const story of stories) pages.push(...layoutMemory(story, pages.length + 1, strict));
  if (ends.closing) {
    const closing = blank(pages.length + 1, "Closing");
    closing.side = "left";
    closing.rectangles.push({ x: 315, y: 258, w: 90, h: 7, fill: ACCENTS[2] });
    closing.text.push({ x: 330, y: 310, text: "7book", size: 24, font: "title" });
    pages.push(closing);
  }
  return { title, revision, style: STYLE, width: WIDTH, height: HEIGHT, pages };
}

export function resolutionWarnings(scene: Scene): Warning[] {
  return scene.pages.flatMap((page) => page.frames.filter((frame) => frame.ppi < 300).map((frame) => ({
    page: page.number, asset: frame.asset, ppi: frame.ppi,
    level: frame.ppi < 150 ? "strong" : frame.ppi < 200 ? "warning" : "note",
  })));
}
