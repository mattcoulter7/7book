import assert from "node:assert/strict";
import { test } from "node:test";
import { emptySelection, extendSelection, selectedIds, toggleGroup, toggleSelection } from "./ranges";

test("cross-date ranges are independent of rendered tiles and repeated extensions keep older ranges", () => {
  const photos = Array.from({ length: 1050 }, (_, i) => String(i));
  let state = extendSelection(toggleSelection(emptySelection(), "0"), photos, "4");
  state = extendSelection(toggleSelection(state, "1000"), photos, "1040");
  assert.equal(selectedIds(state).size, 46);
  state = extendSelection(state, photos, "1002");
  assert.deepEqual([...selectedIds(state)], ["0","1","2","3","4","1000","1001","1002"]);
  assert.deepEqual([...selectedIds(toggleGroup(state, photos.slice(0, 5)))], ["1000","1001","1002"]);
});
