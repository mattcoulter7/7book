import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { lock } from "@7book/ai";
import { hosted } from "./credits";

const email = z.string().trim().max(254).email().transform((value) => value.toLowerCase());
const role = z.enum(["view", "edit"]);
const query = z.string().trim().min(3).max(254);
export type ShareRole = z.infer<typeof role>;
export const sharingAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("find"), email }),
  z.object({ op: z.literal("search"), query }),
  z.object({ op: z.literal("grant"), email, viewer: id, role: role.default("view") }),
  z.object({ op: z.literal("grantMatch"), query, viewer: id, role }),
  z.object({ op: z.literal("role"), viewer: id, role }),
  z.object({ op: z.literal("revoke"), viewer: id }),
]);

export type Recipient = { id: string; name: string; role: ShareRole };
export async function trackRecipientLookup(tx: Tx, owner: string) {
  const quota = await tx.query(`INSERT INTO project_share_lookup(owner,day,count) VALUES ($1,(now() AT TIME ZONE 'UTC')::date,1)
    ON CONFLICT(owner,day) DO UPDATE SET count=project_share_lookup.count+1 WHERE project_share_lookup.count<60 RETURNING count`, [owner]);
  if (!quota.rowCount) throw new BookError("SHARE_LIMIT", "You’ve reached today’s search limit. Try again tomorrow.", 429);
}

export async function findShareProfiles(tx: Tx, owner: string, name: string, viewer?: string) {
  const { rows } = await tx.query<Omit<Recipient, "role">>(`SELECT a.id,a.display_name AS name FROM app_profile a
    WHERE a.id<>$1 AND a.enabled AND a.onboarded AND a.verified_email IS NOT NULL AND ($3::uuid IS NULL OR a.id=$3)
      AND (lower(a.verified_email)=lower($2) AND NOT EXISTS (
        SELECT 1 FROM app_profile other WHERE other.id<>a.id AND other.enabled AND lower(other.verified_email)=lower($2))
        OR (NOT $4 AND NOT $5 AND position(lower($2) IN lower(a.display_name))>0
        AND NOT EXISTS (SELECT 1 FROM app_profile other WHERE other.id<>a.id AND other.enabled AND other.onboarded
          AND lower(other.display_name)=lower(a.display_name))))
    ORDER BY (lower(a.verified_email)=lower($2)) DESC,a.display_name,a.id LIMIT 8`, [owner, name, viewer ?? null, hosted, email.safeParse(name).success]);
  return rows;
}

const members = (tx: Pick<Tx, "query">, owner: string, project: string) => tx.query<Recipient>(`SELECT a.id,a.display_name AS name,s.role
  FROM project_share s JOIN project p ON p.id=s.project JOIN app_profile a ON a.id=s.viewer
  WHERE s.project=$2 AND p.owner=$1 AND NOT p.library_import AND p.archived_at IS NULL ORDER BY a.display_name,a.id`, [owner, project]);

export async function projectRecipients(owner: string, project: string) {
  return (await members(pool, owner, project)).rows;
}

export async function editSharing(owner: string, project: string, input: z.infer<typeof sharingAction>) {
  return transaction(async (tx) => {
    const book = await tx.query("SELECT id FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT library_import AND NOT conversion_draft FOR UPDATE", [project, owner]);
    if (!book.rowCount) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    if (input.op === "revoke") {
      await tx.query("DELETE FROM project_share WHERE project=$1 AND viewer=$2", [project, input.viewer]);
      return { recipients: (await members(tx, owner, project)).rows };
    }
    if (input.op === "role") {
      if (!(await tx.query("UPDATE project_share SET role=$3 WHERE project=$1 AND viewer=$2", [project, input.viewer, input.role])).rowCount) {
        throw new BookError("SHARE_NOT_FOUND", "This person no longer has access.", 404);
      }
      return { recipients: (await members(tx, owner, project)).rows };
    }
    await trackRecipientLookup(tx, owner);
    if (input.op === "search" || input.op === "grantMatch") {
      const matches = await findShareProfiles(tx, owner, input.query, input.op === "grantMatch" ? input.viewer : undefined);
      if (input.op === "search") return { matches };
      const [candidate] = matches;
      if (!candidate) throw new BookError("SHARE_NOT_FOUND", "This account is no longer available. Search again.", 404);
      await tx.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [project, candidate.id, input.role]);
      return { candidate, recipients: (await members(tx, owner, project)).rows };
    }
    const { rows } = await tx.query<Omit<Recipient, "role">>(`SELECT id,display_name AS name FROM app_profile
      WHERE enabled AND verified_email IS NOT NULL AND lower(verified_email)=$1 LIMIT 2`, [input.email]);
    const candidate = rows.length === 1 && rows[0].id !== owner ? rows[0] : null;
    if (input.op === "find") return { candidate };
    if (candidate?.id !== input.viewer) return { candidate: null, recipients: (await members(tx, owner, project)).rows };
    await tx.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [project, candidate.id, input.role]);
    return { candidate, recipients: (await members(tx, owner, project)).rows };
  });
}

export async function editableProjectOwner(tx: Pick<Tx, "query">, editor: string, project: string) {
  const { rows: [book] } = await tx.query<{ owner: string }>(`SELECT p.owner FROM project p
    JOIN app_profile a ON a.id=p.owner AND a.enabled JOIN project_share s ON s.project=p.id AND s.viewer=$2 AND s.role='edit'
    WHERE p.id=$1 AND p.archived_at IS NULL AND NOT p.library_import AND NOT p.conversion_draft AND NOT EXISTS(SELECT 1 FROM project_history h WHERE h.project=p.id AND h.review_required)`, [project, editor]);
  return book?.owner;
}

export async function sharedProjects(viewer: string) {
  return (await pool.query<{ id: string; title: string; role: ShareRole }>(`SELECT p.id,p.title,CASE WHEN EXISTS(SELECT 1 FROM project_history h WHERE h.project=p.id AND h.review_required) THEN 'view' ELSE s.role END AS role FROM project_share s JOIN project p ON p.id=s.project
    JOIN app_profile author ON author.id=p.owner AND author.enabled
    WHERE s.viewer=$1 AND p.archived_at IS NULL AND NOT p.library_import AND NOT p.conversion_draft ORDER BY p.updated_at DESC,p.id`, [viewer])).rows;
}

export async function sharedPhotos(viewer: string, project: string) {
  return (await pool.query<{ id: string }>(`SELECT a.id FROM project_share s JOIN project p ON p.id=s.project
    JOIN app_profile author ON author.id=p.owner AND author.enabled
    JOIN project_asset pa ON pa.project=p.id AND pa.owner=p.owner AND pa.included
    JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL AND a.state='ready'
    WHERE s.viewer=$1 AND p.id=$2 AND p.archived_at IS NULL AND NOT p.library_import AND NOT p.conversion_draft
    ORDER BY pa.imported_at,a.id`, [viewer, project])).rows;
}

export async function sharedPhotoKey(viewer: string, project: string, asset: string) {
  const { rows: [photo] } = await pool.query<{ storage_key: string }>(`SELECT d.storage_key FROM project_share s JOIN project p ON p.id=s.project
    JOIN app_profile author ON author.id=p.owner AND author.enabled
    JOIN project_asset pa ON pa.project=p.id AND pa.owner=p.owner AND pa.included
    JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL AND a.state='ready'
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='preview' AND d.preprocess_version=$4
    WHERE s.viewer=$1 AND p.id=$2 AND a.id=$3 AND p.archived_at IS NULL AND NOT p.library_import AND NOT p.conversion_draft`, [viewer, project, asset, lock.preprocessingVersion]);
  return photo?.storage_key;
}
