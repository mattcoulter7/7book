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
const collageRetention = .88;

function singleFrame(photo: AssetGeometry, bounds: Rect, retention = collageRetention) {
  const photoRatio = aspect(photo);
  const ratio = Math.max(photoRatio * retention, Math.min(photoRatio / retention, bounds.w / bounds.h));
  const w = Math.min(bounds.w, bounds.h * ratio);
  const h = Math.min(bounds.h, bounds.w / ratio);
  return { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
}

function collage(photos: AssetGeometry[], bounds: Rect, fit: Story["photoFit"]) {
  const gap = Math.max(4, Math.min(9, Math.min(bounds.w, bounds.h) * .016));
  const area = bounds.w * bounds.h;
  const priorities = photos.flatMap((photo, index) => photos.flatMap((other, lower) =>
    grade(photo) - grade(other) >= 20 ? [[index, lower] as const] : []));
  let best: { frames: ReturnType<typeof frame>[]; usable: boolean } | undefined;
  let highest = -Infinity;
  for (const rows of [true, false]) {
    const crossSize = rows ? bounds.w : bounds.h;
    const mainSize = rows ? bounds.h : bounds.w;
    for (let cuts = 0; cuts < 1 << (photos.length - 1); cuts++) for (const emphasis of [0, .5, 1, 1.5]) {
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
      const squeeze = Math.min(1, (mainSize - gap * (strips.length - 1)) / stripSize.reduce((sum, value) => sum + value, 0));
      let offset = rows ? bounds.y : bounds.x;
      const frames = weights.flatMap((strip, index) => {
        const size = squeeze * stripSize[index];
        let cross = (rows ? bounds.x : bounds.y);
        const result = strip.map((weight, position) => {
          const width = weight * crossScale[index];
          const cell = rows ? { x: cross, y: offset, w: width, h: size } : { x: offset, y: cross, w: size, h: width };
          cross += width + gap;
          const photo = strips[index][position];
          return frame(photo, singleFrame(photo, cell, fit === "fit" ? 1 : collageRetention), fit);
        });
        offset += size + gap;
        return result;
      });
      const used = frames.map((image) => image.w * image.h);
      const balance = Math.min(...used) / (area / photos.length);
      const weightTotal = photos.reduce((sum, photo) => sum + prominence(photo), 0);
      const areaTotal = used.reduce((sum, value) => sum + value, 0);
      const mismatch = used.reduce((sum, value, index) =>
        sum + Math.abs(value / areaTotal - prominence(photos[index]) / weightTotal), 0);
      const inversions = priorities.filter(([high, low]) => used[high] <= used[low]).length;
      const crop = frames.reduce((sum, image, index) => sum + 1 - retained(image, photos[index]), 0) / photos.length;
      const usable = areaTotal / area >= .56 && balance >= .26 &&
        frames.every(({ w, h }) => Math.min(w, h) >= Math.min(bounds.w, bounds.h) * .1);
      const score = areaTotal / area + .18 * balance - .4 * crop - .5 * mismatch - .18 * inversions;
      if (!best || usable && !best.usable || usable === best.usable && score > highest) {
        best = { frames, usable };
        highest = score;
      }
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

function photoArea(page: Page, dimensions: BookDimensions, caption?: Rect, note?: number) {
  const { x, w, edge } = pageMargins(dimensions, page.side);
  const top = caption ? caption.y + caption.h + edge * .5 : edge;
  const bottom = note === undefined ? dimensions.height - edge : note - edge * .5;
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

function memoryCaption(story: Story, page: Page, first: boolean, dimensions: BookDimensions, edgeToEdge = false) {
  if (!first) return undefined;
  const place = story.location || story.places?.find(({ name }) => name)?.name || "";
  const content = [...new Set([story.chapter, place].filter(Boolean))].join(" · ");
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
  const limit = Math.min(dimensions.width, dimensions.height) < 425 ? 3 : 4;
  const featured = (photo: AssetGeometry, spread = false) =>
    story.photoFit === "fit" || photo.note?.trim() ? undefined : featuredFrame(photo, dimensions, spread);
  function newPage(): Page {
    const page = blank(number + pages.length, story.title, albumPaper);
    page.side = pages.length % 2 === 0 ? firstSide : firstSide === "left" ? "right" : "left";
    page.memory = story.id;
    return page;
  }
  function fullCaption(page: Page, first: boolean) {
    const caption = memoryCaption(story, page, first, dimensions, true);
    if (caption) page.overlays = [{ x: caption.x - 5, y: caption.y - 2, w: caption.w + 10, h: caption.h + 4, fill: albumPaper }];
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
      const note = printNote(story, page, remaining.slice(0, count), opening, dimensions);
      const area = photoArea(page, dimensions, caption, note);
      if (count > 1) {
        const candidate = collage(remaining.slice(0, count), area, story.photoFit);
        if (!candidate.usable) continue;
        page.frames = centreCollage(candidate.frames, area);
        used = count;
        break;
      }
      const ratio = Math.min(1, .62 + grade(first) / 200);
      const bounds = { x: area.x + area.w * (1 - ratio) / 2, y: area.y + area.h * (1 - ratio) / 2, w: area.w * ratio, h: area.h * ratio };
      page.frames = [frame(first, singleFrame(first, bounds, story.photoFit === "fit" ? 1 : collageRetention), story.photoFit)];
    }
    remaining.splice(0, used);
    pages.push(page);
  }
  return pages;
}

function mapSpread(stories: Story[], regions: MapRegion[], dimensions: BookDimensions, firstSide: Page["side"]): Page[] {
  const left = blank(2, "Memory map", albumPaper);
  const right = blank(3, "Places in this book", albumPaper);
  const { width, height } = dimensions;
  const opposite = firstSide === "left" ? "right" : "left";
  const mapMargin = pageMargins(dimensions, firstSide);
  const listMargin = pageMargins(dimensions, opposite);
  const headingY = mapMargin.edge + 16;
  const panel = { x: mapMargin.x, y: headingY + 17, w: mapMargin.w, h: height - headingY - mapMargin.edge - 28 };
  const mapped = stories.flatMap((story, index) => story.places?.length ? story.places.map((place) => ({
    ...place, index: index + 1, label: place.name || story.location || story.chapter || "",
    photo: story.photos.find(({ id }) => id === story.hero) ?? story.photos[0],
    key: `${place.name ?? story.id}:${place.latitude.toFixed(2)}:${place.longitude.toFixed(2)}`,
  })) : story.coordinates ? [{ ...story.coordinates, index: index + 1, photos: 1,
    label: story.location || story.chapter || "", photo: story.photos.find(({ id }) => id === story.hero) ?? story.photos[0],
    key: story.location ? "place:" + story.location : "memory:" + story.id }] : []);
  const map = regionalMap(mapped, panel, regions);
  const mapTitle = map?.area && map.width < 2 ? "Around " + map.area : "Places we remember";
  left.text.push({ x: mapMargin.x, y: headingY, size: 15, font: "body", text: ellipsiseIfNeeded(mapTitle, panel.w, 15) });
  right.text.push({ x: listMargin.x, y: headingY, size: 15, font: "body", text: "Places in this book" });
  if (!map) return [left, right];
  left.rectangles.push({ ...panel, fill: "#a3d3e7" });
  left.mapSource = { version: map.source, bounds: map.bounds };
  left.paths = map.shapes;
  left.dots = [];
  for (const place of map.labels) left.text.push({ x: place.x, y: place.y, size: 9, font: "body", text: place.name });
  const pinSize = Math.min(58, Math.max(37, width * .085));
  const markers: { x: number; y: number; ids: number[]; photo?: AssetGeometry }[] = [];
  for (const item of mapped) {
    const coordinate = map.project(item);
    if (!coordinate) continue;
    const [x, y] = coordinate;
    const overlap = markers.find((marker) => Math.abs(marker.x - x) < pinSize + 8 && Math.abs(marker.y - y) < pinSize * .82 + 8);
    if (overlap) { if (!overlap.ids.includes(item.index)) overlap.ids.push(item.index); }
    else markers.push({ x, y, ids: [item.index], photo: item.photo });
  }
  for (const mark of markers) {
    const photo = mark.photo;
    if (photo && !left.frames.some(({ asset }) => asset === photo.id)) {
      const x = Math.max(panel.x + 3, Math.min(mark.x - pinSize / 2, panel.x + panel.w - pinSize - 3));
      const y = Math.max(panel.y + 3, mark.y - pinSize * .82 - 6);
      const w = pinSize, h = pinSize * .82;
      left.paths.push({ path: `M${x - 2},${y - 2}h${w + 4}v${h + 4}h${-w - 4}Z M${mark.x - 6},${y + h}h12l-6,8Z`, fill: albumPaper });
      left.frames.push(frame(photo, { x, y, w, h }));
      if (mark.ids.length > 1) {
        const count = String(mark.ids.length);
        left.overlays ??= [];
        left.overlays.push({ x: x + 4, y: y + h - 15, w: 9 + measure(count, 8, "body"), h: 12, fill: INK });
        left.text.push({ x: x + 8, y: y + h - 6, size: 8, text: count, font: "body", color: PAPER });
      }
      continue;
    }
    const label = mark.ids.length === 1 ? String(mark.ids[0]) : "+" + mark.ids.length;
    const radius = label.length > 2 ? 12 : 9;
    left.dots.push({ x: mark.x, y: mark.y, r: radius, color: INK });
    left.text.push({ x: mark.x - measure(label, 8, "body") / 2, y: mark.y + 3, size: 8, text: label, font: "body", color: "#ffffff" });
  }
  const groups = Array.from(Map.groupBy(mapped, (item) => item.key).values());
  const countPhotos = (group: (typeof mapped)) => group.reduce((sum, item) => sum + item.photos, 0);
  groups.sort((a, b) => countPhotos(b) - countPhotos(a));
  if (groups.length === 1 && groups[0][0].photo) {
    const group = groups[0];
    const photo = group[0].photo!;
    const box = { x: listMargin.x, y: panel.y, w: listMargin.w, h: panel.h * .78 };
    const picture = frame(photo, singleFrame(photo, box));
    right.frames.push(picture);
    const y = picture.y + picture.h + 17;
    const label = ellipsiseIfNeeded(group[0].label, listMargin.w, 12);
    if (label) right.text.push({ x: picture.x, y, size: 12, font: "body", text: label });
    const count = countPhotos(group);
    right.text.push({ x: picture.x, y: y + (label ? 15 : 0), size: 9, font: "body", text: `${count} ${count === 1 ? "photo" : "photos"}` });
  }
  const columns = width >= 520 ? 2 : 1;
  const rowHeight = Math.max(43, Math.min(76, height * .123));
  const rows = Math.min(6, Math.floor(panel.h / rowHeight));
  const columnWidth = listMargin.w / columns;
  const entries = right.frames.length ? [] : groups.slice(0, rows * columns);
  for (const [index, group] of entries.entries()) {
    const label = group[0].label;
    const x = listMargin.x + Math.floor(index / rows) * columnWidth;
    const y = panel.y + index % rows * rowHeight;
    const image = group.find(({ photo }) => photo && !right.frames.some(({ asset }) => asset === photo.id))?.photo;
    const thumbnail = rowHeight * .75;
    if (image) right.frames.push(frame(image, { x, y, w: thumbnail, h: thumbnail }));
    const textX = image ? x + thumbnail + 9 : x;
    const textWidth = columnWidth - (textX - x) - 12;
    const wrapped = label ? lines(label, textWidth, 11, "body").slice(0, 2) : [];
    wrapped.forEach((line, lineIndex) => right.text.push({ x: textX, y: y + 15 + lineIndex * 13, size: 11, font: "body",
      text: ellipsiseIfNeeded(line, textWidth, 11) }));
    const count = countPhotos(group);
    right.text.push({ x: textX, y: y + 15 + wrapped.length * 13, size: 9, font: "body", text: `${count} ${count === 1 ? "photo" : "photos"}` });
  }
  const missing = stories.length - new Set(mapped.map((item) => item.index)).size;
  const footer = height - listMargin.edge;
  right.text.push({ x: listMargin.x, y: footer, size: 10, font: "body", text: missing + " memories without map coordinates" });
  if (entries.length && groups.length > entries.length) {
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
