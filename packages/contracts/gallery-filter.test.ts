import assert from "node:assert/strict";
import { test } from "node:test";
import type { GalleryPhoto } from "@7book/domain/account-gallery";
import { compareGalleryPhotos } from "./gallery-filter";

const photo = (id: string, day: string | null, captureTime: string | null): GalleryPhoto => ({
  id, day, captureTime, thumbnail: true, member: null, keeper: false, state: "ready", score: null,
  needsDate: !day, needsPlace: false, conflict: false, projects: [], steps: [], width: 1, height: 1, place: "", stackSize: 1, stack: null,
});

test("Capture-day gallery sort orders reliable local times and leaves unknown times last in either direction", () => {
  const photos = [photo("a", "2026-02-14", "2026-02-14T11:00:00"), photo("z", "2026-02-14", "2026-02-14T10:00:00"),
    photo("b", "2026-02-14", null), photo("c", "2026-02-15", "2026-02-15T09:00:00"), photo("d", null, null)];
  const sorted = (sort: string, book = false) => [...photos].sort((a,b) => compareGalleryPhotos(a,b,sort,book)).map(item=>item.id);
  assert.deepEqual(sorted("earliest"), ["z", "a", "b", "c", "d"]);
  assert.deepEqual(sorted("latest"), ["c", "a", "z", "b", "d"]);
  assert.deepEqual(sorted("default", true), sorted("earliest"));
  assert.deepEqual(sorted("highest-score"), ["a", "b", "c", "d", "z"]);
});
