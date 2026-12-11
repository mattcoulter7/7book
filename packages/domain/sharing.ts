import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { lock } from "@7book/ai";

const email = z.string().trim().max(254).email().transform((value) => value.toLowerCase());
export const sharingAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("find"), email }),
  z.object({ op: z.literal("grant"), email, viewer: id }),
  z.object({ op: z.literal("revoke"), viewer: id }),
]);

export type Recipient = { id: string; name: string };
const members = (tx: Pick<Tx, "query">, owner: string, project: string) => tx.query<Recipient>(`SELECT a.id,a.display_name AS name
  FROM project_share s JOIN project p ON p.id=s.project JOIN app_profile a ON a.id=s.viewer
  WHERE s.project=$2 AND p.owner=$1 AND NOT p.library_import AND p.archived_at IS NULL ORDER BY a.display_name,a.id`, [owner, project]);

export async function projectRecipients(owner: string, project: string) {
  return (await members(pool, owner, project)).rows;
}

export async function editSharing(owner: string, project: string, input: z.infer<typeof sharingAction>) {
  return transaction(async (tx) => {
    const book = await tx.query("SELECT id FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT library_import FOR UPDATE", [project, owner]);
    if (!book.rowCount) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    if (input.op === "revoke") {
      await tx.query("DELETE FROM project_share WHERE project=$1 AND viewer=$2", [project, input.viewer]);
      return { recipients: (await members(tx, owner, project)).rows };
    }
    const quota = await tx.query(`INSERT INTO project_share_lookup(owner,day,count) VALUES ($1,(now() AT TIME ZONE 'UTC')::date,1)
      ON CONFLICT(owner,day) DO UPDATE SET count=project_share_lookup.count+1 WHERE project_share_lookup.count<60 RETURNING count`, [owner]);
    if (!quota.rowCount) throw new BookError("SHARE_LIMIT", "You’ve reached today’s search limit. Try again tomorrow.", 429);
    const { rows } = await tx.query<Recipient>(`SELECT id,display_name AS name FROM app_profile
      WHERE enabled AND verified_email IS NOT NULL AND lower(verified_email)=$1 LIMIT 2`, [input.email]);
    const candidate = rows.length === 1 && rows[0].id !== owner ? rows[0] : null;
    if (input.op === "find") return { candidate };
    if (candidate?.id !== input.viewer) return { candidate: null, recipients: (await members(tx, owner, project)).rows };
    await tx.query("INSERT INTO project_share(project,viewer) VALUES ($1,$2) ON CONFLICT DO NOTHING", [project, candidate.id]);
    return { candidate, recipients: (await members(tx, owner, project)).rows };
  });
}

export async function sharedProjects(viewer: string) {
  return (await pool.query<{ id: string; title: string }>(`SELECT p.id,p.title FROM project_share s JOIN project p ON p.id=s.project
    JOIN app_profile author ON author.id=p.owner AND author.enabled
    WHERE s.viewer=$1 AND p.archived_at IS NULL AND NOT p.library_import ORDER BY p.updated_at DESC,p.id`, [viewer])).rows;
}

export async function sharedPhotos(viewer: string, project: string) {
  return (await pool.query<{ id: string }>(`SELECT a.id FROM project_share s JOIN project p ON p.id=s.project
    JOIN app_profile author ON author.id=p.owner AND author.enabled
    JOIN project_asset pa ON pa.project=p.id AND pa.owner=p.owner AND pa.included
    JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL AND a.state='ready'
    WHERE s.viewer=$1 AND p.id=$2 AND p.archived_at IS NULL AND NOT p.library_import
    ORDER BY pa.imported_at,a.id`, [viewer, project])).rows;
}

export async function sharedPhotoKey(viewer: string, project: string, asset: string) {
  const { rows: [photo] } = await pool.query<{ storage_key: string }>(`SELECT d.storage_key FROM project_share s JOIN project p ON p.id=s.project
    JOIN app_profile author ON author.id=p.owner AND author.enabled
    JOIN project_asset pa ON pa.project=p.id AND pa.owner=p.owner AND pa.included
    JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL AND a.state='ready'
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='preview' AND d.preprocess_version=$4
    WHERE s.viewer=$1 AND p.id=$2 AND a.id=$3 AND p.archived_at IS NULL AND NOT p.library_import`, [viewer, project, asset, lock.preprocessingVersion]);
  return photo?.storage_key;
}
