import { BookError, profileInput, projectInput } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { hosted, recordAccountActivity, takeHostedUsage } from "./credits";
import { notify } from "./notifications";

type Project = { id: string; title: string; timezone: string; memories: number; photos: number; revision: number; processing: number };

const selectProject = `SELECT p.id,p.title,p.timezone,p.revision,
  (SELECT count(*)::int FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=p.id AND pa.included AND
    (a.state='queued' OR EXISTS(SELECT 1 FROM processing_task t WHERE t.kind IN ('vision','embedding','orientation') AND
      t.payload->>'asset'=a.id::text AND t.state IN ('pending','running')))) AS processing,
  (SELECT count(*)::integer FROM memory m WHERE m.project=p.id AND m.included
    AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)) AS memories,
  (SELECT count(*)::integer FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
    WHERE pa.project=p.id AND pa.included AND a.deleted_at IS NULL) AS photos
  FROM project p WHERE p.owner=$1`;

export async function listProjects(owner: string) {
  return (await pool.query<Project>(selectProject + " AND NOT p.library_import AND p.archived_at IS NULL ORDER BY p.updated_at DESC,p.id", [owner])).rows;
}

export async function getProject(owner: string, id: string) {
  return (await pool.query<Project>(selectProject + " AND p.id=$2 AND p.archived_at IS NULL", [owner, id])).rows[0] ?? null;
}

export async function renameBook(owner: string, project: string, previous: string, title: string) {
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ title: string; revision: number }>(`SELECT title,revision FROM project
      WHERE id=$1 AND owner=$2 AND NOT library_import AND archived_at IS NULL FOR UPDATE`, [project, owner]);
    if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    if (book.title === title) return book;
    if (book.title !== previous) return { ...book, conflict: true };
    const { rows: [saved] } = await tx.query<{ title: string; revision: number }>(
      "UPDATE project SET title=$2,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING title,revision", [project, title]);
    return saved;
  });
}

export async function listArchivedProjects(owner: string) {
  const { rows } = await pool.query<{ id: string; title: string; archived_at: Date }>(`SELECT id,title,archived_at FROM project
    WHERE owner=$1 AND NOT library_import AND archived_at IS NOT NULL ORDER BY archived_at DESC,id`, [owner]);
  return rows;
}

export async function archiveProject(owner: string, project: string, archive: boolean) {
  if (hosted) await recordAccountActivity(owner);
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ revision: number }>(`UPDATE project SET archived_at=CASE WHEN $3 THEN now() ELSE NULL END,
      updated_at=now(),revision=revision+1 WHERE id=$1 AND owner=$2 AND NOT library_import AND ((archived_at IS NULL)=$3)
      RETURNING revision`, [project, owner, archive]);
    if (book && !archive) await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE project=$1 AND automatic_picks", [project]);
    if (hosted && book && archive) await notify(tx, owner, "archived", `book-archived:${project}:${book.revision}`);
    return Boolean(book);
  });
}

export async function archiveProjects(owner: string, books: string[], restore?: { id: string; revision: number }[]) {
  if (hosted) await recordAccountActivity(owner);
  return transaction(async (tx) => {
    const { rows: locked } = await tx.query<{ id: string; revision: number; archived: boolean }>(`SELECT id,revision,archived_at IS NOT NULL AS archived
      FROM project WHERE id=ANY($1::uuid[]) AND owner=$2 AND NOT library_import ORDER BY id FOR UPDATE`, [books, owner]);
    const expected = new Map(restore?.map((item) => [item.id, item.revision]));
    if (locked.length !== books.length || locked.some((book) => book.archived !== Boolean(restore)
      || (restore && expected.get(book.id) !== book.revision))) {
      throw new BookError("BOOKS_CHANGED", "Some selected books have changed. Refresh My books and try again.", 409);
    }
    const { rows } = await tx.query<{ id: string; revision: number }>(`UPDATE project SET
      archived_at=CASE WHEN $2 THEN NULL ELSE now() END,updated_at=now(),revision=revision+1
      WHERE id=ANY($1::uuid[]) RETURNING id,revision`, [books, Boolean(restore)]);
    if (restore) await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE project=ANY($1::uuid[]) AND automatic_picks", [books]);
    if (hosted && !restore) {
      for (const book of rows) await notify(tx, owner, "archived", `book-archived:${book.id}:${book.revision}`);
    }
    return rows;
  });
}

export async function saveProfile(owner: string, input: unknown) {
  const { displayName } = profileInput.parse(input);
  await pool.query("UPDATE app_profile SET display_name=$2,onboarded=true WHERE id=$1 AND enabled", [owner, displayName]);
}
export async function createProject(owner: string, input: unknown) {
  const { title, requestKey } = projectInput.parse(input);
  if (Array.from(title).length > 200) throw new BookError("TITLE_TOO_LONG", "Choose a shorter book title.");
  return transaction(async (tx) => {
    if (requestKey) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`project:create:${owner}:${requestKey}`]);
      const { rows: [record] } = await tx.query<{ result: { id: string; title: string } }>(
        "SELECT result FROM idempotency WHERE owner=$1 AND scope='project:create' AND key=$2", [owner, requestKey],
      );
      if (record) {
        if (record.result.title !== title) throw new BookError("PROJECT_REQUEST_CONFLICT", "Use a new request to make another book.", 409);
        return record.result.id;
      }
    }
    if (hosted) {
      await takeHostedUsage(tx, owner, "book", 30);
      await tx.query("UPDATE billing_account SET last_active_at=now() WHERE owner=$1 AND last_active_at<now()-interval '1 hour'", [owner]);
    }
    const { rows: [project] } = await tx.query<{ id: string }>(
      `INSERT INTO project(owner,title)
       SELECT id,$2 FROM app_profile WHERE id=$1 AND enabled AND onboarded RETURNING id`, [owner, title],
    );
    if (!project) throw new BookError("PROFILE_REQUIRED", "Finish setting up your account first.", 403);
    if (hosted) await notify(tx, owner, "book_created", "book-created:" + project.id);
    if (requestKey) {
      await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,'project:create',$2,$3)",
        [owner, requestKey, { id: project.id, title }]);
    }
    return project.id;
  });
}
