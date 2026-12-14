import assert from "node:assert/strict";
import test from "node:test";

test("a group photo leaves room for a portrait of each person", () => {
  const photos = [
    { id: "matt", quality: .71, people: ["Matt"], type: "portrait", tags: ["cafe"] },
    { id: "both", quality: .69, people: ["Matt", "Kate"], type: "pair", tags: ["cafe"] },
    { id: "repeat", quality: .66, people: ["Matt"], type: "portrait", tags: ["cafe"] },
    { id: "kate", quality: .60, people: ["Kate"], type: "portrait", tags: ["cafe"] },
  ];
  const result = suggest(photos, [], [], undefined, 3);
  assert.deepEqual(result.picks.map(({ asset }) => asset).sort(), ["both", "kate", "matt"]);
  assert.ok(result.calculations.kate.people > result.calculations.repeat.people);
  assert.ok(result.calculations.kate.total >= result.calculations.kate.people);
});
import { curationBatches, curatedOrder, curationScores, shortlist } from "./curation";
import { suggest, type Candidate } from "./index";

test("balanced comparison panels contain every shortlisted candidate exactly once", () => {
  const ids = Array.from({ length: 15 }, (_, index) => String(index));
  const order = curatedOrder(ids, "memory");
  assert.deepEqual(order, curatedOrder([...ids].reverse(), "memory"));
  const batches = curationBatches(order, 7);
  assert.deepEqual(batches.map((batch) => batch.length), [5, 5, 5]);
  assert.deepEqual(batches.flat(), order);
});

test("disagreement between reversed ballots counts as a tie", () => {
  const scores = curationScores([{ forward: ["a", "b", "c"], reverse: ["a", "c", "b"] }]);
  assert.deepEqual([...scores], [["a", 1], ["b", 0.25], ["c", 0.25]]);
});

test("shortlisting covers later moments and unique stacks before burst alternates", () => {
  const photos = Array.from({ length: 64 }, (_, index) => ({
    id: String(index), stack: index < 48 ? "burst" : String(index), at: index * 1000, quality: index < 48 ? 1 : 0.4,
  }));
  const result = shortlist(photos, 14, (photo) => photo.quality);
  assert.equal(new Set(result.map((photo) => photo.stack)).size, 14);
  assert.ok(result.some((photo) => photo.at >= 60_000));
});

test("comparison can rescue a low-rated candid while keeping a pin and six distinct alternatives", () => {
  const photos: Candidate[] = [
    ...Array.from({ length: 8 }, (_, index) => ({ id: String(index), quality: 0.9, type: "portrait" })),
    { id: "pinned", stack: "detail", quality: 0.2, type: "detail" },
    { id: "repeat", stack: "detail", quality: 1, type: "detail" },
    { id: "candid", quality: 0.35, type: "group" },
    { id: "setting", quality: 0.55, type: "wide" },
    { id: "closing", excluded: true, quality: 0.99, type: "wide" },
  ];
  const pins = [{ asset: "pinned", pinned: true }];
  assert.ok(!suggest(photos, pins, []).picks.some(({ asset }) => asset === "candid"));
  const scores = new Map([["closing", 1], ["repeat", 1], ["candid", 0.98], ["setting", 0.9]]);
  const result = suggest(photos, pins, [], scores);
  const picks = result.picks.map(({ asset }) => asset);
  assert.equal(result.hero, "candid");
  assert.equal(picks.length, 7);
  assert.ok(picks.includes("setting"));
  assert.ok(picks.includes("pinned"));
  assert.ok(!picks.includes("repeat"));
  assert.ok(!picks.includes("closing"));
});

test("fallback uses timestamps and shot types with similar independent ratings", () => {
  const burst = Array.from({ length: 8 }, (_, index) => ({
    id: String(index), quality: 0.90, type: "medium", at: index * 100,
  }));
  const detail = { id: "detail", quality: 0.80, type: "detail", at: 60 * 60_000 };
  const result = suggest([...burst, detail], [], []);
  assert.equal(result.picks.length, 7);
  assert.ok(result.picks.some(({ asset }) => asset === detail.id));
});

test("a configured count keeps pins and favours new people and subjects", () => {
  const photos: Candidate[] = [
    { id: "pin", stack: "first", quality: 1, people: ["Alex"], tags: ["boats"] },
    { id: "repeat", stack: "first", quality: 1, people: ["Alex"], tags: ["boats"] },
    { id: "same", quality: .7, people: ["alex"], tags: ["Boats"] },
    { id: "different", quality: .67, people: ["Sam"], tags: ["pier"] },
  ];
  const pins = [{ asset: "pin", pinned: true }];
  const result = suggest(photos, pins, [], undefined, 2);
  assert.deepEqual(result.picks.map(({ asset }) => asset), ["different", "pin"]);
  assert.equal(result.hero, "pin");
});
