import { createHash } from "node:crypto";

export type CurationBallot = {
  forward: readonly string[];
  reverse: readonly string[];
};

export function curatedOrder(assets: readonly string[], seed: string) {
  return assets.map((asset) => ({ asset, key: createHash("sha256").update(JSON.stringify([seed, asset])).digest("hex") }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.asset.localeCompare(b.asset))
    .map(({ asset }) => asset);
}

export function curationBatches(order: readonly string[], batchSize: number) {
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new RangeError("Invalid curation batch size");
  if (!order.length) return [];
  const count = Math.ceil(order.length / batchSize);
  const size = Math.floor(order.length / count);
  const remainder = order.length % count;
  let offset = 0;
  return Array.from({ length: count }, (_, index) => {
    const start = offset;
    offset += size + Number(index < remainder);
    return order.slice(start, offset);
  });
}

export function curationScores(ballots: readonly CurationBallot[]) {
  const totals = new Map<string, { points: number; comparisons: number }>();
  for (const { forward, reverse } of ballots) {
    if (forward.length < 2) continue;
    const reverseRank = new Map(reverse.map((asset, index) => [asset, index]));
    for (const asset of forward) {
      if (!totals.has(asset)) totals.set(asset, { points: 0, comparisons: 0 });
      totals.get(asset)!.comparisons += forward.length - 1;
    }
    for (const [index, ahead] of forward.entries()) {
      for (const behind of forward.slice(index + 1)) {
        // The IDs are in preference order in both ballots. Reversed preferences count as ties.
        const agrees = reverseRank.get(ahead)! < reverseRank.get(behind)!;
        totals.get(ahead)!.points += agrees ? 1 : 0.5;
        totals.get(behind)!.points += agrees ? 0 : 0.5;
      }
    }
  }
  return new Map([...totals].map(([asset, { points, comparisons }]) => [asset, points / comparisons]));
}

export const maximumCurationPhotos = 42;

export function shortlist<T extends { id: string; stack?: string; at?: number | null }>(
  photos: readonly T[], limit: number, strength: (photo: T) => number,
) {
  const groups = new Map<string, T[]>();
  for (const photo of [...photos].sort((a, b) => strength(b) - strength(a) || a.id.localeCompare(b.id))) {
    const key = photo.stack ?? photo.id;
    const group = groups.get(key) ?? [];
    group.push(photo);
    groups.set(key, group);
  }
  const chosen: T[] = [];
  for (let depth = 0; chosen.length < limit; depth++) {
    const layer = [...groups.values()].flatMap((group) => group[depth] ?? []);
    if (!layer.length) break;
    const remaining = limit - chosen.length;
    if (layer.length <= remaining) {
      chosen.push(...layer);
      continue;
    }
    // Give each part of the memory a place on the comparison sheet when a cap applies.
    layer.sort(chronological);
    const stride = layer.length / remaining;
    for (let index = 0; index < remaining; index++) {
      const segment = layer.slice(Math.floor(index * stride), Math.floor((index + 1) * stride));
      segment.sort((a, b) => strength(b) - strength(a) || chronological(a, b));
      chosen.push(segment[0]);
    }
  }
  return chosen.sort(chronological);
}

export function chronological(a: { id: string; at?: number | null }, b: { id: string; at?: number | null }) {
  return (a.at ?? Infinity) - (b.at ?? Infinity) || a.id.localeCompare(b.id);
}
