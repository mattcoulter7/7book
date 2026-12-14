import type { Tx } from "@7book/db";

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
