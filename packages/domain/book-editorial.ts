import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BookError } from "@7book/contracts";
import type { Tx } from "@7book/db";
import { bookFormats } from "@7book/book/formats";
import { bookSections, currentVisitRecipe, enumerateVisitLayouts, type BookEnds, type VisitLayoutCache } from "@7book/book/layout";
import type { AssetGeometry, Page, Scene, Story, VisitRecipe } from "@7book/book/types";
import { buildVisitOptions, composeBook, pruneVisitLayouts, type EditorialLayoutOption, type EditorialVisitMenu, type EditorialReasonCode, type EditorialResult } from "@7book/selection/editorial";
import { type Memory, type PickTargetChange, reviewDataMany, orderedFramePicks } from "./memories";
import { curationInputs, savedCurations } from "./curation-state";

export type LengthMode = "current" | "compact" | "recommended" | "detailed" | "custom";
export type PlanSettings = { length_mode: LengthMode; custom_inside_pages: number | null };
export type SavedComposition = {
  input: string;
  policy: number;
  layoutHash: string;
  inside: number;
  exported: number;
  recipes: Record<string, VisitRecipe>;
  reasons?: Record<string, EditorialReasonCode>;
};
export type LengthChoice = { mode: "compact" | "recommended" | "detailed"; inside: number; exported: number; compositionKey?: string };
export type LengthSummary = {
  mode: LengthMode; requested: number | null;
  status: "exact" | "proved_out_of_range" | "proved_gap" | "options_found" | "blocked";
  inside: number; exported: number; choices: LengthChoice[]; alternatives: number[];
  complete: boolean; minimum?: number; maximum?: number; visits: number;
};
type Geometry = AssetGeometry & { memory: string; pinned: boolean };
type EditorialStory<T extends Geometry> = Omit<Story, "photos"> & { photos: T[] };

// Geometry menus are derived only after an authorised read, and the key is
// specific to the project and every actual input. Keep a short, bounded
// process-local cache so rapid targets and the final commit reuse the same work.
const menuCache = new Map<string, { menu: EditorialVisitMenu; expires: number; units: number }>();
let menuCacheUnits = 0;
const menuCacheLimit = 120_000;
const compositionCache = new Map<string, { result: EditorialResult; expires: number }>();

function cachedMenu(key: string) {
  const entry = menuCache.get(key);
  if (!entry) return undefined;
  menuCache.delete(key);
  if (entry.expires < Date.now()) {
    menuCacheUnits -= entry.units;
    return undefined;
  }
  menuCache.set(key, entry);
  return entry.menu;
}
function rememberMenu(key: string, menu: EditorialVisitMenu) {
  const units = (menu.options.left.length + menu.options.right.length) * 8 +
    menu.candidates.reduce((total, candidate) => total + 1 + (candidate.vector?.length ?? 0) / 16, 0);
  if (units > menuCacheLimit / 4) return;
  const previous = menuCache.get(key);
  if (previous) menuCacheUnits -= previous.units;
  menuCache.delete(key);
  while (menuCacheUnits + units > menuCacheLimit && menuCache.size) {
    const oldest = menuCache.keys().next().value!;
    menuCacheUnits -= menuCache.get(oldest)!.units;
    menuCache.delete(oldest);
  }
  menuCache.set(key, { menu, units, expires: Date.now() + 120_000 });
  menuCacheUnits += units;
}

export async function editorialProposal<T extends Geometry>(tx: Tx, input: {
  project: string; stories: EditorialStory<T>[]; candidates: T[];
  settings: PlanSettings; ends: BookEnds; withMap: boolean;
  regions?: Parameters<typeof bookSections>[3];
  cover: string | null; changes: PickTargetChange[]; maxPicks: number; repair?: boolean; signal?: AbortSignal;
  prior: { stories: EditorialStory<T>[]; scene: Scene; ends: BookEnds; withMap: boolean; regions?: Parameters<typeof bookSections>[3] };
}) {
  const { stories, settings, ends, withMap } = input;
  const { rows: memories } = await tx.query<Memory>(`SELECT m.*,m.start_date::text,m.end_date::text
    FROM memory m WHERE m.project=$1 AND m.included ORDER BY m.id`, [input.project]);
  const memoryById = new Map(memories.map(memory => [memory.id, memory]));
  const changes = new Map(input.changes.map(change => [change.memory.id, change]));
  const byMemory = Map.groupBy(input.candidates, photo => photo.memory);
  const conflicts: string[] = [];
  const menus: EditorialVisitMenu[] = [];
  const fingerprints: unknown[] = [];
  const section = bookSections(stories, withMap, ends, input.regions);
  const dimensions = bookFormats[ends.size ?? "legacy"];
  const previous = bookSections(input.prior.stories, input.prior.withMap, input.prior.ends, input.prior.regions);
  const storyIds = stories.map(story=>story.id);
  const reviews = await reviewDataMany(tx,storyIds.map(id=>({id,automatic:Boolean(memoryById.get(id)?.automatic_picks && !input.repair)})));
  const comparisons = await curationInputs(tx,storyIds);
  const saved = await savedCurations(tx,[...comparisons].map(([memory,entry])=>({memory,snapshot:entry.snapshot})));
  const oldStories=new Map(input.prior.stories.map(story=>[story.id,story]));
  const oldPages=new Map<string,Page>();
  for (const page of input.prior.scene.pages) if(page.memory&&!oldPages.has(page.memory))oldPages.set(page.memory,page);
  for (const story of stories) {
    input.signal?.throwIfAborted();
    const memory = memoryById.get(story.id);
    if (!memory) throw new BookError("PREVIEW_CHANGED", "This visit changed. Refresh the preview.", 409);
    const review = reviews.get(memory.id)!;
    const existing = changes.get(story.id);
    const picks = existing?.picks ?? review.picks;
    const hero = existing?.hero ?? memory.hero;
    const limit = Math.min(input.maxPicks, memory.pick_limit_override ?? input.maxPicks);
    const available = new Map((byMemory.get(story.id) ?? []).map(photo => [photo.id, photo]));
    const required = review.picks.filter(pick => {
      const photo = available.get(pick.asset);
      return input.repair || !memory.automatic_picks || pick.pinned || pick.asset === input.cover ||
        memory.frame_order?.includes(pick.asset) || Boolean(photo && (photo.cropZoom !== 1 && photo.cropZoom !== undefined ||
          photo.focalX !== .5 || photo.focalY !== .5 || photo.note));
    });
    if (required.length > limit || required.some(pick => !available.has(pick.asset))) {
      conflicts.push(`“${story.title}” has a saved photo choice that needs attention. Choose a compatible maximum.`);
      continue;
    }
    if (!picks.length || memory.place_pick_conflict) {
      conflicts.push(`“${story.title}” needs an available photo on its pages.`);
      continue;
    }
    const candidates = review.candidates.filter(candidate => available.has(candidate.id)).map(candidate => {
      const photo = available.get(candidate.id);
      const compatible = photo && "score" in photo && typeof photo.score === "number";
      const assessment = review.photos.find(item => item.id === candidate.id)?.assessment;
      const ordinal = assessment as (typeof assessment & { axes?: { impact?: { grade: number }; timing?: { grade: number }; technical?: { grade: number } } });
      const grade = (value: unknown, maximum: number) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maximum
        ? value / maximum : undefined;
      const impact = grade(ordinal?.axes?.impact?.grade, 4) ?? grade(assessment?.dimensions?.impact, 10);
      const moment = grade(ordinal?.axes?.timing?.grade, 4) ?? grade(assessment?.dimensions?.moment, 10);
      const technical = grade(ordinal?.axes?.technical?.grade, 4) ?? grade(assessment?.dimensions?.technical, 10);
      const technicalRisk = assessment ? Math.max(technical === undefined ? 0 : 1-technical,
        Math.min(1, (assessment.technicalFlags?.length ?? 0) / 4)) : undefined;
      const uncertainty = assessment?.uncertainty === "low" ? 0 : assessment?.uncertainty === "medium" ? .5 : assessment?.uncertainty === "high" ? 1 : undefined;
      return { ...candidate, excluded: candidate.excluded || !photo, quality: compatible ? photo.score! / 100 : null,
        type: compatible ? candidate.type : undefined, tags: compatible ? candidate.tags : undefined,
        aspect: photo ? photo.width / photo.height : undefined, impact, moment, technicalRisk, uncertainty };
    });
    const priorStory = oldStories.get(story.id);
    const priorPage = oldPages.get(story.id);
    const fixedParts = memory.frame_order?.length && priorStory && priorPage
      ? currentVisitRecipe({ ...priorStory, paperStyle: input.prior.ends.paperStyle, pageLayout: input.prior.ends.pageLayout,
          captions: input.prior.ends.captions, captionYear: previous.captionYear },
        bookFormats[input.prior.ends.size ?? "legacy"], priorPage.side, priorPage.number).parts.filter(part =>
          part.assets.some(asset => memory.frame_order!.includes(asset)) && part.assets.every(asset => available.has(asset))) : [];
    const cache = comparisons.get(story.id)!;
    const scores = saved.get(story.id);
    const facts = [story.id, memory.revision, memory.membership_revision, memory.selection_revision, memory.stack_revision,
      story, candidates, review.overrides, required, picks, hero, fixedParts, cache.snapshot, scores && [...scores]];
    fingerprints.push([facts, [...available.values()], limit]);
    const menuKey = createHash("sha256").update(JSON.stringify([input.project, input.repair ?? false, ends, section.captionYear, facts,
      [...available.values()], limit, stories.length > 100])).digest("hex");
    const cached = cachedMenu(menuKey);
    if (cached) { menus.push(cached); continue; }
    const alternatives = buildVisitOptions({ id: story.id, current: picks, hero, required, frameOrder: memory.frame_order,
      limit, candidates, overrides: review.overrides, curation: scores, reviewed: input.repair || !memory.automatic_picks,
      protectHero: Boolean(hero && required.some(pick => pick.asset === hero)) }, stories.length > 100 ? { setsPerCount: 3, candidateLimit: 24 } : undefined);
    const options: Record<Page["side"], EditorialLayoutOption[]> = { left: [], right: [] };
    const layoutCache: VisitLayoutCache = new Map();
    for (const variant of alternatives.variants) {
      input.signal?.throwIfAborted();
      const ordered = orderedFramePicks(variant.picks, memory.frame_order);
      const photos = ordered.flatMap(pick => {
        const photo = available.get(pick.asset);
        return photo ? [{ ...photo, pinned: pick.pinned }] : [];
      });
      if (photos.length !== ordered.length) continue;
      const candidateStory: Story = { ...story, photos, hero: variant.hero, recipe: variant.current ? story.recipe : undefined,
        photoFit: ends.photoFit, pageLayout: ends.pageLayout, paperStyle: ends.paperStyle, captions: ends.captions, captionYear: section.captionYear };
      for (const side of ["left", "right"] as const) {
        for (const [index, option] of enumerateVisitLayouts(candidateStory, dimensions, side, undefined, layoutCache).entries()) {
          // Repair may reflow a changed visit, but an unaffected saved layout
          // is a hard constraint. If its side becomes infeasible, offer an
          // explicit settings preview rather than redesigning that visit.
          const unchanged = input.repair && story.recipe && story.recipe.photos.length === photos.length &&
            story.recipe.photos.every((id, index) => id === photos[index].id);
          if (unchanged && !isDeepStrictEqual(option.recipe.parts, story.recipe!.parts)) continue;
          if (fixedParts.some(part => !option.recipe.parts.some(candidate => isDeepStrictEqual(part, candidate)))) continue;
          options[side].push({ ...option, id: variant.id + ":" + JSON.stringify(option.recipe), picks: ordered,
            hero: variant.hero, current: variant.current && (story.recipe ? isDeepStrictEqual(story.recipe, option.recipe) : index === 0), protected: variant.protected, protectedAssets: variant.protectedAssets, reasonCodes: variant.reasonCodes });
        }
      }
    }
    if (!options.left.length && !options.right.length) conflicts.push(`“${story.title}” has no compatible layout.`);
    const menu = pruneVisitLayouts({ id: story.id, candidates, current: picks, options, complete: alternatives.complete }, stories.length > 100 ? 4 : 8);
    menus.push(menu);
    if (options.left.length || options.right.length) rememberMenu(menuKey, menu);
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([input.project, settings, ends, section, input.repair ?? false, fingerprints])).digest("hex");
  if (conflicts.length || !menus.length) return { conflicts, fingerprint, result: undefined, lowerBound: section.prefix + section.closing + stories.length };
  const cachedResult = compositionCache.get(fingerprint);
  const result = cachedResult && cachedResult.expires >= Date.now() ? cachedResult.result : composeBook({ visits: menus, sections: section,
    target: settings.length_mode === "custom" ? settings.custom_inside_pages ?? undefined : undefined, budget: { shouldStop: () => Boolean(input.signal?.aborted) } });
  input.signal?.throwIfAborted();
  // A bounded exact-input cache also avoids repeating the creative search
  // inside the final transaction. The canonical scene and rights are still
  // rebuilt from fresh data for every proposal and every commit.
  if (menus.length <= 200) {
    compositionCache.delete(fingerprint);
    while (compositionCache.size >= 4) compositionCache.delete(compositionCache.keys().next().value!);
    compositionCache.set(fingerprint, { result, expires: Date.now() + 120_000 });
  }
  return { conflicts, fingerprint, result, memories: memoryById, byMemory, lowerBound: section.prefix + section.closing + stories.length };
}

const editorialReasons: Partial<Record<EditorialReasonCode, string>> = {
  protected: "A photo you chose to keep",
  quality: "A strong photo from this visit",
  "different-view": "A different view of this visit",
  "different-moment": "Another moment from this visit",
  "different-neighbour": "A different view from the previous page",
  "different-book-motif": "A different view from other pages in the book",
  legibility: "More room for this photo",
  opening: "A strong opening photo",
  closing: "A strong closing photo",
};
export async function photoEditorialReason(tx: Pick<import("@7book/db").Tx, "query">, owner: string, project: string, asset: string) {
  const { rows: [reason] } = await tx.query<{ code: EditorialReasonCode | null }>(`SELECT p.book_composition->'reasons'->>($3::text) AS code
    FROM project p JOIN selection_item s ON s.asset=$3::uuid JOIN memory m ON m.id=s.memory AND m.project=p.id AND m.included
    JOIN visible_memory_asset ma ON ma.memory=m.id AND ma.asset=s.asset
    WHERE p.id=$2 AND p.owner=$1 AND p.archived_at IS NULL AND NOT p.historical_archive
      AND p.book_composition->'recipes'->(m.id::text)->'photos' ? ($3::text)`, [owner, project, asset]);
  return reason?.code && editorialReasons[reason.code] || null;
}
