import assert from "node:assert/strict";
import { test } from "node:test";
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

test("all photo counts retain two facing pages with measured text clear of photos", () => {
  for (let count = 1; count <= 7; count++) {
    const spread = layoutMemory({ ...memory, photos: photos.slice(0, count) }, 2, true);
    assert.deepEqual(spread.map((page) => page.side), ["left", "right"]);
    assert.equal(new Set(spread.flatMap((page) => page.frames.map((item) => item.asset))).size, count);
    const text = spread[0].text.flatMap((row) => row.bounds ? [row.bounds] : []);
    for (const [index, box] of text.entries()) {
      assert.ok(box.y >= (index ? text[index - 1].y + text[index - 1].h : 48));
      assert.ok(box.y + box.h < Math.min(576, ...spread[0].frames.map((frame) => frame.y)));
    }
    for (const frame of spread.flatMap((page) => page.frames)) {
      assert.ok(frame.crop.x >= 0 && frame.crop.y >= 0);
      assert.ok(frame.crop.x + frame.crop.w <= frame.width + 1e-8 && frame.crop.y + frame.crop.h <= frame.height + 1e-8);
    }
  }
  assert.throws(() => layoutMemory({ ...memory, title: "A long title ".repeat(90) }, 2, true), { code: "TEXT_OVERFLOW" });
});

test("trip names and short notes appear on the relevant spread outside the photo frames", () => {
  const spread = layoutMemory({ ...memory, chapter: "Trip to Daylesford",
    description: "An old description", photos: [{ ...photos[0], note: "A little detail by the lake" }], hero: photos[0].id }, 2, true);
  assert.ok(spread[0].text.some(({ text }) => text === "Trip to Daylesford"));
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
  assert.deepEqual(mapped.pages.filter((page) => page.memory).map((page) => page.side), ["left", "right"]);
  assert.deepEqual(mapped.pages[0].frames, normal.pages[0].frames);
});

test("the featured photo stays with the story and two portrait picks share the collage width", () => {
  const photoSet = [photos[0], photos[1], { ...photos[1], id: "another-portrait", width: 1000, height: 2000 }];
  const story = { ...memory, hero: photos[0].id, photos: photoSet };
  const [text, collage] = layoutMemory(story, 2);
  assert.deepEqual(text.frames.map(({ asset }) => asset), [photos[0].id]);
  assert.equal(collage.frames[0].y, collage.frames[1].y);
  assert.ok(collage.frames[0].x + collage.frames[0].w < collage.frames[1].x);
  const fill = collage.frames[0];
  assert.ok(fill.crop.w < fill.width || fill.crop.h < fill.height);
  const [, fitted] = layoutMemory({ ...story, photoFit: "fit" }, 2);
  assert.ok(fitted.frames.every((frame) => Math.abs(frame.crop.w - frame.width) < .01 && Math.abs(frame.crop.h - frame.height) < .01));
});

test("cover and closing can be excluded independently without breaking facing spreads", () => {
  for (const cover of [true, false]) for (const closing of [true, false]) for (const map of [true, false]) {
    const { pages } = layoutBook("Our photos", 1, [memory], map, true, photos[0], undefined, { cover, closing });
    assert.equal(pages.length, Number(cover) + Number(closing) + Number(map) * 2 + 2);
    assert.deepEqual(pages.map((page) => page.number), pages.map((_, index) => index + 1));
    assert.deepEqual(pages.filter((page) => page.memory).map((page) => page.side), ["left", "right"]);
    assert.equal(pages[0].side, cover ? "right" : "left");
    assert.equal(pages.at(-1)?.label === "Closing", closing);
  }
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
