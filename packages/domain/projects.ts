import { BookError, profileInput, projectInput } from "@7book/contracts";
import { interpret } from "@7book/clustering";
import { pool, transaction, type Tx } from "@7book/db";
import { queueGrouping, type PhotoBook, type PhotoMetadata } from "./memory-grouping";

type Project = { id: string; title: string; timezone: string; memories: number; photos: number; revision: number; processing: number };

const selectProject = `SELECT p.id,p.title,p.timezone,p.revision,
  (SELECT count(*)::int FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=p.id AND pa.included AND
    (a.state='queued' OR EXISTS(SELECT 1 FROM processing_task t WHERE t.kind IN ('vision','embedding') AND
      t.payload->>'asset'=a.id::text AND t.state IN ('pending','running')))) AS processing,
  (SELECT count(*)::integer FROM memory WHERE project=p.id AND included) AS memories,
  (SELECT count(*)::integer FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
    WHERE pa.project=p.id AND pa.included AND a.deleted_at IS NULL) AS photos
  FROM project p WHERE p.owner=$1`;

export async function listProjects(owner: string) {
  return (await pool.query<Project>(selectProject + " AND NOT p.library_import AND p.archived_at IS NULL ORDER BY p.updated_at DESC,p.id", [owner])).rows;
}

export async function getProject(owner: string, id: string) {
  return (await pool.query<Project>(selectProject + " AND p.id=$2 AND p.archived_at IS NULL", [owner, id])).rows[0] ?? null;
}

export async function listArchivedProjects(owner: string) {
  const { rows } = await pool.query<{ id: string; title: string }>(`SELECT id,title FROM project
    WHERE owner=$1 AND NOT library_import AND archived_at IS NOT NULL ORDER BY archived_at DESC,id`, [owner]);
  return rows;
}

export async function archiveProject(owner: string, project: string, archive: boolean) {
  const result = await pool.query(`UPDATE project SET archived_at=CASE WHEN $3 THEN now() ELSE NULL END,
    updated_at=now(),revision=revision+1 WHERE id=$1 AND owner=$2 AND NOT library_import AND ((archived_at IS NULL)=$3)`,
  [project, owner, archive]);
  return Boolean(result.rowCount);
}

export async function saveProfile(owner: string, input: unknown) {
  const { displayName, timezone } = profileInput.parse(input);
  await pool.query("UPDATE app_profile SET display_name=$2,timezone=$3,onboarded=true WHERE id=$1 AND enabled",
    [owner, displayName, timezone]);
}

async function affectedPhotos(db: Tx | typeof pool, book: PhotoBook, timezone: string) {
  const { rows } = await db.query<PhotoMetadata & { memory: string | null; protected: boolean }>(`SELECT
      pa.asset,am.raw,pa.overrides,ma.memory,coalesce(m.protected,false) OR coalesce(m.selection_accepted,false)
      OR coalesce(ma.provenance='confirmed',false) AS protected
    FROM project_asset pa JOIN asset_metadata am ON am.asset=pa.asset
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
    LEFT JOIN memory m ON m.id=ma.memory WHERE pa.project=$1 AND pa.included`, [book.id]);
  return rows.filter((photo) => {
    const before = interpret(photo.raw, photo.overrides, book.timezone, book.timezone_confirmed);
    const after = interpret(photo.raw, photo.overrides, timezone, true);
    return before.at !== after.at || before.reasons.join() !== after.reasons.join();
  });
}

export async function previewTimezone(owner: string, project: string, timezone: string) {
  const { rows: [book] } = await pool.query<PhotoBook & { revision: number }>("SELECT id,timezone,timezone_confirmed,revision FROM project WHERE id=$1 AND owner=$2", [project, owner]);
  if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const affected = await affectedPhotos(pool, book, timezone);
  return { revision: book.revision, affected: affected.length, confirmed: affected.filter((photo) => photo.protected).length };
}

export async function saveProjectTimezone(owner: string, project: string, timezone: string, expected?: number) {
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<PhotoBook & { revision: number }>(
      "SELECT id,timezone,timezone_confirmed,revision FROM project WHERE id=$1 AND owner=$2 FOR UPDATE", [project, owner]);
    if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    if (expected !== undefined && expected !== book.revision) throw new BookError("REVISION_CONFLICT", "Preview the timezone change again.", 409);
    const affected = await affectedPhotos(tx, book, timezone);
    const provisional = affected.filter((photo) => !photo.protected);
    const affectedMemories = [...new Set(provisional.flatMap((photo) => photo.memory ? [photo.memory] : []))];
    await tx.query(`DELETE FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[])`, [project, provisional.map((photo) => photo.asset)]);
    for (const memory of affectedMemories) {
      const { rows } = await tx.query<PhotoMetadata>(`SELECT ma.asset,am.raw,pa.overrides FROM memory_asset ma
        JOIN asset_metadata am ON am.asset=ma.asset JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset
        WHERE ma.memory=$1`, [memory]);
      if (!rows.length) {
        await tx.query("DELETE FROM memory WHERE id=$1 AND NOT protected AND NOT selection_accepted", [memory]);
        continue;
      }
      const days = rows.flatMap((photo) => {
        const capture = interpret(photo.raw, photo.overrides, timezone, true).capture;
        return capture ? [capture.day] : [];
      }).sort();
      await tx.query(`UPDATE memory SET start_date=$2,end_date=$3,revision=revision+1,membership_revision=membership_revision+1
        WHERE id=$1`, [memory, days[0] ?? null, days.at(-1) ?? null]);
    }
    for (const photo of provisional) await queueGrouping(tx, project, photo.asset);
    await tx.query("UPDATE project SET timezone=$2,timezone_confirmed=true,revision=revision+1,updated_at=now() WHERE id=$1", [project, timezone]);
    return true;
  });
}

export async function createProject(owner: string, input: unknown) {
  const { title, requestKey, timezone } = projectInput.parse(input);
  if (Array.from(title).length > 200) throw new BookError("TITLE_TOO_LONG", "Choose a shorter book title.");
  return transaction(async (tx) => {
    if (requestKey) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`project:create:${owner}:${requestKey}`]);
      const { rows: [record] } = await tx.query<{ result: { id: string; title: string; timezone?: string } }>(
        "SELECT result FROM idempotency WHERE owner=$1 AND scope='project:create' AND key=$2", [owner, requestKey],
      );
      if (record) {
        if (record.result.title !== title || record.result.timezone !== timezone) throw new BookError("PROJECT_REQUEST_CONFLICT", "Use a new request to make another book.", 409);
        return record.result.id;
      }
    }
    const { rows: [project] } = await tx.query<{ id: string }>(
      `INSERT INTO project(owner,title,timezone,timezone_confirmed)
       SELECT id,$2,coalesce($3,timezone),$3 IS NOT NULL FROM app_profile WHERE id=$1 AND enabled AND onboarded RETURNING id`, [owner, title, timezone ?? null],
    );
    if (!project) throw new BookError("PROFILE_REQUIRED", "Finish setting up your account first.", 403);
    if (requestKey) {
      await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,'project:create',$2,$3)",
        [owner, requestKey, { id: project.id, title, timezone }]);
    }
    return project.id;
  });
}
