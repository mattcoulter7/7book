import { localMap, regionalMap, withinRegion, type MapRegion } from "./regional-map";
import { BookError } from "../contracts";
import { lineMetrics, measure } from "./fonts";
import { bookFormats, type BookDimensions, type BookSize } from "./formats";
import { ACCENTS, INK, PAPER, STYLE, type AssetGeometry, type Page, type Rect, type Scene, type Story, type Warning } from "./types";

const albumPaper = "#fffcf6";

function pageMargins({ width, height }: BookDimensions, side: Page["side"]) {
  const edge = Math.min(32, Math.min(width, height) * .048);
  const binding = edge + Math.min(12, edge * .4);
  return { x: side === "right" ? binding : edge, w: width - binding - edge, edge };
}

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

function ellipsiseIfNeeded(text: string, width: number, size: number) {
  return measure(text, size, "body") > width ? ellipsise(text, width, size, "body") : text;
}

function printNote(story: Story, page: Page, photos: AssetGeometry[], includeMemoryNote: boolean, dimensions: BookDimensions) {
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
  const { x, w, edge } = pageMargins(dimensions, page.side);
  const size = Math.min(11, Math.max(8, dimensions.height * .023));
  const wrapped = lines(selected.replace(/\s+/gu, " "), w, size, "body");
  const { ascent, descent } = lineMetrics(size, "body");
  const height = ascent + descent;
  const displayed = wrapped.slice(0, 2);
  const start = dimensions.height - edge - displayed.length * height;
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
  const w = Math.min(asset.width, asset.height * rect.w / rect.h);
  const h = Math.min(asset.height, asset.width * rect.h / rect.w);
  const x = Math.max(0, Math.min(asset.width - w, asset.focalX * asset.width - w / 2));
  const y = Math.max(0, Math.min(asset.height - h, asset.focalY * asset.height - h / 2));
  return { ...rect, asset: asset.id, crop: { x, y, w, h }, width: asset.width, height: asset.height,
    ppi: Math.floor(72 * Math.min(w / rect.w, h / rect.h)), alt: asset.alt };
}

const aspect = (photo: AssetGeometry) => photo.width / photo.height;
const grade = (photo: AssetGeometry) => Math.max(0, Math.min(100, photo.score ?? 65));
const prominence = (photo: AssetGeometry) => .65 + grade(photo) * .01;

function singleFrame(photo: AssetGeometry, bounds: Rect) {
  const photoRatio = aspect(photo);
  const ratio = Math.max(photoRatio * .8, Math.min(photoRatio / .8, bounds.w / bounds.h));
  const w = Math.min(bounds.w, bounds.h * ratio);
  const h = Math.min(bounds.h, bounds.w / ratio);
  return { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
}

function collage(photos: AssetGeometry[], bounds: Rect) {
  if (photos.length === 1) return [singleFrame(photos[0], bounds)];
  const gap = Math.max(4, Math.min(9, Math.min(bounds.w, bounds.h) * .016));
  const priorities = photos.flatMap((photo, index) => photos.flatMap((other, lower) =>
    grade(photo) - grade(other) >= 24 ? [[index, lower] as const] : []));
  let best: Rect[] = [];
  let highest = -Infinity;
  for (const rows of [true, false]) {
    for (let cuts = 0; cuts < 1 << (photos.length - 1); cuts++) for (const useAspect of priorities.length ? [true, false] : [true]) {
      const strips: AssetGeometry[][] = [[]];
      for (const [index, photo] of photos.entries()) {
        strips.at(-1)!.push(photo);
        if (cuts & (1 << index)) strips.push([]);
      }
      const weights = strips.map((strip) => strip.map((photo) => prominence(photo) *
        (useAspect ? Math.min(2.6, Math.max(.38, rows ? aspect(photo) : 1 / aspect(photo))) : 1)));
      const totals = weights.map((strip) => strip.reduce((sum, value) => sum + value, 0));
      const available = (rows ? bounds.h : bounds.w) - gap * (strips.length - 1);
      const natural = totals.map((total, index) => {
        if (!useAspect) return total;
        const strip = strips[index];
        const expected = strip.reduce((sum, photo) => sum + prominence(photo), 0) / strip.length;
        return Math.max(.25, expected ** 2 / total);
      });
      const totalSize = natural.reduce((sum, value) => sum + value, 0);
      let offset = rows ? bounds.y : bounds.x;
      const frames = weights.flatMap((strip, index) => {
        const size = available * natural[index] / totalSize;
        let cross = rows ? bounds.x : bounds.y;
        const space = (rows ? bounds.w : bounds.h) - gap * (strip.length - 1);
        const result = strip.map((weight) => {
          const width = space * weight / totals[index];
          const rect = rows ? { x: cross, y: offset, w: width, h: size } : { x: offset, y: cross, w: size, h: width };
          cross += width + gap;
          return rect;
        });
        offset += size + gap;
        return result;
      });
      const retention = frames.map((rect, index) => Math.min(rect.w / rect.h / aspect(photos[index]), aspect(photos[index]) * rect.h / rect.w));
      const areas = frames.map((rect) => rect.w * rect.h);
      const balance = Math.min(...areas) / (bounds.w * bounds.h / photos.length);
      const weightTotal = photos.reduce((sum, photo) => sum + prominence(photo), 0);
      const areaTotal = areas.reduce((sum, area) => sum + area, 0);
      const mismatch = areas.reduce((sum, area, index) =>
        sum + Math.abs(area / areaTotal - prominence(photos[index]) / weightTotal), 0);
      const inversions = priorities.filter(([high, low]) => areas[high] < areas[low]).length;
      const score = retention.reduce((sum, value) => sum + value, 0) / photos.length + .22 * Math.min(...retention) + .18 * balance - .65 * mismatch - 2 * inversions;
      if (score > highest) { best = frames; highest = score; }
    }
  }
  return best;
}

function featuredFrame(photo: AssetGeometry, dimensions: BookDimensions) {
  if (grade(photo) < 88) return;
  const full = frame(photo, { x: 0, y: 0, w: dimensions.width, h: dimensions.height });
  if (full.ppi >= 240 && full.crop.w * full.crop.h / (photo.width * photo.height) >= .78) return full;
}

function photoGroups(photos: AssetGeometry[], dimensions: BookDimensions) {
  const groups: AssetGeometry[][] = [];
  let group: AssetGeometry[] = [];
  let weight = 0;
  const limit = Math.min(dimensions.width, dimensions.height) < 425 ? 3 : 4;
  for (const photo of photos) {
    const featured = featuredFrame(photo, dimensions);
    if (group.length && (featured || group.length >= limit || weight + prominence(photo) > 4.5)) {
      groups.push(group);
      group = [];
      weight = 0;
    }
    if (featured) groups.push([photo]);
    else { group.push(photo); weight += prominence(photo); }
  }
  if (group.length) groups.push(group);
  return groups;
}

function memoryCaption(story: Story, page: Page, first: boolean, dimensions: BookDimensions, edgeToEdge = false) {
  if (!first) return undefined;
  const place = story.location || story.places?.find(({ name }) => name)?.name || "";
  const content = [...new Set([story.chapter, place].filter(Boolean))].join(" · ");
  if (!content) return undefined;
  const { x, w, edge } = pageMargins(dimensions, page.side);
  const size = Math.min(11, Math.max(8, dimensions.height * .023));
  const text = ellipsiseIfNeeded(content, w, size);
  const { ascent, descent } = lineMetrics(size, "body");
  const h = ascent + descent;
  const bounds = { x, y: edgeToEdge ? dimensions.height - edge - h : edge, w: measure(text, size, "body"), h };
  if (edgeToEdge && page.side === "right") bounds.x = x + w - bounds.w;
  page.text.push({ x: bounds.x, y: bounds.y + ascent, text, size, font: "body", bounds });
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
  return photoGroups(story.photos, dimensions).map((photos, index) => {
    const page = blank(number + index, story.title, albumPaper);
    page.side = index % 2 === 0 ? firstSide : firstSide === "left" ? "right" : "left";
    page.memory = story.id;
    const note = printNote(story, page, photos, index === 0, dimensions);
    const [first] = photos;
    const full = photos.length === 1 && story.photoFit !== "fit" && note === undefined && featuredFrame(first, dimensions);
    if (full) {
      page.frames = [full];
      const caption = memoryCaption(story, page, index === 0, dimensions, true);
      if (caption) page.overlays = [{ x: caption.x - 6, y: caption.y - 3, w: caption.w + 12, h: caption.h + 6, fill: albumPaper }];
      return page;
    }
    const caption = memoryCaption(story, page, index === 0, dimensions);
    const { x, w, edge } = pageMargins(dimensions, page.side);
    const top = caption ? caption.y + caption.h + edge * .5 : edge;
    const bottom = note === undefined ? dimensions.height - edge : note - edge * .5;
    const area = { x, y: top, w, h: bottom - top };
    if (photos.length === 1) {
      const ratio = Math.min(1, .58 + grade(first) / 200);
      const bounds = { x: area.x + area.w * (1 - ratio) / 2, y: area.y + area.h * (1 - ratio) / 2, w: area.w * ratio, h: area.h * ratio };
      page.frames = [frame(first, singleFrame(first, bounds), story.photoFit)];
    } else {
      page.frames = collage(photos, area).map((rect, position) => frame(photos[position], rect, story.photoFit));
    }
    return page;
  });
}

function mapSpread(stories: Story[], regions: MapRegion[], dimensions: BookDimensions, firstSide: Page["side"]): Page[] {
  const left = blank(2, "Memory map", "#e5efe4");
  const right = blank(3, "Places in this book", "#e5efe4");
  const { width, height } = dimensions;
  const opposite = firstSide === "left" ? "right" : "left";
  const mapMargin = pageMargins(dimensions, firstSide);
  const listMargin = pageMargins(dimensions, opposite);
  const headingY = mapMargin.edge + 16;
  const panel = { x: mapMargin.x, y: headingY + 17, w: mapMargin.w, h: height - headingY - mapMargin.edge - 64 };
  const mapped = stories.flatMap((story, index) => story.places?.length ? story.places.map((place) => ({
    ...place, index: index + 1, label: place.name || story.location || "Location " + (index + 1),
    key: `${place.name ?? story.id}:${place.latitude.toFixed(2)}:${place.longitude.toFixed(2)}`,
  })) : story.coordinates ? [{ ...story.coordinates, index: index + 1, photos: 1,
    label: story.location || "Location " + (index + 1), key: story.location ? "place:" + story.location : "memory:" + story.id }] : []);
  const map = regionalMap(mapped, panel, regions);
  const mapTitle = map?.area && map.width < 2 ? "Around " + map.area : "Places we remember";
  left.text.push({ x: mapMargin.x, y: headingY, size: 15, font: "body", text: ellipsiseIfNeeded(mapTitle, panel.w, 15) });
  right.text.push({ x: listMargin.x, y: headingY, size: 15, font: "body", text: "Memory map" });
  if (!map) return [left, right];
  left.rectangles.push({ ...panel, fill: "#b9dfe5" });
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
  const columns = width >= 520 ? 2 : 1;
  const rows = Math.min(20, Math.floor(panel.h / 16));
  const columnWidth = listMargin.w / columns;
  const entries = groups.sort((a, b) => countPhotos(b) - countPhotos(a)).slice(0, rows * columns);
  for (const [index, group] of entries.entries()) {
    const membership = [...new Set(group.map((item) => item.index))];
    const label = group[0].label;
    const x = listMargin.x + Math.floor(index / rows) * columnWidth;
    const display = membership.slice(0, 6).join(", ") + (membership.length > 6 ? " +" + (membership.length - 6) : "") + "  " + label;
    right.text.push({ x, y: panel.y + 12 + (index % rows) * 16, size: 11, font: "body", text: ellipsiseIfNeeded(display, columnWidth - 10, 11) });
  }
  const missing = stories.length - new Set(mapped.map((item) => item.index)).size;
  const footer = height - listMargin.edge;
  right.text.push({ x: listMargin.x, y: footer, size: 10, font: "body", text: missing + " memories without map coordinates" });
  if (groups.length > entries.length) {
    right.text.push({ x: listMargin.x, y: footer - 15, size: 10, font: "body", text: (groups.length - entries.length) + " additional locations plotted" });
  }
  const insets = regions.map((region) => ({ region, nearby: mapped.filter((item) => withinRegion(item, region)) }));
  const largest = insets.sort((a, b) => b.nearby.length - a.nearby.length)[0];
  if (map.width > 18 && largest && largest.nearby.length > 1) {
    const { region, nearby } = largest;
    const w = panel.w * .34;
    const h = panel.h * .43;
    const x = panel.x + panel.w - w - 10;
    const y = panel.y + panel.h - h - 10;
    const inset = regionalMap(nearby, { x, y, w, h }, [region]);
    if (inset) {
      left.paths.push({ path: `M${x - 4},${y - 15}h${w + 8}v${h + 19}h${-w - 8}Z`, fill: PAPER, stroke: INK },
        { path: `M${x},${y}h${w}v${h}h${-w}Z`, fill: "#b9dfe5" }, ...inset.shapes);
      left.text.push({ x: x + 1, y: y - 4, size: 9, font: "body", text: ellipsiseIfNeeded(region.name + " detail", w - 2, 9) });
      for (const item of nearby) {
        const local = inset.project(item);
        if (local) {
          left.dots.push({ x: local[0], y: local[1], r: 6, color: INK });
          left.text.push({ x: local[0] - 2, y: local[1] + 2, size: 6, font: "body", text: String(item.index), color: PAPER });
        }
      }
    }
  }
  const attributionY = panel.y + panel.h + 13;
  for (const [index, line] of lines(map.attribution, panel.w, 8, "body").entries()) {
    left.text.push({ x: panel.x, y: attributionY + index * 9, size: 8, font: "body", text: line });
  }
  if (!map.local && map.width < 4) {
    left.text.push({ x: panel.x, y: height - mapMargin.edge, size: 8, font: "body", text: "Regional street detail is unavailable for this area." });
  }
  return [left, right];
}

export function layoutCover(title: string, cover?: AssetGeometry, strict = false, fit?: "fill" | "fit",
  dimensions: BookDimensions = bookFormats.legacy): Page {
  const front = blank(1, "Title", cover ? albumPaper : INK);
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
  front.rectangles.push({ x, y: top, w: Math.min(40, width * .18), h: 4, fill: ACCENTS[0] });
  for (const [index, original] of titleLines.slice(0, maximum).entries()) {
    const text = (index === maximum - 1 && titleLines.length > maximum) || measure(original, size, "title") > width
      ? ellipsise(original, width, size, "title") : original;
    const y = top + 12 + index * height;
    front.text.push({ x, y: y + ascent, text, size, font: "title", color: cover ? INK : PAPER,
      bounds: { x, y, w: measure(text, size, "title"), h: height } });
  }
  if (cover) {
    const y = top + 12 + height * Math.min(titleLines.length, maximum) + edge * .68;
    front.frames.push(frame(cover, { x, y, w: width, h: dimensions.height - edge - y }, fit));
  } else {
    front.text.push({ x, y: dimensions.height - edge - 7, text: "7book", size: 12, font: "title", color: PAPER });
  }
  return front;
}

export function layoutBook(title: string, revision: number, stories: Story[], withMap: boolean, strict = false,
  cover?: AssetGeometry, regions = [localMap],
  ends: { cover: boolean; closing: boolean; photoFit?: "fill" | "fit"; size?: BookSize } = { cover: true, closing: true }): Scene {
  const format = ends.size ?? "legacy";
  const { width, height } = bookFormats[format];
  const dimensions = { width, height };
  const pages = ends.cover ? [layoutCover(title, cover, strict, ends.photoFit, dimensions)] : [];
  const side = (index: number) => (index + Number(ends.cover)) % 2 ? "right" as const : "left" as const;
  if (withMap) pages.push(...mapSpread(stories, regions, dimensions, side(pages.length)).map((page, index) => ({ ...page, number: pages.length + index + 1 })));
  for (const story of stories) pages.push(...layoutMemory(story, pages.length + 1, strict, dimensions, side(pages.length)));
  if (ends.closing) {
    const closing = blank(pages.length + 1, "Closing", albumPaper);
    closing.rectangles.push({ x: width / 2 - 18, y: height / 2 - 12, w: 36, h: 4, fill: ACCENTS[2] });
    closing.text.push({ x: (width - measure("7book", 12, "title")) / 2, y: height / 2 + 12, text: "7book", size: 12, font: "title" });
    pages.push(closing);
  }
  return { title, revision, style: STYLE, width, height, format, pages: pages.map((page, index) => ({ ...page, side: side(index) })) };
}

export function resolutionWarnings(scene: Scene): Warning[] {
  return scene.pages.flatMap((page) => page.frames.filter((frame) => frame.ppi < 300).map((frame) => ({
    page: page.number, asset: frame.asset, ppi: frame.ppi,
    level: frame.ppi < 150 ? "strong" : frame.ppi < 200 ? "warning" : "note",
  })));
}
