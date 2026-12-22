import { BookError } from "@7book/contracts";
import { pool, type Tx } from "@7book/db";

/** Read exact destination membership for a selected, authorised library set. */
export async function readReuseDestinations(owner: string, assets: string[], db: Pick<Tx, "query"> = pool) {
  const unique = [...new Set(assets)];
  if (!unique.length) throw new BookError("SELECTION_CHANGED", "Choose available photos again.", 409);
  const { rows: [result] } = await db.query<{ eligible: number; destinations: { project: string; already: number; add: number }[] }>(`WITH selected AS (
    SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[]) AND state='ready' AND deleted_at IS NULL AND NOT original_missing
  ), counts AS (
    SELECT p.id AS project,count(pa.asset)::int AS already FROM project p
    LEFT JOIN project_asset pa ON pa.project=p.id AND pa.included AND pa.asset IN (SELECT id FROM selected)
    WHERE p.owner=$1 AND NOT p.library_import AND NOT p.conversion_draft AND NOT p.historical_archive AND p.archived_at IS NULL
    GROUP BY p.id
  ) SELECT (SELECT count(*)::int FROM selected) AS eligible,
    coalesce((SELECT jsonb_agg(jsonb_build_object('project',project,'already',already,'add',(SELECT count(*) FROM selected)-already) ORDER BY project) FROM counts),'[]'::jsonb) AS destinations`, [owner, unique]);
  if (result.eligible !== unique.length) throw new BookError("SELECTION_CHANGED", "Some selected photos are unavailable. Choose the current photos again.", 409);
  return result.destinations;
}
