import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutBook } from "./layout";
import { bookOccurrences, cropRegion, projectCrop, resolveOccurrence, occurrenceLink } from "./occurrences";
import type { AssetGeometry, Story } from "./types";

const photo = (id: string): AssetGeometry => ({ id, width: 2800, height: 2200, focalX: .5, focalY: .5, alt: id, score: 65 });
const photos = [photo("first"), photo("second"), photo("third")];
const visit: Story = { id: "saturday", title: "Beach", location: "Beach", dates: "2025-02-15", description: "", accent: 0,
  hero: null, photos, coordinates: null };

test("a secondary frame, a reused cover and a changed page resolve from actual occurrences", () => {
  const scene = layoutBook("Weekend", 10, [visit, { ...visit, id: "sunday", photos: [photo("sunday-photo")] }], false, false, photos[1]);
  const index = bookOccurrences(scene);
  const secondary = index.byAsset.second.find((item) => item.role === "interior")!;
  assert.ok(secondary.frame > 0);
  const link=new URL(occurrenceLink("book",secondary),"https://7book.invalid");
  assert.equal(link.searchParams.get("frame"),String(secondary.frame));
  assert.equal(link.searchParams.get("revision"),String(scene.revision));
  assert.equal(index.byAsset.second.length, 2);
  assert.equal(resolveOccurrence(index, { asset: "second", page: secondary.page })?.frame, secondary.frame);
  const moved = bookOccurrences(layoutBook("Weekend", 11, [{ ...visit, id: "sunday", photos: [photo("sunday-photo")] }, visit], false, false, photos[1]));
  assert.equal(resolveOccurrence(moved, secondary)?.asset, "second");
  assert.equal(resolveOccurrence(moved, secondary)?.role, "interior");
  assert.notEqual(resolveOccurrence(moved, secondary)?.page, secondary.page);
  const other = bookOccurrences(layoutBook("Other book", 12, [{ ...visit, photos: [photos[0]] }], false, false));
  assert.equal(resolveOccurrence(other, secondary), undefined);
});

test("panorama halves retain both actual page sides", () => {
  const pano = { ...photo("wide"), width: 6400, height: 2400, score: 97 };
  const index = bookOccurrences(layoutBook("Panorama", 1, [{ ...visit, photos: [pano] }], false, false, undefined, undefined,
    { size: "28x21", cover: false, closing: false }));
  assert.deepEqual(index.byAsset.wide.map(({ side }) => side), ["left", "right"]);
  assert.equal(resolveOccurrence(index, { asset: "wide", side: "right" })?.side, "right");
});

test("positioning either half of a panorama projects a single continuous crop", () => {
  const pano = { ...photo("wide"), width: 6400, height: 2500, score: 97 };
  const scene = layoutBook("Panorama", 1, [{ ...visit, photos: [pano] }], false, false, undefined, undefined,
    { size: "28x21", cover: false, closing: false });
  const facing = scene.pages.filter((page) => page.memory === visit.id);
  assert.equal(facing.length, 2);
  const [left, right] = facing.map((page) => page.frames[0]);
  const region = cropRegion(facing, facing[0], left);
  assert.deepEqual(cropRegion(facing, facing[1], right), region);
  assert.equal(region.w, left.crop.w + right.crop.w);
  const point = { x: .5, y: .55 };
  const projected = facing.map((page) => projectCrop(page.frames[0], cropRegion(facing, page, page.frames[0]), point));
  assert.notDeepEqual(projected[0], left.crop);
  assert.equal(projected[0].x + projected[0].w, projected[1].x);
  assert.equal(projected[0].y, projected[1].y);
  for (const crop of projected) assert.ok(crop.x >= 0 && crop.y >= 0 && crop.x + crop.w <= pano.width && crop.y + crop.h <= pano.height);
  const edited = layoutBook("Panorama", 2, [{ ...visit, photos: [{ ...pano, focalX: point.x, focalY: point.y }] }], false, false,
    undefined, undefined, { size: "28x21", cover: false, closing: false });
  assert.deepEqual(edited.pages.filter((page) => page.memory === visit.id).map((page) => page.frames[0].crop), projected);
});

test("zooming a selected collage frame preserves the layout and other photos, with truthful print resolution", () => {
  const scene = layoutBook("Weekend", 1, [visit], false, false);
  const changed = layoutBook("Weekend", 2, [{ ...visit, photos: photos.map(photo => photo.id === "second"
    ? { ...photo, focalX: .9, focalY: .05, cropZoom: 2 } : photo) }], false, false);
  const original = scene.pages.find(page => page.memory === visit.id)!;
  const edited = changed.pages.find(page => page.memory === visit.id)!;
  assert.ok(original.frames.length > 1);
  assert.equal(changed.pages.length, scene.pages.length);
  const before = original.frames.find(frame => frame.asset === "second")!;
  const after = edited.frames.find(frame => frame.asset === "second")!;
  assert.deepEqual(edited.frames.filter(frame => frame.asset !== "second"), original.frames.filter(frame => frame.asset !== "second"));
  assert.deepEqual([after.x, after.y, after.w, after.h], [before.x, before.y, before.w, before.h]);
  assert.equal(after.crop.w, before.crop.w / 2);
  assert.equal(after.crop.h, before.crop.h / 2);
  assert.equal(after.ppi, Math.floor(72 * Math.min(after.crop.w / after.w, after.crop.h / after.h)));
  assert.ok(after.ppi < before.ppi);
  assert.ok(after.crop.x >= 0 && after.crop.y >= 0 && after.crop.x + after.crop.w <= after.width && after.crop.y + after.crop.h <= after.height);
});

test("zoomed panorama remains two adjacent pages and Fit preserves whole-photo geometry", () => {
  const pano = { ...photo("wide"), width: 6400, height: 2500, score: 97 };
  const options = { size: "28x21" as const, cover: false, closing: false };
  const base = layoutBook("Panorama", 1, [{ ...visit, photos: [pano] }], false, false, undefined, undefined, options);
  const zoom = layoutBook("Panorama", 2, [{ ...visit, photos: [{ ...pano, focalX: .8, focalY: .8, cropZoom: 2.4 }] }], false, false, undefined, undefined, options);
  assert.equal(zoom.pages.length, 2);
  const [left, right] = zoom.pages.map(page => page.frames[0]);
  assert.equal(left.crop.x + left.crop.w, right.crop.x);
  assert.equal(left.crop.y, right.crop.y);
  assert.equal(left.crop.h, right.crop.h);
  assert.ok(Math.abs(left.crop.w * 2.4 - base.pages[0].frames[0].crop.w) < 1e-8);
  assert.ok(left.ppi < base.pages[0].frames[0].ppi);
  const fit = layoutBook("Panorama", 3, [{ ...visit, photoFit: "fit", photos: [{ ...pano, cropZoom: 2.4 }] }], false, false, undefined, undefined, options);
  assert.equal(fit.pages.length, 1);
  assert.deepEqual(fit.pages[0].frames[0].crop, { x: 0, y: 0, w: pano.width, h: pano.height });
});
