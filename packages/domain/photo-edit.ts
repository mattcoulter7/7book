import { randomUUID } from "node:crypto";
import { z } from "zod";
import { lock } from "@7book/ai";
import { BookError } from "@7book/contracts";
import { composePhotoEdit, fullCrop, type photoEdit, type PhotoTransform } from "@7book/contracts/photo-edit";
import { pool, transaction, type Tx } from "@7book/db";
import { purgePrivateObject } from "@7book/storage";
import { queueAnalysis } from "./analysis-queue";
import { hosted } from "./credits";

const file = z.object({ key: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
  checksum: z.string().regex(/^[0-9a-f]{64}$/u) });
const processed = z.object({ width: z.number().int().positive(), height: z.number().int().positive(),
  derivatives: z.object({ thumb: file, preview: file, analysis: file }) });

export async function editPhoto(owner: string, asset: string, input: z.infer<typeof photoEdit> | {
  op: "restoreTransform"; revision: number; transform: PhotoTransform | null;
}, onEdit?: (tx: Tx, previous: PhotoTransform | null) => Promise<void>) {
  const { rows: [source] } = await pool.query<{ original_key: string; visual_revision: number; visual_transform: PhotoTransform | null }>(
    "SELECT original_key,visual_revision,visual_transform FROM asset WHERE id=$1 AND owner=$2 AND deleted_at IS NULL AND state='ready'",
    [asset, owner]);
  if (!source) throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
  if (source.visual_revision !== input.revision) throw new BookError("PHOTO_CHANGED", "The photo changed. Reopen it before editing.", 409);
  const transform = input.op === "restoreTransform" ? input.transform : input.op === "restore" ? null
    : composePhotoEdit(source.visual_transform ?? { turn: 0, crop: fullCrop }, input.crop, input.turn);
  const prefix = `derivatives/${owner}/${asset}/v${lock.preprocessingVersion}/edit-${randomUUID()}`;
  const prepared = ["thumb", "preview", "analysis"].map((purpose) => prefix + "/" + purpose + ".jpg");
  let previous: string[];
  try {
    const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({ original: source.original_key, prefix, operation: "edit", transform }),
    });
    if (!response.ok) throw new BookError("PHOTO_EDIT_FAILED", "Could not apply this edit. The current photo is still available.", 503);
    const result = processed.parse(await response.json());
    const files = Object.entries(result.derivatives);
    if (files.some(([kind, value]) => value.key !== prefix + "/" + kind + ".jpg")) throw new Error("Unexpected photo derivative.");
    previous = await transaction(async (tx) => {
      const { rows: books } = await tx.query<{ id: string }>(`SELECT p.id FROM project p JOIN project_asset pa ON pa.project=p.id
        WHERE pa.asset=$1 AND p.owner=$2 AND pa.included ORDER BY p.id FOR UPDATE OF p`, [asset, owner]);
      const { rowCount } = await tx.query(`UPDATE asset SET width=$4,height=$5,visual_transform=$6,visual_revision=visual_revision+1
        WHERE owner=$1 AND id=$2 AND visual_revision=$3 AND state='ready' AND deleted_at IS NULL`,
      [owner, asset, input.revision, result.width, result.height, transform]);
      if (!rowCount) throw new BookError("PHOTO_CHANGED", "The photo changed. Reopen it before editing.", 409);
      const { rows: old } = await tx.query<{ storage_key: string }>(`DELETE FROM asset_derivative WHERE asset=$1 AND preprocess_version=$2
        AND purpose IN ('thumb','preview','analysis','print') RETURNING storage_key`, [asset, lock.preprocessingVersion]);
      for (const [kind, value] of files) {
        await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [asset, kind, lock.preprocessingVersion, value.key, value.width, value.height, value.checksum]);
      }
      const bookIds = books.map(({ id }) => id);
      await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=ANY($1::uuid[])", [bookIds]);
      await tx.query(`UPDATE memory SET refresh_picks_at=now(),revision=revision+1
        WHERE id IN (SELECT memory FROM memory_asset WHERE asset=$1 AND project=ANY($2::uuid[]))`, [asset, bookIds]);
      if (!hosted) {
        await queueAnalysis(tx, asset, result.derivatives.analysis.checksum, "vision", true);
        await queueAnalysis(tx, asset, result.derivatives.analysis.checksum, "embedding", true);
      }
      await onEdit?.(tx, source.visual_transform);
      return old.map(({ storage_key }) => storage_key);
    });
  } catch (error) {
    await Promise.allSettled(prepared.map(purgePrivateObject));
    throw error;
  }
  // Older exports regenerate from the original and their frozen transform.
  await Promise.allSettled(previous.filter((key) => /\/(?:edit-|visual-)/u.test(key)).map(purgePrivateObject));
  return { revision: input.revision + 1 };
}
