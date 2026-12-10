import { z } from "zod";
import { editorialVersion, legacyEditorialVersion, legacyRubric, rubric, storyDraftSchema, writeStory } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { BookError, id, revision } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { lockProject, touchBook } from "./memories";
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
    const { rows: [record] } = await tx.query<{ revision: number; title: string; description: string; location: string | null; dates: string | null; book: string;
      context_note: string; context_revision: number }>(
      `SELECT m.revision,m.title,m.description,m.context_note,m.context_revision,CASE WHEN m.location_confirmed THEN m.location END AS location,
        CASE WHEN m.protected THEN m.start_date::text END AS dates,p.title AS book
       FROM memory m JOIN project p ON p.id=m.project WHERE m.id=$1 AND m.project=$2`, [memory, project]);
    if (!record) throw new BookError("MEMORY_NOT_FOUND", "Memory not found.", 404);
    if (data.op === "note") {
      if (data.noteRevision !== record.context_revision) throw new BookError("NOTE_CHANGED", "This note changed in another tab.", 409);
      await tx.query("UPDATE memory SET context_note=$2,context_revision=context_revision+1,revision=revision+1 WHERE id=$1", [memory, data.text]);
      await touchBook(tx, project);
      return { revision: record.revision + 1, noteRevision: record.context_revision + 1 };
    }
    if ("revision" in data && data.revision !== record.revision) throw new BookError("REVISION_CONFLICT", "Reload the memory before continuing.", 409);
    if (data.op === "request") {
      if (hosted) await takeHostedUsage(tx, owner, "story", 30);
      const context = data.context ?? record.context_note;
      await tx.query("DELETE FROM memory_story_draft WHERE memory=$1", [memory]);
      const { rows } = await tx.query<{ observation: string | null; sceneTags: string[] | null; note: string }>(`SELECT
        aa.result->>'observation' AS observation,aa.result->'sceneTags' AS "sceneTags",a.context_note AS note
        FROM selection_item s JOIN asset a ON a.id=s.asset AND a.owner=$7 AND a.deleted_at IS NULL
        LEFT JOIN asset_derivative d ON d.asset=s.asset AND d.purpose='analysis' AND d.preprocess_version=$4
        LEFT JOIN LATERAL (SELECT result FROM asset_analysis a WHERE a.asset=s.asset AND a.input_checksum=d.checksum
          AND ((a.kind=$2 AND a.version=$3) OR (a.kind=$5 AND a.version=$6)) ORDER BY (a.kind=$2) DESC LIMIT 1) aa ON true
        WHERE s.memory=$1 ORDER BY s.position`, [memory, rubric, editorialVersion, lock.preprocessingVersion, legacyRubric, legacyEditorialVersion, owner]);
      if (!rows.some((photo) => photo.observation || photo.note.trim()) && !context.trim() && !record.description) {
        throw new BookError("STORY_CONTEXT", "Add a few words about the memory or wait for a selected photo to be rated.");
      }
      const input = { promptVersion: 2, project: record.book, title: record.title, existingStory: record.description, dates: record.dates,
        location: record.location, photos: rows.filter((photo) => photo.observation || photo.note.trim()), personalContext: context };
      const { rows: [draft] } = await tx.query<{ id: string }>(`INSERT INTO memory_story_draft(memory,revision,context,input)
        VALUES ($1,$2,$3,$4) RETURNING id`, [memory, record.revision, context, input]);
      await tx.query("INSERT INTO processing_task(kind,input_key,payload) VALUES ('story',$1,$2)", [draft.id, { draft: draft.id }]);
      return;
    }
    if (data.op === "undo") {
      const { rows: [restored] } = await tx.query<{ previous_text: { title: string; description: string } }>(`UPDATE memory_story_draft
        SET state='ready',applied_revision=NULL WHERE memory=$1 AND id=$2 AND state='applied' AND applied_revision=$3 AND previous_text IS NOT NULL
        RETURNING previous_text`, [memory, data.draft, record.revision]);
      if (!restored) throw new BookError("STORY_UNDO_STALE", "The story has newer changes.", 409);
      await tx.query("UPDATE memory SET title=$2,description=$3,revision=revision+1 WHERE id=$1", [memory, restored.previous_text.title, restored.previous_text.description]);
      await touchBook(tx, project);
      return { revision: record.revision + 1 };
    }
    if (data.op === "discard") {
      const removed = await tx.query("DELETE FROM memory_story_draft WHERE memory=$1 AND id=$2", [memory, data.draft]);
      if (!removed.rowCount) throw new BookError("DRAFT_NOT_FOUND", "Draft not found.", 404);
      return;
    }
    if (!data.title && !data.description) throw new BookError("EMPTY_DRAFT", "Choose which parts of the draft to apply.");
    const applied = await tx.query(`UPDATE memory_story_draft SET state='applied',applied_revision=$3,previous_text=$4
      WHERE memory=$1 AND id=$2 AND state='ready'`, [memory, data.draft, record.revision + 1,
      { title: record.title, description: record.description }]);
    if (!applied.rowCount) throw new BookError("DRAFT_UNAVAILABLE", "This draft is unavailable.", 409);
    await tx.query(`UPDATE memory SET title=coalesce($2,title),description=coalesce($3,description),
      protected=true,revision=revision+1 WHERE id=$1`, [memory, data.title ?? null, data.description ?? null]);
    await touchBook(tx, project);
    return { revision: record.revision + 1 };
  });
}

export async function runStory(task: IngestionTask) {
  const { draft } = z.object({ draft: id }).parse(task.payload);
  const { rows: [record] } = await pool.query<{ input: unknown }>("SELECT input FROM memory_story_draft WHERE id=$1 AND state='pending'", [draft]);
  if (!record) return transaction((tx) => finishIngestionTask(tx, task));
  const cancelled = new AbortController();
  const watch = setInterval(() => {
    void pool.query("SELECT 1 FROM memory_story_draft WHERE id=$1 AND state='pending'", [draft])
      .then(({ rowCount }) => { if (!rowCount) cancelled.abort(); }).catch(() => {});
  }, 2000);
  let result;
  try {
    result = storyDraftSchema.parse(await writeStory(record.input, cancelled.signal));
  } catch (error) {
    if (cancelled.signal.aborted) return transaction((tx) => finishIngestionTask(tx, task));
    throw error;
  } finally {
    clearInterval(watch);
  }
  await transaction(async (tx) => {
    if (!await lockIngestionTask(tx, task)) return;
    await tx.query("UPDATE memory_story_draft SET state='ready',output=$2 WHERE id=$1 AND state='pending'", [draft, result]);
    await finishIngestionTask(tx, task);
  });
}
