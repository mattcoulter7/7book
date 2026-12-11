import assert from "node:assert/strict";
import { test } from "node:test";
import { stacks, suggest, validateSelection } from "./index";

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

test("Takeout variants take precedence over competing visual matches and respect manual splits", () => {
  const photos = [{ id: "a", variantKeys: ["same-source"], hash: "1000", at: 0 },
    { id: "b", hash: "1000", at: 0 }, { id: "c", variantKeys: ["same-source"], hash: "ffff", at: 0 }];
  assert.deepEqual(stacks(photos, []), { a: "a", b: "b", c: "a" });
  assert.deepEqual(stacks(photos, [{ left: "a", right: "c", together: false }]), { a: "a", b: "a", c: "c" });
});
