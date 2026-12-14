import assert from "node:assert/strict";
import test from "node:test";
import { venuePairKey, type VenueRelation } from "@7book/clustering/venue";
import { partitionVenues } from "./memory-venues";

const photos = (ids: string[]) => ids.map((id) => ({ asset: id, googlePlaceId: id, day: null, excluded: false, pin: false }));
const pairs = (edges: [string, string, VenueRelation][]) =>
  new Map(edges.map(([a, b, relation]) => [venuePairKey(a, b), relation]));
const groupsOf = (ids: string[], edges: [string, string, VenueRelation][]) =>
  partitionVenues(photos(ids), pairs(edges))?.groups.map((group) => group.map(({ asset }) => asset).sort().join("")).sort();

test("confirmed aliases are order independent and ambiguous pins do not prevent confirmed venues separating", () => {
  const edges: [string, string, VenueRelation][] = [
    ["a", "b", "same"], ["b", "c", "same"],
    ["a", "d", "different"], ["c", "d", "different"], ["e", "d", "different"],
  ];
  assert.deepEqual(groupsOf(["a", "b", "c", "d", "e"], edges), ["abce", "d"]);
  assert.deepEqual(groupsOf(["e", "c", "a", "d", "b"], edges), ["abce", "d"]);
  assert.equal(groupsOf(["a", "b", "c"], [["a", "b", "same"], ["b", "c", "same"], ["a", "c", "different"]]), undefined);
});
