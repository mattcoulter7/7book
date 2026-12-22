import assert from "node:assert/strict";
import { test } from "node:test";
import { bookFormats, type BookDimensions, type BookSize } from "./formats";
import { bookPageCounts, bookSections, bookSide, currentVisitRecipe, enumerateVisitLayouts, layoutBook, layoutMemory, remapVisitRecipe } from "./layout";
import type { AssetGeometry, Page, Story, VisitRecipe } from "./types";

const square = bookFormats["21x21"];
const ends = { cover: true, closing: false, size: "21x21" as const, paperStyle: "warm" as const };
function photo(id: string, width = 4000, height = 4000, score = 75): AssetGeometry {
  return { id, width, height, score, focalX: .52, focalY: .48, alt: "Photograph" };
}
function visit(id: string, photos: AssetGeometry[], extra?: Partial<Story>): Story {
  return { id, logicalId: id, title: "Beach", description: "", dates: "2026-02-14", location: "Beach", accent: 2,
    hero: photos[0]?.id ?? null, photos, coordinates: null, paperStyle: "warm", captionYear: false, ...extra };
}
function assertPrintPages(pages: Page[], photos: AssetGeometry[], dimensions: BookDimensions, side: Page["side"], number: number) {
  assert.deepEqual([...new Set(pages.flatMap(page => page.frames.map(frame => frame.asset)))].sort(), photos.map(photo => photo.id).sort());
  const eps = .0001;
  for (const [index, page] of pages.entries()) {
    assert.equal(page.number, number + index);
    assert.equal(page.side, index % 2 === 0 ? side : side === "left" ? "right" : "left");
    assert.ok(page.memory && page.frames.length > 0, "Every interior page contains an actual visit photo");
    for (const frame of page.frames) {
      assert.ok(frame.w > 0 && frame.h > 0 && frame.crop.w > 0 && frame.crop.h > 0);
      assert.ok(frame.x >= -eps && frame.y >= -eps && frame.x + frame.w <= dimensions.width + eps && frame.y + frame.h <= dimensions.height + eps);
      assert.ok(frame.crop.x >= -eps && frame.crop.y >= -eps && frame.crop.x + frame.crop.w <= frame.width + eps && frame.crop.y + frame.crop.h <= frame.height + eps);
      assert.equal(frame.ppi, Math.floor(72 * Math.min(frame.crop.w / frame.w, frame.crop.h / frame.h)));
    }
    for (const { bounds } of page.text) {
      if (!bounds) continue;
      assert.ok(bounds.x >= -eps && bounds.y >= -eps && bounds.x + bounds.w <= dimensions.width + eps && bounds.y + bounds.h <= dimensions.height + eps);
    }
  }
}

test("real four-visit layouts have exact inside lengths and replay the same pages on both incoming sides", () => {
  const stories = [3, 1, 2, 1].map((count, index) => visit(`visit-${index}`, Array.from({ length: count }, (_, item) => photo(`${index}-${item}`))));
  for (const side of ["left", "right"] as const) for (const story of stories) {
    const options = enumerateVisitLayouts(story, square, side, 40);
    assert.deepEqual(options[0].pages, layoutMemory(story, 40, true, square, side));
    assert.deepEqual(currentVisitRecipe(story, square, side, 40), options[0].recipe);
    assert.deepEqual(layoutMemory({ ...story, recipe: currentVisitRecipe(story, square, side, 40) }, 40, true, square, side), options[0].pages);
    assert.deepEqual([...new Set(options.map(option => option.pageCount))].sort((a, b) => a - b), Array.from({ length: story.photos.length }, (_, i) => i + 1));
    for (const option of options) {
      assertPrintPages(option.pages, story.photos, square, side, 40);
      assert.deepEqual(layoutMemory({ ...story, recipe: option.recipe }, 40, true, square, side), option.pages);
    }
  }
  for (const cover of [true, false]) {
    const sections = bookSections(stories, false, { ...ends, cover });
    assert.equal(sections.prefix, 0);
    assert.equal(sections.firstSide, "left");
    let number = 1 + Number(cover);
    const split = stories.map((story, index) => {
      const side = bookSide(number - 1, cover);
      const target = index === 2 ? 2 : 1;
      const option = enumerateVisitLayouts({ ...story, captionYear: sections.captionYear }, square, side, number).find(option => option.pageCount === target);
      assert.ok(option);
      number += option.pageCount;
      return { ...story, recipe: option.recipe };
    });
    const scene = layoutBook("Bayside", 1, split, false, true, stories[0].photos[0], undefined, { ...ends, cover });
    assert.deepEqual(bookPageCounts(scene), { inside: 5, exported: 5 + Number(cover), cover: Number(cover), map: 0, directory: 0, visits: 5, closing: 0 });
    assert.equal(new Set(scene.pages.filter(page => page.memory).flatMap(page => page.frames.map(frame => frame.asset))).size, 7);
    assert.equal(scene.pages.find(page => page.memory)?.side, "left");
  }
  const baseline = layoutBook("Bayside", 1, stories, false, true, stories[0].photos[0], undefined, ends);
  assert.equal(bookPageCounts(baseline).inside, 4);
  assert.equal(bookPageCounts(baseline).exported, 5);
});

test("strict recipes cannot fabricate pages, reorder arbitrary assets or put a panorama on a right page", () => {
  const story = visit("wide", [{ ...photo("wide", 8000, 4000, 98), cropZoom: 1.4 }, photo("companion")]);
  const right = enumerateVisitLayouts(story, square, "right", 3);
  assert.deepEqual(right[0].pages, layoutMemory(story, 3, true, square, "right"));
  assert.deepEqual(right[0].pages.map(page => page.frames[0].asset), ["companion", "wide", "wide"]);
  const panorama = right[0].pages.slice(1);
  assert.equal(panorama[0].side, "left");
  assert.equal(panorama[1].side, "right");
  assert.ok(Math.abs(panorama[0].frames[0].crop.x + panorama[0].frames[0].crop.w - panorama[1].frames[0].crop.x) < .00001);
  assertPrintPages(right[0].pages, story.photos, square, "right", 3);
  const left = enumerateVisitLayouts(story, square, "left", 2);
  const span = left.find(option => option.recipe.parts[0].kind === "panorama");
  assert.ok(span);
  assert.throws(() => layoutMemory({ ...story, recipe: span.recipe }, 3, true, square, "right"), /printable|layout/u);
  const invalid: VisitRecipe = { version: 1, photos: story.photos.map(photo => photo.id), parts: [{ kind: "page", assets: ["wide", "wide"] }] };
  assert.throws(() => layoutMemory({ ...story, recipe: invalid }, 2, true, square, "left"), /layout/u);
  const stale = { ...story, recipe: span.recipe, photoFit: "fit" as const };
  assert.throws(() => layoutBook("Wide", 1, [stale], false, true, story.photos[0], undefined, ends), /printable|layout/u);
  assert.deepEqual(layoutBook("Wide", 1, [stale], false, true, story.photos[0], undefined, { ...ends, recipeFallback: true }),
    layoutBook("Wide", 1, [{ ...stale, recipe: undefined }], false, true, story.photos[0], undefined, ends));
});

test("the enumerator returns every legal tiny partition and treatment on either facing side", () => {
  const story = visit("exhaustive", [photo("pano", 8000, 4000, 99), photo("detail", 3500, 4000), photo("scene", 4200, 4000, 97)]);
  const picks = story.photos.map(photo => photo.id);
  const partitions = (ids: string[]): VisitRecipe["parts"][] => {
    if (!ids.length) return [[]];
    return ids.flatMap((_, index) => {
      const group = ids.slice(0, index + 1);
      const kinds = group.length === 1 ? ["page", "feature", "panorama"] as const : ["page"] as const;
      return kinds.flatMap(kind => partitions(ids.slice(index + 1)).map(rest => [{ kind, assets: group }, ...rest]));
    });
  };
  const permutations = (ids: string[]): string[][] => ids.length === 0 ? [[]] :
    ids.flatMap((id, index) => permutations(ids.filter((_, i) => i !== index)).map(rest => [id, ...rest]));
  for (const side of ["left", "right"] as const) {
    // Test every candidate directly against the strict production layout,
    // including reversed order, impossible spans and regrouped picks.
    const valid = new Map<string, Page[]>();
    for (const parts of permutations(picks).flatMap(partitions)) {
      const recipe: VisitRecipe = { version: 1, photos: picks, parts };
      try { valid.set(JSON.stringify(parts), layoutMemory({ ...story, recipe }, 5, true, square, side)); }
      catch (error) {
        assert.match(String(error), /printable|layout/u);
      }
    }
    const choice = enumerateVisitLayouts(story, square, side, 5);
    assert.deepEqual(choice.map(option => JSON.stringify(option.recipe.parts)).sort(), [...valid.keys()].sort());
    for (const option of choice) assert.deepEqual(option.pages, valid.get(JSON.stringify(option.recipe.parts)));
  }
});

test("recipes preserve displayed notes and stable logical visits across reflow and project identities", () => {
  const story = visit("id-before-creation", [{ ...photo("first"), note: "A treasured photograph." }, { ...photo("second"), note: "A second detail." }, photo("third")],
    { logicalId: "place/day", note: "A shared visit note." });
  const options = enumerateVisitLayouts(story, square, "left", 2);
  const notes = [story.note!, ...story.photos.flatMap(photo => photo.note ? [photo.note] : [])];
  const visibleNotes = (pages: Page[]) => notes.filter(note => pages.some(page => page.text.some(line => line.text === note)));
  const baselineNotes = visibleNotes(options[0].pages);
  assert.ok(baselineNotes.length > 0);
  for (const option of options) {
    assert.ok(baselineNotes.every(note => visibleNotes(option.pages).includes(note)));
    const actual = layoutMemory({ ...story, id: "id-after-creation", recipe: option.recipe }, 2, true, square, "left");
    assert.deepEqual(actual.map(page => ({ ...page, memory: undefined })), option.pages.map(page => ({ ...page, memory: undefined })));
  }
});

test("map, growing directory, closing and cover counts derive from actual exported sequence", () => {
  for (const visits of [36, 100]) {
    const stories = Array.from({ length: visits }, (_, index) => visit(`visit-${index}`, [photo(`photo-${index}`)], {
      location: `Place ${index} with a distinct meaningful label`, coordinates: { latitude: -37.8 + index * .0001, longitude: 144.9 + index * .0001 },
    }));
    const settings = { ...ends, closing: true, size: "13x10" as const };
    const sections = bookSections(stories, true, settings);
    const scene = layoutBook("Map book", 1, stories, true, true, stories[0].photos[0], undefined, settings);
    const count = bookPageCounts(scene);
    assert.equal(count.map, 2);
    if (visits === 36) assert.equal(count.directory, 2);
    else assert.ok(count.directory >= 4 && count.directory % 2 === 0);
    assert.equal(sections.prefix, count.map + count.directory);
    assert.equal(count.inside, sections.prefix + stories.length + 1);
    assert.equal(count.exported, count.inside + 1);
    assert.equal(scene.pages.find(page => page.memory)?.side, sections.firstSide);
  }
});

test("a saved partition can retain exact length and new authorised asset order after a deliberate edit", () => {
  const story = visit("swap", [photo("original"), photo("second"), photo("third")]);
  const chosen = enumerateVisitLayouts(story, square, "left", 2).find(option => option.pageCount === 2)!;
  const replacement = { ...story, photos: [photo("replacement"), story.photos[2], story.photos[1]], recipe: chosen.recipe };
  const mapped = remapVisitRecipe(chosen.recipe, replacement.photos);
  assert.ok(mapped);
  assert.deepEqual(currentVisitRecipe(replacement, square, "left", 2), mapped);
  assert.throws(() => layoutBook("Swap", 1, [replacement], false, true, undefined, undefined, ends), /layout/u);
  const saved = layoutBook("Swap", 1, [replacement], false, true, undefined, undefined, { ...ends, recipeFallback: true });
  assert.equal(bookPageCounts(saved).inside, 2);
  assert.deepEqual(saved.pages.filter(page => page.memory).flatMap(page => page.frames.map(frame => frame.asset)), replacement.photos.map(photo => photo.id));
  assert.deepEqual(saved, layoutBook("Swap", 1, [{ ...replacement, recipe: mapped }], false, true, undefined, undefined, ends));
});

test("every actual format has validated recipes for Fit and Fill and one to seven selected photos", () => {
  for (const [size, dimensions] of Object.entries(bookFormats)) {
    for (const fit of ["fit", "fill"] as const) for (let count = 1; count <= 7; count++) {
      const selected = Array.from({ length: count }, (_, index) => ({ ...photo(String(index), [4000, 2600, 5800][index % 3], [3000, 3900, 1800][index % 3]), cropZoom: 1.15 }));
      const story = visit("formats", selected, { photoFit: fit, note: "The visit notes." });
      const side = count % 2 === 0 ? "left" : "right";
      const options = enumerateVisitLayouts(story, dimensions, side, 5);
      assert.ok(options.length, `${size} ${fit} should have a valid memory layout`);
      assert.ok(options.some(option => option.pageCount === count), `${size} ${fit} can use one page per ordinary photo`);
      for (const option of options) {
        assertPrintPages(option.pages, selected, dimensions, side, 5);
        assert.deepEqual(layoutMemory({ ...story, recipe: option.recipe }, 5, true, dimensions, side), option.pages);
        if (fit === "fit") assert.ok(option.pages.flatMap(page => page.frames).every(frame => frame.crop.w === frame.width && frame.crop.h === frame.height));
      }
      const left = side === "left" ? options[0] : enumerateVisitLayouts(story, dimensions, "left", 2)[0];
      const full = layoutBook("Formats", 1, [{ ...story, recipe: left.recipe }], false, true, undefined, undefined,
        { ...ends, size: size as BookSize, cover: true });
      assert.equal(full.width, dimensions.width);
      assert.equal(full.height, dimensions.height);
      assert.equal(bookPageCounts(full).inside, left.pageCount);
    }
  }
});
