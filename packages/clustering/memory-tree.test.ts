import assert from "node:assert/strict";
import { test } from "node:test";
import { collectTrips, momentFit, splitMoments, type MomentPhoto } from "./memory-tree";

function photo(id: string, at: string | null, coordinates: [number, number] = [-37.35, 144.15], vector = [1, 0]): MomentPhoto {
  return { id, day: at?.slice(0, 10) ?? "", clock: at ? Date.parse(at + "Z") : null,
    place: { latitude: coordinates[0], longitude: coordinates[1] }, vector, families: [], label: "Daylesford" };
}

test("a weekend of outings has several independent moments in one trip", () => {
  const photos = ["2025-10-04T10:00", "2025-10-04T14:00", "2025-10-05T08:00", "2025-10-05T12:00"]
    .flatMap((time, index) => Array.from({ length: 13 }, (_, shot) => photo(index + "/" + shot, time)));
  const { moments, review } = splitMoments([...photos, photo("missing", null)]);
  assert.deepEqual(moments.map((item) => item.photos.length), [13, 13, 13, 13]);
  assert.deepEqual(review.map((item) => item.id), ["missing"]);
  assert.equal(collectTrips(moments).length, 1);
  assert.equal(collectTrips(moments)[0].moments.length, 4);
});

test("visual similarity can extend a moment around the same capture time", () => {
  const first = photo("first", "2025-10-04T10:00");
  assert.equal(momentFit(photo("related", "2025-10-04T11:20"), [first])?.grouping, "similarity");
  assert.equal(momentFit(photo("different", "2025-10-04T10:45", [-37.35, 144.15], [0, 1]), [first]), null);
  assert.equal(momentFit(photo("far away", "2025-10-04T10:05", [-37.8, 144.96]), [first]), null);
});

test("an entire day of imprecisely dated photos stays in one moment for review", () => {
  const day = "2025-10-04";
  const photos = Array.from({ length: 50 }, (_, index) => ({
    ...photo("approximate-" + index, null), day, place: null, vector: null,
  }));
  const { moments, review } = splitMoments(photos);
  assert.equal(review.length, 0);
  assert.equal(moments.length, 1);
  assert.equal(moments[0].grouping, "uncertain");
  assert.equal(moments[0].photos.length, 50);
});

test("shared subjects leave photos captured months apart in separate memories", () => {
  const dates = ["2025-10-04T10:00", "2025-11-13T10:00", "2025-12-15T10:00"];
  const repeated = dates.map((at, index) => ({ ...photo("gelato-" + index, at), subjects: ["gelato"] }));
  const outing = photo("same-outing", "2025-10-04T10:04");
  const { moments } = splitMoments([...repeated, outing]);
  assert.deepEqual(moments.map((item) => item.photos.map(({ id }) => id)), [
    ["gelato-0", "same-outing"], ["gelato-1"], ["gelato-2"],
  ]);
  assert.equal(collectTrips(moments).length, 3);
});
