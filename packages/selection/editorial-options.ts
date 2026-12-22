import { BookError } from "../contracts";
import { chronological, maximumCurationPhotos, shortlist } from "./curation";
import { duplicate, pairKey, suggest, validateSelection, type Candidate, type Override, type Pick } from "./index";

export type EditorialCandidate = Candidate & {
  moment?: number | null;
  impact?: number | null;
  technicalRisk?: number | null;
  uncertainty?: number | null;
  aspect?: number | null;
  palette?: { luminance: number; warmth?: number; saturation?: number } | null;
};
export type EditorialReasonCode = "current" | "protected" | "quality" | "different-view" | "different-moment" |
  "underrepresented-person" | "different-neighbour" | "different-book-motif" | "legibility" | "opening" | "closing";
export type EditorialReason = { code: EditorialReasonCode; asset?: string; relatedAsset?: string };
export type EditorialVisitInput = {
  id: string;
  current: readonly Pick[];
  hero: string | null;
  required: readonly Pick[];
  frameOrder?: readonly string[];
  limit: number;
  candidates: readonly EditorialCandidate[];
  overrides: readonly Override[];
  curation?: ReadonlyMap<string, number>;
  reviewed?: boolean;
  protectHero?: boolean;
};
export type EditorialPickSet = {
  id: string;
  picks: Pick[];
  hero: string | null;
  current: boolean;
  protected: boolean;
  protectedAssets: string[];
  reasonCodes: EditorialReason[];
};
export type VisitOptionBudget = { setsPerCount?: number; candidateLimit?: number; exhaustiveLimit?: number };

const bounded = (value: number | null | undefined, fallback: number) => typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
export function photographicQuality(candidate: EditorialCandidate) {
  const known = [candidate.quality, candidate.moment, candidate.impact, candidate.technicalRisk, candidate.uncertainty].some(value => value != null && Number.isFinite(value));
  if (!known) return .5;
  // Missing component values are neutral, never a way to hide known weakness.
  const quality = .75 * bounded(candidate.quality, .5) + .15 * bounded(candidate.moment, .5) + .1 * bounded(candidate.impact, .5);
  return Math.max(0, quality - .2 * bounded(candidate.technicalRisk, 0) - .1 * bounded(candidate.uncertainty, 0));
}

function preservesOrder(picks: readonly Pick[], order: readonly string[]) {
  const constrained = new Set(order);
  return picks.filter(pick => constrained.has(pick.asset)).map(pick => pick.asset).join("\0") === order.join("\0");
}

/** Build legal sets without changing the shared memory curation state. */
export function buildVisitOptions(visit: EditorialVisitInput, budget: VisitOptionBudget = {}) {
  if (!Number.isInteger(visit.limit) || visit.limit < 1 || visit.limit > 7) throw new RangeError("Invalid visit photo limit");
  const candidates = [...visit.candidates];
  const byId = new Map(candidates.map(candidate => [candidate.id, candidate]));
  const required = new Map<string, Pick>();
  const current = new Map(visit.current.map(pick => [pick.asset, pick]));
  for (const pick of [...visit.required, ...visit.current.filter(pick => pick.pinned)]) required.set(pick.asset, { ...pick });
  const order = [...new Set(visit.frameOrder ?? [])];
  for (const asset of order) required.set(asset, required.get(asset) ?? current.get(asset) ?? { asset, pinned: false });
  const protectedHero = visit.protectHero || visit.reviewed ? visit.hero : null;
  if (protectedHero) required.set(protectedHero, required.get(protectedHero) ?? current.get(protectedHero) ?? { asset: protectedHero, pinned: false });
  if (visit.reviewed) for (const pick of visit.current) required.set(pick.asset, { ...pick });
  const requiredPicks = [...required.values()];
  validateSelection(requiredPicks, protectedHero, candidates, visit.limit);
  const protectedAssets = [...required.keys()].sort();
  if (visit.reviewed && required.size !== current.size) throw new BookError("INVALID_SELECTION", "A protected photo is missing from the reviewed visit.", 409);
  const apart = new Set(visit.overrides.filter(override => !override.together).map(override => pairKey(override.left, override.right)));
  const stack = (candidate: EditorialCandidate) => candidate.stack ?? candidate.id;
  const preferred = new Map<string, EditorialCandidate>();
  for (const candidate of candidates) {
    const previous = preferred.get(stack(candidate));
    if (!candidate.excluded && candidate.stackPriority && (!previous || (previous.stackPriority ?? 0) < candidate.stackPriority)) preferred.set(stack(candidate), candidate);
  }
  const eligible = candidates.filter(candidate => !candidate.excluded && (required.has(candidate.id) || !preferred.has(stack(candidate)) || preferred.get(stack(candidate)) === candidate));
  const strength = (candidate: EditorialCandidate) => visit.curation?.size ? .65 * photographicQuality(candidate) + .35 * (visit.curation.get(candidate.id) ?? .32) : photographicQuality(candidate);
  const compare = (a: EditorialCandidate, b: EditorialCandidate) => strength(b) - strength(a) || chronological(a, b);
  const ranked = [...eligible].sort(compare);
  const compatible = (selected: readonly EditorialCandidate[], candidate: EditorialCandidate) => selected.every(previous =>
    stack(previous) !== stack(candidate) && (apart.has(pairKey(previous.id, candidate.id)) || !duplicate(previous, candidate)));
  const applyOrder = (picks: Pick[]): Pick[] => {
    const explicit = new Set(order);
    let position = 0;
    return picks.map(pick => explicit.has(pick.asset) ? picks.find(item => item.asset === order[position++])! : pick);
  };
  const ordered = (ids: readonly string[]): Pick[] => applyOrder([...ids].sort((a, b) => chronological(byId.get(a)!, byId.get(b)!))
    .map(asset => ({ asset, pinned: required.get(asset)?.pinned ?? false })));
  const variants: EditorialPickSet[] = [];
  const seen = new Set<string>();
  function add(picks: Pick[], hero: string | null, reason: EditorialReasonCode, baseline = false) {
    if (!picks.length || picks.length > visit.limit || !requiredPicks.every(required => picks.some(pick => pick.asset === required.asset && pick.pinned === required.pinned))) return;
    if (protectedHero && hero !== protectedHero || !preservesOrder(picks, order)) return;
    try { validateSelection(picks, hero, candidates, visit.limit); } catch (error) { if (baseline && !visit.reviewed) return; throw error; }
    if (!baseline && picks.some((pick, index) => picks.slice(0, index).some(previous => !required.has(pick.asset) || !required.has(previous.asset)
      ? !compatible([byId.get(previous.asset)!], byId.get(pick.asset)!) : false))) return;
    const id = JSON.stringify([picks.map(pick => [pick.asset, pick.pinned]), hero]);
    if (seen.has(id)) return;
    seen.add(id);
    variants.push({ id, picks, hero, current: baseline, protected: Boolean(visit.reviewed), protectedAssets,
      reasonCodes: [{ code: reason, ...(hero ? { asset: hero } : {}) }] });
  }
  if (visit.reviewed) {
    add(applyOrder(visit.current.map(pick => ({ ...pick }))), visit.hero, "protected", true);
    if (!variants.length) throw new BookError("INVALID_SELECTION", "The reviewed selection cannot fit these settings.", 409);
    return { variants, complete: true };
  }
  if (visit.current.length && visit.current.every(pick => byId.has(pick.asset)) && visit.current.every(pick => required.get(pick.asset)?.pinned === undefined || required.get(pick.asset)?.pinned === pick.pinned))
    if (requiredPicks.every(pick => current.has(pick.asset))) add(applyOrder(visit.current.map(pick => ({ ...pick }))), protectedHero ?? visit.hero, "current", true);
  const requiredPhotos = requiredPicks.map(pick => byId.get(pick.asset)!);
  const optional = ranked.filter(candidate => !required.has(candidate.id));
  const exhaustiveLimit = Math.min(8, Math.max(0, budget.exhaustiveLimit ?? 4));
  if (optional.length <= exhaustiveLimit) {
    function search(index: number, selected: EditorialCandidate[]) {
      if (selected.length) {
        const picks = ordered(selected.map(candidate => candidate.id));
        const possibleHeroes = protectedHero ? [protectedHero] : selected.map(candidate => candidate.id);
        for (const hero of possibleHeroes) add(picks, hero, required.size ? "protected" : "quality");
      }
      if (selected.length === visit.limit) return;
      for (let next = index; next < optional.length; next++) if (compatible(selected, optional[next])) search(next + 1, [...selected, optional[next]]);
    }
    search(0, requiredPhotos);
    return { variants, complete: true };
  }

  const candidateLimit = Math.max(7, Math.min(256, budget.candidateLimit ?? maximumCurationPhotos));
  const setLimit = Math.max(1, Math.min(64, budget.setsPerCount ?? 6));
  const chosen = new Map(shortlist(eligible, candidateLimit, strength).map(candidate => [candidate.id, candidate]));
  for (const candidate of requiredPhotos) chosen.set(candidate.id, candidate);
  for (const pick of visit.current) if (byId.get(pick.asset) && !byId.get(pick.asset)!.excluded) chosen.set(pick.asset, byId.get(pick.asset)!);
  // Seed alternatives with different actual shot roles, capture times and tagged subjects.
  const seeds = new Map<string, { candidate: EditorialCandidate; reason: EditorialReasonCode }>();
  const addSeed = (candidate: EditorialCandidate | undefined, reason: EditorialReasonCode) => {
    if (candidate && !required.has(candidate.id) && compatible(requiredPhotos, candidate)) {
      seeds.set(candidate.id, { candidate, reason }); chosen.set(candidate.id, candidate);
    }
  };
  addSeed(optional[0], "quality");
  const byType = new Map<string, EditorialCandidate>();
  for (const candidate of optional) if (candidate.type && candidate.type !== "unknown" && !byType.has(candidate.type)) byType.set(candidate.type, candidate);
  for (const candidate of [...byType.values()].slice(0, setLimit)) addSeed(candidate, "different-view");
  const chronologicalOptions = [...optional].sort(chronological);
  addSeed(chronologicalOptions[0], "different-moment");
  addSeed(chronologicalOptions.at(-1), "different-moment");
  const frequency = new Map<string, number>();
  for (const candidate of optional) for (const person of candidate.people ?? []) frequency.set(person, (frequency.get(person) ?? 0) + 1);
  const tagged = optional.filter(candidate => candidate.people?.length === 1).sort((a, b) =>
    frequency.get(a.people![0])! - frequency.get(b.people![0])! || compare(a, b));
  addSeed(tagged[0], "underrepresented-person");
  for (const candidate of optional.slice(1, setLimit + 1)) addSeed(candidate, "different-view");
  const shortlistPhotos = [...chosen.values()];
  function propose(count: number, seed?: { candidate: EditorialCandidate; reason: EditorialReasonCode }, omit?: string) {
    const pins = [...requiredPicks.map(pick => ({ ...pick })), ...(seed ? [{ asset: seed.candidate.id, pinned: false }] : [])];
    const photos = omit ? shortlistPhotos.filter(candidate => candidate.id !== omit) : shortlistPhotos;
    const suggestion = suggest(photos, pins, [...visit.overrides], visit.curation, count);
    if (suggestion.picks.length !== count) return;
    const selected = ordered(suggestion.picks.map(pick => pick.asset));
    add(selected, protectedHero ?? seed?.candidate.id ?? suggestion.hero, seed?.reason ?? "quality");
  }
  for (let count = Math.max(1, required.size); count <= visit.limit; count++) {
    const start = variants.length;
    propose(count);
    if (count > required.size) {
      const localLead = variants.at(-1)?.hero;
      if (localLead && !required.has(localLead) && variants.length - start < setLimit) propose(count, undefined, localLead);
      for (const seed of seeds.values()) {
        if (variants.length - start >= setLimit) break;
        propose(count, seed);
      }
    }
  }
  // The bounded set menu is intentionally incomplete even if every count has an example.
  return { variants, complete: false };
}
