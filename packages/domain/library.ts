import { z } from "zod";
import { BookError, correction, id, ids, revision } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { lockProject, touchBook } from "./memories";
import { queueGrouping } from "./memory-grouping";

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
  z.object({ op: z.literal("remove"), assets: ids }),
  z.object({ op: z.literal("cancel"), upload: id }),
  z.object({ op: z.literal("retryUpload"), upload: id }),
  z.object({ op: z.literal("correctMetadata"), asset: id, revision, fields: correction }),
  z.object({ op: z.literal("timezone"), revision, timezone: z.string() }),
]);

export async function editLibrary(owner: string, project: string, data: Exclude<z.infer<typeof libraryAction>, { op: "timezone" }>) {
  return transaction(async (tx) => {
    if (data.op === "cancel" || data.op === "retryUpload") {
      const { rows: [task] } = await tx.query<{ id: string }>(`SELECT id FROM processing_task WHERE kind='complete' AND input_key=$1 FOR UPDATE`, [data.upload]);
      const changed = await tx.query(`UPDATE upload_session SET state=$4,updated_at=now()
        WHERE id=$1 AND project=$2 AND owner=$3 AND state='transferring'`,
      [data.upload, project, owner, data.op === "cancel" ? "excluded" : "transferring"]);
      if (!changed.rowCount || !task) throw new BookError("UPLOAD_UNAVAILABLE", "This transfer has already finished or is unavailable.", 409);
      await tx.query(`UPDATE processing_task SET state=$2,lease_token=NULL,lease_until=NULL,
        dispatched_at=NULL,error=NULL,attempt=0,available_at=now() WHERE id=$1`, [task.id, data.op === "cancel" ? "done" : "pending"]);
      return;
    }
    const current = await lockProject(tx, owner, project);
    if (data.op === "correctMetadata") {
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
      const { rows } = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[])
        AND state='ready' AND deleted_at IS NULL ORDER BY id FOR KEY SHARE`, [owner, assets]);
      if (rows.length !== assets.length) throw new BookError("PHOTO_NOT_FOUND", "Some photos are unavailable in your library.", 404);
      const { rows: attached } = await tx.query<{ asset: string }>(`INSERT INTO project_asset(project,owner,asset) SELECT $1,$2,asset FROM unnest($3::uuid[]) asset
        ON CONFLICT (project,asset) DO UPDATE SET included=true,imported_at=now() WHERE NOT project_asset.included RETURNING asset`, [project, owner, assets]);
      for (const { asset } of attached) await queueGrouping(tx, project, asset);
      if (attached.length) await touchBook(tx, project);
      return { assets: attached.map(({ asset }) => asset), revision: current.revision + Number(Boolean(attached.length)) };
    } else {
      if ((await tx.query(`SELECT 1 FROM memory_asset ma JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
        WHERE ma.project=$1 AND ma.asset=ANY($2::uuid[]) LIMIT 1`, [project, assets])).rowCount) {
        throw new BookError("PHOTO_SELECTED", "Remove selected photos from their memory picks before removing them from the book.", 409);
      }
      await tx.query(`UPDATE memory SET revision=revision+1,membership_revision=membership_revision+1 WHERE project=$1 AND id IN
        (SELECT memory FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[]))`, [project, assets]);
      await tx.query("DELETE FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[])", [project, assets]);
      await tx.query("DELETE FROM clustering_exception WHERE project=$1 AND asset=ANY($2::uuid[])", [project, assets]);
      await tx.query("UPDATE project_asset SET included=false WHERE project=$1 AND asset=ANY($2::uuid[])", [project, assets]);
    }
    await touchBook(tx, project);
  });
}
