import type { Page, VisitRecipe } from "../book/types";
import { validateSelection, type Pick } from "./index";
import { photographicQuality, type EditorialCandidate, type EditorialReason } from "./editorial-options";
import { advanceSide, reachableLengths, validPageTarget, type LengthSections, type PageSide, type Reachability } from "./length";

export { buildVisitOptions, photographicQuality } from "./editorial-options";
export type { EditorialCandidate, EditorialPickSet, EditorialVisitInput, EditorialReason, EditorialReasonCode, VisitOptionBudget } from "./editorial-options";
export { reachableLengths, validPageTarget } from "./length";

export const editorialPolicyVersion = 1;
export type EditorialLayoutOption = {
  id: string;
  recipe: VisitRecipe;
  pages: Page[];
  pageCount: number;
  picks: Pick[];
  hero: string | null;
  current?: boolean;
  protected?: boolean;
  protectedAssets?: readonly string[];
  reasonCodes?: readonly EditorialReason[];
};
export type EditorialVisitMenu = {
  id: string;
  candidates: readonly EditorialCandidate[];
  current: readonly Pick[];
  options: Readonly<Record<PageSide, readonly EditorialLayoutOption[]>>;
  complete: boolean;
};
type Components = { quality: number; variety: number; pacing: number; meaning: number; people: number; facing: number; stability: number };
const weights: Components = { quality: 25, variety: 20, pacing: 15, meaning: 15, people: 10, facing: 10, stability: 5 };
const componentKeys = Object.keys(weights) as (keyof Components)[];
const qualityBand = .10;
const epsilon = .000001;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const average = (values: readonly number[], fallback = .5) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : fallback;
const round = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
const normalize = (value: string) => value.trim().normalize("NFC").toLowerCase();
const known = (value: number | null | undefined) => value != null && Number.isFinite(value);
export type EditorialComposition = {
  choices: EditorialLayoutOption[];
  inside: number;
  exported: number;
  score: number;
  components: Components;
  applicable: (keyof Components)[];
  strongWarnings: number;
  cropLoss: number;
  changedSelections: number;
  reasonCodes: EditorialReason[];
  gain?: number;
};
export type EditorialSearchBudget = { beamWidth?: number; consideredCounts?: number; optionsPerCount?: number;
  repairAttempts?: number; shouldStop?: () => boolean };
export type EditorialResult = {
  reachability: Reachability<EditorialLayoutOption>;
  compact: EditorialComposition | null;
  recommended: EditorialComposition | null;
  detailed: EditorialComposition | null;
  custom: EditorialComposition | null;
  options: EditorialComposition[];
  status: "exact" | "proved_out_of_range" | "proved_gap" | "options_found" | "pending" | "blocked";
};

type VisiblePhoto = { asset: string; candidate: EditorialCandidate; signature: Signature; weight: number; area: number; legibility: number; crop: number };
type Signature = { asset: string; type?: string; tags: Set<string>; motif: string[]; candidate: EditorialCandidate;
  comparisons: WeakMap<Signature, number | null> };
type OptionFacts = {
  option: EditorialLayoutOption;
  visible: VisiblePhoto[];
  first: Signature;
  last: Signature;
  dominant: Signature;
  pageLeads: Signature[];
  density: number;
  quality: number;
  meaning: number;
  legibility: number;
  cropLoss: number;
  warnings: number;
  stability: number;
  changed: number;
  protection: boolean;
  people: Map<string, number>;
  flexible: boolean;
};
type PreparedVisit = { menu: EditorialVisitMenu; facts: Map<EditorialLayoutOption, OptionFacts>; byRecipe: Map<string, OptionFacts>;
  ranked: Record<PageSide, OptionFacts[]>; candidates: Map<string, EditorialCandidate> };

function vectorMotif(vector: number[] | null | undefined) {
  if (!vector?.length || !vector.every(Number.isFinite)) return undefined;
  // A compact deterministic sign projection over compatible embeddings. Only
  // visible leads contribute to whole-book motifs; no raw all-pairs analysis.
  let code = 0;
  for (let dimension = 0; dimension < 12; dimension++) {
    let projection = 0;
    for (let index = dimension; index < vector.length; index += 12) projection += vector[index];
    if (projection >= 0) code |= 1 << dimension;
  }
  return `visual:${vector.length}:${code}`;
}

function signature(candidate: EditorialCandidate): Signature {
  const type = candidate.type && normalize(candidate.type) !== "unknown" ? normalize(candidate.type) : undefined;
  const tags = new Set((candidate.tags ?? []).map(normalize).filter(Boolean));
  const vector = vectorMotif(candidate.vector);
  const motifs = [...(type ? [`type:${type}`] : []), ...[...tags].sort().slice(0, 5).map(tag => `tag:${tag}`), ...(vector ? [vector] : [])];
  return { asset: candidate.id, type, tags, motif: motifs, candidate, comparisons: new WeakMap() };
}

function similarity(a: Signature, b: Signature): number | null {
  if (a.asset === b.asset) return 1;
  const cached = a.comparisons.get(b);
  if (cached !== undefined) return cached;
  let total = 0, weight = 0;
  if (a.type && b.type) { weight += .4; total += a.type === b.type ? .4 : 0; }
  if (a.tags.size && b.tags.size) {
    const intersection = [...a.tags].filter(tag => b.tags.has(tag)).length;
    weight += .25; total += .25 * intersection / (a.tags.size + b.tags.size - intersection);
  }
  const left = a.candidate.vector, right = b.candidate.vector;
  if (left?.length && right?.length === left.length) {
    const dot = left.reduce((sum, value, index) => sum + value * right[index], 0);
    if (Number.isFinite(dot)) { weight += .35; total += .35 * clamp((dot - .65) / .35); }
  }
  const result = weight ? total / weight : null;
  a.comparisons.set(b, result); b.comparisons.set(a, result);
  return result;
}

function validOption(visit: EditorialVisitMenu, option: EditorialLayoutOption, side: PageSide, candidates: EditorialCandidate[], validated: Map<string, boolean>) {
  if (!option.picks.length || option.picks.length > 7 || !validPageTarget(option.pageCount) || option.pageCount !== option.pages.length) return false;
  const selection = JSON.stringify([option.picks, option.hero]);
  if (!validated.has(selection)) {
    try { validateSelection(option.picks, option.hero, candidates); validated.set(selection, true); }
    catch { validated.set(selection, false); }
  }
  if (!validated.get(selection)) return false;
  const picks = new Set(option.picks.map(pick => pick.asset));
  if (option.protectedAssets?.some(asset => !picks.has(asset))) return false;
  if (option.protected && (picks.size !== visit.current.length || visit.current.some(pick => !option.picks.some(selected => selected.asset === pick.asset && selected.pinned === pick.pinned)))) return false;
  const printed = new Set<string>();
  if (option.recipe.photos.length !== picks.size || new Set(option.recipe.photos).size !== picks.size || option.recipe.photos.some(photo => !picks.has(photo))) return false;
  const expectedFrames = new Map<string, number>();
  let expectedPages = 0;
  for (const part of option.recipe.parts) {
    expectedPages += part.kind === "panorama" ? 2 : 1;
    for (const asset of part.assets) {
      if (!picks.has(asset) || expectedFrames.has(asset)) return false;
      expectedFrames.set(asset, part.kind === "panorama" ? 2 : 1);
    }
  }
  if (expectedPages !== option.pageCount || expectedFrames.size !== picks.size) return false;
  for (const [index, page] of option.pages.entries()) {
    if (page.side !== advanceSide(side, index) || !page.frames.length || page.memory && page.memory !== visit.id) return false;
    for (const frame of page.frames) {
      if (!picks.has(frame.asset) || !Number.isFinite(frame.w * frame.h) || frame.w <= 0 || frame.h <= 0) return false;
      const remaining = expectedFrames.get(frame.asset);
      if (!remaining) return false;
      expectedFrames.set(frame.asset, remaining - 1);
      printed.add(frame.asset);
    }
  }
  return printed.size === picks.size && [...expectedFrames.values()].every(value => value === 0);
}

function optionFacts(option: EditorialLayoutOption, visit: EditorialVisitMenu, candidates: Map<string, EditorialCandidate>, signatures: Map<string, Signature>): OptionFacts {
  const frames = option.pages.flatMap(page => page.frames);
  const byAsset = new Map<string, { area: number; crop: number; legibility: number; ppi: number }>();
  for (const frame of frames) {
    const area = frame.w * frame.h;
    const crop = clamp(frame.crop.w * frame.crop.h / Math.max(1, frame.width * frame.height));
    const previous = byAsset.get(frame.asset) ?? { area: 0, crop: 0, legibility: 0, ppi: Infinity };
    byAsset.set(frame.asset, { area: previous.area + area, crop: Math.min(1, previous.crop + crop),
      legibility: previous.legibility + area * clamp(frame.ppi / 300), ppi: Math.min(previous.ppi, frame.ppi) });
  }
  const totalArea = [...byAsset.values()].reduce((sum, frame) => sum + frame.area, 0);
  const getSignature = (asset: string) => {
    if (!signatures.has(asset)) signatures.set(asset, signature(candidates.get(asset)!));
    return signatures.get(asset)!;
  };
  const visible = [...byAsset].map(([asset, frame]): VisiblePhoto => ({ asset, candidate: candidates.get(asset)!, signature: getSignature(asset),
    weight: frame.area / Math.max(1, totalArea), area: frame.area, legibility: frame.legibility / Math.max(1, frame.area), crop: frame.crop }));
  const lead = [...visible].sort((a, b) => b.area - a.area || frames.findIndex(frame => frame.asset === a.asset) - frames.findIndex(frame => frame.asset === b.asset))[0];
  const prominence = visible.reduce((sum, item) => sum + item.weight * photographicQuality(item.candidate), 0);
  const legibility = visible.reduce((sum, item) => sum + item.weight * item.legibility, 0);
  const cropLoss = visible.reduce((sum, item) => sum + item.weight * (1 - item.crop), 0);
  const quality = clamp(.50 * average(visible.map(item => photographicQuality(item.candidate))) + .35 * prominence + .15 * legibility);
  const types = new Set(visible.flatMap(item => item.signature.type ? [item.signature.type] : []));
  const complement = types.size ? clamp((types.size - 1) / Math.max(1, Math.min(3, visible.length - 1))) : .5;
  const meaning = clamp(.7 * average(visible.map(item => photographicQuality(item.candidate))) + .3 * (visible.length === 1 ? .5 : complement));
  const current = new Set(visit.current.map(pick => pick.asset));
  const selected = new Set(option.picks.map(pick => pick.asset));
  const overlap = [...selected].filter(asset => current.has(asset)).length;
  const changed = selected.size + current.size - 2 * overlap;
  const stability = current.size ? overlap / Math.max(selected.size, current.size) : .5;
  const people = new Map<string, number>();
  for (const item of visible) {
    const names = [...new Set((item.candidate.people ?? []).map(normalize).filter(Boolean))];
    for (const name of names) people.set(name, (people.get(name) ?? 0) + item.weight / names.length);
  }
  const pageLeads = option.pages.map(page => getSignature([...page.frames].sort((a, b) => b.w * b.h - a.w * a.h)[0].asset));
  return { option, visible, first: getSignature(frames[0].asset), last: getSignature(frames.at(-1)!.asset),
    dominant: lead.signature, pageLeads, density: frames.length / option.pageCount, quality, meaning, legibility, cropLoss,
    warnings: [...byAsset.values()].filter(frame => frame.ppi < 150).length, stability, changed,
    protection: Boolean(option.protected || option.protectedAssets?.includes(lead.asset) || option.picks.some(pick => pick.asset === lead.asset && pick.pinned)),
    people, flexible: false };
}

const compareFacts = (a: OptionFacts, b: OptionFacts) => a.warnings - b.warnings || b.quality - a.quality || b.meaning - a.meaning ||
  a.cropLoss - b.cropLoss || b.stability - a.stability || a.option.id.localeCompare(b.option.id);
const recipeKey = (option: EditorialLayoutOption) => `${option.pages[0].side}:${option.id}`;

function prepare(visits: readonly EditorialVisitMenu[], perCount: number): PreparedVisit[] {
  return visits.map(visit => {
    const candidates = new Map(visit.candidates.map(candidate => [candidate.id, candidate]));
    const candidateList = [...candidates.values()];
    const validated = new Map<string, boolean>(), signatures = new Map<string, Signature>();
    const options: Record<PageSide, EditorialLayoutOption[]> = { left: [], right: [] };
    const ranked: Record<PageSide, OptionFacts[]> = { left: [], right: [] };
    const facts = new Map<EditorialLayoutOption, OptionFacts>(), byRecipe = new Map<string, OptionFacts>();
    let complete = visit.complete;
    for (const side of ["left", "right"] as const) {
      const unique = new Set<string>();
      for (const option of visit.options[side]) {
        if (!validOption(visit, option, side, candidateList, validated)) { complete = false; continue; }
        if (unique.has(option.id)) continue;
        unique.add(option.id); options[side].push(option);
        const fact = optionFacts(option, visit, candidates, signatures);
        facts.set(option, fact); byRecipe.set(recipeKey(option), fact);
      }
      for (const group of Map.groupBy(options[side].map(option => facts.get(option)!), fact => fact.option.pageCount).values()) {
        group.sort(compareFacts);
        const safe = group.filter(fact => fact.warnings === group[0].warnings && fact.quality >= group[0].quality - qualityBand);
        // Keep alternatives with genuinely different boundary images, plus the
        // best quality and current choices at each length. Exact reachability
        // retains the original, unpruned legal menus separately.
        const boundaries = new Set<string>();
        for (const fact of safe) {
          const key = JSON.stringify([fact.dominant.asset, fact.first.asset, fact.last.asset, fact.density]);
          if (!boundaries.has(key) && boundaries.size < perCount) {
            ranked[side].push(fact); boundaries.add(key);
          }
        }
        const current = group.find(fact => fact.option.current);
        if (current && !ranked[side].includes(current)) ranked[side].push(current);
      }
      // A recipe's only future layout dependency is the outgoing side. The
      // groups above retained a valid witness for every incoming side and
      // page count, before discarding redundant aesthetic histories.
      const retained = new Set(ranked[side].map(fact => fact.option));
      for (const option of options[side]) if (!retained.has(option)) {
        facts.delete(option); byRecipe.delete(recipeKey(option));
      }
      options[side] = ranked[side].map(fact => fact.option);
      // Compare bounded boundary-distinct facts instead of every recipe pair.
      // This is an editorial assessment, never a reachability decision.
      for (const fact of ranked[side]) {
        fact.flexible = !fact.protection && ranked[side].some(other => other.option !== fact.option && other.quality >= fact.quality - qualityBand &&
          other.warnings <= fact.warnings && (similarity(fact.dominant, other.dominant) ?? 1) < .7);
      }
    }
    return { menu: { ...visit, options, complete }, candidates, ranked, facts, byRecipe };
  });
}

/** Compress an already enumerated visit as soon as its geometry is available.
 * No reachable count is removed: each side/count group retains a legal
 * witness, the current layout where present, and bounded distinct leads.
 * The input completeness flag still describes the original legal universe. */
export function pruneVisitLayouts(visit: EditorialVisitMenu, perCount = 8): EditorialVisitMenu {
  return prepare([visit], Math.max(1, Math.min(24, perCount)))[0].menu;
}

function motifFrequency(signature: Signature, counts: ReadonlyMap<string, number>) {
  return signature.motif.length ? average(signature.motif.map(motif => counts.get(motif) ?? 0), 0) : 0;
}
function addMotifs(counts: Map<string, number>, signature: Signature) {
  for (const motif of signature.motif) counts.set(motif, (counts.get(motif) ?? 0) + 1);
}
function recentPenalty(previous: OptionFacts, next: OptionFacts) {
  return average([similarity(previous.pageLeads.at(-1)!, next.pageLeads[0]), similarity(previous.last, next.first)].filter((value): value is number => value !== null), .5);
}
// Four actual neighbouring leaves cover up to two facing spreads. A spanning
// photo contributes one signature even if both physical halves are visible.
function neighbouringLeads(path: readonly OptionFacts[], index: number, direction: -1 | 1) {
  const leads: { signature: Signature; flexible: boolean }[] = [];
  let pages = 0;
  for (let next = index + direction; next >= 0 && next < path.length && pages < 4; next += direction) {
    const fact = path[next];
    const nearby = direction === -1 ? [...fact.pageLeads].reverse() : fact.pageLeads;
    for (const signature of nearby) {
      if (pages++ >= 4) break;
      if (leads.at(-1)?.signature.asset !== signature.asset) leads.push({ signature, flexible: fact.flexible });
    }
  }
  return leads;
}
function facingScore(previous: OptionFacts, next: OptionFacts) {
  const a = previous.last.candidate.palette, b = next.first.candidate.palette;
  const color = a && b && known(a.luminance) && known(b.luminance) ? 1 - Math.abs(clamp(a.luminance) - clamp(b.luminance)) * .45 : .5;
  const density = 1 - clamp(Math.abs(previous.density - next.density) / 3);
  return .6 * density + .4 * color;
}

function scoreBook(path: readonly OptionFacts[], section: LengthSections, applicable: readonly (keyof Components)[], opportunities: ReadonlyMap<string, number>): EditorialComposition {
  const motifs = new Map<string, number>();
  for (const item of path) addMotifs(motifs, item.dominant);
  const repeated: number[] = [], global: number[] = [], pacing: number[] = [], facing: number[] = [];
  const representation = new Map<string, number>();
  for (const [index, item] of path.entries()) {
    if (item.flexible) {
      for (const [distance, previous] of neighbouringLeads(path, index, -1).entries()) repeated.push((similarity(previous.signature, item.first) ?? .5) * (distance < 2 ? 1 : .6));
      for (const [distance, next] of neighbouringLeads(path, index, 1).entries()) if (!next.flexible) repeated.push((similarity(item.last, next.signature) ?? .5) * (distance < 2 ? 1 : .6));
      if (item.dominant.motif.length) global.push(Math.max(0, motifFrequency(item.dominant, motifs) - 1) / Math.max(1, path.length - 1));
    }
    if (index > 0) {
      const previous = path[index - 1];
      pacing.push(.55 * (1 - recentPenalty(previous, item)) + .45 * clamp(Math.abs(previous.density - item.density) / 2));
      const lastPage = previous.option.pages.at(-1)!, firstPage = item.option.pages[0];
      if (lastPage.side === "left" && firstPage.side === "right") facing.push(facingScore(previous, item));
    }
    for (const [person, exposure] of item.people) representation.set(person, (representation.get(person) ?? 0) + exposure);
  }
  const people = average([...opportunities].map(([person, opportunity]) => clamp((representation.get(person) ?? 0) / Math.max(.5, opportunity * .4))));
  const ends = path.length ? average([photographicQuality(path[0].first.candidate), photographicQuality(path.at(-1)!.last.candidate)]) : .5;
  const components: Components = {
    quality: round(average(path.map(item => item.quality))),
    variety: round(clamp(1 - .60 * average(repeated, .5) - .40 * average(global, .5))),
    pacing: round(.75 * average(pacing) + .25 * ends),
    meaning: round(average(path.map(item => item.meaning))),
    people: round(people), facing: round(average(facing)), stability: round(average(path.map(item => item.stability))),
  };
  const score = 100 * applicable.reduce((sum, key) => sum + components[key] * weights[key], 0) / Math.max(1, applicable.reduce((sum, key) => sum + weights[key], 0));
  const inside = section.prefix + Number(section.closing) + path.reduce((sum, item) => sum + item.option.pageCount, 0);
  const choices = path.map((item, index) => {
    const reasons = [...(item.option.reasonCodes ?? [])];
    const related = [path[index - 1], path[index + 1]].filter((other): other is OptionFacts => Boolean(other));
    if (item.flexible && !item.option.current) {
      const different = related.find(other => (similarity(item.dominant, other.dominant) ?? 1) < .45);
      if (different) reasons.push({ code: "different-neighbour", asset: item.dominant.asset, relatedAsset: different.dominant.asset });
      if (motifFrequency(item.dominant, motifs) / Math.max(1, path.length) < .35) reasons.push({ code: "different-book-motif", asset: item.dominant.asset });
    }
    if (index === 0) reasons.push({ code: "opening", asset: item.first.asset });
    if (index === path.length - 1) reasons.push({ code: "closing", asset: item.last.asset });
    return { ...item.option, reasonCodes: reasons };
  });
  return { choices, inside, exported: inside + Number(section.cover), score: round(score), components, applicable: [...applicable],
    strongWarnings: path.reduce((sum, item) => sum + item.warnings, 0), cropLoss: round(average(path.map(item => item.cropLoss), 0)),
    changedSelections: path.reduce((sum, item) => sum + item.changed, 0), reasonCodes: choices.flatMap(choice => choice.reasonCodes) };
}

type HistoryNode = { previous?: HistoryNode; fact: OptionFacts };
type History = { path?: HistoryNode; count: number; side: PageSide; merit: number; recent: OptionFacts[];
  motifs: Map<string, number>; people: Map<string, number> };
function historyChoices(history: History) {
  const choices: OptionFacts[] = [];
  for (let cursor = history.path; cursor; cursor = cursor.previous) choices.push(cursor.fact);
  return choices.reverse();
}

function incrementalScore(history: History, fact: OptionFacts, index: number) {
  const recent = history.recent.filter(other => fact.flexible || other.flexible);
  const repeat = average(recent.map(other => recentPenalty(other, fact)), .5);
  const concentration = fact.flexible ? clamp(motifFrequency(fact.dominant, history.motifs) / Math.max(index, 1)) : .5;
  const people = average([...fact.people].map(([person, exposure]) => clamp(exposure / Math.max(.25, history.people.get(person) ?? 0))), .5);
  const previous = history.recent.at(-1);
  return 25 * fact.quality + 20 * (1 - .55 * repeat - .45 * concentration) + 15 * (previous ? 1 - recentPenalty(previous, fact) : photographicQuality(fact.first.candidate)) +
    15 * fact.meaning + 10 * people + 10 * (previous ? facingScore(previous, fact) : .5) + 5 * fact.stability - 10 * fact.warnings;
}

function compareCompositions(a: EditorialComposition, b: EditorialComposition) {
  return b.score - a.score || a.strongWarnings - b.strongWarnings || a.cropLoss - b.cropLoss || a.changedSelections - b.changedSelections ||
    a.choices.map(choice => choice.id).join("\0").localeCompare(b.choices.map(choice => choice.id).join("\0"));
}
function sameChoices(a: EditorialComposition, b: EditorialComposition) {
  return a.choices.length === b.choices.length && a.choices.every((choice, index) => choice.id === b.choices[index].id);
}

function considered(counts: readonly number[], baseline: number | undefined, target: number | undefined, budget: number) {
  if (counts.length <= budget) return [...counts];
  const selected = new Set<number>();
  for (let index = 0; index < budget; index++) selected.add(counts[Math.round(index * (counts.length - 1) / (budget - 1))]);
  if (baseline !== undefined && counts.includes(baseline)) selected.add(baseline);
  if (target !== undefined) {
    const lower = counts.filter(count => count <= target).at(-1), higher = counts.find(count => count >= target);
    if (lower !== undefined) selected.add(lower);
    if (higher !== undefined) selected.add(higher);
  }
  return [...selected].sort((a, b) => a - b);
}

function opportunityCounts(prepared: readonly PreparedVisit[]) {
  const opportunities = new Map<string, number>();
  for (const { menu } of prepared) {
    const available = menu.candidates.filter(candidate => !candidate.excluded);
    const best = available.reduce((maximum, candidate) => Math.max(maximum, photographicQuality(candidate)), 0);
    const people = new Set(available.filter(candidate => photographicQuality(candidate) >= best - qualityBand).flatMap(candidate => (candidate.people ?? []).map(normalize).filter(Boolean)));
    for (const person of people) opportunities.set(person, (opportunities.get(person) ?? 0) + 1);
  }
  return opportunities;
}

function detailedGain(plan: EditorialComposition, recommended: EditorialComposition, prepared: readonly PreparedVisit[]) {
  const gains = plan.choices.map((choice, index) => {
    // Reasons are added to a copy of the selected option. Use the immutable
    // recipe ID to find the actual frame summary again.
    const lookup = (selected: EditorialLayoutOption) => prepared[index].byRecipe.get(recipeKey(selected))!;
    const before = lookup(recommended.choices[index]), after = lookup(choice);
    const retained = new Set(before.visible.map(photo => photo.asset));
    const additional = after.visible.filter(photo => !retained.has(photo.asset) && photographicQuality(photo.candidate) >= before.quality - qualityBand &&
      before.visible.every(previous => (similarity(previous.signature, photo.signature) ?? .5) < .75));
    const moments = clamp(additional.length / 2);
    const legibility = clamp(after.legibility - before.legibility + average(after.visible.flatMap(photo => {
      const original = before.visible.find(item => item.asset === photo.asset);
      return original ? [clamp((photo.area - original.area) / Math.max(original.area, photo.area, 1))] : [];
    }), 0));
    const repetition = clamp(after.visible.length > before.visible.length ? 1 - additional.length / (after.visible.length - before.visible.length) : 0);
    const cropLoss = clamp(after.cropLoss - before.cropLoss);
    return .5 * moments + .3 * legibility - .1 * repetition - .1 * cropLoss;
  });
  return round(average(gains, 0));
}

/** Bounded whole-book ranking over actual side-aware geometry. */
export function composeBook(input: { visits: readonly EditorialVisitMenu[]; sections: LengthSections; target?: number;
  baselineCount?: number; budget?: EditorialSearchBudget; validate?: (choices: readonly EditorialLayoutOption[]) => boolean }): EditorialResult {
  const { sections, target, budget = {} } = input;
  const long = input.visits.length >= 100;
  const perCount = Math.max(1, Math.min(24, budget.optionsPerCount ?? (long ? 3 : 8)));
  const prepared = prepare(input.visits, perCount);
  const menus = prepared.map(visit => visit.menu);
  const initialSide = sections.firstSide ?? advanceSide("left", sections.prefix);
  let side = initialSide;
  const baseline: EditorialLayoutOption[] = [];
  for (const visit of prepared) {
    const current = visit.menu.options[side].find(option => option.current);
    if (!current) break;
    baseline.push(current); side = advanceSide(side, current.pageCount);
  }
  const fullBaseline = baseline.length === menus.length && menus.length ? baseline : undefined;
  let reachability = reachableLengths(menus, sections, { shouldStop: budget.shouldStop, fallback: fullBaseline });
  const opportunities = opportunityCounts(prepared);
  const available = menus.flatMap(menu => menu.candidates.filter(candidate => !candidate.excluded));
  const applicable = componentKeys.filter(key => key === "people" ? opportunities.size > 0 : key === "quality" ? available.some(candidate => known(candidate.quality) || known(candidate.moment) || known(candidate.impact) || known(candidate.technicalRisk) || known(candidate.uncertainty)) :
    key === "variety" ? available.some(candidate => candidate.type && candidate.type !== "unknown" || candidate.tags?.length || candidate.vector?.length) :
      key === "stability" ? menus.some(menu => menu.current.length) : true);
  const baselineCount = input.baselineCount ?? (fullBaseline ? sections.prefix + Number(sections.closing) + fullBaseline.reduce((sum, option) => sum + option.pageCount, 0) : undefined);
  const counts = considered(reachability.inside, baselineCount, target, Math.max(2, Math.min(24, budget.consideredCounts ?? (long ? 5 : 12))));
  const beamWidth = Math.max(1, Math.min(32, budget.beamWidth ?? (long ? 3 : 8)));
  const results: EditorialComposition[] = [];
  let failedValidation = false;
  const acceptedCounts = new Set<number>();
  for (const count of counts) {
    const candidates: OptionFacts[][] = [];
    const witness = reachability.witness(count);
    if (witness) candidates.push(witness.map((option, index) => prepared[index].facts.get(option)!));
    if (fullBaseline && baselineCount === count) candidates.push(fullBaseline.map((option, index) => prepared[index].facts.get(option)!));
    if (!budget.shouldStop?.()) {
      let frontier: History[] = [{ count: 0, side: initialSide, merit: 0, recent: [], motifs: new Map(), people: new Map() }];
      const desired = count - sections.prefix - Number(sections.closing);
      for (const [index, visit] of prepared.entries()) {
        if (budget.shouldStop?.()) { frontier = []; break; }
        const next = frontier.flatMap((history, rank) => visit.ranked[history.side].flatMap(fact => {
          const used = history.count + fact.option.pageCount, outgoing = advanceSide(history.side, fact.option.pageCount);
          if (!reachability.canFinish(index + 1, outgoing, desired - used)) return [];
          return [{ history, fact, used, outgoing, rank, merit: history.merit + incrementalScore(history, fact, index) }];
        })).sort((a, b) => b.merit - a.merit || a.rank - b.rank || a.fact.option.id.localeCompare(b.fact.option.id));
        const distinct = new Set<string>();
        frontier = [];
        for (const candidate of next) {
          const key = `${candidate.used}:${candidate.outgoing}:${candidate.fact.dominant.asset}:${candidate.fact.density}:${candidate.history.recent.at(-1)?.dominant.asset ?? ""}`;
          if (distinct.has(key)) continue;
          distinct.add(key);
          const motifs = new Map(candidate.history.motifs), people = new Map(candidate.history.people);
          addMotifs(motifs, candidate.fact.dominant);
          for (const [person, value] of candidate.fact.people) people.set(person, (people.get(person) ?? 0) + value);
          frontier.push({ path: { previous: candidate.history.path, fact: candidate.fact }, count: candidate.used, side: candidate.outgoing, merit: candidate.merit,
            recent: [...candidate.history.recent.slice(-1), candidate.fact], motifs, people });
          if (frontier.length === beamWidth) break;
        }
      }
      candidates.push(...frontier.map(historyChoices).filter(path => path.length === prepared.length));
    }
    const scored: EditorialComposition[] = [];
    const paths = new Map<string, OptionFacts[]>();
    for (const path of candidates) {
      const key = path.map(fact => fact.option.id).join("\0");
      if (paths.has(key) || path.length !== prepared.length) continue;
      paths.set(key, path);
      if (input.validate && !input.validate(path.map(fact => fact.option))) { failedValidation = true; continue; }
      scored.push(scoreBook(path, sections, applicable, opportunities));
    }
    if (!scored.length) continue;
    acceptedCounts.add(count);
    const fewestWarnings = Math.min(...scored.map(plan => plan.strongWarnings));
    const quality = Math.max(...scored.filter(plan => plan.strongWarnings === fewestWarnings).map(plan => plan.components.quality));
    const safe = scored.filter(plan => plan.strongWarnings === fewestWarnings && plan.components.quality >= quality - qualityBand).sort(compareCompositions);
    let winner = safe[0];
    // Bounded repair can change a distant repeated lead while preserving its
    // length, starting side, and all already validated settings.
    let repairedPath = paths.get(winner.choices.map(choice => choice.id).join("\0"))!;
    const repeatCounts = new Map<string, number>();
    for (const fact of repairedPath) addMotifs(repeatCounts, fact.dominant);
    const promising = repairedPath.map((fact, index) => ({ fact, index })).filter(item => item.fact.flexible)
      .sort((a, b) => motifFrequency(b.fact.dominant, repeatCounts) - motifFrequency(a.fact.dominant, repeatCounts) || a.index - b.index);
    let attempts = 0;
    const repairLimit = Math.max(0, Math.min(64, budget.repairAttempts ?? (long ? 6 : 16)));
    let incoming = initialSide;
    const incomingSides = repairedPath.map(fact => { const start = incoming; incoming = advanceSide(incoming, fact.option.pageCount); return start; });
    for (const { index } of promising) {
      const current = repairedPath[index];
      for (const replacement of prepared[index].ranked[incomingSides[index]].filter(fact => fact.option.pageCount === current.option.pageCount &&
        fact !== current && fact.quality >= current.quality - qualityBand && fact.warnings <= current.warnings)) {
        if (attempts++ >= repairLimit || budget.shouldStop?.()) break;
        const trial = [...repairedPath]; trial[index] = replacement;
        if (input.validate && !input.validate(trial.map(fact => fact.option))) { failedValidation = true; continue; }
        const score = scoreBook(trial, sections, applicable, opportunities);
        if (score.components.quality >= quality - qualityBand && score.strongWarnings <= fewestWarnings && compareCompositions(score, winner) < 0) {
          winner = score; repairedPath = trial;
        }
      }
      if (attempts >= repairLimit || budget.shouldStop?.()) break;
    }
    const alternatives = safe.filter(plan => !sameChoices(plan, winner)).slice(0, 2);
    const current = fullBaseline && scored.find(plan => plan.choices.every((choice, index) => choice.id === fullBaseline[index].id));
    if (current && !sameChoices(current, winner) && !alternatives.some(plan => sameChoices(plan, current))) alternatives.push(current);
    results.push(winner, ...alternatives);
  }

  if (failedValidation || input.validate && acceptedCounts.size !== reachability.inside.length) {
    // A rejected full path cannot prove a count is absent. Report only the
    // validated counts when full-scene validation was supplied and failed.
    const observed = reachability.inside.filter(count => acceptedCounts.has(count));
    const earlier = reachability;
    reachability = { ...earlier, inside: observed, exported: observed.map(count => count + Number(sections.cover)), complete: false,
      nearest: count => validPageTarget(count) ? observed.includes(count) ? [count] : [observed.filter(value => value < count).at(-1), observed.find(value => value > count)].filter((value): value is number => value !== undefined) : [],
      witness: count => results.find(plan => plan.inside === count)?.choices ?? null };
  }
  const ordered = [...results].sort(compareCompositions);
  const custom = validPageTarget(target ?? 0) ? ordered.find(plan => plan.inside === target && !ordered.some(other => other.inside === target &&
    (other.strongWarnings < plan.strongWarnings || other.strongWarnings === plan.strongWarnings && other.components.quality > plan.components.quality + qualityBand))) ?? null : null;
  const minimumWarnings = ordered.reduce((minimum, plan) => Math.min(minimum, plan.strongWarnings), Infinity);
  const strongest = ordered.filter(plan => plan.strongWarnings === minimumWarnings).reduce((maximum, plan) => Math.max(maximum, plan.components.quality), 0);
  const best = ordered.find(plan => plan.strongWarnings === minimumWarnings && plan.components.quality >= strongest - qualityBand);
  const equivalent = (plan: EditorialComposition, reference: EditorialComposition) => plan.strongWarnings <= reference.strongWarnings &&
    plan.components.quality >= reference.components.quality - qualityBand && plan.components.meaning >= reference.components.meaning - .12;
  let recommended = best ? ordered.filter(plan => plan.score >= best.score - 2 && equivalent(plan, best) &&
    plan.components.meaning >= best.components.meaning - .04 && plan.components.stability >= best.components.stability - .10)
    .sort((a, b) => a.inside - b.inside || compareCompositions(a, b))[0] ?? best : null;
  const baselinePlan = ordered.find(plan => fullBaseline && plan.choices.every((choice, index) => choice.id === fullBaseline[index].id));
  const hasEditorialEvidence = applicable.includes("quality") || applicable.includes("variety") || applicable.includes("people") || available.some(candidate => candidate.palette);
  if (baselinePlan && (!hasEditorialEvidence || recommended && baselinePlan.inside === recommended.inside &&
    baselinePlan.score >= recommended.score - .25 && equivalent(baselinePlan, recommended))) recommended = baselinePlan;
  const compact = recommended ? ordered.filter(plan => plan.inside <= recommended.inside && plan.score >= recommended.score - 5 && equivalent(plan, recommended))
    .sort((a, b) => a.inside - b.inside || compareCompositions(a, b))[0] ?? recommended : null;
  const detailedCandidates = recommended ? ordered.filter(plan => plan.inside >= recommended.inside && plan.score >= recommended.score - 5 && equivalent(plan, recommended))
    .map(plan => ({ ...plan, gain: detailedGain(plan, recommended, prepared) })).filter(plan => plan.gain > epsilon) : [];
  const detailed = detailedCandidates.sort((a, b) => b.gain! - a.gain! || a.inside - b.inside || compareCompositions(a, b))[0] ?? recommended;
  const status: EditorialResult["status"] = custom || target === undefined && recommended ? "exact" : !reachability.inside.length ? reachability.complete ? "blocked" : "pending" :
    !validPageTarget(target ?? 0) || !reachability.complete ? "options_found" : target! < reachability.inside[0] || target! > reachability.inside.at(-1)! ? "proved_out_of_range" : "proved_gap";
  return { reachability, compact, recommended, detailed, custom, options: ordered, status };
}
