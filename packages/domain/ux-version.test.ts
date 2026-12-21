import assert from "node:assert/strict";
import { test } from "node:test";
import { v22UxEnabled } from "./ux-version";

test("v2.2 can be enabled for an explicit owner cohort and rolled back without changing data", () => {
  assert.equal(v22UxEnabled("owner-a", "cohort", "owner-a, owner-b"), true);
  assert.equal(v22UxEnabled("owner-b", "cohort", "owner-a, owner-b"), true);
  assert.equal(v22UxEnabled("owner-c", "cohort", "owner-a, owner-b"), false);
  assert.equal(v22UxEnabled("owner-a", "cohort", ""), false);
  assert.equal(v22UxEnabled("owner-a", "0", "owner-a"), false);
  assert.equal(v22UxEnabled("owner-c", "1", "owner-a"), true);
});
