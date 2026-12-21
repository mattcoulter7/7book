import { z } from "zod";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BookError, correction, id, ids, revision } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { lockProject, touchBook } from "./memories";
import { queueGrouping } from "./memory-grouping";
import { cancelActivity } from "./cancel-activity";
import { detachBookPhotos, requireRemovalImpact } from "./photo-removal";
import { schedulePlaceEvidence, scheduleRestoredBookEvidence } from "./place-work";

export async function readLibrary(owner: string, project: string, after?: string) {
  const { rows } = await pool.query<{ id: string; name: string }>(`SELECT a.id,a.name FROM asset a
    WHERE a.owner=$1 AND a.state='ready' AND a.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM project_asset pa WHERE pa.project=$2 AND pa.asset=a.id AND pa.included)
      AND ($3::uuid IS NULL OR (a.created_at,a.id)<(SELECT cursor.created_at,cursor.id FROM asset cursor WHERE cursor.owner=$1 AND cursor.id=$3))
    ORDER BY a.created_at DESC,a.id DESC LIMIT 25`, [owner, project, after ?? null]);
  return { photos: rows.slice(0, 24), next: rows.length > 24 ? rows[23].id : null };
}

export const libraryAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("attach"), assets: ids }),
  z.object({ op: z.literal("remove"), assets: ids, impactKey: z.string().regex(/^[a-f0-9]{64}$/u).optional() }),
  z.object({ op: z.literal("cancel"), upload: id }),
  z.object({ op: z.literal("retryUpload"), upload: id }),
  z.object({ op: z.literal("correctMetadata"), asset: id, revision, fields: correction }),
]);

// Record attachment identity and customer-controlled edits. Automatic placement,
// assessment and selection elsewhere in the book do not invalidate this undo.
async function attachmentIntent(tx: Tx, owner: string, project: string, assets: string[], included = true) {
  return (await tx.query(`SELECT pa.asset,pa.imported_at::text AS attached,pa.overrides,pa.board_position,
    coalesce(ma.excluded,i.excluded,false) AS excluded,coalesce(ma.focal_x,i.focal_x,.5) AS focal_x,coalesce(ma.focal_y,i.focal_y,.5) AS focal_y,
    coalesce(ma.stack_preferred_at,i.stack_preferred_at)::text AS preferred,coalesce(s.pinned,i.pinned,false) AS pinned,
    coalesce(NOT m.automatic_picks AND s.asset IS NOT NULL,i.reviewed,false) AS reviewed,
    coalesce(pa.asset=ANY(m.frame_order),false) AS ordered,coalesce(p.cover_asset=pa.asset,false) AS cover,
    (SELECT c.id FROM place_change c JOIN place_change_item item ON item.change_id=c.id WHERE c.owner=$1
      AND (c.project=$2 OR c.project IS NULL) AND item.asset=pa.asset AND c.source='manual' ORDER BY c.created_at DESC,c.id DESC LIMIT 1) AS correction
    FROM project_asset pa JOIN project p ON p.id=pa.project
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset LEFT JOIN memory m ON m.id=ma.memory
    LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset LEFT JOIN photo_editorial_intent i ON i.project=pa.project AND i.asset=pa.asset
    WHERE pa.owner=$1 AND pa.project=$2 AND pa.asset=ANY($3::uuid[]) AND pa.included=$4 ORDER BY pa.asset`, [owner, project, assets, included])).rows;
}

export async function undoBookRemoval(owner: string, project: string, change: string) {
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.pipeline_version !== 2 || book.conversion_draft) throw new BookError("UNDO_STALE", "This book changed. Review its photos.", 409);
    const { rows: [record] } = await tx.query<{ result: { project: string; assets: string[]; intent: unknown[] } }>(`SELECT result FROM idempotency
      WHERE owner=$1 AND scope='library:remove-undo' AND key=$2 FOR UPDATE`, [owner, change]);
    if (!record || record.result.project !== project || !isDeepStrictEqual(await attachmentIntent(tx, owner, project, record.result.assets, false), record.result.intent))
      throw new BookError("UNDO_STALE", "These photos have newer changes. Review them before restoring them.", 409);
    await attachLibraryPhotos(tx, owner, project, record.result.assets, book, false);
    await tx.query("DELETE FROM idempotency WHERE owner=$1 AND scope='library:remove-undo' AND key=$2", [owner, change]);
  });
}

export async function undoLibraryAttachment(owner: string, project: string, change: string) {
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.pipeline_version !== 2 || book.conversion_draft) throw new BookError("UNDO_STALE", "This book changed. Review its photos.", 409);
    const { rows: [record] } = await tx.query<{ result: { project: string; assets: string[]; intent: unknown[] } }>(`SELECT result FROM idempotency
      WHERE owner=$1 AND scope='library:attach-undo' AND key=$2 FOR UPDATE`, [owner, change]);
    if (!record || record.result.project !== project || !isDeepStrictEqual(await attachmentIntent(tx, owner, project, record.result.assets), record.result.intent))
      throw new BookError("UNDO_STALE", "These photos have newer changes. Review them before removing them.", 409);
    await detachBookPhotos(tx, [project], record.result.assets);
    await tx.query("DELETE FROM idempotency WHERE owner=$1 AND scope='library:attach-undo' AND key=$2", [owner, change]);
  });
}

export async function attachLibraryPhotos(tx: Tx, owner: string, project: string, assets: string[], current: Awaited<ReturnType<typeof lockProject>>, recordUndo = true) {
  const { rows } = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[])
    AND state='ready' AND deleted_at IS NULL ORDER BY id FOR KEY SHARE`, [owner, assets]);
  if (rows.length !== assets.length) throw new BookError("PHOTO_NOT_FOUND", "Some photos are unavailable in your library.", 404);
  const { rows: attached } = await tx.query<{ asset: string }>(`INSERT INTO project_asset(project,owner,asset) SELECT $1,$2,asset FROM unnest($3::uuid[]) asset
    ON CONFLICT (project,asset) DO UPDATE SET included=true,imported_at=now() WHERE NOT project_asset.included RETURNING asset`, [project, owner, assets]);
  await queueGrouping(tx, project, attached.map(({ asset }) => asset));
  if (current.pipeline_version === 2) {
    await schedulePlaceEvidence(tx, owner, attached.map(({ asset }) => asset));
    await scheduleRestoredBookEvidence(tx, owner, project, attached.map(({ asset }) => asset));
  }
  const { rows: [saved] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1", [project]);
  if (attached.length && saved.revision === current.revision) await touchBook(tx, project);
  const attachedIds = attached.map(({ asset }) => asset);
  let change: string | undefined;
  if (recordUndo && current.pipeline_version === 2 && attachedIds.length) {
    change = randomUUID();
    await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES($1,'library:attach-undo',$2,$3)",
      [owner, change, { project, assets: attachedIds, intent: await attachmentIntent(tx, owner, project, attachedIds) }]);
  }
  return { assets: attachedIds, revision: saved.revision + Number(Boolean(attached.length) && saved.revision === current.revision), change };
}

export async function editLibrary(owner: string, project: string, data: z.infer<typeof libraryAction>) {
  if (data.op === "cancel") return cancelActivity(owner, { project, upload: data.upload });
  return transaction(async (tx) => {
    if (data.op === "retryUpload") {
      const { rows: [task] } = await tx.query<{ id: string }>(`SELECT id FROM processing_task WHERE kind='complete' AND input_key=$1 FOR UPDATE`, [data.upload]);
      const changed = await tx.query(`SELECT 1 FROM upload_session
        WHERE id=$1 AND project=$2 AND owner=$3 AND state='transferring'`, [data.upload, project, owner]);
      if (!changed.rowCount || !task) throw new BookError("UPLOAD_UNAVAILABLE", "This transfer has already finished or is unavailable.", 409);
      await tx.query(`UPDATE processing_task SET state='pending',lease_token=NULL,lease_until=NULL,
        dispatched_at=NULL,error=NULL,attempt=0,available_at=now() WHERE id=$1`, [task.id]);
      return;
    }
    const current = await lockProject(tx, owner, project);
    if (current.conversion_draft && (data.op === "attach" || data.op === "remove")) {
      throw new BookError("CONVERSION_REVIEW", "Review the existing photos before activating this conversion.", 409);
    }
    if (data.op === "correctMetadata") {
      if (current.pipeline_version === 2) throw new BookError("BOOK_VERSION", "Use the photo’s place or date to edit it.", 409);
      if (current.revision !== data.revision) throw new BookError("REVISION_CONFLICT", "Review the refreshed exceptions and try again.", 409);
      const updated = await tx.query(`UPDATE project_asset pa SET overrides=overrides || $3::jsonb
        WHERE project=$1 AND asset=$2 AND included
          AND EXISTS (SELECT 1 FROM clustering_exception e WHERE e.project=pa.project AND e.asset=pa.asset AND e.resolution IS NULL)
          AND NOT EXISTS (SELECT 1 FROM memory_asset ma WHERE ma.project=pa.project AND ma.asset=pa.asset)`,
      [project, data.asset, data.fields]);
      if (!updated.rowCount) throw new BookError("PHOTO_UNAVAILABLE", "This photo is no longer awaiting metadata review.", 409);
      await queueGrouping(tx, project, data.asset);
      await touchBook(tx, project);
      return;
    }
    const assets = [...new Set(data.assets)];
    if (data.op === "attach") {
      return attachLibraryPhotos(tx, owner, project, assets, current);
    } else {
      if (current.pipeline_version === 2 || data.impactKey) await requireRemovalImpact(tx, owner, assets, project, data.impactKey);
      await detachBookPhotos(tx, [project], assets);
      if (current.pipeline_version === 2 && assets.length) {
        const change = randomUUID();
        await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES($1,'library:remove-undo',$2,$3)",
          [owner, change, { project, assets, intent: await attachmentIntent(tx, owner, project, assets, false) }]);
        return { change };
      }
    }
  });
}
