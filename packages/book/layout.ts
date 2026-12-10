import { geoNaturalEarth1, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import land from "world-atlas/land-110m.json";
import { BookError } from "../contracts";
import { measure } from "./fonts";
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

function storyText(page: Page, story: Story, limit: number) {
  const x = 42;
  let y = 75;
  const add = (text: string, size: number, spacing: number, font: "title" | "body", width: number, field: string) => {
    if (!text) return;
    const wrapped = lines(text, width, size, font);
    if (y + spacing * (wrapped.length - 1) > limit) {
      throw new BookError("TEXT_OVERFLOW", "Shorten the " + field + " in “" + story.title + "” to fit its page.", 409, { memory: story.id, field });
    }
    for (const line of wrapped) {
      page.text.push({ x, y, size, font, text: line });
      y += spacing;
    }
  };
  add(story.dates, 10, 18, "body", 590, "dates");
  y += 8;
  add(story.title || "Untitled memory", 37, 42, "title", 600, "title");
  add(story.location, 13, 20, "body", 590, "location");
  y += 9;
  add(story.description, 12, 17, "body", 595, "description");
  return y;
}

function frame(asset: AssetGeometry, bounds: Rect) {
  const ratio = asset.width / asset.height;
  const desired = bounds.w / bounds.h;
  let rect = bounds;
  if (Math.min(ratio / desired, desired / ratio) < 0.65) {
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

function row(photos: AssetGeometry[], rect: Rect) {
  const gap = 12;
  const weights = photos.map((photo) => Math.min(1.75, Math.max(0.72, photo.width / photo.height)));
  const sum = weights.reduce((a, b) => a + b, 0);
  const space = rect.w - (photos.length - 1) * gap;
  let x = rect.x;
  return photos.map((photo, index) => {
    const w = space * weights[index] / sum;
    const result = frame(photo, { ...rect, x, w });
    x += w + gap;
    return result;
  });
}

export function layoutMemory(story: Story, number: number, strict = false): [Page, Page] {
  const accent = ACCENTS[story.accent % ACCENTS.length];
  const left = blank(number, story.title);
  const right = blank(number + 1, story.title, accent);
  left.memory = right.memory = story.id;
  left.rectangles.push({ x: 42, y: 42, w: 47, h: 5, fill: accent });
  const count = story.photos.length;
  if (count > 7 || new Set(story.photos.map((photo) => photo.id)).size !== count) {
    throw new BookError("INVALID_GEOMETRY", "This memory has an invalid photo selection.", 409);
  }
  let end = 248;
  try {
    end = storyText(left, story, count > 1 ? 346 : 510);
  } catch (error) {
    if (strict) throw error;
    left.text.push({ x: 42, y: 305, size: 12, font: "body", text: "Shorten the memory text to finish this spread." });
    end = 326;
  }
  if (!count) {
    right.text.push({ x: 70, y: 282, size: 24, font: "title", text: "Choose photos for this memory" });
    return [left, right];
  }
  const hero = story.photos.find((photo) => photo.id === story.hero) ?? story.photos[0];
  const others = story.photos.filter((photo) => photo.id !== hero.id);
  const leftCount = [0, 0, 1, 2, 2, 2, 3, 3][count];
  const leftPhotos = others.slice(0, leftCount);
  const supports = others.slice(leftCount);
  if (leftPhotos.length) {
    const top = Math.max(254, end + 15);
    left.frames = row(leftPhotos, { x: 42, y: top, w: 632, h: 511 - top });
  } else {
    left.rectangles.push({ x: 42, y: 490, w: 145, h: 25, fill: accent });
  }
  if (!supports.length) {
    right.frames = [frame(hero, { x: 44, y: 39, w: 635, h: 498 })];
  } else if (hero.width / hero.height < 0.9 && supports.length > 1) {
    const w = 407;
    right.frames = [frame(hero, { x: 44, y: 39, w, h: 498 })];
    const h = (498 - 12 * (supports.length - 1)) / supports.length;
    right.frames.push(...supports.map((photo, index) => frame(photo, { x: 44 + w + 12, y: 39 + index * (h + 12), w: 635 - w - 12, h })));
  } else {
    right.frames = [
      frame(hero, { x: 44, y: 39, w: 635, h: 333 }),
      ...row(supports, { x: 44, y: 384, w: 635, h: 153 }),
    ];
  }
  return [left, right];
}

function mapSpread(stories: Story[]): Page[] {
  const left = blank(2, "Memory map", "#e4efeb");
  const right = blank(3, "Places in this book", "#e4efeb");
  left.text.push({ x: 42, y: 75, size: 36, font: "title", text: "Places we remember" });
  right.text.push({ x: 48, y: 75, size: 34, font: "title", text: "Memory map" });
  const projection = geoNaturalEarth1().scale(125).translate([360, 302]);
  const topology = land as unknown as Parameters<typeof feature>[0];
  const geography = feature(topology, "land") as unknown as Parameters<ReturnType<typeof geoPath>>[0];
  left.paths = [{ path: geoPath(projection)(geography) ?? "", fill: "#aac8ad", stroke: "#f5faf5" }];
  left.dots = [];
  const mapped = stories.flatMap((story, index) => story.coordinates ? [{ ...story.coordinates, index: index + 1, label: story.location }] : []);
  const markers: { x: number; y: number; ids: number[] }[] = [];
  for (const item of mapped) {
    const coordinate = projection([item.longitude, item.latitude]);
    if (!coordinate) continue;
    const [x, y] = coordinate;
    const overlap = markers.find((marker) => Math.hypot(marker.x - x, marker.y - y) < 18);
    if (overlap) overlap.ids.push(item.index);
    else markers.push({ x, y, ids: [item.index] });
  }
  for (const mark of markers) {
    const label = mark.ids.length === 1 ? String(mark.ids[0]) : "+" + mark.ids.length;
    const radius = label.length > 2 ? 12 : 9;
    left.dots.push({ x: mark.x, y: mark.y, r: radius, color: INK });
    left.text.push({ x: mark.x - measure(label, 8, "body") / 2, y: mark.y + 3, size: 8, text: label, font: "body", color: "#ffffff" });
  }
  const grouped = new Map<string, number[]>();
  for (const item of mapped) grouped.set(item.label, [...(grouped.get(item.label) ?? []), item.index]);
  const groups = Array.from(grouped);
  const entries = groups.slice(0, 40);
  for (const [index, [label, membership]] of entries.entries()) {
    const x = index < 20 ? 48 : 365;
    const maximum = 275;
    const display = membership.slice(0, 6).join(", ") + (membership.length > 6 ? " +" + (membership.length - 6) : "") + "  " + label;
    right.text.push({ x, y: 115 + (index % 20) * 18, size: 11, font: "body", text: lines(display, maximum, 11, "body")[0] +
      (measure(display, 11, "body") > maximum ? "…" : "") });
  }
  const missing = stories.length - mapped.length;
  right.text.push({ x: 48, y: 513, size: 12, font: "body", text: missing + " memories without map coordinates" });
  if (groups.length > entries.length) {
    right.text.push({ x: 48, y: 489, size: 11, font: "body", text: (groups.length - entries.length) + " additional locations plotted" });
  }
  left.text.push({ x: 42, y: 525, size: 10, font: "body", text: "Map data from Natural Earth" });
  return [left, right];
}

export function layoutBook(title: string, revision: number, stories: Story[], withMap: boolean, strict = false): Scene {
  const front = blank(1, "Title", INK);
  front.rectangles.push({ x: 58, y: 74, w: 72, h: 7, fill: ACCENTS[0] });
  const titleLines = lines(title, 600, 52, "title");
  if (strict && titleLines.length > 7) throw new BookError("TEXT_OVERFLOW", "Shorten the book title to fit its title page.", 409);
  for (const [index, text] of titleLines.slice(0, 7).entries()) {
    front.text.push({ x: 58, y: 142 + index * 54, text, size: 52, font: "title", color: PAPER });
  }
  front.text.push({ x: 58, y: 521, text: "7book", size: 19, font: "title", color: PAPER });
  const pages = [front, ...(withMap ? mapSpread(stories) : [])];
  for (const story of stories) pages.push(...layoutMemory(story, pages.length + 1, strict));
  const closing = blank(pages.length + 1, "Closing");
  closing.rectangles.push({ x: 315, y: 258, w: 90, h: 7, fill: ACCENTS[2] });
  closing.text.push({ x: 330, y: 310, text: "7book", size: 24, font: "title" });
  pages.push(closing);
  return { title, revision, style: STYLE, width: WIDTH, height: HEIGHT, pages };
}

export function resolutionWarnings(scene: Scene): Warning[] {
  return scene.pages.flatMap((page) => page.frames.filter((frame) => frame.ppi < 300).map((frame) => ({
    page: page.number, asset: frame.asset, ppi: frame.ppi,
    level: frame.ppi < 150 ? "strong" : frame.ppi < 200 ? "warning" : "note",
  })));
}
