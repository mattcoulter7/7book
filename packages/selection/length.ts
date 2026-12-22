export type PageSide = "left" | "right";
export type LengthOption = { pageCount: number };
export type LengthMenu<T extends LengthOption> = {
  options: Readonly<Record<PageSide, readonly T[]>>;
  complete?: boolean;
};
export type LengthSections = { prefix: number; cover: boolean | number; closing: boolean | number; firstSide?: PageSide };
export type ReachabilityBudget<T extends LengthOption> = {
  shouldStop?: () => boolean;
  maxBitsetBytes?: number;
  maxSparseEntries?: number;
  fallback?: readonly T[];
};
export type Reachability<T extends LengthOption> = {
  inside: number[];
  exported: number[];
  complete: boolean;
  startSide: PageSide;
  witness(inside: number): T[] | null;
  nearest(target: number): number[];
  canFinish(index: number, side: PageSide, remainingVisitPages: number): boolean;
};

export const flipSide = (side: PageSide): PageSide => side === "left" ? "right" : "left";
export const advanceSide = (side: PageSide, count: number): PageSide => count % 2 ? flipSide(side) : side;
export const validPageTarget = (count: number) => Number.isSafeInteger(count) && count > 0;

type Bitset = Uint32Array;
type CountSet = Bitset | Set<number>;
type SideCounts = Record<PageSide, CountSet>;
const sides: PageSide[] = ["left", "right"];
const has = (counts: CountSet | undefined, value: number) => counts instanceof Set ? counts.has(value) :
  !!counts && value >= 0 && Math.floor(value / 32) < counts.length && Boolean(counts[Math.floor(value / 32)] & (1 << (value % 32)));

function shiftedUnion(destination: Bitset, source: Bitset, shift: number) {
  const words = Math.floor(shift / 32), bits = shift % 32;
  for (let index = 0; index < source.length; index++) {
    const value = source[index];
    if (!value) continue;
    destination[index + words] |= value << bits;
    if (bits && index + words + 1 < destination.length) destination[index + words + 1] |= value >>> (32 - bits);
  }
}

function values(counts: CountSet | undefined): number[] {
  if (!counts) return [];
  if (counts instanceof Set) return [...counts].sort((left, right) => left - right);
  const result: number[] = [];
  for (let index = 0; index < counts.length; index++) {
    let word = counts[index];
    while (word) {
      const bit = 31 - Math.clz32(word & -word);
      result.push(index * 32 + bit);
      word &= word - 1;
    }
  }
  return result;
}

function nearestCounts(counts: readonly number[], target: number) {
  if (!validPageTarget(target)) return [];
  let low = 0, high = counts.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (counts[middle] < target) low = middle + 1;
    else high = middle;
  }
  if (counts[low] === target) return [target];
  return [counts[low - 1], counts[low]].filter((count): count is number => count !== undefined);
}

/** Exact for the supplied legal menus, independently of any aesthetic pruning. */
export function reachableLengths<T extends LengthOption>(visits: readonly LengthMenu<T>[], sections: LengthSections,
  budget: ReachabilityBudget<T> = {}): Reachability<T> {
  const closing = Number(sections.closing), cover = Number(sections.cover);
  if (!Number.isSafeInteger(sections.prefix) || sections.prefix < 0 || ![0, 1].includes(cover) || ![0, 1].includes(closing))
    throw new RangeError("Invalid fixed book section counts");
  const startSide = sections.firstSide ?? advanceSide("left", sections.prefix);
  if (!sides.includes(startSide)) throw new RangeError("Invalid first visit side");
  const menus = visits.map(visit => Object.fromEntries(sides.map(side => {
    // For exact arithmetic, all recipes with equal count have the same future side.
    const choices = new Map<number, T>();
    for (const option of visit.options[side]) {
      if (!validPageTarget(option.pageCount)) throw new RangeError("Invalid visit page count");
      if (!choices.has(option.pageCount)) choices.set(option.pageCount, option);
    }
    return [side, [...choices.values()].sort((a, b) => a.pageCount - b.pageCount)];
  })) as Record<PageSide, T[]>);

  const maximum = new Array<number>(visits.length + 1).fill(0);
  let bytes = 8;
  for (let index = visits.length - 1; index >= 0; index--) {
    const largest = sides.reduce((max, side) => menus[index][side].reduce((value, option) => Math.max(value, option.pageCount), max), 0);
    maximum[index] = maximum[index + 1] + largest;
    if (!Number.isSafeInteger(maximum[index] + sections.prefix + closing + cover)) throw new RangeError("Book length exceeds safe integer range");
    bytes += 8 * (Math.floor(maximum[index] / 32) + 1);
  }
  const bitsets = bytes <= (budget.maxBitsetBytes ?? 32 * 1024 * 1024);
  const sparseLimit = Math.max(1, Math.floor((budget.maxSparseEntries ?? 1_000_000) / Math.max(2, 2 * (visits.length + 1))));
  const suffix = new Array<SideCounts | undefined>(visits.length + 1);
  suffix[visits.length] = bitsets ? { left: new Uint32Array([1]), right: new Uint32Array([1]) } :
    { left: new Set([0]), right: new Set([0]) };
  let complete = visits.every(visit => visit.complete !== false);
  for (let index = visits.length - 1; index >= 0; index--) {
    if (budget.shouldStop?.()) { complete = false; break; }
    const next = suffix[index + 1]!;
    const current: SideCounts = bitsets ? { left: new Uint32Array(Math.floor(maximum[index] / 32) + 1),
      right: new Uint32Array(Math.floor(maximum[index] / 32) + 1) } : { left: new Set(), right: new Set() };
    for (const side of sides) for (const option of menus[index][side]) {
      const destination = current[side], source = next[advanceSide(side, option.pageCount)];
      if (destination instanceof Uint32Array && source instanceof Uint32Array) shiftedUnion(destination, source, option.pageCount);
      else if (destination instanceof Set && source instanceof Set) {
        for (const count of source) {
          if (destination.size >= sparseLimit && !destination.has(count + option.pageCount)) { complete = false; continue; }
          destination.add(count + option.pageCount);
        }
      }
    }
    suffix[index] = current;
  }

  // A known current path is useful even if a speculative search was interrupted.
  const fallback = budget.fallback;
  let fallbackCount: number | undefined;
  if (fallback?.length === visits.length && visits.length) {
    let side = startSide, pages = sections.prefix;
    if (fallback.every((option, index) => {
      const legal = visits[index].options[side].includes(option);
      side = advanceSide(side, option.pageCount);
      pages += option.pageCount;
      return legal;
    })) fallbackCount = pages + closing;
  }
  const inside = visits.length ? values(suffix[0]?.[startSide]).map(count => sections.prefix + count + closing) : [];
  if (fallbackCount !== undefined && !inside.includes(fallbackCount)) inside.push(fallbackCount);
  inside.sort((a, b) => a - b);
  const canFinish = (index: number, side: PageSide, remaining: number) => Number.isSafeInteger(remaining) && remaining >= 0 && has(suffix[index]?.[side], remaining);
  function witness(count: number): T[] | null {
    if (!validPageTarget(count) || !visits.length) return null;
    let remaining = count - sections.prefix - closing, side = startSide;
    if (!canFinish(0, side, remaining)) return fallback && fallbackCount === count ? [...fallback] : null;
    const path: T[] = [];
    for (let index = 0; index < menus.length; index++) {
      const option = menus[index][side].find(choice => canFinish(index + 1, advanceSide(side, choice.pageCount), remaining - choice.pageCount));
      if (!option) return null;
      path.push(option);
      remaining -= option.pageCount;
      side = advanceSide(side, option.pageCount);
    }
    return remaining === 0 ? path : null;
  }
  return { inside, exported: inside.map(count => count + cover), complete, startSide, witness,
    nearest: target => nearestCounts(inside, target), canFinish };
}
