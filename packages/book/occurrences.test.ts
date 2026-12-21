import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutBook } from "./layout";
import { bookOccurrences, cropRegion, projectCrop, resolveOccurrence } from "./occurrences";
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
