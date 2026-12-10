import { BookError, profileInput, projectInput } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { updatePhotoExceptions } from "./photos";

type Project = { id: string; title: string; timezone: string; memories: number; photos: number };

const selectProject = `SELECT p.id,p.title,p.timezone,
  (SELECT count(*)::integer FROM memory WHERE project=p.id AND included) AS memories,
  (SELECT count(*)::integer FROM project_asset WHERE project=p.id AND included) AS photos
  FROM project p WHERE p.owner=$1`;

export async function listProjects(owner: string) {
  return (await pool.query<Project>(selectProject + " ORDER BY p.updated_at DESC,p.id", [owner])).rows;
}

export async function getProject(owner: string, id: string) {
  return (await pool.query<Project>(selectProject + " AND p.id=$2", [owner, id])).rows[0] ?? null;
}

export async function saveProfile(owner: string, input: unknown) {
  const { displayName, timezone } = profileInput.parse(input);
  await pool.query("UPDATE app_profile SET display_name=$2,timezone=$3,onboarded=true WHERE id=$1 AND enabled",
    [owner, displayName, timezone]);
}

export async function saveProjectTimezone(owner: string, project: string, timezone: string) {
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ id: string; timezone: string; timezone_confirmed: boolean }>(
      `UPDATE project SET timezone=$3,timezone_confirmed=true,revision=revision+1,updated_at=now()
       WHERE id=$1 AND owner=$2 RETURNING id,timezone,timezone_confirmed`, [project, owner, timezone],
    );
    if (!book) return false;
    const { rows: photos } = await tx.query<{ asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown> }>(
      `SELECT pa.asset,am.raw,pa.overrides FROM project_asset pa JOIN asset_metadata am ON am.asset=pa.asset
       WHERE pa.project=$1 AND pa.owner=$2 AND pa.included`, [project, owner],
    );
    await updatePhotoExceptions(tx, book, photos);
    return true;
  });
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
    const { rows: [project] } = await tx.query<{ id: string }>(
      `INSERT INTO project(owner,title,timezone)
       SELECT id,$2,timezone FROM app_profile WHERE id=$1 AND enabled AND onboarded RETURNING id`, [owner, title],
    );
    if (!project) throw new BookError("PROFILE_REQUIRED", "Finish setting up your account first.", 403);
    if (requestKey) {
      await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,'project:create',$2,$3)",
        [owner, requestKey, { id: project.id, title }]);
    }
    return project.id;
  });
}
