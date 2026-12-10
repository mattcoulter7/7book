export type RangeSelection = { base: ReadonlySet<string>; range: ReadonlySet<string>; anchor: string | null };
export const emptySelection = (): RangeSelection => ({ base: new Set(), range: new Set(), anchor: null });

export function selectedIds(state: RangeSelection) {
  return new Set([...state.base, ...state.range]);
}

export function toggleSelection(state: RangeSelection, id: string): RangeSelection {
  const base = selectedIds(state);
  if (!base.delete(id)) base.add(id);
  return { base, range: new Set(), anchor: id };
}

export function toggleGroup(state: RangeSelection, ids: string[]): RangeSelection {
  const base = selectedIds(state);
  const remove = ids.length > 0 && ids.every((id) => base.has(id));
  for (const id of ids) { if (remove) base.delete(id); else base.add(id); }
  return { base, range: new Set(), anchor: ids.at(-1) ?? state.anchor };
}

export function extendSelection(state: RangeSelection, order: readonly string[], id: string): RangeSelection {
  const start = state.anchor ? order.indexOf(state.anchor) : -1;
  const end = order.indexOf(id);
  if (start < 0 || end < 0) return toggleSelection(state, id);
  return { ...state, range: new Set(order.slice(Math.min(start, end), Math.max(start, end) + 1)) };
}
