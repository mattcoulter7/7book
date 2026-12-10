import assert from "node:assert/strict";
import { test } from "node:test";
import { suggest, validateSelection } from "./index";

test("selection keeps at most seven photos and one photo per stack", () => {
  const photos = Array.from({ length: 9 }, (_, index) => ({ id: `photo-${index}`, stack: `stack-${Math.max(1, index)}` }));
  const realPin = { asset: photos[0].id, pinned: true };
  const proposed = suggest(photos, [realPin], []);
  assert.equal(proposed.picks.length, 7);
  assert.ok(proposed.picks.some((item) => item.asset === realPin.asset && item.pinned));
  assert.doesNotThrow(() => validateSelection(proposed.picks, proposed.hero, photos));
  assert.throws(() => validateSelection([realPin, { asset: photos[1].id, pinned: false }], null, photos), { code: "STACK_CONFLICT" });
  assert.throws(() => validateSelection(proposed.picks.concat({ asset: photos[8].id, pinned: false }), null, photos),
    { code: "SELECTION_LIMIT" });
});
