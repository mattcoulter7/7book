import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, readableEditorialVersions, legacyEditorialVersion, legacyRubric, rubric } from "@7book/ai/editorial";
import { BookError, id, revision } from "@7book/contracts";
import { rememberedName } from "@7book/contracts/memory-name";
import type { PhotoTransform } from "@7book/contracts/photo-edit";
import { pool, transaction, type Tx } from "@7book/db";
import { bookPageCounts, layoutBook, resolutionWarnings, type BookEnds } from "../../packages/book/layout";
import { estimateBookPdf, pdfMegabyte } from "../../packages/book/pdf-size";
import { bookFormats, bookSize, isBookSize, type BookSize } from "../../packages/book/formats";
import { sceneFontHashes } from "../../packages/book/fonts";
import { mapRegions } from "../../packages/book/map-source";
import type { AssetGeometry, Story, Scene } from "../../packages/book/types";
import { bookOccurrences, resolveOccurrence } from "../../packages/book/occurrences";
import { lockProject, planBookPickTarget, applyBookPickTarget, touchBook, refreshPlaceDayPicks } from "./memories";
import { captureBoardChange, saveBoardChange, type BoardBefore } from "./board-history";
import { hosted, takeHostedUsage } from "./credits";
import { memoryEvidence, orderMemories, type MemoryOrder, type MemoryPosition } from "./memory-order";
import { addBookMapArtwork } from "./book-map-artwork";
import { audienceCoverPhotos, bookAudienceOptions } from "./book-audience";
import { effectivePhotoPlacement, placeDayKey, auditPlaceDayMemories, rememberEditorialIntent } from "./place-day";
import { contextPublicationPending } from "./context-backfill";
import { contextEpoch, lockOwnerContext } from "./context-epoch";
import { editableProjectOwner } from "./sharing";
import { editorialPolicyVersion } from "@7book/selection/editorial";
import { editorialProposal, type LengthSummary, type LengthMode, type SavedComposition } from "./book-editorial";
import { openBookProposal, sealBookProposal } from "./book-proposal";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";

export const bookSettingsSchema = z.object({ size: z.custom<BookSize>(isBookSize), photo_fit: z.enum(["fill", "fit"]),
  pick_count: z.number().int().min(1).max(7), map: z.boolean(), include_cover: z.boolean(), include_closing: z.boolean(),
  page_layout: z.enum(["auto", "single"]), cover_color: z.enum(["paper", "plum", "butter", "coral"]),
  captions: z.boolean(), paper_style: z.enum(["warm", "tinted"]),
  length_mode: z.enum(["current", "compact", "recommended", "detailed", "custom"]).optional(),
  custom_inside_pages: z.number().int().min(1).max(100000).nullable().optional(), audience: z.array(z.string().min(1).max(160)).max(20).optional() });
export type BookSettings = z.infer<typeof bookSettingsSchema>;
type Book = Omit<BookSettings, "audience" | "length_mode" | "custom_inside_pages"> & { id: string; owner: string; title: string; revision: number; conversion_draft: boolean; memory_order: MemoryOrder; pdf_limit_mb: number | null;
  cover_asset: string | null; cover_focal_x: number; cover_focal_y: number; audience: string[];
  length_mode: LengthMode; custom_inside_pages: number | null; book_composition: SavedComposition | null; editorial_pending: boolean };
type Selection = AssetGeometry & { memory: string; score: number | null; embedding: boolean; ratingKind: string | null; uncertainty: string | null; pinned: boolean };
const focal = z.number().min(0).max(1);
export const bookSettingsPreviewSchema = z.object({ revision, settings: bookSettingsSchema, asset: id.optional(), page: z.number().int().positive().optional(),
  side: z.enum(["left", "right"]).optional(), role: z.enum(["cover", "interior"]).optional() });
export const bookAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("settingsApply"), revision, request: id, settings: bookSettingsSchema, proposalHash: z.string().regex(/^\d{13}\.[a-f0-9]{64}\.[a-f0-9]{64}$/u) }),
  z.object({ op: z.literal("settingsUndo"), revision, change: id }),
  z.object({ op: z.literal("size"), revision, size: z.custom<BookSize>(isBookSize) }),
  z.object({ op: z.literal("pdfLimit"), revision, megabytes: z.number().int().min(1).max(10000).nullable() }),
  z.object({ op: z.literal("photo_fit"), revision, fit: z.enum(["fill", "fit"]) }),
  z.object({ op: z.literal("pick_count"), revision, count: z.number().int().min(1).max(7) }),
  z.object({ op: z.literal("map"), revision, enabled: z.boolean() }),
  z.object({ op: z.literal("include_cover"), revision, enabled: z.boolean() }),
  z.object({ op: z.literal("include_closing"), revision, enabled: z.boolean() }),
  z.object({ op: z.literal("audience"), revision, audience: z.array(z.string().min(1).max(160)).max(20) }),
  z.object({ op: z.literal("cover"), revision, asset: id.nullable(), x: focal.default(0.5), y: focal.default(0.5) }),
  z.object({ op: z.literal("export"), revision, request: id, manualReview: z.boolean(), acceptResolution: z.boolean(), expectedCover: id.nullable(),
    expectedPreview: z.string().regex(/^[a-f0-9]{64}$/u).optional() }),
  z.object({ op: z.literal("retryExport"), job: id }),
]);

export function suggestCover<T extends AssetGeometry & { score: number | null; ratingKind?: string | null; uncertainty?: string | null }>(
  photos: T[], heroes: (string | null)[], size: BookSize = "legacy") {
  const { width, height } = bookFormats[size];
  const ratio = width / (height * .8);
  const suitability = (p: T) => Math.min(p.width / p.height / ratio, ratio / (p.width / p.height));
  const rated = photos.filter((photo) => photo.score !== null).sort((a, b) =>
    b.score! - a.score! || suitability(b) - suitability(a));
  return rated[0] ?? photos.find((photo) => photo.id === heroes.find(Boolean)) ?? photos[0];
}

function currentBookSettings(book: Book): BookSettings {
  const { size, photo_fit, pick_count, map, include_cover, include_closing, page_layout, cover_color, captions, paper_style, audience, length_mode, custom_inside_pages } = book;
  return { size, photo_fit, pick_count, map, include_cover, include_closing, page_layout, cover_color, captions, paper_style, audience, length_mode, custom_inside_pages };
}

async function loadBook(tx: Tx, viewer: string, project: string, shared: "view" | "edit" | null = null, includeSequence = true) {
  const { rows: [book] } = await tx.query<Book>(`SELECT id,owner,title,revision,conversion_draft,map,include_cover,include_closing,cover_asset,cover_focal_x,cover_focal_y,memory_order,photo_fit,pick_count,size,audience,pdf_limit_mb,page_layout,cover_color,captions,paper_style,length_mode,custom_inside_pages,book_composition,editorial_pending
    FROM project p WHERE id=$1 AND NOT historical_archive AND NOT conversion_draft AND ($3::text IS NULL AND owner=$2 OR $3 IS NOT NULL AND NOT p.library_import AND NOT p.conversion_draft AND p.archived_at IS NULL
      AND EXISTS(SELECT 1 FROM project_share s WHERE s.project=p.id AND s.viewer=$2 AND ($3='view' OR s.role='edit'))
      AND EXISTS(SELECT 1 FROM app_profile a WHERE a.id=p.owner AND a.enabled))`, [project, viewer, shared]);
  if (!book) return null;
  book.size = bookSize(book.size);
  const { rows: memories } = await tx.query<MemoryPosition & Pick<Story, "title" | "accent" | "hero" | "note">
    & { title_manual: boolean; revision: number; included: boolean; place_source: string | null; photo_count:number }>(`SELECT
    m.id,m.title,m.title_manual,m.revision,m.included,location,accent,hero,start_date::text,end_date::text,date_confirmed,position,m.latitude,m.longitude,location_confirmed,
    m.place_regions,m.google_place_id,m.place_identity,m.place_id,canonical.source AS place_source,CASE WHEN m.note_printable THEN m.context_note END AS note,
    (SELECT count(*)::int FROM visible_memory_asset ma WHERE ma.memory=m.id) AS photo_count
    FROM memory m LEFT JOIN place canonical ON canonical.id=m.place_id WHERE m.project=$1
    AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)`, [project]);
  const ordered = orderMemories(memories, await memoryEvidence(tx, project), book.memory_order);
  const selected = await selectionGeometry(tx, book);
  const grouped = Map.groupBy(selected, (photo) => photo.memory);
  const published = ordered.filter(({ memory }) => memory.included);
  const stories = published.map(({ memory, day, end, location, place, places, destinations, googlePlaceId }) => ({
    id: memory.id, title: (memory.title_manual ? memory.title : location || rememberedName(memory.title)) || day || "Undated memory",
    captionTitle: memory.title_manual ? memory.title : !location ? rememberedName(memory.title) : undefined,
    description: "", note: memory.note,
    chapter: null,
    accent: memory.accent, hero: memory.hero, location,
    dates: day && end && day !== end ? day + " – " + end : day ?? "",
    placeAttribution: memory.place_source === "osm" ? "© OpenStreetMap contributors" : memory.place_source === "overture" ? "Overture Maps Foundation"
      : memory.place_source === "geoapify" ? "© Geoapify · © OpenStreetMap contributors" : undefined,
    coordinates: place, destinations, googlePlaceId, places: memory.location_confirmed && place
      ? [{ ...place, name: memory.location || null, photos: 0 }, ...places].reduce<typeof places>((all, item) => {
        const same = all.find((saved) => Math.abs(saved.latitude - item.latitude) < .0005 &&
          Math.abs(saved.longitude - item.longitude) < .0005 && (!item.name || !saved.name || item.name === saved.name));
        if (same) same.photos += item.photos;
        else all.push({ regions: [], ...item });
        return all;
      }, []) : places,
    photos: grouped.get(memory.id) ?? [], photoFit: book.photo_fit,
    recipe: book.book_composition?.recipes[memory.id],
  }));
  const photos = stories.flatMap((story) => story.photos);
  const coverPhotos = book.audience.length ? await audienceCoverPhotos(tx, book.owner, project, book.audience)
    : [...photos].sort((left, right) => (right.score ?? -1) - (left.score ?? -1));
  const suggested = suggestCover(coverPhotos, stories.map((memory) => memory.hero), book.size);
  const override = coverPhotos.find((photo) => photo.id === book.cover_asset);
  const cover = book.include_cover ? (override ? { ...override, focalX: book.cover_focal_x, focalY: book.cover_focal_y } : suggested) : undefined;
  const memoryRevisions = Object.fromEntries(published.map(({ memory }) => [memory.id, memory.revision]));
  const visits = ordered.map(({ memory, day, location }) => ({ id: memory.id, placeId: memory.place_id ?? null,
    title: location || rememberedName(memory.title) || day || "Undated memory", day, included: memory.included, photoCount:memory.photo_count }));
  const { rows: sequence } = shared === "view" || !includeSequence ? { rows: [] as { asset: string; memory: string }[] } : await tx.query<{ asset: string; memory: string }>(`SELECT ma.asset,ma.memory
    FROM visible_memory_asset ma JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset
    JOIN asset a ON a.id=ma.asset AND a.owner=$2 AND NOT a.original_missing
    WHERE ma.project=$1 ORDER BY ma.memory,pa.board_position NULLS LAST,pa.imported_at,ma.asset`, [project, book.owner]);
  const byVisit = Map.groupBy(sequence, item => item.memory);
  const photoSequence = ordered.flatMap(({ memory }) => byVisit.get(memory.id) ?? []);
  return { book, stories, photos, cover, coverPhotos, memoryRevisions, visits, photoSequence, invalidCover: Boolean(book.include_cover && book.cover_asset && !override) };
}

async function selectionGeometry(tx: Tx, book: Book, alternatives = false) {
  return (await tx.query<Selection>(`SELECT a.id,a.width,a.height,a.name AS alt,m.id AS memory,coalesce(s.pinned,false) AS pinned,
    CASE WHEN a.note_printable THEN a.context_note END AS note,
    ma.focal_x AS "focalX",ma.focal_y AS "focalY",ma.crop_zoom AS "cropZoom",(aa.result->>'score')::int AS score,
    aa.kind AS "ratingKind",aa.result->>'uncertainty' AS uncertainty,
    EXISTS (SELECT 1 FROM asset_embedding ae WHERE ae.asset=a.id AND ae.preprocess_version=$5 AND ae.input_checksum=d.checksum AND ae.space=$6) AS embedding
    FROM memory m JOIN memory_asset ma ON ma.memory=m.id AND NOT ma.excluded
    JOIN project_asset pa ON pa.project=m.project AND pa.asset=ma.asset AND pa.included
    JOIN asset a ON a.id=ma.asset AND a.owner=$2 AND a.state='ready' AND a.deleted_at IS NULL AND NOT a.original_missing AND a.processing_canceled_at IS NULL
    LEFT JOIN selection_item s ON s.memory=m.id AND s.asset=a.id
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$5
    LEFT JOIN LATERAL (SELECT result,kind FROM asset_analysis r WHERE r.asset=a.id AND r.input_checksum=d.checksum
      AND ((r.kind=$3 AND r.version=ANY($9::text[])) OR (r.kind=$7 AND r.version=$8))
      ORDER BY (r.version=$4) DESC,(r.kind=$3) DESC,array_position($9::text[],r.version),r.created_at DESC LIMIT 1) aa ON true
    WHERE m.project=$1 AND m.included AND ($10 OR (m.selection_accepted AND s.asset IS NOT NULL))
    ORDER BY m.id,s.position NULLS LAST,a.id`, [book.id, book.owner, rubric, editorialVersion, lock.preprocessingVersion,
      embeddingSpace, legacyRubric, legacyEditorialVersion, readableEditorialVersions, alternatives])).rows;
}

function bookEnds(book: Book, recipeFallback = false): BookEnds {
  return { cover: book.include_cover, closing: book.include_closing, photoFit: book.photo_fit, size: book.size,
    pageLayout: book.page_layout, paperStyle: book.paper_style, coverColor: book.cover_color, captions: book.captions, recipeFallback };
}
async function sceneForBook({ book, stories, cover }: NonNullable<Awaited<ReturnType<typeof loadBook>>>, strict: boolean, requireRecipe = false) {
  return layoutBook(book.title, book.revision, stories, book.map, strict, cover, book.map ? await mapRegions() : undefined,
    bookEnds(book, !requireRecipe));
}

type LoadedBook = NonNullable<Awaited<ReturnType<typeof loadBook>>>;

async function planBookSettings(tx: Tx, actor: string, data: LoadedBook, proposed: BookSettings, repair = false, signal?: AbortSignal) {
  if (actor !== data.book.owner && proposed.audience !== undefined) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const audience = proposed.audience === undefined ? data.book.audience : [...new Set(proposed.audience)];
  if (proposed.audience !== undefined) {
    const previous = new Set(data.book.audience);
    const options = new Set((await bookAudienceOptions(tx, data.book.owner, data.book.id)).map(({ key }) => key));
    if (audience.some(key => !previous.has(key) && !options.has(key))) throw new BookError("AUDIENCE_CHANGED", "Someone in this list is no longer available.", 409);
  }
  const length_mode = proposed.length_mode ?? data.book.length_mode;
  const custom_inside_pages = length_mode === "custom" ? proposed.custom_inside_pages ?? data.book.custom_inside_pages : null;
  if (length_mode === "custom" && !custom_inside_pages)
    throw new BookError("INVALID_LENGTH", "Enter 1 or more whole pages.", 400);
  const settings = { ...proposed, audience, length_mode, custom_inside_pages };
  const book = { ...data.book, ...settings };
  const target: Awaited<ReturnType<typeof planBookPickTarget>> = book.pick_count === data.book.pick_count ? { changes: [], conflicts: [] }
    : await planBookPickTarget(tx, book.id, book.pick_count, book.cover_asset);
  const byMemory = new Map(target.changes.map(change => [change.memory.id, change]));
  const geometry = proposed.length_mode !== undefined || target.changes.some(change => change.selectionChanged) ? await selectionGeometry(tx, book, true) : [];
  const alternatives = Map.groupBy(geometry, photo => photo.memory);
  let stories = data.stories.map(story => {
    const change = byMemory.get(story.id);
    if (!change?.selectionChanged) return { ...story, photoFit: book.photo_fit };
    const available = new Map((alternatives.get(story.id) ?? []).map(photo => [photo.id, photo]));
    const photos = change.picks.flatMap(pick => {
      const photo = available.get(pick.asset);
      return photo ? [{ ...photo, pinned: pick.pinned }] : [];
    });
    if (photos.length !== change.picks.length) target.conflicts.push(`“${story.title}” has a photo that is no longer available.`);
    return { ...story, photos, hero: change.hero, photoFit: book.photo_fit, recipe: undefined };
  });
  const originalScene = await sceneForBook(data, false);
  const unchanged = !repair && Boolean(data.book.book_composition) &&
    isDeepStrictEqual(bookSettingsSchema.parse(currentBookSettings(data.book)), bookSettingsSchema.parse(settings)) &&
    (length_mode !== "custom" || bookPageCounts(originalScene).inside === custom_inside_pages);
  let length: LengthSummary | undefined;
  let composition = book.book_composition;
  let requireRecipe = false;
  if (proposed.length_mode !== undefined && !target.conflicts.length && stories.length) {
    const planning = await editorialProposal(tx, { project: book.id, stories, candidates: geometry,
      settings: { length_mode, custom_inside_pages }, ends: bookEnds(book), withMap: book.map,
      regions: book.map ? await mapRegions() : undefined, cover: book.cover_asset, changes: target.changes, maxPicks: book.pick_count, repair, signal,
      prior: { stories: data.stories, scene: originalScene, ends: bookEnds(data.book), withMap: data.book.map,
        regions: data.book.map ? await mapRegions() : undefined } });
    const solved = planning.result;
    const choices = solved ? (["compact", "recommended", "detailed"] as const).flatMap(mode => {
      const choice = solved[mode];
      return choice ? [{ mode, inside: choice.inside, exported: choice.exported, compositionKey: createHash("sha256").update(JSON.stringify(choice.choices.map(option => [option.picks, option.hero, option.recipe]))).digest("hex") }] : [];
    }) : [];
    const selected = unchanged || length_mode === "current" ? undefined : length_mode === "custom" ? solved?.custom : solved?.[length_mode];
    if (unchanged && length_mode !== "current" && length_mode !== "custom") {
      const counts = bookPageCounts(originalScene);
      const existing = choices.find(choice => choice.mode === length_mode);
      const actual = { mode: length_mode, inside: counts.inside, exported: counts.exported,
        compositionKey: createHash("sha256").update(JSON.stringify(data.stories.map(story=>[
          story.photos.map(photo=>({asset:photo.id,pinned:photo.pinned})),story.hero,story.recipe]))).digest("hex") };
      if (existing) Object.assign(existing,actual); else choices.push(actual);
    }
    length = { mode: length_mode, requested: custom_inside_pages, status: selected || unchanged || length_mode === "current" ? "exact" : "blocked",
      inside: 0, exported: 0, choices, alternatives: [], complete: Boolean(solved?.reachability.complete), visits: stories.length };
    if (solved && custom_inside_pages) {
      length.alternatives = solved.reachability.nearest(custom_inside_pages);
      if (unchanged) length.alternatives = [custom_inside_pages];
      else if (!selected) {
        const inside = solved.reachability.inside;
        length.status = custom_inside_pages < planning.lowerBound ? "proved_out_of_range" :
          !length.complete ? "options_found" : custom_inside_pages < (inside[0] ?? Infinity) ||
          custom_inside_pages > (inside.at(-1) ?? -Infinity) ? "proved_out_of_range" : "proved_gap";
      }
    }
    if (solved?.reachability.complete && solved.reachability.inside.length) {
      length.minimum = solved.reachability.inside[0];
      length.maximum = solved.reachability.inside.at(-1);
    } else if (custom_inside_pages && custom_inside_pages < planning.lowerBound) {
      length.minimum = planning.lowerBound;
    }
    if (length_mode !== "current" && !unchanged) {
      if (!selected || !planning.memories || !planning.byMemory) {
        target.conflicts.push(...planning.conflicts);
        if (!target.conflicts.length) target.conflicts.push(length.alternatives.length
          ? "Choose an available book length." : "A compatible book length could not be found. Keep your current layout.");
      } else {
        const winners = new Map(stories.map((story, index) => [story.id, selected.choices[index]]));
        const savedRecipes: SavedComposition["recipes"] = {};
        const reasons: NonNullable<SavedComposition["reasons"]> = {};
        stories = stories.map(story => {
          const option = winners.get(story.id);
          const memory = planning.memories!.get(story.id)!;
          if (!option) throw new BookError("PREVIEW_CHANGED", "The book changed. Refresh the preview.", 409);
          const available = new Map((planning.byMemory!.get(story.id) ?? []).map(photo => [photo.id, photo]));
          const photos = option.picks.map(pick => ({ ...available.get(pick.asset)!, pinned: pick.pinned }));
          if (photos.some(photo => !photo.id)) throw new BookError("PREVIEW_CHANGED", "A chosen photo is no longer available.", 409);
          const original = data.stories.find(item => item.id === story.id)!;
          const same = original.hero === option.hero && original.photos.length === photos.length &&
            original.photos.every((photo, index) => photo.id === photos[index].id && photo.pinned === photos[index].pinned);
          const existing = byMemory.get(story.id);
          if (!same || existing) byMemory.set(story.id, {
            memory, count: Math.min(book.pick_count, memory.pick_limit_override ?? book.pick_count), picks: option.picks,
            hero: option.hero, selectionChanged: !same,
          });
          savedRecipes[story.id] = option.recipe;
          for (const reason of option.reasonCodes ?? []) if (reason.asset && option.picks.some(pick => pick.asset === reason.asset)) reasons[reason.asset] = reason.code;
          return { ...story, photos, hero: option.hero, recipe: option.recipe };
        });
        target.changes = [...byMemory.values()];
        composition = { input: planning.fingerprint, policy: editorialPolicyVersion, layoutHash: "", inside: selected.inside, exported: selected.exported, recipes: savedRecipes, reasons };
        requireRecipe = true;
        length.inside = selected.inside;
        length.exported = selected.exported;
      }
    }
  }
  book.book_composition = composition;
  const photos = stories.flatMap(story => story.photos);
  const coverPhotos = audience.length ? await audienceCoverPhotos(tx, book.owner, book.id, audience) : [...photos].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const override = coverPhotos.find(photo => photo.id === book.cover_asset);
  const invalidCover = Boolean(book.include_cover && book.cover_asset && !override);
  if (invalidCover && !data.invalidCover) target.conflicts.push("This change would remove your saved cover photo. Choose another cover first.");
  const cover = book.include_cover ? override ? { ...override, focalX: book.cover_focal_x, focalY: book.cover_focal_y }
    : suggestCover(coverPhotos, stories.map(story => story.hero), book.size) : undefined;
  const planned = { ...data, book, stories, photos, coverPhotos, cover, invalidCover };
  const preflight = await checkBook(tx, planned);
  try {
    const strict = await sceneForBook(planned, true, requireRecipe);
    if (requireRecipe && length && (bookPageCounts(strict).inside !== length.inside || bookPageCounts(strict).exported !== length.exported))
      throw new BookError("PREVIEW_CHANGED", "The planned pages changed. Refresh the preview.", 409);
  }
  catch (error) {
    if (!(error instanceof BookError)) throw error;
    target.conflicts.push(error.message);
  }
  if (requireRecipe && composition) {
    composition.layoutHash = sceneHash({ ...preflight.scene, revision: 0 });
  }
  const proposalHash = createHash("sha256").update(JSON.stringify({ project: book.id, actor, revision: book.revision,
    epoch: await contextEpoch(tx, book.owner), settings, memoryRevisions: data.memoryRevisions,
    picked: target.changes.map(change => [change.memory.id, change.memory.revision, change.count, change.picks, change.hero]),
    scene: printScene(preflight.scene), composition, conflicts: target.conflicts })).digest("hex");
  const before = new Set(data.photos.map(photo => photo.id));
  const after = new Set(photos.map(photo => photo.id));
  const counts = bookPageCounts(preflight.scene);
  length ??= { mode: length_mode, requested: custom_inside_pages, status: "exact", inside: counts.inside, exported: counts.exported,
    choices: [], alternatives: [], complete: false, visits: stories.length };
  if (!requireRecipe) { length.inside = counts.inside; length.exported = counts.exported; }
  length.visits = new Set(preflight.scene.pages.filter(page => page.memory && page.frames.length).map(page => page.memory)).size;
  if (target.conflicts.length && length.status === "exact") length.status = "blocked";
  const changedSpreads = [...new Set(Array.from({ length: Math.max(originalScene.pages.length, preflight.scene.pages.length) }, (_, index) => {
    const previous = originalScene.pages[index], proposedPage = preflight.scene.pages[index];
    if (isDeepStrictEqual(previous, proposedPage)) return null;
    const page = proposedPage ?? previous;
    return page.side === "left" || page.number === 1 ? page.number : page.number - 1;
  }).filter((page): page is number => page !== null))];
  return { planned, settings, target, preflight, proposalHash, composition, length, changedSpreads,
    removedPhotos: [...before].filter(asset => !after.has(asset)).length,
    addedPhotos: [...after].filter(asset => !before.has(asset)).length };
}

/** All staged choices use the same real, read-only composition. The actor and
 * actual inputs are bound to the proposal hash, including consent revisions. */
export async function readBookSettingsPreview(actor: string, project: string, input: z.infer<typeof bookSettingsPreviewSchema>, signal?: AbortSignal) {
  return transaction(async tx => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, actor, project) ?? (await editableProjectOwner(tx, actor, project) ? await loadBook(tx, actor, project, "edit") : null);
    if (!data || !(await tx.query("SELECT 1 FROM project WHERE id=$1 AND archived_at IS NULL AND NOT library_import", [project])).rowCount)
      throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    if (data.book.revision !== input.revision) throw new BookError("PREVIEW_CHANGED", "This book changed. Refresh the preview.", 409);
    const proposal = await planBookSettings(tx, actor, data, bookSettingsSchema.parse(input.settings), false, signal);
    const { scene, issues, warnings, blocked } = proposal.preflight;
    const selected = input.asset ? resolveOccurrence(bookOccurrences(scene), { asset: input.asset, page: input.page, side: input.side, role: input.role }) : undefined;
    const previous = input.asset ? resolveOccurrence(bookOccurrences(await sceneForBook(data, false)), { asset: input.asset, page: input.page, side: input.side, role: input.role }) : undefined;
    const page = scene.pages.find(page => page.number === selected?.page) ?? scene.pages.find(page => page.memory && page.memory === previous?.memory)
      ?? scene.pages.find(page => page.memory && page.frames.length) ?? scene.pages[0];
    const spread = page ? scene.pages.filter(item => item.number === page.number || (page.side === "left" && item.side === "right" && item.number === page.number + 1)
      || (page.side === "right" && item.side === "left" && item.number === page.number - 1)) : [];
    const settings: BookSettings = { ...proposal.settings };
    if (actor !== data.book.owner) delete settings.audience;
    return { revision: data.book.revision, proposalHash: sealBookProposal(proposal.proposalHash), settings, width: scene.width, height: scene.height, page, spread,
      pages: bookPageCounts(scene).exported, insidePages: bookPageCounts(scene).inside, collages: scene.pages.filter(page => page.memory && page.frames.length > 1).length,
      selected, removedPhotos: proposal.removedPhotos, addedPhotos: proposal.addedPhotos, length: proposal.length,
      changes: { spreads: proposal.changedSpreads, addedPhotos: proposal.addedPhotos, removedPhotos: proposal.removedPhotos, keptVisits: proposal.length.visits },
      issues: [...new Set([...proposal.target.conflicts, ...issues])], warnings, blocked: blocked || Boolean(proposal.target.conflicts.length) };
  });
}

/** Read-only, revision-bound size preview using the same print layout as the saved book. */
export async function readBookSizePreview(viewer:string,project:string,size:BookSize,expectedRevision:number,asset?:string,editor=false){
  return transaction(async tx=>{
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (editor && !await editableProjectOwner(tx, viewer, project)) throw new BookError("BOOK_NOT_FOUND","Book not found.",404);
    const data=await loadBook(tx,viewer,project,editor?"edit":null);
    if(!data||data.book.conversion_draft)throw new BookError("BOOK_NOT_FOUND","Book not found.",404);
    if(data.book.revision!==expectedRevision)throw new BookError("PREVIEW_CHANGED","The book changed. Open the current size preview.",409);
    const settings = { ...currentBookSettings(data.book), size };
    if (editor) delete settings.audience;
    const { preflight: { scene } } = await planBookSettings(tx, viewer, data, settings);
    const page=scene.pages.find(page=>page.memory&&page.frames.some(frame=>frame.asset===asset))??scene.pages.find(page=>page.memory&&page.frames.length)??scene.pages[0];
    return {revision:data.book.revision,size,width:scene.width,height:scene.height,page,pages:scene.pages.length,collages:scene.pages.filter(page=>page.memory&&page.frames.length>1).length};
  });
}

export async function readBookOccurrences(owner: string, project: string, editor = false, existingTx?: Tx) {
  if (existingTx) {
    const data = await loadBook(existingTx, owner, project, editor ? "edit" : null);
    return data ? bookOccurrences(await sceneForBook(data, false)) : null;
  }
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project, editor ? "edit" : null);
    return data ? bookOccurrences(await sceneForBook(data, false)) : null;
  });
}

export async function requireFrameOccurrence(tx: Tx, owner: string, project: string, memory: string, page: number, asset: string, other?: string) {
  const data = await loadBook(tx, owner, project);
  const scene = data && await sceneForBook(data, false);
  const sheet = scene?.pages.find((item) => item.number === page && item.memory === memory);
  const frame = sheet?.frames.find((item) => item.asset === asset);
  if (!frame || other && !sheet?.frames.some((item) => item.asset === other))
    throw new BookError("PREVIEW_CHANGED", "These photos moved to different pages. Open the current preview.", 409);
  return frame;
}

/** Editing metadata is not printed. Keep an untouched older proof's identity
 * stable across the introduction of editable crop transforms. The actual pixel
 * region and PPI remain in the scene, including all applied zoom changes. */
function printScene(scene: Scene): Scene {
  return { ...scene, pages: scene.pages.map(page => ({ ...page, frames: page.frames.map(({ cropIntent: _intent, ...frame }) => frame) })) };
}

function sceneHash(scene: Scene) {
  return createHash("sha256").update(JSON.stringify(printScene(scene))).digest("hex");
}

export type ExportRecord = { id: string; state: string; issue: string | null; created_at: Date; expires_at: Date; pdfBytes: number | null; pdfLimitMb: number | null;
  pages: number | null; size: BookSize | null; pageImages: boolean | null; previewHash: string | null; revision: number };
export async function readSharedBook(viewer: string, project: string, includeMapArtwork = true) {
  const result = await transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {rows:[historical]}=await tx.query<{title:string;revision:number;size:BookSize;prior_scene:Scene|null}>(`SELECT p.title,p.revision,p.size,h.prior_scene
      FROM project_history h JOIN project p ON p.id=h.project JOIN app_profile owner ON owner.id=p.owner AND owner.enabled
      JOIN project_share share ON share.project=p.id AND share.viewer=$2
      WHERE p.id=$1 AND p.archived_at IS NULL AND h.review_required`,[project,viewer]);
    if(historical){
      // Previously approved output may only be shown while all visible frames are still authorized.
      const assets=[...new Set(historical.prior_scene?.pages.flatMap(page=>page.frames.map(frame=>frame.asset))??[])];
      const valid=!assets.length || Boolean((await tx.query(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM unnest($2::uuid[]) AS requested(id)
        WHERE NOT EXISTS(SELECT 1 FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL
          WHERE pa.project=$1 AND pa.included AND pa.asset=requested.id))`,[project,assets])).rowCount);
      const format=bookSize(historical.size), dimensions=bookFormats[format];
      const scene:Scene=historical.prior_scene&&valid?historical.prior_scene:{revision:historical.revision,title:historical.title,style:"7book",width:dimensions.width,height:dimensions.height,pages:[],format};
      return {scene,visits:[],migrationReviewRequired:true};
    }
    const data = await loadBook(tx, viewer, project, "view");
    if (!data) return null;
    const scene = await sceneForBook(data, false);
    const printed = new Set(scene.pages.filter((page) => page.memory && page.frames.length).map((page) => page.memory));
    return { scene, visits: data.visits.filter((visit) => printed.has(visit.id)), migrationReviewRequired:false };
  });
  return result && !result.migrationReviewRequired && includeMapArtwork ? { ...result, scene: await addBookMapArtwork(project, result.scene) } : result;
}

/** Full print dimensions and page count for the shelf, without refreshing picks or map artwork. */
export async function readBookShelfCard(owner: string, project: string) {
  return transaction(async tx => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project, null, false);
    if (!data) return null;
    const scene = await sceneForBook(data, false);
    const available = await tx.query("SELECT 1 FROM export_job WHERE owner=$1 AND project=$2 AND state='done' AND expires_at>now() LIMIT 1", [owner, project]);
    const page = scene.pages.find(page => page.label === "Title") ?? scene.pages.find(page => page.memory && page.frames.length);
    return { cover: page && { page, dimensions: { width: scene.width, height: scene.height } }, pages: scene.pages.length,
      size: data.book.size, places: [...new Set(data.visits.map(visit => visit.title))], hasDownloads: Boolean(available.rowCount) };
  });
}

/** An upload's waiting screen may open a draft only after its actual first
 * proof and contributing place windows are settled. This read never starts
 * work, repairs picks, loads private map artwork or changes the book. */
export async function readInitialBookReady(owner: string, project: string, intent: string, batches: string[]) {
  return transaction(async tx => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [valid] }=await tx.query<{ ready:boolean }>(`SELECT cardinality($3::uuid[])>0 AND NOT EXISTS(
      SELECT 1 FROM unnest($3::uuid[]) batch(id) WHERE NOT EXISTS(SELECT 1 FROM project_source_batch s
        JOIN import_batch b ON b.id=s.batch AND b.owner=s.owner AND b.book_intent=$4 AND b.canceled_at IS NULL
        JOIN project source ON source.id=b.project AND source.owner=b.owner AND source.archived_at IS NULL
        WHERE s.owner=$1 AND s.project=$2 AND s.batch=batch.id AND EXISTS(SELECT 1 FROM import_approval a WHERE a.batch=b.id)))
      AND NOT EXISTS(SELECT 1 FROM import_batch b WHERE b.owner=$1 AND b.book_intent=$4 AND b.canceled_at IS NULL
        AND (NOT b.id=ANY($3::uuid[]) OR b.expected_files>b.received_files OR EXISTS(SELECT 1 FROM upload_session u
          WHERE u.batch=b.id AND u.owner=b.owner AND u.state IN ('staged','transferring'))))
      AND NOT EXISTS(SELECT 1 FROM imported_photo_name n JOIN asset a ON a.id=n.asset AND a.owner=$1
        WHERE n.batch=ANY($3::uuid[]) AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.owner=$1 AND pa.project=$2 AND pa.asset=a.id))
      AND NOT EXISTS(SELECT 1 FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
        WHERE pa.owner=$1 AND pa.project=$2 AND pa.included AND (a.state<>'ready' OR a.processing_canceled_at IS NOT NULL OR a.awaiting_assessment_approval))
      AND NOT EXISTS(SELECT 1 FROM processing_task t JOIN project_asset pa ON pa.owner=t.owner AND pa.project=$2 AND pa.asset::text=t.payload->>'asset' AND pa.included
        WHERE t.owner=$1 AND t.state IN ('pending','running','blocked','credit') AND (t.kind IN ('prepare','orientation')
          OR t.kind='vision' AND (t.payload->>'reassess'='true' OR NOT EXISTS(SELECT 1 FROM asset_analysis a
            WHERE a.asset=pa.asset AND a.kind=$5 AND a.version=$6 AND a.input_checksum=t.payload->>'checksum'))
          OR t.kind='embedding' AND NOT EXISTS(SELECT 1 FROM asset_embedding e WHERE e.asset=pa.asset
            AND e.space=$7 AND e.preprocess_version=$8 AND e.input_checksum=t.payload->>'checksum')))
      AND NOT EXISTS(SELECT 1 FROM project_asset pa JOIN place_resolution_input i ON i.asset=pa.asset AND i.owner=pa.owner
        JOIN place_resolution_window w ON w.id=i.window_id AND w.owner=pa.owner
        WHERE pa.owner=$1 AND pa.project=$2 AND pa.included AND w.requested_version>w.completed_version)
      AND NOT EXISTS(SELECT 1 FROM book_place_resolution_input i JOIN place_resolution_window w ON w.id=i.window_id AND w.owner=i.owner
        JOIN project_asset pa ON pa.project=i.project AND pa.asset=i.asset AND pa.owner=i.owner AND pa.included
        WHERE i.owner=$1 AND i.project=$2 AND w.requested_version>w.completed_version)
      AND NOT EXISTS(SELECT 1 FROM memory m WHERE m.project=$2 AND m.included AND m.refresh_picks_at IS NOT NULL) AS ready
      FROM project p JOIN book_import_intent i ON i.project=p.id AND i.owner=p.owner AND i.request_key=$4 AND i.completed AND i.issue IS NULL
      WHERE p.id=$2 AND p.owner=$1 AND p.archived_at IS NULL AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft AND (NOT p.editorial_pending OR p.book_composition IS NOT NULL)`,
    [owner,project,batches,intent,rubric,editorialVersion,embeddingSpace,lock.preprocessingVersion]);
    if(!valid?.ready)return false;
    const data=await loadBook(tx,owner,project,null,false);
    if(!data)return false;
    const preflight=await checkBook(tx,data);
    return !preflight.blocked&&!preflight.manual;
  });
}

export async function readBook(owner: string, project: string, coverOnly = false, editor = false) {
  if (!editor && !coverOnly) await transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`SELECT m.id FROM memory m JOIN project p ON p.id=m.project
      WHERE p.id=$1 AND p.owner=$2 AND NOT p.historical_archive AND p.archived_at IS NULL AND NOT p.conversion_draft AND m.included AND m.automatic_picks
      AND EXISTS(SELECT 1 FROM memory_asset ma JOIN asset a ON a.id=ma.asset JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset
        WHERE ma.memory=m.id AND NOT ma.excluded AND a.state='ready' AND NOT a.original_missing AND a.deleted_at IS NULL AND pa.included)
      AND NOT EXISTS(SELECT 1 FROM selection_item s JOIN asset a ON a.id=s.asset WHERE s.memory=m.id AND a.state='ready'
        AND NOT a.original_missing AND a.deleted_at IS NULL) ORDER BY m.id`, [project, owner]);
    if (!rows.length) return;
    const locked = await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND NOT historical_archive AND NOT conversion_draft AND archived_at IS NULL FOR UPDATE", [project, owner]);
    if (!locked.rowCount) return;
    for (const { id } of rows) {
      const current = await tx.query("SELECT 1 FROM memory WHERE id=$1 AND automatic_picks AND included FOR UPDATE", [id]);
      if (current.rowCount) await refreshPlaceDayPicks(tx, id);
    }
    await touchBook(tx, project);
  });
  const read = () => transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project, editor ? "edit" : null, !coverOnly);
    if (!data) return null;
    if (editor) return { ...data, book: { ...data.book, audience: [] },
      scene: await sceneForBook(data, false), issues: [], warnings: [], manual: false, blocked: false, exports: [], previewHash: undefined };
    if (coverOnly) {
      const scene = await sceneForBook({ ...data, book: { ...data.book, map: false, include_closing: false },
        stories: data.book.include_cover ? [] : data.stories.slice(0, 1) }, false);
      return { ...data, scene, issues: [], warnings: [], manual: false, blocked: false, exports: [], previewHash: undefined };
    }
    const preflight = await checkBook(tx, data);
    const { rows: exports } = await tx.query<ExportRecord>(`SELECT e.id,e.state,e.issue,e.created_at,e.expires_at,(e.artifact->>'pages')::int AS pages,
      s.scene->>'format' AS size,s.revision,s.preview_hash AS "previewHash",(e.artifact->>'pageImages')::boolean AS "pageImages",
      (e.artifact->>'pdfBytes')::float8 AS "pdfBytes", (s.scene->>'pdfLimitMb')::int AS "pdfLimitMb"
      FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot
      WHERE e.project=$1 AND e.owner=$2 AND e.expires_at>now() ORDER BY e.created_at DESC LIMIT 15`, [project, owner]);
    return { ...data, ...preflight, pdfEstimate: estimateBookPdf(preflight.scene), exports, audienceOptions: await bookAudienceOptions(tx, owner, project) };
  });
  let result = await read();
  // The automatic ready-entry check waits for the initial plan. An owner
  // may explicitly open a valid fallback earlier. Once that complete proof
  // is being returned, fence late automatic publication without changing its
  // revision, or reload if the worker already published a newer proof.
  if (!editor && !coverOnly) for (let attempt=0; attempt<2; attempt++) {
    if (!result || result.blocked || !result.book.editorial_pending || result.book.book_composition) break;
    const revision=result.book.revision;
    const settled=await transaction(async tx=>{
      const updated=await tx.query(`UPDATE project p SET editorial_pending=false
        WHERE p.id=$5 AND p.owner=$6 AND p.revision=$7 AND p.editorial_pending AND p.book_composition IS NULL
          AND p.archived_at IS NULL AND NOT p.historical_archive AND NOT p.library_import
          ${compositionInputsReady}`, [...compositionReadinessValues,project,owner,revision]);
      if(updated.rowCount)return "settled";
      const {rows:[latest]}=await tx.query<{revision:number;editorial_pending:boolean}>(
        "SELECT revision,editorial_pending FROM project WHERE id=$1 AND owner=$2",[project,owner]);
      return !latest || latest.revision!==revision || !latest.editorial_pending ? "changed" : "waiting";
    });
    if(settled==="settled"){result.book.editorial_pending=false;break;}
    if(settled==="waiting")break;
    result=await read();
  }
  if (!result) return null;
  const { book_composition: _composition, ...book } = result.book;
  const stories = result.stories.map(({ recipe: _recipe, ...story }) => story);
  const visible = { ...result, book, stories };
  if (coverOnly) return visible;
  const scene = await addBookMapArtwork(project, result.scene, !result.book.conversion_draft);
  if (scene === result.scene) return visible;
  return { ...visible, scene, pdfEstimate: estimateBookPdf(scene),
    previewHash: result.previewHash ? sceneHash(scene) : undefined };
}

export async function readReviewWarnings(owner: string, project: string) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const data = await loadBook(tx, owner, project);
    if (!data) return [];
    const memories = new Map(data.photos.map(({ id, memory }) => [id, memory]));
    return resolutionWarnings(await sceneForBook(data, false)).map((warning) => ({ ...warning, memory: memories.get(warning.asset) ?? null }));
  });
}

async function checkBook(tx: Tx, data: NonNullable<Awaited<ReturnType<typeof loadBook>>>, cachedArtwork = false) {
  const { book, stories, invalidCover, photos } = data;
  const { rows: [pending] } = await tx.query<{ unresolved: number; preparing: number; transferring: number }>(`SELECT
    count(*) FILTER (WHERE a.state='ready' AND ma.asset IS NULL)::int AS unresolved,
    count(*) FILTER (WHERE a.state='queued')::int AS preparing,
    (SELECT count(*)::int FROM upload_session u WHERE (u.project=$1 OR EXISTS(SELECT 1 FROM project_source_batch b WHERE b.project=$1 AND b.batch=u.batch))
      AND u.state='transferring' AND u.created_at>now()-interval '7 days') AS transferring
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
    WHERE pa.project=$1 AND pa.included`, [book.id]);
  const issues: string[] = [];
  if (!stories.length) issues.push("This book has no included memories.");
  for (const story of stories) {
    if (!story.photos.length) issues.push(`“${story.title}” has no selected photos.`);
  }
  if (pending.transferring) issues.push("Finish or cancel the active photo transfers before exporting.");
  if (pending.preparing) issues.push(`Still being prepared · ${pending.preparing} ${pending.preparing === 1 ? "photo" : "photos"}`);
  if (book.map && !stories.some((story) => story.coordinates || story.places.length)) issues.push("The memory map has no locations.");
  if (invalidCover) issues.push("The saved cover photo is unavailable. This preview uses the automatic cover.");
  let scene;
  try { scene = await sceneForBook(data, true); }
  catch (error) {
    if (!(error instanceof BookError)) throw error;
    issues.push(error.message + " The export will use the text that fits in the preview.");
    scene = await sceneForBook(data, false);
  }
  if (cachedArtwork) scene = await addBookMapArtwork(book.id, scene, false, tx);
  let coverageBlocked = false;
  {
    coverageBlocked = Boolean(pending.transferring) || !scene.pages.some((page) => page.memory && page.frames.length);
    if (await contextPublicationPending(tx, book.owner, book.id)) {
      issues.push("Updating places. You can download the refreshed book when its places are up to date.");
      coverageBlocked = true;
    }
    const { rows: conflicts } = await tx.query<{ title: string; place_pick_conflict: string }>(`SELECT title,place_pick_conflict FROM memory
      WHERE project=$1 AND included AND place_pick_conflict IS NOT NULL AND EXISTS(SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=memory.id)`, [book.id]);
    for (const memory of conflicts) {
      issues.push(`“${memory.title}” needs a pick review. ${memory.place_pick_conflict}`);
      coverageBlocked = true;
    }
    const placements = await effectivePhotoPlacement(tx, book.owner, book.id);
    const { rows: members } = await tx.query<{ asset: string; memory: string; excluded: boolean; included: boolean; original_missing: boolean; title: string; place_id: string; local_day: string }>(
      `SELECT ma.asset,ma.memory,ma.excluded,m.included,m.title,m.place_id,m.local_day::text,a.original_missing
      FROM memory_asset ma JOIN memory m ON m.id=ma.memory JOIN asset a ON a.id=ma.asset WHERE ma.project=$1`, [book.id]);
    const expected = new Map(placements.filter((row) => row.eligible && row.place_id && row.local_day)
      .map((row) => [row.asset, placeDayKey(row.place_id, row.local_day)]));
    const eligible = members.filter((row) => expected.get(row.asset) === placeDayKey(row.place_id, row.local_day) && row.included && !row.excluded);
    const byMemory = Map.groupBy(eligible, (row) => row.memory);
    for (const [memory, photos] of byMemory) {
      const printable = new Set(photos.filter((photo) => !photo.original_missing).map(({ asset }) => asset));
      if (!printable.size || !scene.pages.some((page) => page.memory === memory && page.frames.some((frame) => printable.has(frame.asset)))) {
        issues.push(`“${photos[0].title}” needs an available photo on its pages.`);
        coverageBlocked = true;
      }
    }
    for (const page of scene.pages.filter((page) => page.memory)) {
      if (page.frames.some((frame) => !byMemory.get(page.memory!)?.some((photo) => photo.asset === frame.asset && !photo.original_missing))) {
        coverageBlocked = true;
        issues.push("A photo on these pages is unavailable or has changed place. Review its memory before exporting.");
      }
    }
    if ((await auditPlaceDayMemories(tx, book.id)).length) {
      issues.push("Some photos are still being added to their place and day. Refresh the book before exporting.");
      coverageBlocked = true;
    }
  }
  const counts = bookPageCounts(scene);
  if (book.length_mode === "custom" && book.custom_inside_pages !== counts.inside) {
    issues.push(`${book.custom_inside_pages} requested \u00b7 ${counts.inside} inside pages now. Review Book length before exporting.`);
    coverageBlocked = true;
  }
  return { scene, previewHash: sceneHash(scene), issues, warnings: resolutionWarnings(scene),
    omissions: pending.unresolved, blocked: scene.pages.length === 0 || coverageBlocked,
    manual: photos.some((photo) => !photo.embedding || photo.score === null) };
}

type BookSettingsReceipt = { revision: number; change: string | null; proposalHash?: string };

async function writeBookSettings(tx: Tx, project: string, settings: BookSettings) {
  const { rowCount } = await tx.query(`UPDATE project SET size=$2,photo_fit=$3,pick_count=$4,map=$5,include_cover=$6,include_closing=$7,
    page_layout=$8,cover_color=$9,captions=$10,paper_style=$11,audience=coalesce($12::text[],audience),
    length_mode=coalesce($13::text,length_mode),custom_inside_pages=CASE WHEN $13::text IS NULL THEN custom_inside_pages ELSE $14::integer END,
    editorial_pending=false
    WHERE id=$1 AND NOT library_import`, [project, settings.size, settings.photo_fit, settings.pick_count, settings.map, settings.include_cover,
    settings.include_closing, settings.page_layout, settings.cover_color, settings.captions, settings.paper_style, settings.audience ?? null, settings.length_mode ?? null, settings.custom_inside_pages ?? null]);
  if (!rowCount) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
}

async function publishBookSettings(tx: Tx, actor: string, data: LoadedBook, settings: BookSettings, expected?: string, repair=false): Promise<BookSettingsReceipt> {
  const proposal = await planBookSettings(tx, actor, data, settings, repair);
  if (expected && expected !== proposal.proposalHash) throw new BookError("PREVIEW_CHANGED", "This book changed. Refresh the preview.", 409);
  if (proposal.target.conflicts.length || expected && proposal.preflight.blocked)
    throw new BookError("SETTINGS_CONFLICT", proposal.target.conflicts[0] ?? proposal.preflight.issues[0] ?? "The preview is not ready.", 409);
  const previous = currentBookSettings(data.book);
  if (isDeepStrictEqual(bookSettingsSchema.parse(previous), bookSettingsSchema.parse(proposal.settings)) && !proposal.target.changes.length && isDeepStrictEqual(data.book.book_composition, proposal.composition))
    return { revision: data.book.revision, change: null, proposalHash: proposal.proposalHash };
  const project = data.book.id;
  const before = await captureBoardChange(tx, project, proposal.target.changes.map(change => change.memory.id), []);
  before.bookSettings = previous;
  before.bookComposition = data.book.book_composition;
  await writeBookSettings(tx, project, proposal.settings);
  await applyBookPickTarget(tx, project, proposal.target.changes);
  await tx.query("UPDATE project SET book_composition=$2 WHERE id=$1", [project, proposal.composition]);
  const saved = (await loadBook(tx, data.book.owner, project))!;
  const scene = await sceneForBook(saved, false, Boolean(proposal.composition && settings.length_mode && settings.length_mode !== "current"));
  if (sceneHash(scene) !== sceneHash(proposal.preflight.scene))
    throw new BookError("PREVIEW_CHANGED", "The saved pages changed. Refresh the preview and try again.", 409);
  await tx.query("UPDATE project SET revision=revision+1,updated_at=now(),editorial_pending=false WHERE id=$1", [project]);
  const change = randomUUID();
  const receipt = { revision: data.book.revision + 1, change, proposalHash: proposal.proposalHash };
  await saveBoardChange(tx, actor, project, before, { ...receipt, memory: null, message: "Book settings updated." });
  return receipt;
}

async function undoBookSettings(tx: Tx, actor: string, project: string, current: { revision: number; owner: string }, change: string): Promise<BookSettingsReceipt> {
  const { rows: [record] } = await tx.query<{ before_state: BoardBefore }>(`SELECT before_state FROM board_change WHERE id=$1 AND project=$2 AND owner=$3
    AND NOT undone AND after_revision=$4 AND before_state ? 'bookSettings' FOR UPDATE`, [change, project, actor, current.revision]);
  if (!record?.before_state.bookSettings || await contextPublicationPending(tx, current.owner, project))
    throw new BookError("UNDO_STALE", "This book changed. The earlier settings cannot be restored safely.", 409);
  const before = record.before_state;
  const memories = before.memories.map(memory => memory.id);
  const { rows: [valid] } = await tx.query<{ safe: boolean }>(`SELECT NOT EXISTS(
    (SELECT memory,asset FROM memory_asset WHERE project=$1 AND memory=ANY($2::uuid[]) EXCEPT SELECT memory,asset FROM jsonb_populate_recordset(NULL::memory_asset,$3::jsonb))
    UNION ALL (SELECT memory,asset FROM jsonb_populate_recordset(NULL::memory_asset,$3::jsonb) EXCEPT SELECT memory,asset FROM memory_asset WHERE project=$1 AND memory=ANY($2::uuid[]))
  ) AND NOT EXISTS (SELECT 1 FROM jsonb_populate_recordset(NULL::selection_item,$4::jsonb) saved
    WHERE NOT EXISTS (SELECT 1 FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.state='ready' AND a.deleted_at IS NULL AND NOT a.original_missing
      WHERE pa.project=$1 AND pa.asset=saved.asset AND pa.included)) AS safe`, [project, memories, JSON.stringify(before.items), JSON.stringify(before.picks)]);
  if (!valid.safe) throw new BookError("UNDO_STALE", "Some photos in this book changed. The earlier settings cannot be restored safely.", 409);
  await writeBookSettings(tx, project, bookSettingsSchema.parse(before.bookSettings));
  await tx.query("UPDATE project SET book_composition=$2 WHERE id=$1", [project, before.bookComposition ?? null]);
  if (memories.length) {
    await tx.query("UPDATE memory SET hero=NULL WHERE project=$1 AND id=ANY($2::uuid[])", [project, memories]);
    await tx.query("DELETE FROM selection_item WHERE memory=ANY($1::uuid[])", [memories]);
    await tx.query(`UPDATE memory_asset ma SET stack=old.stack FROM jsonb_populate_recordset(NULL::memory_asset,$2::jsonb) old
      WHERE ma.project=$1 AND ma.memory=old.memory AND ma.asset=old.asset`, [project, JSON.stringify(before.items)]);
    await tx.query("INSERT INTO selection_item SELECT * FROM jsonb_populate_recordset(NULL::selection_item,$1::jsonb)", [JSON.stringify(before.picks)]);
    for (const memory of before.memories) {
      await tx.query(`UPDATE memory SET hero=$2,selection_accepted=$3,automatic_picks=$4,protected=$5,frame_order=$6,pick_count=$7,
        refresh_picks_at=$8,revision=revision+1,stack_revision=stack_revision+1,selection_revision=selection_revision+1 WHERE project=$9 AND id=$1`,
      [memory.id, memory.hero, memory.selection_accepted, memory.automatic_picks, memory.protected, memory.frame_order ?? [], memory.pick_count, memory.refresh_picks_at ?? null, project]);
    }
    await tx.query(`INSERT INTO selection_history(memory,revision,membership_revision,stack_revision,snapshot)
      SELECT m.id,m.selection_revision,m.membership_revision,m.stack_revision,jsonb_build_object('picks',coalesce((SELECT jsonb_agg(jsonb_build_object('asset',s.asset,'pinned',s.pinned) ORDER BY s.position) FROM selection_item s WHERE s.memory=m.id),'[]'::jsonb),'hero',m.hero,'source','book settings undo','rubric',$3::text)
      FROM memory m WHERE m.project=$1 AND m.id=ANY($2::uuid[])`, [project, memories, editorialVersion]);
    await rememberEditorialIntent(tx, project, memories);
  }
  await tx.query("UPDATE board_change SET undone=true WHERE id=$1", [change]);
  await tx.query("UPDATE project SET revision=revision+1,updated_at=now(),editorial_pending=false WHERE id=$1", [project]);
  return { revision: current.revision + 1, change: null };
}

type BookEdit = z.infer<typeof bookAction>;
export function editBook(owner: string, project: string, data: Extract<BookEdit, { op: "settingsApply" | "settingsUndo" }>): Promise<BookSettingsReceipt>;
export function editBook(owner: string, project: string, data: Extract<BookEdit, { op: "export" }>): Promise<string>;
export function editBook(owner: string, project: string, data: BookEdit): Promise<string | BookSettingsReceipt | undefined>;
export async function editBook(owner: string, project: string, data: BookEdit) {
  return transaction(async (tx) => {
    if (data.op === "export") await lockOwnerContext(tx,owner);
    else if (["settingsApply", "settingsUndo", "size", "photo_fit", "pick_count", "map", "include_cover", "include_closing", "audience"].includes(data.op))
      await lockOwnerContext(tx, await editableProjectOwner(tx, owner, project) ?? owner);
    const current = await lockProject(tx, owner, project, data.op !== "export" && data.op !== "retryExport");
    if (data.op === "settingsApply") {
      const scope = `book:settings:${project}`;
      const { rows: [previous] } = await tx.query<{ result: BookSettingsReceipt & { requested: BookSettings } }>(
        "SELECT result FROM idempotency WHERE owner=$1 AND scope=$2 AND key=$3", [owner, scope, data.request]);
      if (previous) {
        if (previous.result.proposalHash !== data.proposalHash || JSON.stringify(bookSettingsSchema.parse(previous.result.requested)) !== JSON.stringify(bookSettingsSchema.parse(data.settings)))
          throw new BookError("PREVIEW_CHANGED", "This request belongs to an earlier proposal.", 409);
        const { requested: _settings, ...receipt } = previous.result;
        return receipt;
      }
      if (current.revision !== data.revision) throw new BookError("REVISION_CONFLICT", "The book changed. Refresh the preview.", 409);
      const approved = openBookProposal(data.proposalHash);
      if (!approved) throw new BookError("PREVIEW_CHANGED", "This book changed or the preview expired. Refresh the preview.", 409);
      const content = (await loadBook(tx, current.owner, project))!;
      const published = await publishBookSettings(tx, owner, content, bookSettingsSchema.parse(data.settings), approved);
      const receipt = { ...published, proposalHash: data.proposalHash };
      await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES($1,$2,$3,$4)", [owner, scope, data.request, { ...receipt, requested: data.settings }]);
      return receipt;
    }
    if (data.op === "export") {
      const scope = `book:export:${project}`;
      const { rows: [alias] } = await tx.query<{ result: { job: string; revision: number; previewHash: string } }>(
        "SELECT result FROM idempotency WHERE owner=$1 AND scope=$2 AND key=$3", [owner, scope, data.request]);
      if (alias) {
        if (alias.result.revision !== data.revision || alias.result.previewHash !== data.expectedPreview)
          throw new BookError("PREVIEW_CHANGED", "This export request belongs to an earlier preview.", 409);
        const available = await tx.query("SELECT 1 FROM export_job WHERE id=$1 AND owner=$2 AND project=$3 AND expires_at>now()", [alias.result.job, owner, project]);
        if (!available.rowCount) throw new BookError("EXPORT_UNAVAILABLE", "This earlier export has expired.", 409);
        return alias.result.job;
      }
      const { rows: [previous] } = await tx.query<{ id: string; revision: number; preview_hash: string | null }>(`SELECT e.id,s.revision,s.preview_hash FROM export_job e
        JOIN book_snapshot s ON s.id=e.snapshot WHERE e.project=$1 AND e.owner=$2 AND e.request_key=$3`, [project, owner, data.request]);
      if (previous) {
        if (previous.revision !== data.revision || previous.preview_hash && previous.preview_hash !== data.expectedPreview)
          throw new BookError("PREVIEW_CHANGED", "This export request belongs to an earlier preview.", 409);
        return previous.id;
      }
    }
    if ("revision" in data && current.revision !== data.revision) throw new BookError("REVISION_CONFLICT", "The book changed. Reload the preview and try again.", 409);
    if (data.op === "settingsUndo") return undoBookSettings(tx, owner, project, current, data.change);
    if (data.op === "size" || data.op === "photo_fit" || data.op === "pick_count" || data.op === "map" || data.op === "include_cover" || data.op === "include_closing" || data.op === "audience") {
      const content = (await loadBook(tx, current.owner, project))!;
      if (content.book.book_composition && content.book.length_mode !== "current")
        throw new BookError("PREVIEW_REQUIRED", "Open Size & layout and preview the changes first.", 409);
      const settings = currentBookSettings(content.book);
      delete settings.length_mode;
      delete settings.custom_inside_pages;
      if (current.owner !== owner) delete settings.audience;
      if (data.op === "size") settings.size = data.size;
      else if (data.op === "photo_fit") settings.photo_fit = data.fit;
      else if (data.op === "pick_count") settings.pick_count = data.count;
      else if (data.op === "audience") settings.audience = data.audience;
      else settings[data.op] = data.enabled;
      await publishBookSettings(tx, owner, content, settings);
      return;
    }
    if (data.op === "pdfLimit") {
      if (current.owner !== owner) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      await tx.query("UPDATE project SET pdf_limit_mb=$2 WHERE id=$1", [project, data.megabytes]);
      await touchBook(tx, project);
      return;
    }
    if (data.op === "retryExport") {
      if (hosted) await takeHostedUsage(tx, owner, "export", 20);
      const { rowCount } = await tx.query(`UPDATE export_job SET state='pending',issue=NULL,attempt=0,lease_until=NULL WHERE id=$1 AND owner=$2 AND project=$3
        AND state='failed' AND expires_at>now() AND coalesce(issue,'') NOT LIKE '%size limit%'`, [data.job, owner, project]);
      if (!rowCount) throw new BookError("EXPORT_UNAVAILABLE", "This export cannot be retried.", 409);
      return;
    }
    const content = (await loadBook(tx, current.owner, project))!;
    if (data.op === "export" && (content.book.conversion_draft || (await tx.query("SELECT 1 FROM project_history WHERE project=$1 AND review_required",[project])).rowCount)) throw new BookError("CONVERSION_REVIEW", "Review your updated book before exporting.", 409);
    if (data.op === "cover") {
      await tx.query("UPDATE project SET editorial_pending=false WHERE id=$1 AND editorial_pending", [project]);
      if (data.asset && !content.coverPhotos.some((photo) => photo.id === data.asset)) {
        throw new BookError("INVALID_COVER", "Choose a photo from the available cover photos.");
      }
      await tx.query("UPDATE project SET cover_asset=$2,cover_focal_x=$3,cover_focal_y=$4 WHERE id=$1", [project, data.asset, data.x, data.y]);
      await touchBook(tx, project);
      return;
    }
    const existing = await tx.query<{ id: string }>("SELECT id FROM export_job WHERE project=$1 AND request_key=$2", [project, data.request]);
    if (existing.rows[0]) return existing.rows[0].id;
    if ((content.cover?.id ?? null) !== data.expectedCover) throw new BookError("COVER_CHANGED", "The cover changed. Review the refreshed cover first.", 409);
    const { issues, warnings, manual, scene, blocked, previewHash } = await checkBook(tx, content, true);
    if (data.expectedPreview !== previewHash) throw new BookError("PREVIEW_CHANGED", "The book preview changed. Review the refreshed pages before exporting.", 409);
    if (blocked) throw new BookError("EXPORT_PREFLIGHT", issues[0] ?? "Include at least one page to export.", 409);
    if ((manual || issues.length) && !data.manualReview) throw new BookError("EXPORT_REVIEW", "Confirm your review of the current preview first.", 409);
    if (warnings.length && !data.acceptResolution) throw new BookError("EXPORT_RESOLUTION", "Review the print-resolution warnings first.", 409);
    await tx.query("UPDATE project SET editorial_pending=false WHERE id=$1 AND editorial_pending", [project]);
    const sceneAssets = [...new Set(scene.pages.flatMap(({ frames }) => frames.map(({ asset }) => asset)))];
    const { rows: transforms } = await tx.query<{ id: string; visual_transform: PhotoTransform }>(
      "SELECT id,visual_transform FROM asset WHERE id=ANY($1::uuid[]) AND owner=$2 AND visual_transform IS NOT NULL",
      [sceneAssets, owner]);
    const frozen = { ...printScene(scene), fontHashes: sceneFontHashes(scene), preprocessVersion: lock.preprocessingVersion, pdfLimitMb: content.book.pdf_limit_mb,
      pdfLimitBytes: content.book.pdf_limit_mb ? content.book.pdf_limit_mb * pdfMegabyte : null,
      photoTransforms: Object.fromEntries(transforms.map(({ id, visual_transform }) => [id, visual_transform])) };
    const hash = createHash("sha256").update(JSON.stringify(frozen)).digest("hex");
    {
      const { rows: [matching] } = await tx.query<{ id: string }>(`SELECT e.id FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot
        WHERE e.project=$1 AND e.owner=$2 AND s.content_hash=$3 AND e.expires_at>now() AND e.state IN ('pending','running','done')
        ORDER BY e.created_at DESC LIMIT 1`, [project, owner, hash]);
      if (matching) {
        await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,$2,$3,$4)", [owner, `book:export:${project}`, data.request,
          { job: matching.id, revision: data.revision, previewHash }]);
        return matching.id;
      }
    }
    if (hosted) await takeHostedUsage(tx, owner, "export", 20);
    const { rows: [snapshot] } = await tx.query<{ id: string }>(`INSERT INTO book_snapshot(project,owner,revision,content_hash,scene,preview_hash)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (project,content_hash) DO UPDATE SET preview_hash=coalesce(book_snapshot.preview_hash,excluded.preview_hash) RETURNING id`,
    [project, owner, content.book.revision, hash, frozen, previewHash]);
    await tx.query(`INSERT INTO snapshot_asset(snapshot,owner,asset)
      SELECT $1,$2,asset FROM unnest($3::uuid[]) asset ON CONFLICT DO NOTHING`, [snapshot.id, owner, sceneAssets]);
    if (manual) {
      const dependencies = Array.from(Map.groupBy(content.photos, (photo) => photo.memory), ([memory, photos]) => ({
        memory, bypassed: [...(photos.some((photo) => !photo.embedding) ? ["embedding"] : []),
          ...(photos.some((photo) => photo.score === null) ? ["editorial"] : [])],
      })).filter((item) => item.bypassed.length);
      await tx.query(`INSERT INTO manual_review(memory,membership_revision,stack_revision,selection_revision,bypassed,reviewer)
        SELECT m.id,m.membership_revision,m.stack_revision,m.selection_revision,d.bypassed,$3
        FROM memory m JOIN jsonb_to_recordset($2::jsonb) d(memory uuid,bypassed jsonb) ON d.memory=m.id
        WHERE m.project=$1 AND m.included ON CONFLICT DO NOTHING`, [project, JSON.stringify(dependencies), owner]);
    }
    const job = randomUUID();
    await tx.query("INSERT INTO export_job(id,snapshot,project,owner,request_key) VALUES ($1,$2,$3,$4,$5)",
      [job, snapshot.id, project, owner, data.request]);
    return job;
  });
}

// The project-scoped readiness boundary for automatic composition and an
// explicitly inspected fallback. Parameters 1-4 are the compatible inputs.
const compositionInputsReady = `
      AND EXISTS (SELECT 1 FROM memory m WHERE m.project=p.id AND m.included AND m.selection_accepted)
      AND NOT EXISTS (SELECT 1 FROM memory m WHERE m.project=p.id AND m.included AND (m.refresh_picks_at IS NOT NULL OR NOT m.selection_accepted))
      AND NOT EXISTS (SELECT 1 FROM project_asset pa JOIN asset photo ON photo.id=pa.asset AND photo.owner=pa.owner
        WHERE pa.project=p.id AND pa.included AND photo.deleted_at IS NULL AND
          (photo.state<>'ready' OR photo.awaiting_assessment_approval OR photo.processing_canceled_at IS NOT NULL))
      AND NOT EXISTS (SELECT 1 FROM project_asset pa JOIN processing_task t ON t.owner=pa.owner AND t.payload->>'asset'=pa.asset::text
        WHERE pa.project=p.id AND pa.included AND t.state IN ('pending','running','blocked','credit') AND
          (t.kind IN ('prepare','orientation') OR t.kind='vision' AND (t.payload->>'reassess'='true' OR NOT EXISTS(
            SELECT 1 FROM asset_analysis analysis WHERE analysis.asset=pa.asset AND analysis.kind=$1 AND analysis.version=$2 AND analysis.input_checksum=t.payload->>'checksum'))
          OR t.kind='embedding' AND NOT EXISTS(SELECT 1 FROM asset_embedding e WHERE e.asset=pa.asset AND e.space=$3 AND e.preprocess_version=$4 AND e.input_checksum=t.payload->>'checksum')))
      AND NOT EXISTS (SELECT 1 FROM upload_session u WHERE (u.project=p.id OR EXISTS(SELECT 1 FROM project_source_batch b WHERE b.project=p.id AND b.batch=u.batch))
        AND u.state IN ('staged','transferring'))
      AND NOT EXISTS (SELECT 1 FROM project_asset pa JOIN place_resolution_input i ON i.asset=pa.asset AND i.owner=pa.owner
        JOIN place_resolution_window w ON w.id=i.window_id AND w.requested_version>w.completed_version
        WHERE pa.project=p.id AND pa.included)
      AND NOT EXISTS (SELECT 1 FROM book_place_resolution_input i JOIN place_resolution_window w ON w.id=i.window_id AND w.requested_version>w.completed_version
        WHERE i.project=p.id)
      AND NOT EXISTS (SELECT 1 FROM book_import_intent intent JOIN import_batch b ON b.book_intent=intent.request_key AND b.owner=intent.owner
        WHERE intent.project=p.id AND b.canceled_at IS NULL AND (b.expected_files>b.received_files
          OR NOT EXISTS(SELECT 1 FROM project_source_batch link WHERE link.project=p.id AND link.batch=b.id)))
      AND NOT EXISTS (SELECT 1 FROM project_source_batch s JOIN imported_photo_name n ON n.batch=s.batch JOIN asset photo ON photo.id=n.asset AND photo.owner=p.owner
        WHERE s.project=p.id AND photo.deleted_at IS NULL AND photo.processing_canceled_at IS NULL AND NOT EXISTS(
          SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.asset=n.asset AND pa.owner=p.owner))`;
const compositionReadinessValues = [rubric, editorialVersion, embeddingSpace, lock.preprocessingVersion] as const;

/** A new draft waits for coherent ingestion and placement. A single ordinary
 * outbox task competes fairly with other owners. Existing books are untouched. */
export async function queueInitialBookCompositions() {
  await pool.query(`INSERT INTO processing_task(kind,input_key,payload,owner,max_attempts,available_at)
    SELECT 'compose_book',p.id::text,jsonb_build_object('project',p.id,'revision',p.revision),p.owner,3,now()
    FROM project p JOIN app_profile a ON a.id=p.owner AND a.enabled
    WHERE p.editorial_pending AND p.length_mode<>'current' AND p.archived_at IS NULL
      AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft
      ${compositionInputsReady}
      AND NOT EXISTS (SELECT 1 FROM processing_task t WHERE t.kind='compose_book' AND t.input_key=p.id::text AND t.state IN ('pending','running'))
    ORDER BY p.updated_at,p.id LIMIT 12 ON CONFLICT(kind,input_key) DO UPDATE SET state='pending',attempt=0,error=NULL,
      payload=excluded.payload,available_at=excluded.available_at,dispatched_at=NULL,lease_token=NULL,lease_until=NULL
      WHERE processing_task.state IN ('done','canceled','failed')`, [...compositionReadinessValues]);
}

/** Evaluate outside the write transaction. Revalidate the authorised input,
 * project revision and lease before using the canonical settings writer.
 * A manual interaction settles the fallback, so no late plan can replace it. */
export async function runBookComposition(task: IngestionTask, signal: AbortSignal) {
  const { project } = z.object({ project: id }).parse(task.payload);
  const prepared = await transaction(async tx => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [pending] } = await tx.query<{ owner: string }>(`SELECT p.owner FROM project p JOIN app_profile a ON a.id=p.owner AND a.enabled
      JOIN processing_task t ON t.owner=p.owner AND t.id=$2 AND t.state='running' AND t.lease_token=$3
      WHERE p.id=$1 AND p.editorial_pending AND p.archived_at IS NULL AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft`,
    [project, task.id, task.lease_token]);
    if (!pending) return null;
    const data = await loadBook(tx, pending.owner, project);
    if (!data) return null;
    const baseline = await checkBook(tx, data);
    const repair = data.book.book_composition !== null;
    // A valid Custom draft already has the requested length. A repair must
    // never rearrange an inspected proof solely for a better score.
    if (repair && data.book.length_mode === "custom" && bookPageCounts(baseline.scene).inside === data.book.custom_inside_pages ||
        baseline.blocked && (!repair || data.book.length_mode !== "custom"))
      return { owner: pending.owner, revision: data.book.revision, proposal: null, repair };
    signal.throwIfAborted();
    const proposal = await planBookSettings(tx, pending.owner, data, currentBookSettings(data.book), repair, signal);
    return { owner: pending.owner, revision: data.book.revision, proposal, repair };
  });
  signal.throwIfAborted();
  let retry = false;
  await transaction(async tx => {
    if (prepared) await lockOwnerContext(tx, prepared.owner);
    const { rows: [current] } = await tx.query<{ owner: string; revision: number; editorial_pending: boolean }>(`SELECT p.owner,p.revision,p.editorial_pending
      FROM project p JOIN app_profile a ON a.id=p.owner AND a.enabled WHERE p.id=$1 AND p.archived_at IS NULL
      AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft FOR UPDATE OF p`, [project]);
    if (!await lockIngestionTask(tx, task)) return;
    if (current?.editorial_pending && prepared && current.owner === prepared.owner) {
      if (current.revision !== prepared.revision || await contextPublicationPending(tx, current.owner, project)) {
        retry = true;
        return;
      }
      if (prepared.proposal && !prepared.proposal.preflight.blocked && !prepared.proposal.target.conflicts.length) {
        const content = (await loadBook(tx, current.owner, project))!;
        await publishBookSettings(tx, current.owner, content, prepared.proposal.settings, prepared.proposal.proposalHash, prepared.repair);
      }
      await tx.query("UPDATE project SET editorial_pending=false WHERE id=$1 AND editorial_pending", [project]);
    }
    signal.throwIfAborted();
    await finishIngestionTask(tx, task);
  });
  if (retry) await releaseIngestionTask(task, 5, false);
}
