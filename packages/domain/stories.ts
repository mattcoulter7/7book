import { z } from "zod";
import { readableEditorialVersions, legacyEditorialVersion } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { BookError, id, revision } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { lockProject, touchBook } from "./memories";
import { memoryEvidence, summarizeMemory, type MemoryPosition } from "./memory-order";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { finishIngestionTask, lockIngestionTask, type IngestionTask } from "./task-state";
import { hosted, takeHostedUsage } from "./credits";

export const storyAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("request"), revision, context: z.string().trim().max(2600).optional() }),
  z.object({ op: z.literal("note"), noteRevision: revision, text: z.string().max(2600) }),
  z.object({ op: z.literal("discard"), draft: id }),
  z.object({ op: z.literal("apply"), revision, draft: id, title: z.string().trim().min(1).max(70).optional(), description: z.string().trim().min(1).max(600).optional() }),
  z.object({ op: z.literal("undo"), revision, draft: id }),
]);

export async function editStory(owner: string, project: string, memory: string, data: z.infer<typeof storyAction>) {
  return transaction(async (tx) => {
    await lockProject(tx, owner, project);
    const { rows: [record] } = await tx.query<StoryRecord>(
      `SELECT ${storyFields}
       FROM memory m JOIN project p ON p.id=m.project WHERE m.id=$1 AND m.project=$2`, [memory, project]);
    if (!record) throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
    if (data.op === "note") {
      if (data.noteRevision !== record.context_revision) throw new BookError("NOTE_CHANGED", "This note changed in another tab.", 409);
      await tx.query(`UPDATE memory SET context_note=$2,note_printable=btrim($2)<>'',
        context_revision=context_revision+1,revision=revision+1 WHERE id=$1`, [memory, data.text]);
      await touchBook(tx, project);
      return { revision: record.revision + 1, noteRevision: record.context_revision + 1, notePrintable: Boolean(data.text.trim()) };
    }
    if ("revision" in data && data.revision !== record.revision) throw new BookError("REVISION_CONFLICT", "Reload the memory before continuing.", 409);
    if (data.op === "request") {
      if (record.title_manual) throw new BookError("CUSTOM_NAME", "This memory has a custom name. Edit it directly to change it.", 409);
      if (hosted) await takeHostedUsage(tx, owner, "story", 30);
    if (!await queueStory(tx, owner, project, record, data.context)) throw new BookError("STORY_CONTEXT", "Pick a photo or add a few words about the memory first.");
      return;
    }
    if (data.op === "undo") {
      const { rows: [restored] } = await tx.query<{ previous_text: { title: string; description: string; location?: string } }>(`UPDATE memory_story_draft
        SET state='cancelled',applied_revision=NULL WHERE memory=$1 AND id=$2 AND state='applied' AND applied_revision=$3 AND previous_text IS NOT NULL
        RETURNING previous_text`, [memory, data.draft, record.revision]);
      if (!restored) throw new BookError("STORY_UNDO_STALE", "The story has newer changes.", 409);
      const { title, description } = restored.previous_text;
      await tx.query("UPDATE memory SET title=$2,description=$3,revision=revision+1 WHERE id=$1", [memory, title, description]);
      await touchBook(tx, project);
      return { revision: record.revision + 1 };
    }
    if (data.op === "discard") {
      const changed = await tx.query("UPDATE memory_story_draft SET state='cancelled' WHERE memory=$1 AND id=$2 AND state='pending'", [memory, data.draft]);
      return { cancelled: Boolean(changed.rowCount) };
    }
    if (!data.title && !data.description) throw new BookError("EMPTY_DRAFT", "Choose which parts of the draft to apply.");
    const applied = await tx.query(`UPDATE memory_story_draft SET state='applied',applied_revision=$3,previous_text=$4
      WHERE memory=$1 AND id=$2 AND state='ready'`, [memory, data.draft, record.revision + 1,
      { title: record.title, description: record.description }]);
    if (!applied.rowCount) throw new BookError("DRAFT_UNAVAILABLE", "This draft is unavailable.", 409);
    await tx.query(`UPDATE memory SET title=coalesce($2,title),description=coalesce($3,description),
      title_manual=title_manual OR $2 IS NOT NULL,protected=true,revision=revision+1 WHERE id=$1`, [memory, data.title ?? null, data.description ?? null]);
    await touchBook(tx, project);
    return { revision: record.revision + 1 };
  });
}

type StoryRecord = MemoryPosition & { revision: number; title: string; description: string; book: string; context_note: string;
  context_revision: number; title_manual: boolean };
const storyFields = `m.id,m.position,m.revision,m.title,m.description,m.context_note,m.context_revision,m.location,m.location_confirmed,
  m.start_date::text,m.end_date::text,m.date_confirmed,m.latitude,m.longitude,m.title_manual,m.place_id,m.google_place_id,m.place_regions,p.title AS book`;

async function queueStory(tx: Tx, owner: string, project: string, record: StoryRecord, context = record.context_note) {
  if (record.title_manual) return false;
  const { rows } = await tx.query<{ observation: string | null; venueText: string | null; note: string; thumbnail: string | null;
    raw: Record<string, unknown> | null; overrides: Record<string, unknown> }>(`SELECT
      aa.result->>'observation' AS observation,aa.result->>'venueText' AS "venueText",
      CASE WHEN a.note_printable THEN a.context_note ELSE '' END AS note,t.storage_key AS thumbnail,md.raw,pa.overrides
    FROM selection_item s JOIN asset a ON a.id=s.asset AND a.owner=$2 AND a.deleted_at IS NULL AND a.state='ready'
    JOIN project_asset pa ON pa.project=$3 AND pa.asset=a.id AND pa.included
    JOIN memory_asset ma ON ma.memory=s.memory AND ma.asset=s.asset AND NOT ma.excluded
    LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN asset_derivative t ON t.asset=s.asset AND t.purpose='thumb' AND t.preprocess_version=$4
    LEFT JOIN asset_derivative d ON d.asset=s.asset AND d.purpose='analysis' AND d.preprocess_version=$4
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis a WHERE a.asset=s.asset AND a.input_checksum=d.checksum
      AND a.version=ANY($5::text[]) ORDER BY array_position($5::text[],a.version),a.created_at DESC LIMIT 1) aa ON true
    WHERE s.memory=$1 ORDER BY s.position`,
  [record.id, owner, project, lock.preprocessingVersion, [...readableEditorialVersions, legacyEditorialVersion]]);
  if (!rows.length && !context.trim() && !record.location_confirmed) return false;
  const evidence = summarizeMemory(record, (await memoryEvidence(tx, project, record.id)).get(record.id) ?? []);
  const photos = rows.map(({ observation, venueText, note, raw, overrides }) => {
    const metadata = normalizeMetadata(raw ?? {}, overrides);
    return { observation, venueText, note, date: metadata.dateConflict ? null : metadata.localDate,
      location: metadata.placeConflict ? null : metadata.label };
  });
  const thumbnails = rows.map((photo) => photo.thumbnail);
  const namedPlace = evidence.places.find(({ name }) => name);
  const savedName = namedPlace?.name ?? evidence.destinations.find(({ name }) => name)?.name;
  const input = { promptVersion: 5, project: record.book, title: record.title, existingStory: "",
    dates: [evidence.day, evidence.end !== evidence.day ? evidence.end : null].filter(Boolean).join(" to ") || null,
    location: evidence.location || null, place: evidence.place, confirmedPlace: record.location_confirmed && Boolean(evidence.location),
    leadingVenue: savedName ? { name: savedName, regions: namedPlace?.regions ?? [] } : null,
    photos, thumbnails: thumbnails.every(Boolean) ? thumbnails : [], personalContext: context };
  await tx.query("UPDATE memory_story_draft SET state='cancelled' WHERE memory=$1 AND state='pending'", [record.id]);
  await tx.query("UPDATE memory SET automatic_title_attempted=true WHERE id=$1", [record.id]);
  const { rows: [draft] } = await tx.query<{ id: string }>(`INSERT INTO memory_story_draft(memory,revision,context,input)
    VALUES ($1,$2,$3,$4) RETURNING id`, [record.id, record.revision, context, input]);
  await tx.query("INSERT INTO processing_task(kind,input_key,payload) VALUES ('story',$1,$2)", [draft.id, { draft: draft.id }]);
  return true;
}

export async function regenerateNames(owner: string, project: string, memories: string[] | "all") {
  return transaction(async (tx) => {
    await lockProject(tx, owner, project);
    const { rows } = await tx.query<StoryRecord>(`SELECT ${storyFields} FROM memory m JOIN project p ON p.id=m.project
      WHERE m.project=$1 AND ($2::uuid[] IS NULL OR m.id=ANY($2)) ORDER BY m.position,m.id`, [project, memories === "all" ? null : memories]);
    if (hosted) await takeHostedUsage(tx, owner, "story", 30);
    let queued = 0;
    for (const record of rows) if (await queueStory(tx, owner, project, record)) queued++;
    return { queued, skipped: rows.length - queued };
  });
}

export async function runStory(task: IngestionTask) {
  const { draft } = z.object({ draft: id }).parse(task.payload);
  const { rows: [record] } = await pool.query<{ input: { thumbnails?: string[]; automatic?: boolean; location?: string | null;
    place?: { latitude: number; longitude: number }; confirmedPlace?: boolean; photos?: { venueText?: string | null }[];
    leadingVenue?: { name: string; regions: string[] } | null }; project: string; owner: string }>(`SELECT d.input,m.project,p.owner
    FROM memory_story_draft d JOIN memory m ON m.id=d.memory JOIN project p ON p.id=m.project WHERE d.id=$1 AND d.state='pending' AND NOT p.historical_archive`, [draft]);
  if (!record) return transaction((tx) => finishIngestionTask(tx, task));
  const title = record.input.location ?? record.input.leadingVenue?.name ?? null;
  await transaction(async (tx) => {
    await tx.query("SELECT id FROM project WHERE id=$1 FOR UPDATE", [record.project]);
    if (!await lockIngestionTask(tx, task)) return;
    const { rows: [current] } = await tx.query<{ memory: string; expected: number; revision: number; title: string;
      description: string; location: string; archived_at: Date | null; title_manual: boolean }>(
      `SELECT m.id AS memory,d.revision AS expected,m.revision,m.title,m.description,m.location,p.archived_at,m.title_manual
        FROM memory_story_draft d JOIN memory m ON m.id=d.memory JOIN project p ON p.id=m.project WHERE d.id=$1 AND d.state='pending' AND NOT p.historical_archive`, [draft]);
    const result = title ? { title: title.slice(0, 70), description: "" } : null;
    if (current && current.revision === current.expected && !current.archived_at && !current.title_manual && result) {
      await tx.query(`UPDATE memory SET title=$2,protected=true,revision=revision+1 WHERE id=$1`, [current.memory, result.title]);
      await tx.query(`UPDATE memory_story_draft SET state='applied',output=$2,applied_revision=$3,previous_text=$4 WHERE id=$1`,
        [draft, result, current.revision + 1, { title: current.title, description: current.description, location: current.location }]);
      await touchBook(tx, record.project);
    } else if (current) {
      await tx.query("UPDATE memory_story_draft SET state=$2,output=$3 WHERE id=$1", [draft, result ? "cancelled" : "failed", result]);
    }
    await finishIngestionTask(tx, task);
  });
}
