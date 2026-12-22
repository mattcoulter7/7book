import assert from "node:assert/strict";
import { test } from "node:test";
import { bookFormats, bookSize, inchBookSizes, paperBookSizes, type BookSize } from "./formats";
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

test("warm paper settings are actual printable layout, caption, colour and page choices", () => {
  const visit = { ...memory, photos: Array.from({ length: 3 }, (_, index) => ({
    ...photos[index], width: 4000, height: 3000, score: 70,
  })) };
  const options = { cover: true, closing: false, size: "21x21" as const, paperStyle: "warm" as const,
    coverColor: "plum" as const, pageLayout: "auto" as const, captions: true };
  const scene = layoutBook("Warm book", 1, [visit], false, true, visit.photos[0], undefined, options);
  assert.equal(scene.pages[0].background, "#272238");
  const interior = scene.pages.filter(page => page.memory);
  assert.ok(interior.every(page => page.background === "#fffcf5"));
  assert.ok(interior.some(page => page.frames.length > 1));
  assert.ok(interior[0].text.some(line => line.text.includes(visit.location) && line.y > scene.height * .8));
  assert.ok(interior[0].text.some(line => line.text === String(interior[0].number)));
  const single = layoutBook("Warm book", 2, [visit], false, true, visit.photos[0], undefined,
    { ...options, pageLayout: "single", captions: false, coverColor: "butter" });
  assert.equal(single.pages[0].background, "#f7d66b");
  assert.equal(single.pages.filter(page => page.memory).length, 3);
  assert.ok(single.pages.filter(page => page.memory).every(page => page.frames.length === 1 && !page.text.some(line => line.text.includes(visit.location))));
});

test("warm dates use readable local calendar days and retain the year where the cover cannot disambiguate it", () => {
  const first = { ...memory, dates: "2025-02-01", photos: photos.slice(0, 1) };
  const options = { cover: true, closing: false, paperStyle: "warm" as const };
  const one = layoutBook("Weekend", 1, [first], false, false, photos[0], undefined, options);
  assert.ok(one.pages[0].text.some(line => /1 Feb 2025/u.test(line.text)));
  assert.ok(one.pages[1].text.some(line => /Sat,? 1 Feb$/u.test(line.text)));
  const further = layoutBook("Returns", 1, [first, { ...first, id: "later", dates: "2026-02-01" }], false, false, photos[0], undefined, options);
  assert.ok(further.pages[1].text.some(line => /1 Feb 2025/u.test(line.text)));
  assert.ok(further.pages[2].text.some(line => /1 Feb 2026/u.test(line.text)));
  const noCover = layoutBook("Weekend", 1, [first], false, false, undefined, undefined, { ...options, cover: false });
  assert.ok(noCover.pages[0].text.some(line => /1 Feb 2025/u.test(line.text)));
});

test("warm place, date and page number form one measured, readable caption group with safe long-label bounds", () => {
  for (const place of ["Brighton Beach", "Royal Botanic Gardens Victoria Melbourne Gardens beside the valley ".repeat(8)]) {
    const story = { ...memory, location: place, dates: "2026-02-14", photos: photos.slice(0, 3) };
    const scene = layoutBook("Weekend", 1, [story], false, false, photos[0], undefined,
      { size: "21x21", cover: true, closing: false, paperStyle: "warm" });
    const page = scene.pages.find(page => page.memory)!;
    const label = page.text.find(line => line.font === "story")!;
    const date = page.text.find(line => /14 Feb/u.test(line.text))!;
    const number = page.text.find(line => line.text === String(page.number))!;
    assert.ok(label.bounds && date.bounds && number.bounds);
    const gap = scene.width * .065;
    assert.ok(date.x >= label.x + label.bounds.w && date.x <= label.x + label.bounds.w + gap, "Place and date must read as a group");
    assert.ok(number.x >= date.x + date.bounds.w && number.x <= date.x + date.bounds.w + gap, "Date and page number must read as a group");
    assert.ok(number.x + number.bounds.w <= scene.width && date.size >= 8);
  }
});

test("warm single-photo pages keep the date and page number at the right margin in every format", () => {
  for (const [size, format] of Object.entries(bookFormats)) {
    for (const fit of ["fill", "fit"] as const) {
      for (const place of ["Brighton Beach", "Royal Botanic Gardens Victoria beside the valley ".repeat(8)]) {
        const story = { ...memory, location: place, dates: "2026-02-14", photoFit: fit, photos: photos.slice(0, 1) };
        const scene = layoutBook("Weekend", 1, [story], false, false, photos[0], undefined,
          { size: size as BookSize, cover: true, closing: false, paperStyle: "warm" });
        const page = scene.pages.find(page => page.memory)!;
        const label = page.text.find(line => line.font === "story")!;
        const date = page.text.find(line => /14 Feb/u.test(line.text))!;
        const number = page.text.find(line => line.text === String(page.number))!;
        assert.ok(label.bounds && date.bounds && number.bounds);
        assert.ok(label.x + label.bounds.w < date.x && date.x + date.bounds.w < number.x, `${size}: no overlapping caption text`);
        const rightMargin = Math.min(format.width, format.height) * (page.side === "right" ? .052 : .072);
        assert.ok(Math.abs(number.x + number.bounds.w - (format.width - rightMargin)) < .001, `${size} ${fit}: right-aligned page number`);
      }
    }
  }
});

test("warm three-photo collages can use balanced leading and stacked columns when crops are compatible", () => {
  const compatible = photos.slice(0, 3).map(photo => ({ ...photo, width: 3600, height: 3600, score: 75 }));
  const scene = layoutBook("A visit", 1, [{ ...memory, photos: compatible }], false, true, undefined, undefined,
    { size: "21x21", cover: true, closing: false, paperStyle: "warm" });
  const page = scene.pages.find(page => page.memory)!;
  assert.equal(page.frames.length, 3);
  const [lead, upper, lower] = page.frames;
  const ratio = lead.w / (upper.x + upper.w - lead.x);
  assert.ok(ratio >= .45 && ratio <= .57, `Balanced leading column, got ${ratio}`);
  assert.ok(lead.x < upper.x && upper.x === lower.x && upper.y < lower.y);
  assert.equal(lead.y, upper.y);
  assert.ok(Math.abs(lead.y + lead.h - lower.y - lower.h) < 1e-8);
  for (const frame of page.frames) {
    assert.ok(frame.crop.w * frame.crop.h / (frame.width * frame.height) >= .48);
    assert.equal(frame.ppi, Math.floor(72 * Math.min(frame.crop.w / frame.w, frame.crop.h / frame.h)));
  }
});

test("warm paper reflows one to seven photos with actual crop, attribution, notes and page bounds at every format", () => {
  for (const [size, format] of Object.entries(bookFormats)) {
    for (const count of [1, 3, 7]) for (const fit of ["fill", "fit"] as const) {
      const visit = { ...memory, photoFit: fit, note: "A meaningful printable note from the visit.",
        placeAttribution: "© OpenStreetMap contributors", photos: photos.slice(0, count).map((photo, index) => ({ ...photo, cropZoom: index === 0 ? 1.8 : 1 })) };
      const scene = layoutBook("Our weekend", 1, [visit], false, true, photos[0], undefined,
        { cover: true, closing: false, size: size as BookSize, paperStyle: "warm", coverColor: "paper", captions: false });
      assert.deepEqual([scene.width, scene.height], [format.width, format.height]);
      const interior = scene.pages.filter(page => page.memory);
      assert.deepEqual([...new Set(interior.flatMap(page => page.frames.map(frame => frame.asset)))], visit.photos.map(photo => photo.id));
      assert.ok(interior[0].text.some(line => line.text.includes("OpenStreetMap")));
      assert.ok(interior[0].text.some(line => line.text.includes("A meaningful printable note")));
      for (const page of scene.pages) {
        for (const box of [...page.frames, ...page.overlays ?? [], ...page.text.flatMap(line => line.bounds ? [line.bounds] : [])]) {
          assert.ok(box.x >= 0 && box.y >= 0 && box.w > 0 && box.h > 0 && box.x + box.w <= scene.width + .0001 && box.y + box.h <= scene.height + .0001, `${size} ${page.number}: ${JSON.stringify(box)}`);
        }
        for (const frame of page.frames) {
          assert.ok(frame.crop.x >= 0 && frame.crop.y >= 0 && frame.crop.x + frame.crop.w <= frame.width + 1e-8 && frame.crop.y + frame.crop.h <= frame.height + 1e-8);
          assert.equal(frame.ppi, Math.floor(72 * Math.min(frame.crop.w / frame.w, frame.crop.h / frame.h)));
        }
      }
      if (fit === "fit") assert.ok(interior.every(page => page.frames.every(frame => frame.crop.w === frame.width && frame.crop.h === frame.height && !frame.cropIntent)));
    }
  }
});

test("photo counts paginate in order with compact place captions and bounded crops", () => {
  for (let count = 1; count <= 7; count++) {
    const spread = layoutMemory({ ...memory, photos: photos.slice(0, count) }, 2, true);
    assert.deepEqual(spread.map((page) => page.side), spread.map((_, index) => index % 2 ? "right" : "left"));
    assert.ok(spread.every(({ label }) => label === "São Paulo"));
    assert.equal(new Set(spread.flatMap((page) => page.frames.map((item) => item.asset))).size, count);
    const text = spread[0].text.flatMap((row) => row.bounds ? [row.bounds] : []);
    for (const [index, box] of text.entries()) {
      assert.ok(box.y >= (index ? text[index - 1].y + text[index - 1].h : 20));
      if (spread[0].overlays?.length) {
        assert.ok(spread[0].overlays.some(({ x, y, w, h }) => box.x >= x && box.y >= y && box.x + box.w <= x + w && box.y + box.h <= y + h));
      } else assert.ok(box.y + box.h < Math.min(576, ...spread[0].frames.map((frame) => frame.y)));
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
  assert.ok(spread[0].text.some(({ text }) => text.startsWith("São Paulo · Trip to Daylesford")));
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
  assert.equal(mapped.pages.length, normal.pages.length + 4);
  assert.deepEqual(mapped.pages.filter((page) => page.memory).map((page) => page.side),
    normal.pages.filter((page) => page.memory).map((page) => page.side));
  assert.deepEqual(mapped.pages[0].frames, normal.pages[0].frames);
});

test("places sharing a pin stay separate and named places without coordinates stay in the directory", () => {
  const place = { latitude: -37.814, longitude: 144.963, photos: 1 };
  const scene = layoutBook("Together in Melbourne", 1, [{ ...memory, coordinates: place,
    places: [{ ...place, name: "First stop" }, { ...place, name: "Second stop" }],
    destinations: [{ name: "One more stop", photos: 2 }],
  }], true);
  const maps = scene.pages.filter(({ label }) => label === "Memory map");
  const directory = scene.pages.filter(({ label }) => label === "Places in this book").flatMap(({ text }) => text);
  assert.equal(maps.flatMap(({ paths }) => paths ?? []).filter(({ fill }) => fill === ACCENTS[memory.accent]).length, 2);
  assert.deepEqual(maps.flatMap(({ text }) => text).filter(({ text }) => /^\d+$/.test(text)).map(({ text }) => text).sort(), ["1", "2"]);
  assert.deepEqual(directory.filter(({ text }) => text.includes("stop") || text === "No map pin").map(({ text }) => text),
    ["First stop", "Second stop", "One more stop", "No map pin"]);
});

test("isolated airport stops stay in the directory without shrinking a New Zealand map", () => {
  const places = [
    { name: "Auckland", latitude: -36.85, longitude: 174.76 },
    { name: "Rotorua", latitude: -38.14, longitude: 176.25 },
    { name: "Christchurch", latitude: -43.53, longitude: 172.64 },
    { name: "Queenstown", latitude: -45.03, longitude: 168.66 },
    { name: "Melbourne Airport", latitude: -37.67, longitude: 144.84 },
  ].map((stop) => ({ ...stop, photos: 1 }));
  const scene = layoutBook("New Zealand", 1, [{ ...memory, places }], true);
  const maps = scene.pages.filter(({ label }) => label === "Memory map");
  assert.ok(maps[0].mapSource!.bounds[0] > 160);
  assert.equal(maps.flatMap(({ text }) => text).filter(({ text }) => /^\d+$/u.test(text)).length, 4);
  const directory = scene.pages.filter(({ label }) => label === "Places in this book").flatMap(({ text }) => text);
  assert.ok(directory.some(({ text }) => text === "Melbourne Airport"));
  assert.ok(directory.some(({ text }) => text === "Outside main map"));
});

test("saved memory names appear beside the date on the actual page", () => {
  const [page] = layoutMemory({ ...memory, title: "Phined Coffee", captionTitle: "Phined Coffee",
    location: "", chapter: "Melbourne", dates: "2026-10-18", photos: [photos[0]] }, 2, true);
  assert.ok(page.text.some(({ text }) => text === "Melbourne · 2026-10-18 · Phined Coffee"));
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
  assert.deepEqual([scene.pages[4].frames[0].x, scene.pages[4].frames[0].y, scene.pages[4].frames[0].w, scene.pages[4].frames[0].h], [0, 0, 720, 576]);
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
  const weighted = layoutMemory({ ...story, photos: [{ ...photos[0], score: 84 }, { ...photos[0], id: "low-rated", score: 35 }] }, 2)
    .flatMap(({ frames }) => frames);
  assert.ok(weighted[0].w * weighted[0].h > weighted[1].w * weighted[1].h);
  const [mixed] = layoutMemory({ ...story, photos: [{ ...photos[1], score: 85 }, { ...photos[0], score: 45 }] }, 2, false, bookFormats["28x21"]);
  assert.ok(mixed.frames[0].w * mixed.frames[0].h > mixed.frames[1].w * mixed.frames[1].h);
});

test("automatic collages fill the usable area with bounded cropping, and fit keeps the whole image", () => {
  const shapes = [
    [.21, .27, .36, .5, .66, .75, .9],
    [1.05, 1.18, 1.33, 1.5, 1.77, 2.4, 4.1],
    [3.5, .35, 1, 1.78, .56, 2.7, .75],
    [.28, 4.1, .28, 4.1, .28, 4.1, .28],
  ];
  for (const [size, dimensions] of Object.entries(bookFormats)) for (const ratios of shapes) for (let count = 1; count <= 7; count++) {
    const selected = ratios.slice(0, count).map((ratio, index) => ({ ...photos[index], width: 3200 * ratio, height: 3200, score: 35 + 6 * index }));
    for (const photoFit of ["fill", "fit"] as const) {
      const pages = layoutMemory({ ...memory, photos: selected, photoFit }, 2, false, dimensions);
      assert.deepEqual(pages.flatMap(({ frames }) => frames.map(({ asset }) => asset)), selected.map(({ id }) => id));
      for (const { frames } of pages) for (const [index, image] of frames.entries()) {
        const context = `${size}, ${count}, ${photoFit}, ${ratios.join(",")}`;
        const fullPage = image.x === 0 && image.y === 0 && image.w === dimensions.width && image.h === dimensions.height;
        const minimumRetention = photoFit === "fit" ? 1 : frames.length > 1 ? .48 : fullPage ? Math.min(
          image.width / image.height / (dimensions.width / dimensions.height),
          dimensions.width / dimensions.height / (image.width / image.height)) : .88;
        assert.ok(image.crop.w * image.crop.h / (image.width * image.height) >= minimumRetention - 1e-9, context);
        if (photoFit === "fit") assert.deepEqual(image.crop, { x: 0, y: 0, w: image.width, h: image.height }, context);
        assert.ok(Math.abs(image.w / image.h - image.crop.w / image.crop.h) < 1e-8, context);
        assert.ok(image.x >= 0 && image.y >= 0 && image.x + image.w <= dimensions.width + 1e-8 &&
          image.y + image.h <= dimensions.height + 1e-8, context);
        for (const other of frames.slice(index + 1)) assert.ok(image.x >= other.x + other.w || other.x >= image.x + image.w ||
          image.y >= other.y + other.h || other.y >= image.y + image.h, context);
      }
    }
  }
});

test("a print-ready panorama crosses one real facing pair with a continuous crop at the seam", () => {
  const fit = bookFormats["28x21"];
  const panorama = { ...photos[2], width: 6400, height: 2400, score: 97, id: "panorama" };
  const portrait = { ...photos[1], score: 70, id: "companion" };
  const story = { ...memory, photos: [panorama, portrait] };
  for (const cover of [false, true]) for (const map of [false, true]) {
    const scene = layoutBook("The coastline", 1, [story], map, false, undefined, undefined, { cover, closing: false, size: "28x21" });
    const spread = scene.pages.filter(({ frames }) => frames.some(({ asset }) => asset === panorama.id));
    assert.deepEqual(spread.map(({ side }) => side), ["left", "right"]);
    assert.equal(spread[1].number, spread[0].number + 1);
    assert.ok(spread.every(({ memory, frames: [frame] }) => memory === story.id && frame.x === 0 && frame.y === 0 &&
      frame.w === fit.width && frame.h === fit.height && frame.ppi >= 240));
    const [left, right] = spread.map(({ frames: [frame] }) => frame.crop);
    assert.equal(left.x + left.w, right.x);
    assert.equal(left.y, right.y);
    assert.equal(left.h, right.h);
    assert.ok((left.w + right.w) * left.h / (panorama.width * panorama.height) >= .85);
    assert.equal(scene.pages.flatMap(({ frames }) => frames).filter(({ asset }) => asset === portrait.id).length, 1);
  }
  for (const photo of [{ ...panorama, score: 70 }, { ...panorama, width: 640, height: 240 }, { ...panorama, note: "A photo note" }]) {
    assert.equal(layoutMemory({ ...memory, photos: [photo] }, 2, false, fit).length, 1);
  }
  assert.equal(layoutMemory({ ...memory, photos: [panorama], photoFit: "fit" }, 2, false, fit).length, 1);
});

test("cover and closing can be excluded independently without breaking facing spreads", () => {
  for (const cover of [true, false]) for (const closing of [true, false]) for (const map of [true, false]) {
    const { pages } = layoutBook("Our photos", 1, [memory], map, true, photos[0], undefined, { cover, closing });
    assert.equal(pages.length, Number(cover) + Number(closing) + Number(map) * 4 + layoutMemory(memory, 2).length);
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
    if (inchBookSizes.some((key) => key === size)) assert.deepEqual([width / 72, height / 72], size.split("x").map(Number));
    else if (paperBookSizes.some((key) => key === size)) {
      const trim = size.startsWith("a4") ? [210, 297] : [148, 210];
      assert.deepEqual([width, height].map((points) => Math.round(points * 25.4 / 72)), size.endsWith("portrait") ? trim : trim.reverse());
    } else if (size !== "legacy") assert.deepEqual([width, height].map((points) => Math.round(points * 25.4 / 72)), size.split("x").map((cm) => Number(cm) * 10));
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

test("a hundred New Zealand stops and three unpinned places occupy a map spread and one directory spread", () => {
  const places = Array.from({ length: 100 }, (_, index) => ({
    name: "New Zealand stop " + (index + 1), photos: 1,
    latitude: (index < 40 ? -38 : -45) + index / 10000,
    longitude: (index < 40 ? 176 : 168) + index / 10000,
  }));
  const destinations = ["The neck", "Te Anau lodge", "Moturiki Island"].map((name) => ({ name, photos: 1 }));
  const scene = layoutBook("New Zealand", 1, [{ ...memory, places, destinations }], true, false, undefined, undefined,
    { cover: true, closing: true, size: "28x21" });
  const maps = scene.pages.filter(({ label }) => label === "Memory map");
  assert.deepEqual(maps.map(({ side }) => side), ["left", "right"]);
  assert.equal(maps[1].pathOffsetX, -scene.width);
  assert.equal(maps[0].paths![0].path, maps[1].paths![0].path);
  assert.deepEqual(maps.flatMap(({ text }) => text).filter(({ text }) => /^\d+$/.test(text)).map(({ text }) => Number(text)).sort((a,b) => a-b),
    places.map((_, index) => index + 1));
  const directory = scene.pages.filter(({ label }) => label === "Places in this book");
  assert.deepEqual(directory.map(({ side }) => side), ["left", "right"]);
  const texts = directory.flatMap(({ text }) => text.map(({ text }) => text));
  for (const { name } of [...places, ...destinations]) assert.ok(texts.includes(name), name);
  assert.equal(directory.flatMap(({ dots }) => dots ?? []).length, 100);
});

test("ordinary single-photo pages fill the trim while explicit fit and printed notes preserve their layout", () => {
  const portrait = { ...photos[1], score: 45, width: 1200, height: 1800 };
  const [page] = layoutMemory({ ...memory, photos: [portrait] }, 2);
  assert.deepEqual([page.frames[0].x, page.frames[0].y, page.frames[0].w, page.frames[0].h], [0, 0, 720, 576]);
  assert.ok(page.overlays?.length);
  const [fit] = layoutMemory({ ...memory, photos: [portrait], photoFit: "fit" }, 2);
  assert.equal(fit.frames[0].crop.h, portrait.height);
  assert.equal(fit.frames[0].crop.w, portrait.width);
  const [noted] = layoutMemory({ ...memory, photos: [{ ...portrait, note: "By the lake" }] }, 2);
  assert.ok(noted.frames[0].y > 0);
  assert.ok(noted.text.some(({ text }) => text === "By the lake"));
});

test("the small landscape book fits 23 numbered and 25 unpinned places into two directory pages", () => {
  const places = Array.from({ length: 23 }, (_, index) => ({
    name: "Saved stop " + (index + 1), latitude: -37.82 + index / 100, longitude: 144.97, photos: 1,
  }));
  const destinations = Array.from({ length: 25 }, (_, index) => ({ name: "Unpinned stop " + (index + 1), photos: 1 }));
  const scene = layoutBook("Small travel book", 1, [{ ...memory, places, destinations }], true, false, undefined, undefined,
    { cover: true, closing: true, size: "13x10" });
  const directory = scene.pages.filter(({ label }) => label === "Places in this book");
  assert.deepEqual(directory.map(({ side }) => side), ["left", "right"]);
  assert.equal(directory.flatMap(({ dots }) => dots ?? []).length, 23);
  const texts = directory.flatMap(({ text }) => text.map(({ text }) => text));
  for (const { name } of [...places, ...destinations]) assert.ok(texts.includes(name), name);
  assert.ok(texts.includes("Unnumbered places have no map pin"));
});
