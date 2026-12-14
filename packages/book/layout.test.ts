import assert from "node:assert/strict";
import { test } from "node:test";
import { bookFormats, bookSize, type BookSize } from "./formats";
import { layoutBook, layoutMemory } from "./layout";
import { ACCENTS, INK, PAPER, type AssetGeometry, type Story } from "./types";
import { suggestCover } from "../domain/books";

const photos: AssetGeometry[] = Array.from({ length: 7 }, (_, index) => ({
  id: String(index), width: [4032, 2600, 4032][index % 3], height: [3024, 3900, 1320][index % 3],
  focalX: 0.8, focalY: 0.2, alt: "Fixture",
}));
const memory: Story = {
  id: "memory", title: "À l’heure dorée sur les falaises et les plages de l’Atlantique",
  description: "We took the coast path to the beach and sat on the rocks until the tide came in. ".repeat(3).trim(),
  dates: "16 January 2025", location: "São Paulo", accent: 2, hero: "1", coordinates: null, photos,
};

test("photo counts paginate in order with compact place captions and bounded crops", () => {
  for (let count = 1; count <= 7; count++) {
    const spread = layoutMemory({ ...memory, photos: photos.slice(0, count) }, 2, true);
    assert.deepEqual(spread.map((page) => page.side), spread.map((_, index) => index % 2 ? "right" : "left"));
    assert.equal(new Set(spread.flatMap((page) => page.frames.map((item) => item.asset))).size, count);
    const text = spread[0].text.flatMap((row) => row.bounds ? [row.bounds] : []);
    for (const [index, box] of text.entries()) {
      assert.ok(box.y >= (index ? text[index - 1].y + text[index - 1].h : 20));
      assert.ok(box.y + box.h < Math.min(576, ...spread[0].frames.map((frame) => frame.y)));
    }
    for (const frame of spread.flatMap((page) => page.frames)) {
      assert.ok(frame.crop.x >= 0 && frame.crop.y >= 0);
      assert.ok(frame.crop.x + frame.crop.w <= frame.width + 1e-8 && frame.crop.y + frame.crop.h <= frame.height + 1e-8);
    }
  }
  const title = "A long title ".repeat(90);
  assert.ok(layoutMemory({ ...memory, title }, 2, true).every((page) => page.text.every(({ text }) => !text.includes("A long title"))));
});

test("trip names and short notes appear on the relevant spread outside the photo frames", () => {
  const spread = layoutMemory({ ...memory, chapter: "Trip to Daylesford",
    description: "An old description", photos: [{ ...photos[0], note: "A little detail by the lake" }], hero: photos[0].id }, 2, true);
  assert.ok(spread[0].text.some(({ text }) => text.startsWith("Trip to Daylesford")));
  assert.ok(!spread.flatMap(({ text }) => text).some(({ text }) => text.includes("old description")));
  const note = spread[0].text.find(({ text }) => text === "A little detail by the lake");
  assert.ok(note?.bounds && note.bounds.y > spread[0].frames[0].y + spread[0].frames[0].h);
});

test("adding the offline map preserves memory parity and the cover uses the highest rated pick", () => {
  const candidates = [{ ...photos[0], score: 92 }, { ...photos[1], score: 90 }];
  const cover = suggestCover(candidates, ["1"]);
  assert.equal(cover?.id, "0");
  assert.equal(suggestCover(candidates.map((p) => ({ ...p, score: null })), ["1"])?.id, "1");
  const normal = layoutBook("À la mer", 1, [memory], false, true, cover);
  const mapped = layoutBook("À la mer", 1, [memory], true, true, cover);
  assert.deepEqual([mapped.width, mapped.height], [720, 576]);
  assert.equal(mapped.pages.length, normal.pages.length + 2);
  assert.deepEqual(mapped.pages.filter((page) => page.memory).map((page) => page.side),
    normal.pages.filter((page) => page.memory).map((page) => page.side));
  assert.deepEqual(mapped.pages[0].frames, normal.pages[0].frames);
});

test("strong photos can fill several pages and each page holds a single memory", () => {
  const strong = Array.from({ length: 4 }, (_, id) => ({ ...photos[0], id: "strong-" + id, score: 94 }));
  const low = { ...photos[0], id: "low", score: 35 };
  const scene = layoutBook("A close look", 1, [
    { ...memory, photos: strong },
    { ...memory, id: "second", photos: [low] },
  ], false, false, undefined, undefined, { cover: false, closing: false });
  assert.equal(scene.pages.length, 5);
  assert.deepEqual(scene.pages.map(({ memory }) => memory), ["memory", "memory", "memory", "memory", "second"]);
  for (const { frames: [frame] } of scene.pages.slice(0, strong.length)) {
    assert.deepEqual([frame.x, frame.y, frame.w, frame.h], [0, 0, 720, 576]);
  }
  assert.ok(scene.pages[4].frames[0].w * scene.pages[4].frames[0].h < 720 * 576 * .6);
  assert.ok(scene.pages.flatMap(({ text }) => text).every(({ size }) => size <= 11));
});

test("collages give compatible strong photos more room and fitting preserves pixels", () => {
  const photoSet = [photos[0], photos[1], { ...photos[1], id: "another-portrait", width: 1000, height: 2000 }];
  const story = { ...memory, hero: photos[0].id, photos: photoSet };
  const [collage] = layoutMemory(story, 2);
  assert.equal(collage.frames.length, 3);
  assert.ok(collage.frames.some((frame) => frame.crop.w < frame.width || frame.crop.h < frame.height));
  const [fitted] = layoutMemory({ ...story, photoFit: "fit" }, 2);
  assert.ok(fitted.frames.every((frame) => Math.abs(frame.crop.w - frame.width) < .01 && Math.abs(frame.crop.h - frame.height) < .01));
  const [weighted] = layoutMemory({ ...story, photos: [{ ...photos[0], score: 85 }, { ...photos[0], id: "low-rated", score: 35 }] }, 2);
  assert.ok(weighted.frames[0].w * weighted.frames[0].h > weighted.frames[1].w * weighted.frames[1].h);
  const [mixed] = layoutMemory({ ...story, photos: [{ ...photos[1], score: 85 }, { ...photos[0], score: 45 }] }, 2, false, bookFormats["28x21"]);
  assert.ok(mixed.frames[0].w * mixed.frames[0].h > mixed.frames[1].w * mixed.frames[1].h);
});

test("cover and closing can be excluded independently without breaking facing spreads", () => {
  for (const cover of [true, false]) for (const closing of [true, false]) for (const map of [true, false]) {
    const { pages } = layoutBook("Our photos", 1, [memory], map, true, photos[0], undefined, { cover, closing });
    assert.equal(pages.length, Number(cover) + Number(closing) + Number(map) * 2 + layoutMemory(memory, 2).length);
    assert.deepEqual(pages.map((page) => page.number), pages.map((_, index) => index + 1));
    assert.ok(pages.every((page, index) => !index || page.side !== pages[index - 1].side));
    assert.equal(pages[0].side, cover ? "right" : "left");
    assert.equal(pages.at(-1)?.label === "Closing", closing);
  }
});

test("each physical format reflows photos, captions, covers and the map within its trim", () => {
  const cover = { ...photos[1], score: 94 };
  const travel = { ...memory, coordinates: { latitude: -37.814, longitude: 144.963 }, chapter: "By the coast",
    location: "Royal Botanic Gardens Victoria · Melbourne Gardens", note: "The photo we took after walking down to the garden." };
  for (const [size, format] of Object.entries(bookFormats)) {
    const scene = layoutBook("Our favourite days in Melbourne", 3, [travel], true, true, cover, undefined,
      { cover: true, closing: true, size: size as BookSize });
    const { width, height } = scene;
    assert.equal(scene.format, size);
    assert.deepEqual([width, height], [format.width, format.height]);
    if (size !== "legacy") assert.deepEqual([width, height].map((points) => Math.round(points * 25.4 / 72)), size.split("x").map((cm) => Number(cm) * 10));
    assert.ok(scene.pages.some((page) => page.mapSource));
    assert.deepEqual(scene.pages.filter((page) => page.memory).flatMap((page) => page.frames.map(({ asset }) => asset)), travel.photos.map(({ id }) => id));
    for (const page of scene.pages) {
      const boxes = [...page.frames, ...page.rectangles, ...page.overlays ?? [], ...page.text.flatMap(({ bounds }) => bounds ? [bounds] : [])];
      for (const box of boxes) {
        assert.ok(box.x >= 0 && box.y >= 0 && box.w > 0 && box.h > 0);
        assert.ok(box.x + box.w <= width + .0001 && box.y + box.h <= height + .0001, `${size} ${page.label}`);
      }
      for (const frame of page.frames) assert.equal(frame.ppi, Math.floor(72 * Math.min(frame.crop.w / frame.w, frame.crop.h / frame.h)));
    }
  }
  assert.equal(bookSize("10x8"), "legacy");
  assert.equal(bookSize("toString"), "legacy");
});

test("paper, accents and keyboard focus meet the intended contrast targets", () => {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255);
    const [r, g, b] = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const surface of [PAPER, ...ACCENTS, "#a9e0e6"]) {
    assert.ok((luminance(surface) + 0.05) / (luminance(INK) + 0.05) >= 4.5, surface);
  }
  assert.ok((luminance(PAPER) + 0.05) / (luminance("#534282") + 0.05) >= 3);
});
