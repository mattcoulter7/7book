import { pool, type Tx } from "@7book/db";
import { createHash } from "node:crypto";
import { BookError } from "@7book/contracts";
import { syncPlaceDayMemories } from "./place-day";
import { schedulePlaceEvidence } from "./place-work";

export async function photoRemovalImpact(owner: string, assets: string[], project?: string, tx: Pick<Tx, "query"> = pool) {
  const unique = [...new Set(assets)].sort();
  const available = await tx.query(`SELECT a.id FROM asset a WHERE a.owner=$1 AND a.id=ANY($2::uuid[]) AND a.deleted_at IS NULL
    AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM project_asset pa JOIN project p ON p.id=pa.project WHERE pa.asset=a.id AND pa.project=$3 AND pa.included
      AND p.owner=$1 AND p.archived_at IS NULL))`, [owner, unique, project ?? null]);
  if (available.rowCount !== unique.length) throw new BookError("PHOTO_UNAVAILABLE", "Some selected photos are no longer available.", 409);
  const { rows } = await tx.query<{ id: string; revision: number; book: string; cover: boolean; memories: string[]; empty: string[] }>(`SELECT p.id,p.revision,p.title AS book,
    coalesce(p.cover_asset=ANY($2::uuid[]),false) AS cover,
    ARRAY(SELECT m.title FROM memory m WHERE m.project=p.id AND EXISTS (
      SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND ma.asset=ANY($2::uuid[])) ORDER BY m.position) AS memories,
    ARRAY(SELECT m.title FROM memory m WHERE m.project=p.id AND EXISTS (
      SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND ma.asset=ANY($2::uuid[])) AND NOT EXISTS (
      SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND NOT (ma.asset=ANY($2::uuid[]))) ORDER BY m.position) AS empty
    FROM project p WHERE p.owner=$1 AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft AND ($3::uuid IS NULL OR p.id=$3)
      AND (p.cover_asset=ANY($2::uuid[]) OR EXISTS (
        SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.owner=$1 AND pa.included AND pa.asset=ANY($2::uuid[])))
    ORDER BY p.title,p.id`, [owner, assets, project ?? null]);
  const key = createHash("sha256").update(JSON.stringify({ owner, project: project ?? null, assets: unique, books: rows })).digest("hex");
  return { key, books: rows.map(({ id: _id, revision: _revision, ...book }) => book) };
}

export async function requireRemovalImpact(tx: Tx, owner: string, assets: string[], project: string | undefined, expected: string | undefined) {
  const current = await photoRemovalImpact(owner, assets, project, tx);
  if (current.key !== expected) throw new BookError("REMOVAL_CHANGED", "The affected books changed. Check them again before removing photos.", 409);
}

export async function detachBookPhotos(tx: Tx, projects: string[], assets: string[]) {
  const { rows: books } = await tx.query<{ id: string; owner: string }>("SELECT id,owner FROM project WHERE id=ANY($1::uuid[]) AND historical_archive=false AND NOT conversion_draft ORDER BY id FOR UPDATE", [projects]);
  for (const { id, owner } of books) {
    await tx.query("UPDATE project_asset SET included=false,board_position=NULL WHERE project=$1 AND asset=ANY($2::uuid[])", [id, assets]);
    const result = await syncPlaceDayMemories(tx, id, assets);
    if (!result.changed.length) await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [id]);
    await schedulePlaceEvidence(tx, owner, assets, true, id);
  }
}
