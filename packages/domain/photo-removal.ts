import { pool, type Tx } from "@7book/db";

export async function photoRemovalImpact(owner: string, assets: string[], project?: string) {
  const { rows } = await pool.query<{ book: string; cover: boolean; memories: string[]; empty: string[] }>(`SELECT p.title AS book,
    coalesce(p.cover_asset=ANY($2::uuid[]),false) AS cover,
    ARRAY(SELECT m.title FROM memory m WHERE m.project=p.id AND EXISTS (
      SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND ma.asset=ANY($2::uuid[])) ORDER BY m.position) AS memories,
    ARRAY(SELECT m.title FROM memory m WHERE m.project=p.id AND EXISTS (
      SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND ma.asset=ANY($2::uuid[])) AND NOT EXISTS (
      SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND NOT (ma.asset=ANY($2::uuid[]))) ORDER BY m.position) AS empty
    FROM project p WHERE p.owner=$1 AND NOT p.library_import AND ($3::uuid IS NULL OR p.id=$3)
      AND (p.cover_asset=ANY($2::uuid[]) OR EXISTS (
        SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.owner=$1 AND pa.included AND pa.asset=ANY($2::uuid[])))
    ORDER BY p.title,p.id`, [owner, assets, project ?? null]);
  return { books: rows };
}

export async function detachBookPhotos(tx: Tx, projects: string[], assets: string[]) {
  const { rows } = await tx.query<{ memory: string }>(`SELECT DISTINCT memory FROM memory_asset
    WHERE project=ANY($1::uuid[]) AND asset=ANY($2::uuid[])`, [projects, assets]);
  const memories = rows.map(({ memory }) => memory);
  await tx.query("DELETE FROM memory_asset WHERE memory=ANY($1::uuid[]) AND asset=ANY($2::uuid[])", [memories, assets]);
  await tx.query(`DELETE FROM memory m WHERE m.id=ANY($1::uuid[]) AND NOT EXISTS(SELECT 1 FROM memory_asset WHERE memory=m.id)`, [memories]);
  await tx.query(`UPDATE memory m SET revision=revision+1,membership_revision=membership_revision+1,selection_revision=selection_revision+1,
    stack_revision=stack_revision+1,refresh_picks_at=now(),hero=CASE WHEN hero=ANY($2::uuid[])
      THEN (SELECT asset FROM selection_item WHERE memory=m.id ORDER BY position LIMIT 1) ELSE hero END
    WHERE id=ANY($1::uuid[])`, [memories, assets]);
  await tx.query("DELETE FROM clustering_exception WHERE project=ANY($1::uuid[]) AND asset=ANY($2::uuid[])", [projects, assets]);
  await tx.query(`UPDATE project_asset SET included=false,board_position=NULL WHERE project=ANY($1::uuid[]) AND asset=ANY($2::uuid[])`,
    [projects, assets]);
  await tx.query(`UPDATE project SET revision=revision+1,updated_at=now(),cover_asset=CASE WHEN cover_asset=ANY($2::uuid[]) THEN NULL ELSE cover_asset END
    WHERE id=ANY($1::uuid[])`, [projects, assets]);
}
