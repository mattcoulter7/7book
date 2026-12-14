import { BookError } from "../contracts";
import { defaultPickWeights, type PickWeights } from "./pick-weights";

export type Candidate = {
  id: string; stack?: string; at?: number | null; excluded?: boolean;
  hash?: string | null; vector?: number[] | null; quality?: number | null; type?: string;
  variantKeys?: string[];
  people?: string[]; tags?: string[];
  stackPriority?: number;
};
export type Override = { left: string; right: string; together: boolean };
export type Pick = { asset: string; pinned: boolean };
export const pairKey = (a: string, b: string) => a < b ? a + ":" + b : b + ":" + a;

export function similarity(a: number[], b: number[]) {
  return a.length === b.length ? a.reduce((total, value, index) => total + value * b[index], 0) : 0;
}

function hashDistance(a?: string | null, b?: string | null) {
  if (!a || !b) return 64;
  let bits = BigInt("0x" + a) ^ BigInt("0x" + b);
  let distance = 0;
  while (bits) {
    bits &= bits - 1n;
    distance++;
  }
  return distance;
}

export function duplicate(a: Candidate, b: Candidate) {
  if (a.variantKeys?.some((key) => b.variantKeys?.includes(key))) return true;
  const hash = hashDistance(a.hash, b.hash);
  const close = a.at != null && b.at != null && Math.abs(a.at - b.at) <= 10_000;
  const visual = a.vector && b.vector ? similarity(a.vector, b.vector) : null;
  if (visual === null) return close && hash <= 2;
  return (hash <= 4 && visual >= 0.97) || (close && hash <= 10 && visual >= 0.985);
}

export function stacks(photos: Candidate[], overrides: Override[], detect = true) {
  const sorted = [...photos].sort((a, b) => a.id.localeCompare(b.id));
  const apart = new Set(overrides.filter((pair) => !pair.together).map((pair) => pairKey(pair.left, pair.right)));
  const groups = new Map(sorted.map((photo) => [photo.id, [photo]]));
  const membership = new Map(sorted.map((photo) => [photo.id, photo.id]));
  function merge(left: string, right: string) {
    const a = membership.get(left);
    const b = membership.get(right);
    if (!a || !b || a === b) return;
    const key = a < b ? a : b;
    const joined = [...groups.get(a)!, ...groups.get(b)!];
    groups.delete(a);
    groups.delete(b);
    groups.set(key, joined);
    for (const photo of joined) membership.set(photo.id, key);
  }
  for (const pair of overrides) if (pair.together) merge(pair.left, pair.right);
  for (const pair of overrides) {
    if (!pair.together && membership.has(pair.left) && membership.get(pair.left) === membership.get(pair.right)) {
      throw new BookError("STACK_CONFLICT", "These stack corrections disagree. Change one of the marked pairs.", 409);
    }
  }
  if (detect) {
    const byFamily = new Map<string, string[]>();
    for (const photo of sorted) for (const key of photo.variantKeys ?? []) {
      const family = byFamily.get(key) ?? [];
      family.push(photo.id);
      byFamily.set(key, family);
    }
    for (const family of byFamily.values()) for (const [index, left] of family.entries()) {
      for (const right of family.slice(index + 1)) {
        const first = groups.get(membership.get(left)!)!;
        const second = groups.get(membership.get(right)!)!;
        if (first !== second && first.every((a) => second.every((b) => !apart.has(pairKey(a.id, b.id))))) merge(left, right);
      }
    }
    const clustered: Candidate[][] = [];
    const candidates = Array.from(groups.values());
    for (const group of candidates) {
      const target = clustered.find((previous) => previous.every((a) => group.every((b) =>
        !apart.has(pairKey(a.id, b.id)) && duplicate(a, b),
      )));
      if (target) {
        merge(target[0].id, group[0].id);
        target.push(...group);
      } else clustered.push([...group]);
    }
  }
  return Object.fromEntries(membership);
}

export function validateSelection(picks: Pick[], hero: string | null, candidates: Candidate[], limit = 7) {
  if (picks.length > limit) throw new BookError("SELECTION_LIMIT", "Replace a selected photo to make room for this one.", 409);
  if (hero && !picks.some((pick) => pick.asset === hero)) throw new BookError("INVALID_HERO", "Choose a hero from the selected photos.");
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const used = new Set<string>();
  for (const pick of picks) {
    const candidate = byId.get(pick.asset);
    if (!candidate || candidate.excluded) throw new BookError("INVALID_SELECTION", "This photo is unavailable in this memory.", 409);
    const stack = candidate.stack ?? candidate.id;
    if (used.has(stack)) throw new BookError("STACK_CONFLICT", "Choose one photo from each stack or mark the shots as different.", 409);
    used.add(stack);
  }
}

function newSubjects(values: Set<string> | undefined, seen: Set<string>) {
  if (!values?.size || !seen.size) return null;
  return [...values].filter((value) => !seen.has(value)).length / values.size;
}

export function suggest(photos: Candidate[], pins: Pick[], overrides: Override[],
  curation?: ReadonlyMap<string, number>, limit = 7, weights: PickWeights = defaultPickWeights) {
  validateSelection(pins, null, photos, limit);
  const apart = new Set(overrides.filter((pair) => !pair.together).map((pair) => pairKey(pair.left, pair.right)));
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  const selected = pins.map((pin) => byId.get(pin.asset)!);
  const subjects = new Map(photos.map((photo) => [photo.id, {
    people: new Set(photo.people?.map((term) => term.trim().normalize("NFC").toLowerCase()).filter(Boolean)),
    tags: new Set(photo.tags?.map((term) => term.trim().normalize("NFC").toLowerCase()).filter(Boolean)),
  }]));
  const observedPeople = new Map([...subjects].map(([id, subject]) => [id, subject.people]));
  const stackMembers = Map.groupBy(photos.filter((photo) => !photo.excluded), (photo) => photo.stack ?? photo.id);
  for (const photo of photos) {
    const current = subjects.get(photo.id)!;
    if (current.people.size) continue;
    const evidence = (stackMembers.get(photo.stack ?? photo.id) ?? []).flatMap((variant) =>
      variant !== photo && duplicate(photo, variant) && observedPeople.get(variant.id)!.size
        ? [observedPeople.get(variant.id)!] : []);
    if (!evidence.length) continue;
    const [first] = evidence;
    if (evidence.every((people) => people.size === first.size && [...people].every((name) => first.has(name)))) current.people = first;
  }
  const explanations = new Map<string, string>();
  const calculations = new Map<string, { total: number; comparison: number; assessment: number; variety: number; people: number;
    shot: number; time: number; round: number; included: boolean }>();
  for (const item of selected) explanations.set(item.id, "Pinned by you");
  const stackOf = (photo: Candidate) => photo.stack ?? photo.id;
  const preferred = new Map<string, Candidate>();
  for (const photo of photos) {
    if (photo.excluded || !photo.stackPriority) continue;
    const existing = preferred.get(stackOf(photo));
    if (!existing || (existing.stackPriority ?? 0) < photo.stackPriority) preferred.set(stackOf(photo), photo);
  }
  const used = new Set(selected.map(stackOf));
  const relevance = (photo: Candidate) => curation?.size
    ? weights.comparison * (curation.get(photo.id) ?? 0.32) + weights.assessedPhoto * (photo.quality ?? 0.5)
    : photo.quality ?? 0.5;
  const times = photos.flatMap((photo) => !photo.excluded && photo.at != null ? [photo.at] : []);
  const first = times.reduce((min, at) => Math.min(min, at), Infinity);
  const last = times.reduce((max, at) => Math.max(max, at), -Infinity);
  const timeWindow = (photo: Candidate) => photo.at != null && last - first >= 30 * 60_000
    ? Math.min(3, Math.floor(4 * (photo.at - first) / (last - first))) : null;
  while (selected.length < limit) {
    const pickedPeople = selected.map(({ id }) => subjects.get(id)!.people);
    const peopleSeen = new Set(pickedPeople.flatMap((person) => [...person]));
    const soloPeople = new Set(pickedPeople.flatMap((people) => people.size === 1 ? [...people] : []));
    const tagsSeen = new Set(selected.flatMap(({ id }) => [...subjects.get(id)!.tags]));
    const ranked = photos.flatMap((photo) => {
      if (photo.excluded || used.has(stackOf(photo))) return [];
      if (preferred.has(stackOf(photo)) && preferred.get(stackOf(photo)) !== photo) return [];
      if (selected.some((item) => !apart.has(pairKey(item.id, photo.id)) && duplicate(item, photo))) return [];
      const similarities = selected.flatMap((item) => item.vector && photo.vector ? [similarity(item.vector, photo.vector)] : []);
      const novelty = similarities.length ? Math.max(0, Math.min(1, (1 - Math.max(...similarities)) / 0.3)) : 0.5;
      const people = subjects.get(photo.id)!.people;
      const unseenPeople = newSubjects(people, peopleSeen);
      // A group shot represents its people without replacing a chance to feature
      // each of them. Once a person has a solo photo, favour other portraits.
      const newPortrait = people.size === 1 && [...people].every((person) => !soloPeople.has(person));
      const personNovelty = unseenPeople === null ? null : Math.max(unseenPeople, newPortrait ? .85 : 0);
      const tagNovelty = newSubjects(subjects.get(photo.id)?.tags, tagsSeen);
      const visualWeight = weights.visual + (!peopleSeen.size ? weights.people : 0) + (tagNovelty === null ? weights.tags : 0);
      const peopleVariety = weights.people * (personNovelty ?? (peopleSeen.size ? .25 : 0)) * weights.diversity;
      const variety = weights.diversity * (visualWeight * novelty + weights.tags * (tagNovelty ?? 0));
      const coverage = photo.type && photo.type !== "unknown" && !selected.some((item) => item.type === photo.type) ? 1 : 0;
      const window = timeWindow(photo);
      const timeCoverage = window !== null && !selected.some((item) => timeWindow(item) === window);
      const comparison = curation?.size ? weights.relevance * weights.comparison * (curation.get(photo.id) ?? .32) : 0;
      const assessment = weights.relevance * (curation?.size ? weights.assessedPhoto : 1) * (photo.quality ?? .5);
      const shot = weights.shotType * coverage;
      const time = weights.captureTime * Number(timeCoverage);
      const value = weights.relevance * relevance(photo) + variety + peopleVariety + shot + time;
      return [{ photo, value, coverage, calculation: { total: value, comparison, assessment, variety, people: peopleVariety, shot, time,
        round: selected.length + 1, included: false } }];
    }).sort((a, b) => b.value - a.value || a.photo.id.localeCompare(b.photo.id));
    const next = ranked[0];
    if (!next) break;
    for (const { photo, calculation } of ranked) {
      if (!calculations.has(photo.id)) calculations.set(photo.id, calculation);
    }
    calculations.set(next.photo.id, { ...next.calculation, included: true });
    selected.push(next.photo);
    used.add(stackOf(next.photo));
    const alternatives = photos.filter((photo) => stackOf(photo) === stackOf(next.photo)).length;
    explanations.set(next.photo.id, alternatives > 1 ? "Pick from " + alternatives + " similar shots" :
      next.coverage && next.photo.type ? "Adds a " + next.photo.type + " view" : "Adds a distinct shot");
  }
  const hero = [...selected].sort((a, b) =>
    (curation?.get(b.id) ?? -1) - (curation?.get(a.id) ?? -1) ||
    relevance(b) - relevance(a) || a.id.localeCompare(b.id))[0];
  return {
    picks: selected.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.id.localeCompare(b.id))
      .map((photo) => ({ asset: photo.id, pinned: pins.some((pin) => pin.asset === photo.id) })),
    hero: hero?.id ?? null, explanations: Object.fromEntries(explanations), calculations: Object.fromEntries(calculations),
  };
}
