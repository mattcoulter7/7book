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
import { checkVenueMove, queueVenueReconciliation } from "./memory-venues";
import { newMemory } from "./memory-grouping";
import { captureBoardChange, saveBoardChange } from "./board-history";
import { memoryEvidence, orderMemories, summarizeMemory, type MemoryOrder } from "./memory-order";
import { editableProjectOwner } from "./sharing";
import { detachBookPhotos } from "./photo-removal";
import { applyPlacement, placeFromMemory, placementRequest } from "./photo-placement";
import { syncPlaceDayMemories, effectivePhotoPlacement, rememberEditorialIntent } from "./place-day";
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
  title_manual: boolean;
  grouping: string | null;
  google_place_id: string | null;
  place_identity?: string | null;
  place_id?: string | null;
  place_regions?: string[];
  place_pick_conflict?: string | null;
  frame_order?: string[];
};
export type MemoryPhoto = {
  id: string; name: string; stack: string; excluded: boolean; focal_x: number; focal_y: number;
  width: number; height: number;
  assessment: Editorial | null; legacy: { summary: string | null; explanation: string | null; score: number | null } | null;
  embedded: boolean; visionState: string | null; embeddingState: string | null;
  note?: string;
  stackKey: boolean;
};
type Row = Omit<MemoryPhoto, "legacy" | "stackKey"> & { legacy: Record<string, unknown> | null; vector: string | null; hash: string | null;
  stack_preferred_at: Date | null; edited: boolean;
  raw: Record<string, unknown> | null; overrides: Record<string, unknown>; project: string; owner: string; pipeline_version: number; original_missing: boolean };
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
  z.object({ op: z.literal("focal"), revision, asset: id, point: unit, bookRevision: revision.optional(), page: z.number().int().positive().optional() }),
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
  m.selection_accepted,m.included,m.accent,m.hero,m.context_note,m.context_revision,m.note_printable,m.automatic_picks,m.pick_count,m.title_manual,m.grouping,m.google_place_id,m.place_identity,m.place_id,m.place_regions,m.place_pick_conflict,m.frame_order`;

export async function lockProject(tx: Tx, actor: string, project: string, allowEditor = false) {
  const editorOwner = allowEditor ? await editableProjectOwner(tx, actor, project) : undefined;
  const { rows: [book] } = await tx.query<{ revision: number; memory_order: MemoryOrder; owner: string; pipeline_version: number; conversion_draft: boolean }>(
    "SELECT revision,memory_order,owner,pipeline_version,conversion_draft FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL FOR UPDATE", [project, editorOwner ?? actor]);
  if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  if (book.owner !== actor && !await editableProjectOwner(tx, actor, project)) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  return book;
}

export async function touchBook(tx: Tx, project: string) {
  await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [project]);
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
      FROM memory m JOIN project p ON p.id=m.project WHERE m.project=$1 AND p.owner=$2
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
    const { rows: [record] } = await tx.query<Memory & { trip: string | null }>(`SELECT ${memoryColumns},m.trip
      FROM memory m JOIN project p ON p.id=m.project
      WHERE m.id=$1 AND m.project=$2 AND p.owner=$3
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

export async function reviewData(tx: Tx, memory: string, pending?: Override, automatic = false) {
  const { rows } = await tx.query<Row>(`SELECT a.id,a.name,a.width,a.height,CASE WHEN a.note_printable THEN a.context_note END AS note,
    ma.project,a.owner,p.pipeline_version,a.original_missing,
    ma.excluded,ma.focal_x,ma.focal_y,ma.stack,ma.stack_preferred_at,edited_takeout_variant(a.name) AS edited,
    editorial.result AS assessment,
    previous.result AS legacy,
    (ae.asset IS NOT NULL) AS embedded,ae.embedding::text AS vector,md.technical->>'hash' AS hash,
    embedding.state AS "embeddingState",vision.state AS "visionState",
    md.raw,pa.overrides
    FROM memory_asset ma JOIN asset a ON a.id=ma.asset AND a.state='ready' AND a.deleted_at IS NULL
    JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
    JOIN project p ON p.id=ma.project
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
    WHERE ma.memory=$1 ORDER BY pa.board_position NULLS LAST,a.created_at,a.id`,
  [memory, rubric, editorialVersion, embeddingSpace, lock.preprocessingVersion, previousEditorialVersion, readableEditorialVersions]);
  const { rows: picks } = await tx.query<Pick>("SELECT asset,pinned FROM selection_item WHERE memory=$1 ORDER BY position", [memory]);
  const { rows: savedOverrides } = await tx.query<Override>(`SELECT left_asset AS "left",right_asset AS "right",together
    FROM stack_override WHERE memory=$1 ORDER BY left_asset,right_asset`, [memory]);
  const overrides = pending ? [...savedOverrides.filter((pair) => pairKey(pair.left, pair.right) !== pairKey(pending.left, pending.right)), pending] : savedOverrides;
  const effective = new Map(rows[0]?.pipeline_version === 2 ? (await effectivePhotoPlacement(tx, rows[0].owner, rows[0].project, rows.map(({ id }) => id)))
    .map((row) => [row.asset, row]) : []);
  const candidates: Candidate[] = rows.map((row) => {
    const metadata = normalizeMetadata(row.raw ?? {}, row.overrides);
    const placement = effective.get(row.id);
    const analysis = row.assessment ?? row.legacy;
    return {
    id: row.id, excluded: row.excluded || row.pipeline_version === 2 && row.original_missing, hash: row.hash, vector: row.vector ? JSON.parse(row.vector) as number[] : null,
    at: placement ? placement.instant ? Date.parse(placement.instant) : placement.local_time ? Date.parse(placement.local_time + "Z") : null
      : metadata.instant ? Date.parse(metadata.instant) : null, variantKeys: metadata.variantKeys,
    quality: row.assessment ? row.assessment.score / 100
      : typeof row.legacy?.score === "number" ? row.legacy.score / 100 : null,
    type: typeof analysis?.shotType === "string" ? analysis.shotType : undefined,
    people: metadata.people, tags: photoTags(analysis), stackPriority: row.stack_preferred_at?.getTime() ?? Number(row.edited),
    };
  });
  // Emerging automatic stacks may never invalidate reviewed picks or pins.
  const protectedPicks = automatic ? picks.filter((pick) => pick.pinned) : picks;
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
      project: _project, owner: _owner, pipeline_version: _pipeline, original_missing: _missing, legacy, ...photo }) => {
      const old = assessmentSchema.safeParse(legacy);
      const score = old.success ? quality(old.data) : typeof legacy?.score === "number" ? legacy.score / 100 : null;
      const text = (key: string) => typeof legacy?.[key] === "string" ? legacy[key].slice(0, 400) : null;
      return { ...photo, excluded: photo.excluded || _pipeline === 2 && _missing, stack: acceptedMap[photo.id], stackKey: keys.has(photo.id), legacy: legacy ? {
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

async function savePicks(tx: Tx, memory: Memory, picks: Pick[], hero: string | null, source: string, keepAutomatic = source === "automatic") {
  const automatic = keepAutomatic;
  if (automatic) picks = orderedFramePicks(picks, memory.frame_order);
  if (source === "automatic" && memory.hero && picks.some((pick) => pick.asset === memory.hero && pick.pinned)) hero = memory.hero;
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

export async function setBookPickTarget(tx: Tx, project: string, count: number) {
  await tx.query("UPDATE project SET pick_count=$2 WHERE id=$1", [project, count]);
  const { rows } = await tx.query<Memory>(`UPDATE memory m
    SET pick_count=CASE WHEN m.place_pick_conflict IS NOT NULL THEN 7 ELSE greatest($2,(SELECT count(*) FROM selection_item s WHERE s.memory=m.id AND (s.pinned OR NOT m.automatic_picks))) END,
      revision=revision+1,refresh_picks_at=now() WHERE m.project=$1 RETURNING ${memoryColumns}`, [project, count]);
  for (const memory of rows) {
    if (!memory.automatic_picks) continue;
    const { candidates, overrides, picks } = await reviewData(tx, memory.id, undefined, true);
    if (!candidates.length) continue;
    const next = suggest(candidates, picks.filter(({ pinned }) => pinned), overrides, undefined, memory.pick_count);
    await savePicks(tx, memory, next.picks, next.hero, "automatic");
    await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE id=$1", [memory.id]);
  }
}

/** Refresh the affected place-day's picks inside the placement transaction. */
export async function refreshPlaceDayPicks(tx: Tx, id: string) {
  const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE id=$1`, [id]);
  if (!memory) return;
  const { rows: intents } = await tx.query<{ asset: string; pinned: boolean; reviewed: boolean; was_hero: boolean }>(
    `SELECT i.asset,i.pinned,i.reviewed,i.was_hero FROM photo_editorial_intent i
      JOIN memory_asset ma ON ma.project=i.project AND ma.asset=i.asset
      WHERE ma.memory=$1 AND NOT ma.excluded AND (i.pinned OR i.reviewed) ORDER BY i.pick_position NULLS LAST,i.was_hero DESC,i.asset`, [id]);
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
  const { candidates, overrides } = await reviewData(tx, id, undefined, !required.some((pick) => !pick.pinned));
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
    await savePicks(tx, memory, protectedPicks, hero, "reviewed");
  } else {
    const next = suggest(candidates, protectedPicks.filter(({ pinned }) => pinned), overrides, undefined, memory.pick_count);
    await savePicks(tx, memory, next.picks, next.hero, "automatic");
  }
}

export async function refreshAutomaticPicks(project?: string) {
  const { rows } = await pool.query<{ id: string; project: string }>(`SELECT m.id,m.project FROM memory m
    JOIN project p ON p.id=m.project WHERE m.refresh_picks_at IS NOT NULL AND m.place_pick_conflict IS NULL AND p.archived_at IS NULL
    AND ($1::uuid IS NULL OR m.project=$1) ORDER BY m.refresh_picks_at,m.id LIMIT 24`, [project ?? null]);
  for (const item of rows) await transaction(async (tx) => {
    const project = await tx.query("SELECT 1 FROM project WHERE id=$1 AND archived_at IS NULL FOR UPDATE", [item.project]);
    if (!project.rowCount) return;
    const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m
      WHERE m.id=$1 AND m.project=$2 AND m.refresh_picks_at IS NOT NULL AND m.place_pick_conflict IS NULL FOR UPDATE`, [item.id, item.project]);
    if (!memory) return;
    const { candidates, overrides, picks, map } = await reviewData(tx, memory.id, undefined, memory.automatic_picks);
    const input = memory.automatic_picks ? await curationInput(tx, memory.id) : undefined;
    const scores = input ? await savedCuration(tx, memory.id, input.snapshot) : undefined;
    if (input) await queueCuration(tx, memory.id, item.project, input, Boolean(scores));
    const next = memory.automatic_picks ? suggest(candidates, picks.filter((pick) => pick.pinned), overrides, scores, memory.pick_count) : { picks, hero: memory.hero };
    if (memory.automatic_picks) next.picks = orderedFramePicks(next.picks, memory.frame_order);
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
        WHERE project=$1 AND NOT undone AND after_revision=updated.revision-1`, [item.project]);
    }
  });
}

export async function assignPhotos(owner: string, project: string, input: unknown) {
  const data = z.object({ assets: ids, memory: id.nullable(), revision }).parse(input);
  return transaction(async (tx) => {
    const current = await lockProject(tx, owner, project);
    if (current.revision !== data.revision) throw new BookError("REVISION_CONFLICT", "The book changed. Review the refreshed memories and try again.", 409);
    if (current.pipeline_version === 2) {
      if (!data.memory) throw new BookError("PLACE_REQUIRED", "Choose a place for these photos.", 409);
      await applyPlacement(tx, owner, project, { op: "setPlace", request: placementRequest(), revision: data.revision,
        assets: data.assets, place: await placeFromMemory(tx, project, data.memory) });
      return data.memory;
    }
    const target = data.memory ?? await newMemory(tx, project);
    if (!(await tx.query("SELECT 1 FROM memory WHERE id=$1 AND project=$2", [target, project])).rowCount) {
      throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
    }
    await movePhotos(tx, project, [...new Set(data.assets)], target);
    await touchBook(tx, project);
    return target;
  });
}

export async function movePhotos(tx: Tx, project: string, assets: string[], target: string | null, source?: string, automatic = false) {
  if ((await tx.query("SELECT 1 FROM project WHERE id=$1 AND pipeline_version=2", [project])).rowCount)
    throw new BookError("PLACE_REQUIRED", "Set the photos’ place before moving them.", 409);
  const { rows } = await tx.query<{ asset: string; memory: string | null; pinned: boolean | null; excluded: boolean; focal_x: number; focal_y: number }>(`SELECT
    pa.asset,ma.memory,si.pinned,coalesce(ma.excluded,false) AS excluded,coalesce(ma.focal_x,0.5) AS focal_x,coalesce(ma.focal_y,0.5) AS focal_y
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.state='ready' AND a.deleted_at IS NULL
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
    LEFT JOIN selection_item si ON si.memory=ma.memory AND si.asset=pa.asset
    WHERE pa.project=$1 AND pa.included AND pa.asset=ANY($2::uuid[])`, [project, assets]);
  if (rows.length !== assets.length || rows.some((row) => row.memory !== (source ?? null))) {
    throw new BookError("INVALID_MEMBERSHIP", "Some photos moved or became unavailable. Refresh to review them.", 409);
  }
  const incomingPins = rows.filter((row) => row.pinned).map((row) => ({ asset: row.asset, pinned: true }));
  if (!target && incomingPins.length) throw new BookError("PINNED_MOVE", "Unpin these photos before returning them to Unsorted.", 409);
  if ((source ?? null) === target) throw new BookError("SAME_MEMORY", "Choose a different memory.");
  if (target) await checkVenueMove(tx, project, target, assets);
  await queueVenueReconciliation(tx, project);
  await tx.query("UPDATE project_asset SET board_position=NULL WHERE project=$1 AND asset=ANY($2::uuid[])", [project, assets]);
  const { rows: constraints } = source && target ? await tx.query<{ left_asset: string; right_asset: string; together: boolean }>(
    "SELECT left_asset,right_asset,together FROM stack_override WHERE memory=$1 AND left_asset=ANY($2::uuid[]) AND right_asset=ANY($2::uuid[])",
    [source, assets]) : { rows: [] };
  if (source) {
    await tx.query("UPDATE memory SET hero=NULL WHERE id=$1 AND hero=ANY($2::uuid[])", [source, assets]);
    await tx.query("DELETE FROM memory_asset WHERE memory=$1 AND asset=ANY($2::uuid[])", [source, assets]);
    await tx.query(`UPDATE memory SET revision=revision+1,membership_revision=membership_revision+1,selection_revision=selection_revision+1,
      selection_accepted=selection_accepted OR EXISTS(SELECT 1 FROM selection_item WHERE memory=$1),protected=protected OR NOT $2,
      included=included AND EXISTS(SELECT 1 FROM memory_asset WHERE memory=$1) WHERE id=$1`, [source, automatic]);
  }
  if (!target) {
    await tx.query(`INSERT INTO clustering_exception(project,asset,reasons,resolution)
      SELECT $1,asset,ARRAY['Moved to Unsorted'],jsonb_build_object('unsorted',true) FROM unnest($2::uuid[]) asset
      ON CONFLICT (project,asset) DO UPDATE SET reasons=excluded.reasons,suggestion=NULL,resolution=excluded.resolution`, [project, assets]);
    return;
  }
  await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack,excluded,focal_x,focal_y)
    SELECT $1,$2,asset,'confirmed',asset,excluded,focal_x,focal_y
      FROM jsonb_to_recordset($3::jsonb) item(asset uuid,excluded boolean,focal_x float8,focal_y float8)`, [target, project, JSON.stringify(rows)]);
  await tx.query("UPDATE memory SET revision=revision+1,membership_revision=membership_revision+1,protected=protected OR NOT $2 WHERE id=$1", [target, automatic]);
  for (const pair of constraints) await tx.query(
    "INSERT INTO stack_override(memory,left_asset,right_asset,together) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [target, pair.left_asset, pair.right_asset, pair.together]);
  if (incomingPins.length) {
    const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE id=$1`, [target]);
    const { picks, candidates, overrides } = await reviewData(tx, target, undefined, memory.automatic_picks);
    if (memory.automatic_picks) {
      const next = suggest(candidates, [...picks.filter((pick) => pick.pinned), ...incomingPins], overrides, undefined, memory.pick_count);
      await savePicks(tx, memory, next.picks, next.hero, "automatic");
      await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE id=$1", [target]);
    } else {
      await savePicks(tx, memory, [...picks, ...incomingPins], memory.hero ?? incomingPins[0].asset, "moved pins");
    }
  }
  await tx.query(`UPDATE clustering_exception SET resolution=jsonb_build_object('memory',$3::uuid)
    WHERE project=$1 AND asset=ANY($2::uuid[])`, [project, assets, target]);
}

export async function editMemory(owner: string, project: string, memory: string, data: MemoryEdit) {
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project, data.op !== "delete");
    const { rows: [record] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE m.id=$1 AND m.project=$2`, [memory, project]);
    if (!record) throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
    if (record.revision !== ("fields" in data ? data.fields.revision : data.revision)) {
      throw new BookError("REVISION_CONFLICT", "This memory changed. Reload it before saving.", 409);
    }
    if (data.op === "frameSwap" || data.op === "frameSwitch" || data.op === "pinPick" || data.op === "photoPreference" || data.op === "pickOrder") {
      if (book.pipeline_version !== 2 || record.place_pick_conflict || !record.included)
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
      if (book.pipeline_version !== 2 || !record.place_pick_conflict || !data.fields.picks.length) throw new BookError("PLACE_PICK_CONFLICT", "Choose the saved photos to print.", 409);
      await savePicks(tx, record, data.fields.picks, data.fields.hero, "reviewed");
      await rememberEditorialIntent(tx, project, [memory]);
      await touchBook(tx, project);
      return { revision: record.revision + 1, change: null };
    }
    if (book.pipeline_version === 2) {
      if (data.op === "focal" && (data.bookRevision !== undefined || data.page !== undefined)) {
        if (book.revision !== data.bookRevision || !data.page) throw new BookError("PREVIEW_CHANGED", "The book changed. Open the current crop.", 409);
        const { requireFrameOccurrence } = await import("./books");
        await requireFrameOccurrence(tx, book.owner, project, memory, data.page, data.asset);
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
    }
    if (data.op === "delete") {
      await tx.query(`INSERT INTO clustering_exception(project,asset,reasons,resolution)
        SELECT project,asset,ARRAY['Moved to Unsorted'],jsonb_build_object('unsorted',true) FROM memory_asset WHERE memory=$1
        ON CONFLICT(project,asset) DO UPDATE SET reasons=excluded.reasons,resolution=excluded.resolution,suggestion=NULL`, [memory]);
      await tx.query(`UPDATE project SET cover_asset=NULL WHERE id=$1 AND cover_asset IN
        (SELECT asset FROM memory_asset WHERE memory=$2)`, [project, memory]);
      await tx.query("DELETE FROM memory WHERE id=$1", [memory]);
      await touchBook(tx, project);
      return { revision: record.revision + 1, change: null };
    }
    const before = data.op === "stack" || data.op === "stackGroup" ? await captureBoardChange(tx, project, [memory], []) : null;
    if (data.op === "story") {
      const { fields } = data;
      const start = fields.startDate === undefined ? record.start_date : fields.startDate;
      const end = fields.endDate === undefined ? record.end_date : fields.endDate;
      if (start && end && start > end) throw new BookError("DATE_ORDER", "The end date must be on or after the start date.");
      await tx.query(`UPDATE memory SET title=$2,description=$3,location=$4,location_confirmed=$5,start_date=$6,end_date=$7,
        included=$8,position=$9,latitude=$10,longitude=$11,date_confirmed=date_confirmed OR $12,revision=revision+1,
        refresh_picks_at=CASE WHEN automatic_picks AND included<>$8 THEN now() ELSE refresh_picks_at END,
        protected=true,title_manual=title_manual OR $13,place_regions=CASE WHEN $14 THEN $16::jsonb ELSE place_regions END,
        google_place_id=CASE WHEN $14 THEN $15 ELSE google_place_id END,
        place_identity=CASE WHEN $14 THEN NULL ELSE place_identity END WHERE id=$1`,
      [memory, fields.title || (!record.title_manual && fields.locationConfirmed && fields.location) || record.title,
        fields.description ?? record.description, fields.location ?? record.location,
        fields.locationConfirmed ?? record.location_confirmed, start, end, fields.included ?? record.included, fields.position ?? record.position,
        fields.coordinates === undefined ? record.latitude : fields.coordinates?.latitude ?? null,
        fields.coordinates === undefined ? record.longitude : fields.coordinates?.longitude ?? null,
        fields.startDate !== undefined || fields.endDate !== undefined, Boolean(fields.title && fields.title !== record.title),
        fields.location !== undefined || fields.coordinates !== undefined, fields.googlePlaceId ?? null, JSON.stringify(fields.placeDetails?.regions ?? [])]);
      if (fields.position !== undefined) await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [project, { kind: "manual" }]);
      if (fields.applyPlaceToPhotos) {
        if (book.owner !== owner || !fields.locationConfirmed || fields.location === undefined || fields.coordinates === undefined) {
          throw new BookError("PLACE_SCOPE", "Choose a place to apply to the photos in this memory.", 403);
        }
        const { rows: photos } = await tx.query<{ asset: string }>(`SELECT ma.asset FROM memory_asset ma
          JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
          JOIN asset a ON a.id=ma.asset AND a.owner=$2 AND a.deleted_at IS NULL AND a.state='ready'
          WHERE ma.memory=$1 ORDER BY ma.asset`, [memory, owner]);
        if (!photos.length) throw new BookError("PHOTO_UNAVAILABLE", "This memory no longer has photos to update.", 409);
        const { correctPhotos } = await import("./account-gallery");
        const { change } = await correctPhotos(tx, owner, { op: "correct", project, assets: photos.map(({ asset }) => asset),
          fields: { placeLabel: fields.location, googlePlaceId: fields.googlePlaceId ?? null, placeDetails: fields.placeDetails,
            latitude: fields.coordinates?.latitude ?? null, longitude: fields.coordinates?.longitude ?? null } });
        return { revision: record.revision + 1, change };
      }
    } else if (data.op === "selection") {
      await savePicks(tx, record, data.fields.picks, data.fields.hero, "reviewed");
    } else if (data.op === "pickCount") {
      const { candidates, picks, overrides } = await reviewData(tx, memory, undefined, record.automatic_picks);
      const pins = picks.filter((pick) => pick.pinned);
      if (data.count < (record.automatic_picks ? pins.length : picks.length)) {
        throw new BookError("PICK_COUNT", record.automatic_picks ? "Unpin photos before setting a smaller count."
          : "Remove picks before setting a smaller count.", 409);
      }
      const prior = record.automatic_picks ? await curationInput(tx, memory) : null;
      await tx.query("UPDATE memory SET pick_count=$2,protected=true,revision=revision+1 WHERE id=$1", [memory, data.count]);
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
    } else if (data.op === "move") {
      if (data.merge && !data.to) throw new BookError("MEMORY_NOT_FOUND", "Choose the memory to merge into.");
      const target = data.to ?? await newMemory(tx, project);
      if (!(await tx.query("SELECT 1 FROM memory WHERE id=$1 AND project=$2", [target, project])).rowCount) throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
      await movePhotos(tx, project, [...new Set(data.assets)], target, memory);
      if (data.merge) {
        if ((await tx.query("SELECT 1 FROM memory_asset WHERE memory=$1 LIMIT 1", [memory])).rowCount) {
          throw new BookError("MERGE_MEMBERSHIP", "Select every photo in this memory to merge it.", 409);
        }
        await tx.query("UPDATE memory SET included=false WHERE id=$1", [memory]);
      }
    } else if (data.op === "exclude") {
      const { picks } = await reviewData(tx, memory);
      if (data.excluded && picks.some((pick) => pick.asset === data.asset)) throw new BookError("SELECTED_PHOTO", "Remove this photo from your picks before excluding it.");
      if (!(await tx.query("UPDATE memory_asset SET excluded=$3 WHERE memory=$1 AND asset=$2", [memory, data.asset, data.excluded])).rowCount) {
        throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
      }
      await tx.query("UPDATE memory SET revision=revision+1,membership_revision=membership_revision+1,protected=true WHERE id=$1", [memory]);
    } else {
      if (!(await tx.query("UPDATE memory_asset SET focal_x=$3,focal_y=$4 WHERE memory=$1 AND asset=$2", [memory, data.asset, data.point.x, data.point.y])).rowCount) {
        throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
      }
      await tx.query("UPDATE memory SET revision=revision+1 WHERE id=$1", [memory]);
    }
    if (book.pipeline_version === 2 && (data.op === "stack" || data.op === "stackGroup")) {
      await rememberEditorialIntent(tx, project, [memory]);
      const { rows } = await tx.query<{ asset: string }>("SELECT asset FROM memory_asset WHERE memory=$1 ORDER BY asset", [memory]);
      await schedulePlaceEvidence(tx, book.owner, rows.map(({ asset }) => asset), true, project);
    }
    await touchBook(tx, project);
    const change = before ? randomUUID() : null;
    if (before && change) await saveBoardChange(tx, owner, project, before, {
      change, memory, revision: book.revision + 1, message: "Similar shots updated.",
    });
    return { revision: record.revision + 1, change };
  });
}

export async function substituteStandout(owner: string, project: string, input: {
  revision: number; asset: string; memory: string; replace: string;
}) {
  const modern = (await pool.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2 AND archived_at IS NULL", [project, owner])).rowCount;
  if (modern) {
    const detail = await readMemory(owner, project, input.memory);
    if (!detail?.photos.some((photo) => photo.id === input.asset)) throw new BookError("PLACE_DAY_MISMATCH", "Choose another photo from this visit, or change its place first.", 409);
    return editMemory(owner, project, input.memory, { op: "photoPreference", mode: "replace", asset: input.asset, replace: input.replace,
      revision: detail.memory.revision, bookRevision: input.revision });
  }
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.revision !== input.revision) throw new BookError("BOOK_CHANGED", "The book changed. Review the photos again.", 409);
    const { rows: [memory] } = await tx.query<Memory>(`SELECT ${memoryColumns} FROM memory m WHERE m.project=$1 AND m.id=$2 AND m.included`,
      [project, input.memory]);
    if (!memory) throw new BookError("MEMORY_NOT_FOUND", "The memory is unavailable.", 404);
    const { picks } = await reviewData(tx, input.memory);
    const previous = picks.find(({ asset }) => asset === input.replace);
    if (!previous) throw new BookError("PICK_CHANGED", "This photo is no longer picked.", 409);
    const { rows: [standout] } = await tx.query<{ memory: string | null }>(`SELECT ma.memory FROM project_asset pa
      JOIN asset a ON a.id=pa.asset AND a.state='ready' AND a.deleted_at IS NULL
      LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
      WHERE pa.project=$1 AND pa.asset=$2 AND pa.included
        AND NOT EXISTS(SELECT 1 FROM selection_item s JOIN memory m ON m.id=s.memory
          WHERE s.memory=ma.memory AND s.asset=pa.asset AND m.included AND m.selection_accepted AND NOT ma.excluded)`, [project, input.asset]);
    if (!standout) throw new BookError("PICK_CHANGED", "This photo is already picked or unavailable.", 409);
    if (book.pipeline_version === 2) throw new BookError("PREVIEW_CHANGED", "Open the updated book to swap a photo.", 409);
    if (standout.memory !== input.memory) await movePhotos(tx, project, [input.asset], input.memory, standout.memory ?? undefined);
    await tx.query("UPDATE memory_asset SET excluded=false WHERE memory=$1 AND asset=$2", [input.memory, input.asset]);
    await savePicks(tx, memory, picks.map((pick) => pick === previous ? { asset: input.asset, pinned: pick.pinned } : pick),
      memory.hero === previous.asset ? input.asset : memory.hero, "standout substitution");
    await tx.query("UPDATE project SET cover_asset=$2 WHERE id=$1 AND cover_asset=$3", [project, input.asset, input.replace]);
    await touchBook(tx, project);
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
    const { rows: [source] } = await tx.query<{ memory: string; width: number; height: number; focal_x: number; focal_y: number; original_missing: boolean }>(
      `SELECT ma.memory,a.width,a.height,a.original_missing,ma.focal_x,ma.focal_y FROM memory_asset ma JOIN asset a ON a.id=ma.asset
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
    if (book.pipeline_version === 2) {
      await syncPlaceDayMemories(tx, project, [replacement.id]);
      if (!(await tx.query("SELECT 1 FROM memory_asset WHERE memory=$1 AND asset=$2", [memory.id, replacement.id])).rowCount)
        throw new BookError("PLACE_REQUIRED", "Set the replacement photo’s place and capture day to match this memory first.", 409);
    } else await movePhotos(tx, project, [replacement.id], memory.id);
    await tx.query("UPDATE memory_asset SET focal_x=$3,focal_y=$4 WHERE memory=$1 AND asset=$2",
      [memory.id, replacement.id, source.focal_x, source.focal_y]);
    await savePicks(tx, memory, picks.map((pick) => pick.asset === input.asset ? { ...pick, asset: replacement.id } : pick),
      memory.hero === input.asset ? replacement.id : memory.hero, "print photo replacement");
    await tx.query("UPDATE project SET cover_asset=$2 WHERE id=$1 AND cover_asset=$3", [project, replacement.id, input.asset]);
    await detachBookPhotos(tx, [project], [input.asset]);
  });
}
