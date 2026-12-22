import { BookError, bookTitle, profileInput, projectInput } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { hosted, recordAccountActivity, takeHostedUsage } from "./credits";
import { notify } from "./notifications";
import { z } from "zod";
import { syncPlaceDayMemories } from "./place-day";
import { cancelBookPlaceWork, schedulePlaceEvidence, scheduleRestoredBookEvidence } from "./place-work";
import type { Tx } from "@7book/db";
import { lockProject } from "./memories";
import { attachLibraryPhotos } from "./library";

type Project = { id: string; title: string; timezone: string; memories: number; photos: number; placed: number; revision: number; processing: number; conversion_draft: boolean; created_at: Date };

const selectProject = `SELECT p.id,p.title,p.timezone,p.revision,p.conversion_draft,p.created_at,
  (SELECT count(*)::int FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=p.id AND pa.included AND
    a.deleted_at IS NULL AND (a.state='queued' OR EXISTS(SELECT 1 FROM processing_task t WHERE t.kind IN ('vision','embedding','orientation') AND
      t.payload->>'asset'=a.id::text AND t.state IN ('pending','running')) OR EXISTS(
      SELECT 1 FROM place_resolution_window w WHERE w.requested_version>w.completed_version AND (w.project IS NULL AND EXISTS(
        SELECT 1 FROM place_resolution_input i WHERE i.asset=a.id AND i.window_id=w.id) OR w.project=p.id AND EXISTS(
        SELECT 1 FROM book_place_resolution_input i WHERE i.project=p.id AND i.asset=a.id AND i.window_id=w.id))
      AND EXISTS(SELECT 1 FROM processing_task t WHERE t.kind='resolve_places' AND t.input_key=w.id::text AND t.state IN ('pending','running'))))) AS processing,
  (SELECT count(*)::integer FROM memory m WHERE m.project=p.id AND m.included
    AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)) AS memories,
  (SELECT count(*)::int FROM visible_memory_asset ma WHERE ma.project=p.id) AS placed,
  (SELECT count(*)::integer FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
    WHERE pa.project=p.id AND pa.included AND a.deleted_at IS NULL) AS photos
  FROM project p WHERE p.owner=$1 AND NOT p.historical_archive AND NOT p.conversion_draft`;

export async function listProjects(owner: string) {
  return (await pool.query<Project>(selectProject + ` AND NOT p.library_import AND NOT p.conversion_draft AND p.archived_at IS NULL
    ORDER BY coalesce(p.last_opened_at,p.created_at) DESC,p.id`, [owner])).rows;
}

export async function recordBookOpened(owner: string, project: string) {
  await pool.query(`UPDATE project SET last_opened_at=now() WHERE id=$1 AND owner=$2 AND NOT historical_archive AND NOT conversion_draft
    AND archived_at IS NULL AND NOT library_import AND (last_opened_at IS NULL OR last_opened_at<now()-interval '1 minute')`, [project, owner]);
}

export async function pendingBookIntents(owner: string) {
  return (await pool.query<{ request: string; created_at: Date }>(`SELECT i.request_key AS request,i.created_at FROM book_import_intent i
    WHERE i.owner=$1 AND i.project IS NULL AND NOT i.completed AND EXISTS(SELECT 1 FROM import_batch b
      WHERE b.owner=i.owner AND b.book_intent=i.request_key AND b.canceled_at IS NULL) ORDER BY i.created_at DESC LIMIT 5`, [owner])).rows;
}

export async function getProject(owner: string, id: string) {
  return (await pool.query<Project>(selectProject + " AND p.id=$2 AND p.archived_at IS NULL", [owner, id])).rows[0] ?? null;
}

export async function renameBook(owner: string, project: string, previous: string, title: string) {
  const valid = bookTitle.safeParse(title);
  if (!valid.success) throw new BookError("TITLE_TOO_LONG", valid.error.issues[0].message);
  title = valid.data;
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ title: string; revision: number }>(`SELECT title,revision FROM project
      WHERE id=$1 AND owner=$2 AND NOT library_import AND NOT conversion_draft AND NOT historical_archive AND archived_at IS NULL FOR UPDATE`, [project, owner]);
    if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    if (book.title === title) return book;
    if (book.title !== previous) return { ...book, conflict: true };
    const { rows: [saved] } = await tx.query<{ title: string; revision: number }>(
      "UPDATE project SET title=$2,revision=revision+1,updated_at=now(),editorial_pending=false WHERE id=$1 RETURNING title,revision", [project, title]);
    return saved;
  });
}

export async function listArchivedProjects(owner: string) {
  const { rows } = await pool.query<{ id: string; title: string; archived_at: Date }>(`SELECT id,title,archived_at FROM project
    WHERE owner=$1 AND NOT library_import AND NOT historical_archive AND NOT conversion_draft AND archived_at IS NOT NULL ORDER BY archived_at DESC,id`, [owner]);
  return rows;
}

export async function archiveProject(owner: string, project: string, archive: boolean) {
  if (hosted) await recordAccountActivity(owner);
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ revision: number }>(`UPDATE project SET archived_at=CASE WHEN $3 THEN now() ELSE NULL END,
      updated_at=now(),revision=revision+1 WHERE id=$1 AND owner=$2 AND NOT library_import AND NOT historical_archive AND NOT conversion_draft AND ((archived_at IS NULL)=$3)
      RETURNING revision`, [project, owner, archive]);
    if (book && archive) await cancelBookPlaceWork(tx, project);
    if (book && !archive) {
      const { rows: linked } = await tx.query<{ batch: string }>(`SELECT s.batch FROM project_source_batch s JOIN import_batch b ON b.id=s.batch
        WHERE s.project=$1 AND b.canceled_at IS NULL ORDER BY s.batch`, [project]);
      for (const { batch } of linked) await attachSourceBatch(tx, owner, project, batch);
      await syncPlaceDayMemories(tx, project);
      await scheduleRestoredBookEvidence(tx, owner, project);
      await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE project=$1 AND automatic_picks", [project]);
    }
    if (hosted && book && archive) await notify(tx, owner, "archived", `book-archived:${project}:${book.revision}`);
    return Boolean(book);
  });
}

export async function archiveProjects(owner: string, books: string[], restore?: { id: string; revision: number }[]) {
  if (hosted) await recordAccountActivity(owner);
  return transaction(async (tx) => {
    const { rows: locked } = await tx.query<{ id: string; revision: number; archived: boolean }>(`SELECT id,revision,archived_at IS NOT NULL AS archived
      FROM project WHERE id=ANY($1::uuid[]) AND owner=$2 AND NOT library_import AND NOT historical_archive AND NOT conversion_draft ORDER BY id FOR UPDATE`, [books, owner]);
    const expected = new Map(restore?.map((item) => [item.id, item.revision]));
    if (locked.length !== books.length || locked.some((book) => book.archived !== Boolean(restore)
      || (restore && expected.get(book.id) !== book.revision))) {
      throw new BookError("BOOKS_CHANGED", "Some selected books have changed. Refresh My books and try again.", 409);
    }
    const { rows } = await tx.query<{ id: string; revision: number }>(`UPDATE project SET
      archived_at=CASE WHEN $2 THEN NULL ELSE now() END,updated_at=now(),revision=revision+1
      WHERE id=ANY($1::uuid[]) RETURNING id,revision`, [books, Boolean(restore)]);
    if (restore) {
      for (const book of books) {
        const { rows: linked } = await tx.query<{ batch: string }>(`SELECT s.batch FROM project_source_batch s JOIN import_batch b ON b.id=s.batch
          WHERE s.project=$1 AND b.canceled_at IS NULL ORDER BY s.batch`, [book]);
        for (const { batch } of linked) await attachSourceBatch(tx, owner, book, batch);
        await syncPlaceDayMemories(tx, book);
        await scheduleRestoredBookEvidence(tx, owner, book);
      }
      await tx.query("UPDATE memory SET refresh_picks_at=now() WHERE project=ANY($1::uuid[]) AND automatic_picks", [books]);
    }
    if (!restore) for (const book of locked) await cancelBookPlaceWork(tx, book.id);
    if (hosted && !restore) {
      for (const book of rows) await notify(tx, owner, "archived", `book-archived:${book.id}:${book.revision}`);
    }
    return restore ? (await tx.query<{ id: string; revision: number }>("SELECT id,revision FROM project WHERE id=ANY($1::uuid[]) ORDER BY id", [books])).rows : rows;
  });
}

export async function saveProfile(owner: string, input: unknown) {
  const { displayName } = profileInput.parse(input);
  await pool.query("UPDATE app_profile SET display_name=$2,onboarded=true WHERE id=$1 AND enabled", [owner, displayName]);
}
export async function createProject(owner: string, input: unknown) {
  const { title, requestKey, batches } = projectInput.extend({ batches: z.array(z.uuid()).min(1).max(100).optional() }).parse(input);
  return transaction((tx) => createProjectInTransaction(tx, owner, { title, requestKey, batches }));
}

export async function createBookFromPhotos(owner: string, assets: string[], requestKey: string) {
  if (!assets.length) throw new BookError("PHOTO_NOT_FOUND", "Choose photos for your new book.");
  return transaction((tx) => createProjectInTransaction(tx, owner, { title: "My photo book", requestKey, assets: [...new Set(assets)].sort() }));
}

async function createProjectInTransaction(tx: Tx, owner: string, { title, requestKey, batches, assets }: { title: string; requestKey?: string; batches?: string[]; assets?: string[] }) {
    if (requestKey) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`project:create:${owner}:${requestKey}`]);
      const { rows: [record] } = await tx.query<{ result: { id: string; title: string; batches?: string[]; assets?: string[] } }>(
        "SELECT result FROM idempotency WHERE owner=$1 AND scope='project:create' AND key=$2", [owner, requestKey],
      );
      if (record) {
        if (record.result.title !== title || JSON.stringify(record.result.batches ?? []) !== JSON.stringify(batches ?? []) || JSON.stringify(record.result.assets ?? []) !== JSON.stringify(assets ?? [])) throw new BookError("PROJECT_REQUEST_CONFLICT", "Use a new request to make another book.", 409);
        return record.result.id;
      }
    }
    if (hosted) {
      await takeHostedUsage(tx, owner, "book", 30);
      await tx.query("UPDATE billing_account SET last_active_at=now() WHERE owner=$1 AND last_active_at<now()-interval '1 hour'", [owner]);
    }
    let displayTitle = title;
    if (title === "My photo book" && (batches || assets)) {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`project:default-title:${owner}`]);
      const { rows } = await tx.query<{ title: string }>("SELECT title FROM project WHERE owner=$1 AND NOT library_import AND title LIKE 'My photo book%'", [owner]);
      const used = new Set(rows.map((row) => row.title));
      for (let number = 2; used.has(displayTitle); number++) displayTitle = `${title} ${number}`;
    }
    const { rows: [project] } = await tx.query<{ id: string }>(
      `INSERT INTO project(owner,title,length_mode,editorial_pending)
       SELECT id,$2,'recommended',true FROM app_profile WHERE id=$1 AND enabled AND onboarded RETURNING id`, [owner, displayTitle],
    );
    if (!project) throw new BookError("PROFILE_REQUIRED", "Finish setting up your account first.", 403);
    if (batches) for (const batch of [...new Set(batches)].sort()) await attachSourceBatch(tx, owner, project.id, batch);
    if (assets) await attachLibraryPhotos(tx, owner, project.id, assets, await lockProject(tx, owner, project.id), false);
    if (hosted) await notify(tx, owner, "book_created", "book-created:" + project.id);
    if (requestKey) {
      await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,'project:create',$2,$3)",
        [owner, requestKey, { id: project.id, title, batches, assets }]);
    }
    return project.id;
}

export async function registerBookIntent(tx: Tx, owner: string, library: string, request: string) {
  const valid = await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND library_import AND archived_at IS NULL", [library, owner]);
  if (!valid.rowCount) throw new BookError("BOOK_VERSION", "Choose photos in your library to start a new book.", 409);
  await tx.query(`INSERT INTO book_import_intent(owner,request_key,library_project) VALUES($1,$2,$3)
    ON CONFLICT(owner,request_key) DO NOTHING`, [owner, request, library]);
  if (!(await tx.query("SELECT 1 FROM book_import_intent WHERE owner=$1 AND request_key=$2 AND library_project=$3 AND (NOT completed OR project IS NOT NULL)", [owner, request, library])).rowCount)
    throw new BookError("PROJECT_REQUEST_CONFLICT", "Start a new book from My books.", 409);
}

/** Reconcile only recognised originals, after preparation and any required approval.
 * A completion can race the initial source link: each transaction may miss the
 * other's uncommitted row. Recheck linked batches for missing attachments as
 * well. An existing project_asset row (including an explicit removal) is a
 * settled membership decision and must never be replaced by reconciliation. */
export async function reconcileBookImportIntents() {
  let target: { owner: string; request_key: string } | undefined;
  try {
    return await transaction(async (tx) => {
      const { rows: [intent] } = await tx.query<{ owner: string; request_key: string; project: string | null }>(`SELECT i.owner,i.request_key,i.project FROM book_import_intent i
        JOIN app_profile a ON a.id=i.owner AND a.enabled AND a.onboarded
        WHERE i.retry_at<=now() AND (NOT i.completed OR EXISTS(SELECT 1 FROM project p WHERE p.id=i.project AND p.owner=i.owner AND p.archived_at IS NULL))
        AND EXISTS(SELECT 1 FROM import_batch b JOIN imported_photo_name n ON n.batch=b.id JOIN asset photo ON photo.id=n.asset AND photo.owner=b.owner
          WHERE b.owner=i.owner AND b.book_intent=i.request_key AND b.canceled_at IS NULL AND photo.state='ready' AND photo.deleted_at IS NULL
          AND photo.processing_canceled_at IS NULL AND (
            NOT EXISTS(SELECT 1 FROM project_source_batch s WHERE s.project=i.project AND s.batch=b.id)
            OR NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=i.project AND pa.owner=i.owner AND pa.asset=photo.id)))
        ORDER BY i.created_at,i.request_key LIMIT 1 FOR UPDATE OF i SKIP LOCKED`);
      if (!intent) return false;
      target = intent;
      const { rows: batches } = await tx.query<{ id: string }>(`SELECT b.id FROM import_batch b WHERE b.owner=$1 AND b.book_intent=$2 AND b.canceled_at IS NULL
        AND EXISTS(SELECT 1 FROM imported_photo_name n JOIN asset a ON a.id=n.asset AND a.owner=b.owner
          WHERE n.batch=b.id AND a.state='ready' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND (
            NOT EXISTS(SELECT 1 FROM project_source_batch s WHERE s.project=$3 AND s.batch=b.id)
            OR NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=$3 AND pa.owner=b.owner AND pa.asset=a.id)))
        ORDER BY b.id LIMIT 100`, [intent.owner, intent.request_key, intent.project]);
      if (!batches.length) return false;
      if (intent.project) {
        const locked = await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL FOR UPDATE", [intent.project, intent.owner]);
        if (!locked.rowCount) return false;
        for (const batch of batches) await attachSourceBatch(tx, intent.owner, intent.project, batch.id);
        await tx.query("UPDATE book_import_intent SET issue=NULL WHERE owner=$1 AND request_key=$2", [intent.owner, intent.request_key]);
      } else {
        const project = await createProjectInTransaction(tx, intent.owner, { title: "My photo book", requestKey: intent.request_key, batches: batches.map(({ id }) => id) });
        await tx.query("UPDATE book_import_intent SET project=$3,completed=true,issue=NULL WHERE owner=$1 AND request_key=$2", [intent.owner, intent.request_key, project]);
      }
      return true;
    });
  } catch (error) {
    if (target) await pool.query("UPDATE book_import_intent SET retry_at=now()+interval '1 minute',issue=$3 WHERE owner=$1 AND request_key=$2",
      [target.owner, target.request_key, error instanceof BookError ? error.message : "Your photos are saved. Book preparation will retry."]);
    throw error;
  }
}

export async function attachSourceBatch(tx: Tx, owner: string, project: string, batch: string) {
  const valid = await tx.query(`SELECT 1 FROM import_batch b JOIN project p ON p.id=$2 AND p.owner=b.owner
    WHERE b.id=$1 AND b.owner=$3 AND b.canceled_at IS NULL AND p.historical_archive=false AND p.archived_at IS NULL AND NOT p.conversion_draft`, [batch, project, owner]);
  if (!valid.rowCount) throw new BookError("BATCH_UNAVAILABLE", "This upload is unavailable.", 409);
  await tx.query("INSERT INTO project_source_batch(project,owner,batch) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [project, owner, batch]);
  const { rows } = await tx.query<{ asset: string }>(`INSERT INTO project_asset(project,owner,asset)
    SELECT DISTINCT $1::uuid,$2::uuid,a.id FROM imported_photo_name n JOIN asset a ON a.id=n.asset AND a.owner=$2
    WHERE n.batch=$3 AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    ON CONFLICT DO NOTHING RETURNING asset`, [project, owner, batch]);
  if (rows.length) {
    const result = await syncPlaceDayMemories(tx, project, rows.map(({ asset }) => asset));
    if (!result.changed.length) await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [project]);
    await schedulePlaceEvidence(tx, owner, rows.map(({ asset }) => asset));
    await scheduleRestoredBookEvidence(tx, owner, project, rows.map(({ asset }) => asset));
  }
  return rows.map(({ asset }) => asset);
}

export async function addBatchToBook(owner: string, project: string, batch: string, request: string) {
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ revision: number }>(`SELECT revision FROM project WHERE id=$1 AND owner=$2
      AND historical_archive=false AND archived_at IS NULL AND NOT conversion_draft FOR UPDATE`, [project, owner]);
    if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    const { rows: [prior] } = await tx.query<{ result: { project: string; batch: string; assets: string[]; revision: number } }>(
      "SELECT result FROM idempotency WHERE owner=$1 AND scope='attach-batch' AND key=$2", [owner, request]);
    if (prior) {
      if (prior.result.project !== project || prior.result.batch !== batch) throw new BookError("BATCH_CHANGED", "Choose the batch again.", 409);
      return prior.result;
    }
    const assets = await attachSourceBatch(tx, owner, project, batch);
    const { rows: [current] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1", [project]);
    const result = { project, batch, assets, revision: current.revision };
    await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,'attach-batch',$2,$3)", [owner, request, result]);
    return result;
  });
}
