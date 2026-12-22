import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { assessmentSchema, embeddingSpace, lock, quality } from "@7book/ai";
import { editorialVersion, previousEditorialVersion, readableEditorialVersions, rubric, type Editorial } from "@7book/ai/editorial";
import { photoTags } from "@7book/ai/photo-tags";
import { BookError, id, ids, memoryInput, revision, selectionInput } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { pairKey, stacks, suggest, validateSelection, type Candidate, type Override, type Pick } from "@7book/selection";
import { curationInput, queueCuration, savedCuration } from "./curation-state";
import { captureBoardChange, saveBoardChange } from "./board-history";
import { memoryEvidence, orderMemories, summarizeMemory, type MemoryOrder } from "./memory-order";
import { editableProjectOwner } from "./sharing";
import { detachBookPhotos } from "./photo-removal";
import { applyPlacement, placeFromMemory, placementRequest } from "./photo-placement";
import { syncPlaceDayMemories, effectivePhotoPlacement, rememberEditorialIntent, type EffectivePlacement } from "./place-day";
import { schedulePlaceEvidence } from "./place-work";

export type Memory = {
  id: string; title: string; description: string; location: string; location_confirmed: boolean;
  start_date: string | null; end_date: string | null; date_confirmed: boolean; latitude: number | null; longitude: number | null;
  position: number; revision: number; membership_revision: number; stack_revision: number;
  selection_revision: number; selection_accepted: boolean; included: boolean; accent: number; hero: string | null;
  context_note: string; context_revision: number;
  note_printable?: boolean;
  automatic_picks: boolean;
  pick_count: number;
  pick_limit_override?: number | null;
  title_manual: boolean;
  google_place_id: string | null;
  place_identity?: string | null;
  place_id?: string | null;
  place_regions?: string[];
  place_pick_conflict?: string | null;
  frame_order?: string[];
};
export type MemoryPhoto = {
  id: string; name: string; stack: string; excluded: boolean; focal_x: number; focal_y: number; crop_zoom: number;
  width: number; height: number;
  assessment: Editorial | null; legacy: { summary: string | null; explanation: string | null; score: number | null } | null;
  embedded: boolean; visionState: string | null; embeddingState: string | null;
  note?: string;
  stackKey: boolean;
};
type Row = Omit<MemoryPhoto, "legacy" | "stackKey"> & { legacy: Record<string, unknown> | null; vector: string | null; hash: string | null;
  stack_preferred_at: Date | null; edited: boolean;
  raw: Record<string, unknown> | null; overrides: Record<string, unknown>; project: string; owner: string; original_missing: boolean;
  frame_order: string[]; cover_asset: string | null };
const focal = z.number().min(0).max(1);
const unit = z.object({ x: focal, y: focal });
export const editMemorySchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("story"), fields: memoryInput }),
  z.object({ op: z.literal("selection"), fields: selectionInput }),
  z.object({ op: z.literal("resolvePlacePicks"), fields: selectionInput }),
  z.object({ op: z.literal("pickCount"), revision, count: z.number().int().min(1).max(7) }),
  z.object({ op: z.literal("stack"), revision, left: id, right: id, together: z.boolean() }),
  z.object({ op: z.literal("stackGroup"), revision, asset: id, destination: id.nullable() }),
  z.object({ op: z.literal("stackKey"), revision, asset: id }),
  z.object({ op: z.literal("delete"), revision }),
  z.object({ op: z.literal("focal"), revision, asset: id, point: unit, zoom: z.number().min(1).max(2.4).optional(), bookRevision: revision.optional(), page: z.number().int().positive().optional() }),
  z.object({ op: z.literal("move"), revision, assets: ids, to: id.nullable(), merge: z.boolean().default(false) }),
  z.object({ op: z.literal("exclude"), revision, asset: id, excluded: z.boolean() }),
  z.object({ op: z.literal("frameSwap"), revision, bookRevision: revision, page: z.number().int().positive(), asset: id, replace: id }),
  z.object({ op: z.literal("frameSwitch"), revision, bookRevision: revision, page: z.number().int().positive(), asset: id, other: id }),
  z.object({ op: z.literal("pinPick"), revision, bookRevision: revision, page: z.number().int().positive(), asset: id, pinned: z.boolean() }),
  z.object({ op: z.literal("photoPreference"), revision, bookRevision: revision.optional(), asset: id, mode: z.enum(["keep", "unpin", "leave", "restore", "feature", "replace"]), replace: id.optional() }),
  z.object({ op: z.literal("pickOrder"), revision, asset: id, other: id }),
]);
type MemoryEdit = z.infer<typeof editMemorySchema>;
const memoryColumns = `m.id,m.title,m.description,m.location,m.location_confirmed,m.start_date::text,m.end_date::text,m.date_confirmed,
  m.latitude,m.longitude,m.position,m.revision,m.membership_revision,m.stack_revision,m.selection_revision,
  m.selection_accepted,m.included,m.accent,m.hero,m.context_note,m.context_revision,m.note_printable,m.automatic_picks,m.pick_count,m.pick_limit_override,m.title_manual,m.google_place_id,m.place_identity,m.place_id,m.place_regions,m.place_pick_conflict,m.frame_order`;

export async function lockProject(tx: Tx, actor: string, project: string, allowEditor = false) {
  const editorOwner = allowEditor ? await editableProjectOwner(tx, actor, project) : undefined;
  const { rows: [book] } = await tx.query<{ revision: number; memory_order: MemoryOrder; owner: string; conversion_draft: boolean }>(
    "SELECT revision,memory_order,owner,conversion_draft FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT conversion_draft AND NOT historical_archive FOR UPDATE", [project, editorOwner ?? actor]);
  if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  if (book.owner !== actor && !await editableProjectOwner(tx, actor, project)) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  return book;
}

export async function touchBook(tx: Tx, project: string) {
  await tx.query("UPDATE project SET revision=revision+1,updated_at=now(),editorial_pending=editorial_pending OR (book_composition IS NOT NULL AND length_mode='custom') WHERE id=$1", [project]);
}

export async function listMemories(actor: string, project: string, editor = false) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const owner = editor ? await editableProjectOwner(tx, actor, project) : actor;
    if (!owner) return { memories: [], exceptions: [], moreExceptions: false };
  const [memories, exceptions] = await Promise.all([
    tx.query<Memory & { photo: string | null; picked: number; total: number; memory_order: MemoryOrder }>(`SELECT ${memoryColumns},p.memory_order,
      coalesce(m.hero,(SELECT asset FROM memory_asset WHERE memory=m.id AND NOT excluded ORDER BY asset LIMIT 1)) AS photo,
      (SELECT count(*)::int FROM selection_item WHERE memory=m.id) AS picked,
      (SELECT count(*)::int FROM memory_asset WHERE memory=m.id AND NOT excluded) AS total
      FROM memory m JOIN project p ON p.id=m.project WHERE m.project=$1 AND p.owner=$2 AND NOT p.conversion_draft AND NOT p.historical_archive
      AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)`, [project, owner]),
    tx.query<{ id: string; name: string; reasons: string[]; suggestion: string | null }>(`SELECT a.id,a.name,e.reasons,e.suggestion
      FROM clustering_exception e JOIN project_asset pa ON pa.project=e.project AND pa.asset=e.asset
      JOIN asset a ON a.id=e.asset AND a.owner=pa.owner
      WHERE e.project=$1 AND pa.owner=$2 AND pa.included AND e.resolution IS NULL AND a.state='ready' AND a.deleted_at IS NULL
      ORDER BY a.created_at,a.id LIMIT 501`, [project, owner]),
  ]);
  const ordered = memories.rows.length ? orderMemories(memories.rows, await memoryEvidence(tx, project), memories.rows[0].memory_order)
    .map(({ memory: { memory_order: _order, ...memory }, day, location, destinations }) => ({ ...memory, start_date: day, location, destinations,
      title: location || day || "Undated memory",
      context_note: editor ? "" : memory.context_note })) : [];
  return { memories: ordered, exceptions: exceptions.rows.slice(0, 500), moreExceptions: exceptions.rows.length > 500 };
  });
}

export async function readMemory(actor: string, project: string, memory: string, editor = false) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const owner = editor ? await editableProjectOwner(tx, actor, project) : actor;
    if (!owner) return null;
    const { rows: [record] } = await tx.query<Memory>(`SELECT ${memoryColumns}
      FROM memory m JOIN project p ON p.id=m.project
      WHERE m.id=$1 AND m.project=$2 AND p.owner=$3 AND NOT p.conversion_draft AND NOT p.historical_archive
        AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)`, [memory, project, owner]);
    if (!record) return null;
    if (editor && !record.note_printable) record.context_note = "";
    const { photos, candidates, overrides, picks } = await reviewData(tx, memory);
    const context = summarizeMemory(record, (await memoryEvidence(tx, project, memory)).get(memory) ?? []);
    const { compatibleSnapshots } = await curationInput(tx, memory);
    const comparison = (await tx.query<{ scores: Record<string, number>; ballots: { forward: string[]; reverse: string[] }[] }>(
      `SELECT scores,ballots FROM memory_curation WHERE memory=$1 AND snapshot=ANY($2::text[])
        ORDER BY array_position($2::text[],snapshot) LIMIT 1`, [memory, compatibleSnapshots])).rows[0];
    const calculated = suggest(candidates, picks.filter((pick) => pick.pinned), overrides,
      comparison ? new Map(Object.entries(comparison.scores)) : undefined, record.pick_count);
    const suggestion = { ...calculated, comparison };
    const draft = editor ? null : (await tx.query<{
      id: string; revision: number; context: string; state: string; applied_revision: number | null;
      output: { title: string; description: string; uncertainties?: string[] } | null;
    }>(`SELECT id,revision,context,state,output,applied_revision FROM memory_story_draft
      WHERE memory=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [memory])).rows[0];
    const savedPlacePicks = record.place_pick_conflict ? (await tx.query<Pick & { was_hero: boolean }>(`SELECT i.asset,i.pinned,i.was_hero FROM photo_editorial_intent i
      JOIN memory_asset ma ON ma.project=i.project AND ma.asset=i.asset WHERE ma.memory=$1 AND NOT ma.excluded AND (i.pinned OR i.reviewed)
      ORDER BY i.pick_position NULLS LAST,i.was_hero DESC,i.asset`, [memory])).rows : [];
    return { memory: record, context, photos, picks, suggestion, savedPlacePicks, draft: draft ?? null };
  });
}

type ReviewTarget = { id: string; pending?: Override; automatic: boolean };

/** Same scoped review input as the single-visit editor, with indexed batches
 * for whole-book work. Candidate and stack rules remain shared. */
export async function reviewDataMany(tx: Tx, targets: readonly ReviewTarget[]) {
  const ids = targets.map(target => target.id);
  const { rows } = await tx.query<Row & { memory: string }>(`SELECT ma.memory,a.id,a.name,a.width,a.height,CASE WHEN a.note_printable THEN a.context_note END AS note,
    ma.project,a.owner,a.original_missing,m.frame_order,p.cover_asset,
    ma.excluded,ma.focal_x,ma.focal_y,ma.crop_zoom,ma.stack,ma.stack_preferred_at,edited_takeout_variant(a.name) AS edited,
    editorial.result AS assessment,
    previous.result AS legacy,
    (ae.asset IS NOT NULL) AS embedded,ae.embedding::text AS vector,md.technical->>'hash' AS hash,
    embedding.state AS "embeddingState",vision.state AS "visionState",
    md.raw,pa.overrides
    FROM memory_asset ma JOIN asset a ON a.id=ma.asset AND a.state='ready' AND a.deleted_at IS NULL
    JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
    JOIN project p ON p.id=ma.project JOIN memory m ON m.id=ma.memory
    LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$5
    LEFT JOIN asset_embedding ae ON ae.asset=a.id AND ae.space=$4 AND ae.preprocess_version=$5 AND ae.input_checksum=d.checksum
    LEFT JOIN asset_analysis editorial ON editorial.asset=a.id AND editorial.kind=$2 AND editorial.version=$3 AND editorial.input_checksum=d.checksum
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis aa WHERE aa.asset=a.id AND (aa.kind<>$2 OR aa.version<>$3)
      ORDER BY CASE WHEN aa.input_checksum=d.checksum THEN array_position($7::text[],aa.version) END NULLS LAST,
        aa.created_at DESC LIMIT 1) previous ON true
    LEFT JOIN processing_task embedding ON embedding.kind='embedding' AND embedding.input_key=a.id || ':' || $4 || ':' || d.checksum
    LEFT JOIN LATERAL (SELECT state FROM processing_task WHERE kind='vision' AND input_key IN
      (a.id || ':' || $3 || ':' || d.checksum,a.id || ':' || $3 || ':' || d.checksum || ':reassess',a.id || ':' || $6 || ':' || d.checksum)
      ORDER BY (state IN ('pending','running')) DESC,created_at DESC LIMIT 1) vision ON true
    WHERE ma.memory=ANY($1::uuid[]) ORDER BY ma.memory,pa.board_position NULLS LAST,a.created_at,a.id`,
  [ids, rubric, editorialVersion, embeddingSpace, lock.preprocessingVersion, previousEditorialVersion, readableEditorialVersions]);
  const { rows: pickRows } = await tx.query<Pick & { memory: string }>("SELECT memory,asset,pinned FROM selection_item WHERE memory=ANY($1::uuid[]) ORDER BY memory,position", [ids]);
  const { rows: overrideRows } = await tx.query<Override & { memory: string }>(`SELECT memory,left_asset AS "left",right_asset AS "right",together
    FROM stack_override WHERE memory=ANY($1::uuid[]) ORDER BY memory,left_asset,right_asset`, [ids]);
  const byMemory = Map.groupBy(rows,row=>row.memory);
  const byPicks = Map.groupBy(pickRows,row=>row.memory);
  const byOverrides = Map.groupBy(overrideRows,row=>row.memory);
  const placements = new Map<string, EffectivePlacement>();
  for (const scope of Map.groupBy(rows,row=>row.project).values()) {
    for (const placement of await effectivePhotoPlacement(tx,scope[0].owner,scope[0].project,scope.map(row=>row.id)))
      placements.set(scope[0].project+":"+placement.asset,placement);
  }
  return new Map(targets.map(target=>[target.id, buildReviewData(
    (byMemory.get(target.id)??[]).map(({memory:_memory,...row})=>row),
    (byPicks.get(target.id)??[]).map(({memory:_memory,...pick})=>pick),
    (byOverrides.get(target.id)??[]).map(({memory:_memory,...override})=>override),
    placements,target.pending,target.automatic)]));
}

export async function reviewData(tx: Tx, memory: string, pending?: Override, automatic = false) {
  return (await reviewDataMany(tx,[{id:memory,pending,automatic}])).get(memory)!;
}

function buildReviewData(rows: Row[], picks: Pick[], savedOverrides: Override[],
  effective: ReadonlyMap<string,EffectivePlacement>, pending?: Override, automatic = false) {
  const overrides = pending ? [...savedOverrides.filter((pair) => pairKey(pair.left, pair.right) !== pairKey(pending.left, pending.right)), pending] : savedOverrides;
  const candidates: Candidate[] = rows.map((row) => {
    const metadata = normalizeMetadata(row.raw ?? {}, row.overrides);
    const placement = effective.get(row.project+":"+row.id);
    const analysis = row.assessment ?? row.legacy;
    return {
    id: row.id, excluded: row.excluded || row.original_missing, hash: row.hash, vector: row.vector ? JSON.parse(row.vector) as number[] : null,
    at: placement ? placement.instant ? Date.parse(placement.instant) : placement.local_time ? Date.parse(placement.local_time + "Z") : null
      : metadata.instant ? Date.parse(metadata.instant) : null, variantKeys: metadata.variantKeys,
    quality: row.assessment ? row.assessment.score / 100
      : typeof row.legacy?.score === "number" ? row.legacy.score / 100 : null,
    type: typeof analysis?.shotType === "string" ? analysis.shotType : undefined,
    people: metadata.people, tags: photoTags(analysis), stackPriority: row.stack_preferred_at?.getTime() ?? Number(row.edited),
    };
  });
  // Emerging automatic stacks may never invalidate reviewed picks or pins.
  const cropped = new Set(rows.filter(row=>row.crop_zoom!==1 || row.focal_x!==.5 || row.focal_y!==.5).map(row=>row.id));
  const ordered = new Set(rows[0]?.frame_order??[]);
  const protectedPicks = automatic ? picks.filter(pick=>pick.pinned || cropped.has(pick.asset) || ordered.has(pick.asset) || pick.asset===rows[0]?.cover_asset) : picks;
  const confirmed = new Set(overrides.map((pair) => pairKey(pair.left, pair.right)));
  const protectedPairs = protectedPicks.flatMap((a, index) => protectedPicks.slice(index + 1).flatMap((b) =>
    confirmed.has(pairKey(a.asset, b.asset)) ? [] : [{ left: a.asset, right: b.asset, together: false }]));
  const acceptedMap = stacks(candidates, pending ? overrides : [...overrides, ...protectedPairs], true);
  const groups = Map.groupBy(candidates.filter((photo) => !photo.excluded), (photo) => acceptedMap[photo.id]);
  const keys = new Set([...groups.values()].filter((group) => group.length > 1).map((group) => [...group].sort((left, right) =>
    (right.stackPriority ?? 0) - (left.stackPriority ?? 0) || Number(picks.some((pick) => pick.asset === right.id))
      - Number(picks.some((pick) => pick.asset === left.id)))[0].id));
  return {
    picks, overrides,
    candidates: candidates.map((photo) => ({ ...photo, stack: acceptedMap[photo.id] })),
    photos: rows.map(({ vector: _vector, hash: _hash, raw: _raw, overrides: _overrides, edited: _edited, stack_preferred_at: _preferred,
      project: _project, owner: _owner, original_missing: _missing, frame_order: _frame_order, cover_asset: _cover_asset, legacy, ...photo }) => {
      const old = assessmentSchema.safeParse(legacy);
      const score = old.success ? quality(old.data) : typeof legacy?.score === "number" ? legacy.score / 100 : null;
      const text = (key: string) => typeof legacy?.[key] === "string" ? legacy[key].slice(0, 400) : null;
      return { ...photo, excluded: photo.excluded || _missing, stack: acceptedMap[photo.id], stackKey: keys.has(photo.id), legacy: legacy ? {
        summary: text("summary") ?? text("observation"), explanation: text("explanation") ?? text("positive"),
        score: score !== null ? Math.round(score * 100) : null,
      } : null };
    }),
    map: acceptedMap,
  };
}

export function orderedFramePicks(picks: Pick[], order: string[] = []) {
  if (!order.length) return picks;
  const byAsset = new Map(picks.map((pick) => [pick.asset, pick]));
  const preferred = order.flatMap((id) => byAsset.has(id) ? [byAsset.get(id)!] : []);
  const ordered = new Set(preferred.map(({ asset }) => asset));
  let position = 0;
  return picks.map((pick) => ordered.has(pick.asset) ? preferred[position++] : pick);
}

export async function savePicks(tx: Tx, memory: Memory, picks: Pick[], hero: string | null, source: string, keepAutomatic = source === "automatic") {
  const automatic = keepAutomatic;
  if (automatic) picks = orderedFramePicks(picks, memory.frame_order);
  if ((source === "automatic" || source === "place-day automatic") && memory.hero && picks.some((pick) => pick.asset === memory.hero && pick.pinned)) hero = memory.hero;
  const { candidates, map } = await reviewData(tx, memory.id, undefined, automatic);
  validateSelection(picks, hero, candidates, memory.pick_count);
  await tx.query("DELETE FROM selection_item WHERE memory=$1", [memory.id]);
  for (const [asset, stack] of Object.entries(map)) {
    await tx.query("UPDATE memory_asset SET stack=$3 WHERE memory=$1 AND asset=$2 AND stack<>$3", [memory.id, asset, stack]);
  }
  for (const [index, pick] of picks.entries()) {
    await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$3,$4,$5)",
      [memory.id, pick.asset, map[pick.asset], index + 1, pick.pinned]);
  }
  await tx.query(`UPDATE memory SET hero=$2,selection_accepted=$3,automatic_picks=$4,protected=protected OR NOT $4,refresh_picks_at=NULL,place_pick_conflict=NULL,
    selection_revision=selection_revision+1,stack_revision=stack_revision+1,revision=revision+1 WHERE id=$1`,
  [memory.id, hero, picks.length > 0 || source === "reviewed" || !automatic && memory.selection_accepted, automatic]);
  await tx.query(`INSERT INTO selection_history(memory,revision,membership_revision,stack_revision,snapshot)
    SELECT id,selection_revision,membership_revision,stack_revision,$2 FROM memory WHERE id=$1`,
  [memory.id, { picks, hero, source, rubric: editorialVersion }]);
}

export type PickTargetChange = { memory: Memory; count: number; picks: Pick[]; hero: string | null; selectionChanged: boolean };

/** Read-only planning of a new maximum. Retain reviewed sets and deliberate
 * positions, crops, pins and a chosen cover, and fill only the remaining slots. */
export async function planBookPickTarget(tx: Tx, project: string, count: number, cover: string | null) {
  const { rows } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE m.project=$1 ORDER BY m.id`, [project]);
  const changes: PickTargetChange[] = [];
  const conflicts: string[] = [];
  for (const memory of rows) {
    const limit = Math.min(count, memory.pick_limit_override ?? count);
    if (memory.pick_count === limit || memory.place_pick_conflict || !memory.included) continue;
    const { candidates, overrides, picks, photos } = await reviewData(tx, memory.id, undefined, memory.automatic_picks);
    const deliberate = new Set(photos.filter(photo => photo.crop_zoom !== 1 || photo.focal_x !== .5 || photo.focal_y !== .5).map(photo => photo.id));
    const required = picks.filter(pick => !memory.automatic_picks || pick.pinned || pick.asset === cover || deliberate.has(pick.asset) || memory.frame_order?.includes(pick.asset));
    if (required.length > limit) {
      conflicts.push(`“${memory.title}” has ${required.length} photos you kept. Choose a higher maximum.`);
      continue;
    }
    if (!memory.automatic_picks || !candidates.length) {
      changes.push({ memory, count: limit, picks, hero: memory.hero, selectionChanged: false });
      continue;
    }
    try {
      const available = new Set(candidates.filter(candidate => !candidate.excluded).map(candidate => candidate.id));
      const current = picks.filter(pick => available.has(pick.asset));
      const seeds = current.length <= limit && required.every(pick => available.has(pick.asset)) ? current : required;
      const input = await curationInput(tx, memory.id);
      const scores = await savedCuration(tx, memory.id, input.snapshot);
      const next = suggest(candidates, seeds.map(pick => ({ ...pick, pinned: true })), overrides, scores, limit);
      const oldPins = new Map(picks.map(pick => [pick.asset, pick.pinned]));
      const planned = orderedFramePicks(next.picks.map(pick => ({ ...pick, pinned: oldPins.get(pick.asset) ?? false })), memory.frame_order);
      const hero = planned.some(pick => pick.asset === memory.hero) ? memory.hero : next.hero;
      validateSelection(planned, hero, candidates, limit);
      const selectionChanged = hero !== memory.hero || planned.length !== picks.length || planned.some((pick, index) => pick.asset !== picks[index].asset || pick.pinned !== picks[index].pinned);
      changes.push({ memory, count: limit, picks: planned, hero, selectionChanged });
    } catch (error) {
      if (!(error instanceof BookError)) throw error;
      conflicts.push(`“${memory.title}” has a saved photo choice that needs attention. ${error.message}`);
    }
  }
  return { changes, conflicts };
}

export async function applyBookPickTarget(tx: Tx, project: string, changes: PickTargetChange[]) {
  for (const change of changes) {
    const { memory, count, picks, hero } = change;
    if (memory.pick_count !== count) await tx.query("UPDATE memory SET pick_count=$2,revision=revision+1 WHERE id=$1", [memory.id, count]);
    if (change.selectionChanged) await savePicks(tx, { ...memory, pick_count: count }, picks, hero, "book settings", memory.automatic_picks);
  }
  await rememberEditorialIntent(tx, project, changes.map(change => change.memory.id));
}

/** Refresh the affected place-day's picks inside the placement transaction. */
export async function refreshPlaceDayPicks(tx: Tx, id: string) {
  const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE id=$1`, [id]);
  if (!memory) return;
  const { rows: intents } = await tx.query<{ asset: string; pinned: boolean; reviewed: boolean; was_hero: boolean }>(
    `SELECT i.asset,i.pinned,i.reviewed,i.was_hero FROM photo_editorial_intent i
      JOIN memory_asset ma ON ma.project=i.project AND ma.asset=i.asset
      WHERE ma.memory=$1 AND NOT ma.excluded AND (i.pinned OR i.reviewed OR i.pick_position IS NOT NULL AND
        (i.crop_zoom<>1 OR i.focal_x<>.5 OR i.focal_y<>.5)) ORDER BY i.pick_position NULLS LAST,i.was_hero DESC,i.asset`, [id]);
  const required = intents.map(({ asset, pinned }) => ({ asset, pinned }));
  const conflict = async (message: string) => {
    await tx.query("UPDATE memory SET hero=NULL,selection_accepted=false,automatic_picks=false,place_pick_conflict=$2,refresh_picks_at=NULL,pick_count=7,revision=revision+1,selection_revision=selection_revision+1 WHERE id=$1", [id, message]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1", [id]);
  };
  if (required.length > 7) {
    await conflict("More than seven saved picks now share this place and day. Choose up to seven to print.");
    return;
  }
  if (required.length > memory.pick_count) {
    memory.pick_count = required.length;
    await tx.query("UPDATE memory SET pick_count=$2 WHERE id=$1", [id, required.length]);
  }
  const { candidates, overrides, picks: existing } = await reviewData(tx, id, undefined, !required.some((pick) => !pick.pinned));
  const available = new Set(candidates.filter((candidate) => !candidate.excluded).map(({ id }) => id));
  const protectedPicks = required.filter(({ asset }) => available.has(asset));
  const reviewed = intents.some(({ reviewed }) => reviewed);
  if (protectedPicks.length !== required.length) {
    await conflict("A saved pick is unavailable. Choose which photos to print.");
    return;
  }
  if (new Set(protectedPicks.map(({ asset }) => candidates.find(({ id }) => id === asset)?.stack)).size !== protectedPicks.length) {
    await conflict("Saved picks now share a photo stack. Choose one from each stack to print.");
    return;
  }
  if (reviewed && protectedPicks.length) {
    const hero = intents.find(({ asset, was_hero }) => was_hero && available.has(asset))?.asset ?? protectedPicks[0].asset;
    await savePicks(tx, memory, protectedPicks, hero, "place-day reviewed");
  } else {
    const { rows: [editorial] } = await tx.query<{ composed: boolean }>(`SELECT p.book_composition IS NOT NULL
      AND p.book_composition->'recipes' ? m.id::text AS composed FROM memory m JOIN project p ON p.id=m.project WHERE m.id=$1`, [id]);
    const seeds = protectedPicks.map(pick=>({...pick,pinned:true}));
    const protectedIds = new Set(seeds.map(pick => pick.asset));
    const usedStacks = new Set(seeds.map(pick => candidates.find(candidate => candidate.id === pick.asset)?.stack));
    if (editorial?.composed) for (const pick of existing) {
      const candidate = candidates.find(item => item.id === pick.asset && !item.excluded);
      if (seeds.length < memory.pick_count && candidate && !protectedIds.has(pick.asset) && !usedStacks.has(candidate.stack)) {
        seeds.push({ ...pick, pinned: true });
        usedStacks.add(candidate.stack);
      }
    }
    const limit = editorial?.composed && existing.length ? Math.max(existing.length, seeds.length) : memory.pick_count;
    const next = suggest(candidates, seeds, overrides, undefined, Math.min(memory.pick_count, limit));
    const pins = new Set(protectedPicks.filter(pick => pick.pinned).map(pick => pick.asset));
    const chosen = next.picks.map(pick => ({ ...pick, pinned: pins.has(pick.asset) }));
    await savePicks(tx, memory, chosen, chosen.some(pick => pick.asset === memory.hero) ? memory.hero : next.hero, "place-day automatic", true);
  }
}

export async function refreshAutomaticPicks(project?: string) {
  const { rows } = await pool.query<{ id: string; project: string }>(`SELECT m.id,m.project FROM memory m
    JOIN project p ON p.id=m.project WHERE m.refresh_picks_at IS NOT NULL AND m.place_pick_conflict IS NULL AND p.archived_at IS NULL AND NOT p.conversion_draft
    AND ($1::uuid IS NULL OR m.project=$1) ORDER BY m.refresh_picks_at,m.id LIMIT 24`, [project ?? null]);
  for (const item of rows) await transaction(async (tx) => {
    const project = await tx.query("SELECT 1 FROM project WHERE id=$1 AND archived_at IS NULL FOR UPDATE", [item.project]);
    if (!project.rowCount) return;
    const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m
      WHERE m.id=$1 AND m.project=$2 AND m.refresh_picks_at IS NOT NULL AND m.place_pick_conflict IS NULL FOR UPDATE`, [item.id, item.project]);
    if (!memory) return;
    const { rows: [editorial] } = await tx.query<{ composed: boolean; cover_asset: string|null }>(`SELECT cover_asset,book_composition IS NOT NULL
      AND book_composition->'recipes' ? $2 AS composed FROM project WHERE id=$1`, [item.project, memory.id]);
    const { candidates, overrides, picks, map, photos } = await reviewData(tx, memory.id, undefined, memory.automatic_picks);
    if (editorial?.composed && picks.length && picks.every(pick => candidates.some(candidate => candidate.id === pick.asset && !candidate.excluded))) {
      await tx.query("UPDATE memory SET refresh_picks_at=NULL WHERE id=$1", [memory.id]);
      return;
    }
    const input = memory.automatic_picks ? await curationInput(tx, memory.id) : undefined;
    const scores = input ? await savedCuration(tx, memory.id, input.snapshot) : undefined;
    if (input) await queueCuration(tx, memory.id, item.project, input, Boolean(scores));
    const deliberate = new Set(photos.filter(photo=>photo.crop_zoom!==1||photo.focal_x!==.5||photo.focal_y!==.5).map(photo=>photo.id));
    const required = picks.filter(pick=>pick.pinned || deliberate.has(pick.asset) || pick.asset===editorial?.cover_asset || memory.frame_order?.includes(pick.asset));
    if (memory.automatic_picks && required.some(pick=>!candidates.some(photo=>photo.id===pick.asset&&!photo.excluded))) {
      await refreshPlaceDayPicks(tx,memory.id);
      await touchBook(tx,item.project);
      return;
    }
    const next = memory.automatic_picks ? suggest(candidates,required.map(pick=>({...pick,pinned:true})),overrides,scores,memory.pick_count) : { picks, hero: memory.hero };
    if (memory.automatic_picks) {
      const pins=new Set(picks.filter(pick=>pick.pinned).map(pick=>pick.asset));
      next.picks=orderedFramePicks(next.picks.map(pick=>({...pick,pinned:pins.has(pick.asset)})),memory.frame_order);
    }
    let changed = false;
    if (next.hero === memory.hero && next.picks.length === picks.length && next.picks.every((pick, index) => picks[index].asset === pick.asset)) {
      const selectionChanges = await tx.query(`SELECT 1 FROM selection_item s JOIN jsonb_each_text($2::jsonb) entry ON s.asset=entry.key::uuid
        WHERE s.memory=$1 AND s.stack<>entry.value::uuid LIMIT 1`, [memory.id, map]);
      if (selectionChanges.rowCount) await tx.query("DELETE FROM selection_item WHERE memory=$1", [memory.id]);
      const { rowCount } = await tx.query(`UPDATE memory_asset ma SET stack=entry.value::uuid FROM jsonb_each_text($2::jsonb) entry
        WHERE ma.memory=$1 AND ma.asset=entry.key::uuid AND ma.stack<>entry.value::uuid`, [memory.id, map]);
      if (selectionChanges.rowCount) await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned)
        SELECT $1,asset,stack,position,pinned FROM jsonb_to_recordset($2::jsonb) AS s(asset uuid,stack uuid,position int,pinned bool)`,
        [memory.id, JSON.stringify(picks.map((pick, index) => ({ ...pick, stack: map[pick.asset], position: index + 1 })))]);
      changed = Boolean(rowCount);
      await tx.query(`UPDATE memory SET refresh_picks_at=NULL,stack_revision=stack_revision+$2,revision=revision+$2 WHERE id=$1`, [memory.id, Number(changed)]);
    } else {
      await savePicks(tx, memory, next.picks, next.hero, "automatic");
      changed = true;
    }
    if (changed) {
      await tx.query(`WITH updated AS (UPDATE project SET revision=revision+1,updated_at=now()
        WHERE id=$1 RETURNING revision)
        UPDATE board_change SET after_revision=updated.revision FROM updated
        WHERE project=$1 AND NOT undone AND NOT (before_state ? 'bookSettings')
          AND before_state->>'kind' IS DISTINCT FROM 'photoOmission' AND after_revision=updated.revision-1`, [item.project]);
    }
  });
}

export async function editMemory(owner: string, project: string, memory: string, data: MemoryEdit) {
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project, data.op !== "delete");
    await tx.query("UPDATE project SET editorial_pending=false WHERE id=$1 AND editorial_pending", [project]);
    const { rows: [record] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE m.id=$1 AND m.project=$2`, [memory, project]);
    if (!record) throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
    if (record.revision !== ("fields" in data ? data.fields.revision : data.revision)) {
      throw new BookError("REVISION_CONFLICT", "This memory changed. Reload it before saving.", 409);
    }
    if (data.op === "frameSwap" || data.op === "frameSwitch" || data.op === "pinPick" || data.op === "photoPreference" || data.op === "pickOrder") {
      if (record.place_pick_conflict || !record.included)
        throw new BookError("PICK_CHANGED", "Open the current memory before changing these photos.", 409);
      if (data.op === "frameSwap" || data.op === "frameSwitch" || data.op === "pinPick") {
        if (book.revision !== data.bookRevision) throw new BookError("PREVIEW_CHANGED", "The book changed. Review the updated pages.", 409);
        const { requireFrameOccurrence } = await import("./books");
        await requireFrameOccurrence(tx, book.owner, project, memory, data.page, data.op === "frameSwap" ? data.replace : data.asset,
          data.op === "frameSwitch" ? data.other : undefined);
      }
      if (data.op === "photoPreference" && data.bookRevision !== undefined && data.bookRevision !== book.revision)
        throw new BookError("PREVIEW_CHANGED", "The book changed. Review the updated photos.", 409);
      const before = await captureBoardChange(tx, project, [memory], []);
      const { candidates, picks } = await reviewData(tx, memory, undefined, record.automatic_picks);
      const replacing = data.op === "frameSwap" || data.op === "photoPreference" && data.mode === "replace";
      const target = replacing ? data.replace : data.asset;
      const index = picks.findIndex(({ asset }) => asset === target);
      const available = candidates.find(({ id }) => id === data.asset);
      let next = picks.map((pick) => ({ ...pick }));
      let hero = record.hero;
      let explicitOrder = false;
      if (replacing) {
        if (index < 0 || picks.some(({ asset }) => asset === data.asset) || !available || available.excluded)
          throw new BookError("INVALID_SELECTION", "Choose an available alternative from this visit.", 409);
        next[index] = { asset: data.asset, pinned: true };
        validateSelection(next, hero === target ? data.asset : hero, candidates, record.pick_count);
        await tx.query("UPDATE memory_asset SET excluded=true WHERE memory=$1 AND asset=$2", [memory, target]);
        if (hero === target) hero = data.asset;
        explicitOrder = true;
      } else if (data.op === "frameSwitch" || data.op === "pickOrder") {
        const other = next.findIndex(({ asset }) => asset === data.other);
        if (index < 0 || other < 0 || other === index) throw new BookError("PICK_CHANGED", "Choose two picked photos from this visit.", 409);
        [next[index], next[other]] = [next[other], next[index]];
        explicitOrder = true;
      } else if (data.op === "pinPick") {
        if (index < 0) throw new BookError("PICK_CHANGED", "This photo is no longer in the book.", 409);
        next[index].pinned = data.pinned;
      } else if (data.op === "photoPreference") {
        if (!available) throw new BookError("PHOTO_NOT_FOUND", "This photo is unavailable in this visit.", 409);
        if (data.mode === "keep") {
          if (index >= 0) next[index].pinned = true;
          else next.push({ asset: data.asset, pinned: true });
        } else if (data.mode === "unpin" || data.mode === "feature") {
          if (index < 0) throw new BookError("PICK_CHANGED", "This photo is no longer picked.", 409);
          next[index].pinned = data.mode === "feature";
          if (data.mode === "feature") hero = data.asset;
        } else if (data.mode === "leave" || data.mode === "restore") {
          const excluding = data.mode === "leave";
          if (excluding && candidates.filter((candidate) => !candidate.excluded && candidate.id !== data.asset).length === 0)
            throw new BookError("LAST_PHOTO", "Leave out this memory if you do not want any photo from this visit to print.", 409);
          await tx.query("UPDATE memory_asset SET excluded=$3 WHERE memory=$1 AND asset=$2", [memory, data.asset, excluding]);
          if (excluding) next = next.filter(({ asset }) => asset !== data.asset);
          const refreshed = await reviewData(tx, memory, undefined, record.automatic_picks);
          if (record.automatic_picks || !next.length) next = suggest(refreshed.candidates, next.filter(({ pinned }) => pinned), refreshed.overrides, undefined, record.pick_count).picks;
        }
      }
      if (!next.some(({ asset }) => asset === hero)) hero = next[0]?.asset ?? null;
      const frameOrder = explicitOrder ? next.map(({ asset }) => asset) : record.frame_order ?? [];
      await tx.query("UPDATE memory SET frame_order=$2 WHERE id=$1", [memory, frameOrder]);
      await savePicks(tx, { ...record, frame_order: frameOrder }, next, hero, data.op, record.automatic_picks);
      await rememberEditorialIntent(tx, project, [memory]);
      await touchBook(tx, project);
      const change = randomUUID();
      await saveBoardChange(tx, owner, project, before, { change, memory, revision: book.revision + 1,
        memoryRevision: record.revision + 1, message: "Photo choice saved." });
      return { revision: record.revision + 1, change };
    }
    if (data.op === "resolvePlacePicks") {
      if (!record.place_pick_conflict || !data.fields.picks.length) throw new BookError("PLACE_PICK_CONFLICT", "Choose the saved photos to print.", 409);
      await savePicks(tx, record, data.fields.picks, data.fields.hero, "reviewed");
      await rememberEditorialIntent(tx, project, [memory]);
      await touchBook(tx, project);
      return { revision: record.revision + 1, change: null };
    }
      if (data.op === "focal" && (data.bookRevision !== undefined || data.page !== undefined || data.zoom !== undefined)) {
        if (book.revision !== data.bookRevision || !data.page) throw new BookError("PREVIEW_CHANGED", "The book changed. Open the current crop.", 409);
        const { requireFrameOccurrence } = await import("./books");
        const frame = await requireFrameOccurrence(tx, book.owner, project, memory, data.page, data.asset);
        if (data.zoom !== undefined && !frame.cropIntent) throw new BookError("CROP_FIT", "Switch photo framing to Fill before cropping this photo.", 409);
      }
      if (record.place_pick_conflict && ["selection", "pickCount", "stack", "stackGroup", "stackKey"].includes(data.op))
        throw new BookError("PLACE_PICK_CONFLICT", "Review the saved picks in this memory first.", 409);
      if (data.op === "delete") {
        await tx.query("UPDATE memory SET included=false,revision=revision+1 WHERE id=$1", [memory]);
        await touchBook(tx, project);
        return { revision: record.revision + 1, change: null };
      }
      if (data.op === "move") {
        const matching = await tx.query("SELECT asset FROM memory_asset WHERE memory=$1 AND asset=ANY($2::uuid[])", [memory, data.assets]);
        if (matching.rowCount !== new Set(data.assets).size) throw new BookError("INVALID_MEMBERSHIP", "Some photos moved. Review the refreshed memory.", 409);
        const place = data.to ? await placeFromMemory(tx, project, data.to) : null;
        const result = await applyPlacement(tx, owner, project, { ...(place ? { op: "setPlace" as const, place } : { op: "clearPlace" as const }),
          request: placementRequest(), assets: data.assets });
        return { revision: record.revision + 1, change: result.change };
      }
      if (data.op === "story") {
        const { fields } = data;
        if (fields.startDate !== undefined && fields.startDate !== record.start_date || fields.endDate !== undefined && fields.endDate !== record.end_date)
          throw new BookError("DATE_REQUIRED", "Edit the capture day on the photo.", 409);
        if (fields.canonicalPlaceId || fields.location !== undefined && fields.location !== record.location ||
          fields.coordinates !== undefined && (fields.coordinates?.latitude ?? null) !== record.latitude ||
          fields.coordinates !== undefined && (fields.coordinates?.longitude ?? null) !== record.longitude ||
          fields.googlePlaceId !== undefined && fields.googlePlaceId !== record.google_place_id) {
          if (owner !== book.owner && !fields.canonicalPlaceId) throw new BookError("PLACE_SCOPE", "Choose a place already in this book.", 403);
          const { rows } = await tx.query<{ asset: string }>("SELECT asset FROM memory_asset WHERE memory=$1 ORDER BY asset", [memory]);
          const place = fields.canonicalPlaceId ? { op: "setPlace" as const, place: fields.canonicalPlaceId }
            : fields.location || fields.googlePlaceId ? { op: "namePlace" as const, place: {
            label: fields.location || null, point: fields.coordinates ?? null, googlePlaceId: fields.googlePlaceId ?? undefined } } : { op: "clearPlace" as const };
          const result = await applyPlacement(tx, owner, project, { ...place, request: placementRequest(), assets: rows.map(({ asset }) => asset) });
          return { revision: record.revision + 1, change: result.change };
        }
        await tx.query(`UPDATE memory SET title=coalesce($2,title),description=coalesce($3,description),
          included=coalesce($4,included),position=coalesce($5,position),title_manual=title_manual OR ($2 IS NOT NULL AND title<>$2),
          protected=true,revision=revision+1 WHERE id=$1`, [memory, fields.title ?? null, fields.description ?? null, fields.included ?? null, fields.position ?? null]);
        if (fields.position !== undefined) await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [project, { kind: "manual" }]);
        await touchBook(tx, project);
        return { revision: record.revision + 1, change: null };
      }
    const before = data.op === "stack" || data.op === "stackGroup" || data.op === "focal" ? await captureBoardChange(tx, project, [memory], []) : null;
    if (data.op === "selection") {
      await savePicks(tx, record, data.fields.picks, data.fields.hero, "reviewed");
    } else if (data.op === "pickCount") {
      const { candidates, picks, overrides } = await reviewData(tx, memory, undefined, record.automatic_picks);
      const pins = picks.filter((pick) => pick.pinned);
      if (data.count < (record.automatic_picks ? pins.length : picks.length)) {
        throw new BookError("PICK_COUNT", record.automatic_picks ? "Unpin photos before setting a smaller count."
          : "Remove picks before setting a smaller count.", 409);
      }
      const prior = record.automatic_picks ? await curationInput(tx, memory) : null;
      await tx.query("UPDATE memory SET pick_count=$2,pick_limit_override=$2,protected=true,revision=revision+1 WHERE id=$1", [memory, data.count]);
      if (prior) {
        const next = suggest(candidates, pins, overrides, await savedCuration(tx, memory, prior.snapshot), data.count);
        await savePicks(tx, { ...record, pick_count: data.count }, next.picks, next.hero, "automatic");
        await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE id=$1", [memory]);
        await touchBook(tx, project);
        return { revision: record.revision + 2, change: null };
      }
    } else if (data.op === "stackKey") {
      const { picks, map, photos } = await reviewData(tx, memory);
      const stack = photos.filter((photo) => map[photo.id] === map[data.asset] && !photo.excluded);
      if (stack.length < 2 || !stack.some((photo) => photo.id === data.asset)) {
        throw new BookError("INVALID_STACK", "Choose a photo in this stack.");
      }
      await tx.query(`UPDATE memory_asset SET stack_preferred_at=CASE WHEN asset=$2 THEN now() ELSE NULL END
        WHERE memory=$1 AND asset=ANY($3::uuid[])`, [memory, data.asset, stack.map(({ id }) => id)]);
      const previous = picks.find(({ asset }) => asset !== data.asset && map[asset] === map[data.asset]);
      if (previous) {
        await savePicks(tx, record, picks.map((pick) => pick === previous ? { asset: data.asset, pinned: pick.pinned } : pick),
          record.hero === previous.asset ? data.asset : record.hero, "stack key");
        await tx.query("UPDATE project SET cover_asset=$2 WHERE id=$1 AND cover_asset=$3", [project, data.asset, previous.asset]);
      } else {
        await tx.query("UPDATE memory SET revision=revision+1,stack_revision=stack_revision+1 WHERE id=$1", [memory]);
      }
    } else if (data.op === "stack") {
      const [left, right] = [data.left, data.right].sort();
      const proposed = await reviewData(tx, memory, { left, right, together: data.together });
      if (left === right || ![left, right].every((id) => proposed.map[id])) throw new BookError("INVALID_STACK", "Choose two photos in this memory.");
      validateSelection(proposed.picks, record.hero, proposed.candidates);
      await tx.query(`INSERT INTO stack_override(memory,left_asset,right_asset,together) VALUES ($1,$2,$3,$4)
        ON CONFLICT (memory,left_asset,right_asset) DO UPDATE SET together=excluded.together`, [memory, left, right, data.together]);
      await savePicks(tx, record, proposed.picks, record.hero, "stack correction");
    } else if (data.op === "stackGroup") {
      const { candidates, picks } = await reviewData(tx, memory);
      const photo = candidates.find((item) => item.id === data.asset);
      const other = data.destination ? candidates.find((item) => item.id === data.destination) : null;
      if (!photo || (data.destination && !other) || (other && photo.stack === other.stack)) {
        throw new BookError("INVALID_STACK", "Choose photos from different stacks.");
      }
      const leftGroup = candidates.filter((item) => item.stack === photo.stack).map((item) => item.id);
      const rightGroup = other ? candidates.filter((item) => item.stack === other.stack).map((item) => item.id) : [];
      if (other) {
        await tx.query(`DELETE FROM stack_override WHERE memory=$1 AND NOT together AND
          ((left_asset=ANY($2::uuid[]) AND right_asset=ANY($3::uuid[])) OR (left_asset=ANY($3::uuid[]) AND right_asset=ANY($2::uuid[])))`,
        [memory, leftGroup, rightGroup]);
      } else {
        await tx.query(`DELETE FROM stack_override WHERE memory=$1 AND together AND (left_asset=$2 OR right_asset=$2)`, [memory, photo.id]);
      }
      const members = other ? [...leftGroup, ...rightGroup] : leftGroup;
      for (const member of members.filter((item) => item !== photo.id)) {
        const [left, right] = [photo.id, member].sort();
        await tx.query(`INSERT INTO stack_override(memory,left_asset,right_asset,together) VALUES ($1,$2,$3,$4)
          ON CONFLICT (memory,left_asset,right_asset) DO UPDATE SET together=excluded.together`, [memory, left, right, Boolean(other)]);
      }
      await savePicks(tx, record, picks, record.hero, other ? "merged stacks" : "split stack");
    } else if (data.op === "exclude") {
      const { picks } = await reviewData(tx, memory);
      if (data.excluded && picks.some((pick) => pick.asset === data.asset)) throw new BookError("SELECTED_PHOTO", "Remove this photo from your picks before excluding it.");
      if (!(await tx.query("UPDATE memory_asset SET excluded=$3 WHERE memory=$1 AND asset=$2", [memory, data.asset, data.excluded])).rowCount) {
        throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
      }
      await tx.query("UPDATE memory SET revision=revision+1,membership_revision=membership_revision+1,protected=true WHERE id=$1", [memory]);
    } else {
      if (!(await tx.query("UPDATE memory_asset SET focal_x=$3,focal_y=$4,crop_zoom=coalesce($5,crop_zoom) WHERE memory=$1 AND asset=$2", [memory, data.asset, data.point.x, data.point.y, data.zoom ?? null])).rowCount) {
        throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
      }
      if (before) before.crop = { asset: data.asset };
      await tx.query("UPDATE memory SET revision=revision+1 WHERE id=$1", [memory]);
      await rememberEditorialIntent(tx, project, [memory]);
    }
    if (data.op === "stack" || data.op === "stackGroup") {
      await rememberEditorialIntent(tx, project, [memory]);
      const { rows } = await tx.query<{ asset: string }>("SELECT asset FROM memory_asset WHERE memory=$1 ORDER BY asset", [memory]);
      await schedulePlaceEvidence(tx, book.owner, rows.map(({ asset }) => asset), true, project);
    }
    await touchBook(tx, project);
    const change = before ? randomUUID() : null;
    if (before && change) await saveBoardChange(tx, owner, project, before, {
      change, memory, revision: book.revision + 1,
      ...(data.op === "focal" ? { memoryRevision: record.revision + 1, message: "Crop updated." } : { message: "Similar shots updated." }),
    });
    return { revision: record.revision + 1, change };
  });
}

export async function readReplacement(owner: string, transfer: string) {
  const { rows: [row] } = await pool.query<{ id: string | null; state: string; width: number | null; height: number | null; batch: string | null }>(
    `SELECT a.id,CASE WHEN s.state='excluded' OR a.state='failed' THEN 'failed'
      WHEN s.state='staged' THEN 'review' WHEN s.state='uploaded' AND a.state='ready' THEN 'ready' ELSE 'waiting' END AS state,
      a.width,a.height,CASE WHEN s.state='staged' THEN s.batch END AS batch
    FROM upload_session s JOIN project p ON p.id=s.project AND p.owner=s.owner AND p.library_import
    LEFT JOIN asset a ON a.id=s.asset AND a.owner=s.owner AND a.deleted_at IS NULL
    WHERE s.id=$1 AND s.owner=$2`, [transfer, owner]);
  return row ?? { id: null, state: "waiting", width: null, height: null, batch: null };
}

export async function replacePrintPhoto(owner: string, project: string, input: {
  revision: number; transfer: string; asset: string;
}) {
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.revision !== input.revision) throw new BookError("BOOK_CHANGED", "The book changed. Review the replacement again.", 409);
    const { rows: [replacement] } = await tx.query<{ id: string; width: number; height: number }>(`SELECT a.id,a.width,a.height
      FROM upload_session s JOIN project p ON p.id=s.project AND p.library_import
      JOIN asset a ON a.id=s.asset AND a.owner=s.owner AND a.deleted_at IS NULL AND a.state='ready'
      WHERE s.owner=$1 AND s.id=$2 AND s.state='uploaded' FOR KEY SHARE OF a`, [owner, input.transfer]);
    if (!replacement) throw new BookError("PHOTO_NOT_READY", "The new photo is still being prepared.", 409);
    const { rows: [source] } = await tx.query<{ memory: string; width: number; height: number; focal_x: number; focal_y: number; crop_zoom: number; original_missing: boolean }>(
      `SELECT ma.memory,a.width,a.height,a.original_missing,ma.focal_x,ma.focal_y,ma.crop_zoom FROM memory_asset ma JOIN asset a ON a.id=ma.asset
      JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
      WHERE ma.project=$1 AND ma.asset=$2 AND a.owner=$3 AND a.deleted_at IS NULL`, [project, input.asset, owner]);
    if (!source) throw new BookError("PICK_CHANGED", "This photo is no longer in a spread.", 409);
    if (!source.original_missing && replacement.width * replacement.height <= source.width * source.height) {
      throw new BookError("IMAGE_RESOLUTION", "Choose a version with more pixels than the current photo.", 409);
    }
    const { rowCount } = await tx.query(`INSERT INTO project_asset(project,asset,owner,overrides,board_position)
      SELECT project,$3,owner,overrides,board_position FROM project_asset WHERE project=$1 AND asset=$2 AND included
      ON CONFLICT(project,asset) DO UPDATE SET included=true,overrides=excluded.overrides,board_position=excluded.board_position
      WHERE NOT project_asset.included`, [project, input.asset, replacement.id]);
    if (!rowCount) throw new BookError("PHOTO_ALREADY_IN_BOOK", "This version is already in the book.", 409);
    const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE m.id=$1`, [source.memory]);
    const { picks } = await reviewData(tx, memory.id);
    await syncPlaceDayMemories(tx, project, [replacement.id]);
      if (!(await tx.query("SELECT 1 FROM memory_asset WHERE memory=$1 AND asset=$2", [memory.id, replacement.id])).rowCount)
        throw new BookError("PLACE_REQUIRED", "Set the replacement photo’s place and capture day to match this memory first.", 409);
    await tx.query("UPDATE memory_asset SET focal_x=$3,focal_y=$4,crop_zoom=$5 WHERE memory=$1 AND asset=$2",
      [memory.id, replacement.id, source.focal_x, source.focal_y, source.crop_zoom]);
    await savePicks(tx, memory, picks.map((pick) => pick.asset === input.asset ? { ...pick, asset: replacement.id } : pick),
      memory.hero === input.asset ? replacement.id : memory.hero, "print photo replacement");
    await tx.query("UPDATE project SET cover_asset=$2 WHERE id=$1 AND cover_asset=$3", [project, replacement.id, input.asset]);
    await detachBookPhotos(tx, [project], [input.asset]);
  });
}
