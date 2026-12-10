import { z } from "zod";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { BookError, id, ids } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { lock } from "@7book/ai";
import { editLibrary } from "./library";
import { lockProject, touchBook } from "./memories";
import { refreshMetadata, regroupAsset } from "./metadata";

export async function libraryImport(owner: string) {
  const { rows: [row] } = await pool.query<{ id: string }>(`INSERT INTO project(owner,title,timezone,library_import)
    SELECT id,'Photo library',timezone,true FROM app_profile WHERE id=$1 AND enabled AND onboarded
    ON CONFLICT (owner) WHERE library_import DO UPDATE SET library_import=true RETURNING id`, [owner]);
  if (!row) throw new BookError("PROFILE_REQUIRED", "Finish setting up your profile.", 403);
  return row.id;
}

type Status = "done" | "running" | "pending" | "retrying" | "failed" | "waiting" | "previous" | "blocked";
export type GalleryPhoto = {
  id: string; day: string | null; thumbnail: boolean; member: string | null; keeper: boolean;
  state: "ready" | "queued" | "failed"; score: number | null; needsDate: boolean; needsPlace: boolean;
  conflict: boolean; projects: string[]; steps: { label: string; state: Status }[];
};
type GalleryRow = Omit<GalleryPhoto, "day" | "needsDate" | "needsPlace" | "conflict" | "steps"> & {
  raw: Record<string, unknown> | null; overrides: Record<string, unknown> | null;
  prepared: boolean; rating: string | null; rating_attempt: number | null; embedding: string | null; embedding_attempt: number | null;
  comparison_cached: boolean; rating_cached: boolean; previous_rating: boolean;
};

export async function readAccountGallery(owner: string, project?: string, excludeAttached = false) {
  if (project && !(await pool.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2", [project, owner])).rowCount) {
    throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  }
  const { rows } = await pool.query<GalleryRow>(`SELECT a.id,a.state,md.raw,pa.overrides,ma.memory AS member,
    selection.asset IS NOT NULL AS keeper,md.asset IS NOT NULL AS prepared,
    thumb.asset IS NOT NULL AS thumbnail,
    rating.state AS rating,rating.attempt AS rating_attempt,embedding.state AS embedding,embedding.attempt AS embedding_attempt,
    EXISTS(SELECT 1 FROM asset_embedding b WHERE b.asset=a.id) AS comparison_cached,
    editorial.score IS NOT NULL AS rating_cached, editorial.score,coalesce(editorial.kind<>'instagram_worthiness_v3',false) AS previous_rating,
    coalesce(uses.projects,'{}') AS projects
    FROM asset a LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN project_asset pa ON pa.asset=a.id AND pa.project=$2 AND pa.included
    LEFT JOIN memory_asset ma ON ma.project=$2 AND ma.asset=a.id
    LEFT JOIN selection_item selection ON selection.memory=ma.memory AND selection.asset=a.id
    LEFT JOIN asset_derivative thumb ON thumb.asset=a.id AND thumb.purpose='thumb' AND thumb.preprocess_version=$4
    LEFT JOIN LATERAL (SELECT state,attempt FROM processing_task t WHERE t.kind='vision' AND t.payload->>'asset'=a.id::text
      ORDER BY created_at DESC LIMIT 1) rating ON true
    LEFT JOIN LATERAL (SELECT state,attempt FROM processing_task t WHERE t.kind='embedding' AND t.payload->>'asset'=a.id::text
      ORDER BY created_at DESC LIMIT 1) embedding ON true
    LEFT JOIN LATERAL (SELECT (result->>'score')::int AS score,kind FROM asset_analysis aa WHERE aa.asset=a.id AND result ? 'score'
      ORDER BY created_at DESC LIMIT 1) editorial ON true
    LEFT JOIN LATERAL (SELECT array_agg(f.project::text) AS projects FROM project_asset f JOIN project p ON p.id=f.project
      WHERE f.asset=a.id AND f.included AND NOT p.library_import) uses ON true
    WHERE a.owner=$1 AND a.deleted_at IS NULL AND ($2::uuid IS NULL OR ($3 AND pa.asset IS NULL) OR (NOT $3 AND pa.asset IS NOT NULL))
    ORDER BY a.id LIMIT 20001`, [owner, project ?? null, excludeAttached, lock.preprocessingVersion]);
  function step(cached: boolean, state: string | null, attempt: number | null, earlier = false): Status {
    if (state === "blocked") return "blocked";
    if (state === "running") return "running";
    if (state === "pending") return (attempt ?? 0) > 0 ? "retrying" : "pending";
    if (cached) return earlier ? "previous" : "done";
    return state === "failed" ? "failed" : "waiting";
  }
  const result: GalleryPhoto[] = rows.slice(0, 20_000).map((row) => {
    const meta = normalizeMetadata(row.raw ?? {}, row.overrides ?? {});
    return { id: row.id, day: meta.localDate, thumbnail: row.thumbnail, member: row.member, keeper: row.keeper, score: row.score,
      state: row.state, needsDate: !meta.localDate, needsPlace: !meta.place && !meta.label, conflict: meta.dateConflict || meta.placeConflict, projects: row.projects,
      steps: [
        { label: "Making a preview", state: row.thumbnail ? "done" : row.state === "failed" ? "failed" : "pending" },
        { label: "Finding dates and places", state: row.prepared ? "done" : row.state === "failed" ? "failed" : "pending" },
        { label: "Looking at photos", state: step(row.rating_cached, row.rating, row.rating_attempt, row.previous_rating) },
        { label: "Finding similar shots", state: step(row.comparison_cached, row.embedding, row.embedding_attempt) },
      ] };
  });
  result.sort((a, b) => (b.day ?? "").localeCompare(a.day ?? "") || a.id.localeCompare(b.id));
  return { photos: result, truncated: rows.length > 20_000 };
}

export async function inspectAsset(owner: string, asset: string) {
  const { rows: [row] } = await pool.query<{ name: string; width: number | null; height: number | null;
    raw: Record<string, unknown>; rating: Record<string, unknown> | null; projects: { id: string; title: string }[];
    state: string }>(`SELECT a.name,a.width,a.height,a.state,m.raw,r.result AS rating,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'title',p.title)) FROM project_asset pa JOIN project p ON p.id=pa.project
        WHERE pa.asset=a.id AND pa.included AND NOT p.library_import),'[]') AS projects
    FROM asset a LEFT JOIN asset_metadata m ON m.asset=a.id
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id ORDER BY created_at DESC LIMIT 1) r ON true
    WHERE a.owner=$1 AND a.id=$2 AND a.deleted_at IS NULL`, [owner, asset]);
  if (!row) throw new BookError("PHOTO_NOT_FOUND", "Photo not found.", 404);
  const { raw, ...rest } = row;
  return { ...rest, metadata: normalizeMetadata(raw ?? {}) };
}

export const galleryAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("attach"), project: id, assets: ids }),
  z.object({ op: z.literal("remove"), project: id, assets: ids }),
  z.object({ op: z.literal("undoAttach"), project: id, assets: ids, revision: z.number().int().positive() }),
  z.object({ op: z.literal("correct"), assets: ids, fields: z.object({
    day: z.iso.date().optional(), placeLabel: z.string().trim().max(100).optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(), longitude: z.number().min(-180).max(180).nullable().optional(),
  }).refine((value) => (value.latitude === undefined) === (value.longitude === undefined)) }),
]);

export async function updateGallery(owner: string, raw: unknown) {
  const data = galleryAction.parse(raw);
  if (data.op === "undoAttach") {
    await transaction(async (tx) => {
      const current = await lockProject(tx, owner, data.project);
      if (current.revision !== data.revision) throw new BookError("UNDO_STALE", "The book has newer changes. Review the photos before removing them.", 409);
      if ((await tx.query("SELECT 1 FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[]) LIMIT 1", [data.project, data.assets])).rowCount) {
        throw new BookError("UNDO_STALE", "These photos already belong to a memory.", 409);
      }
      await tx.query("UPDATE project_asset SET included=false WHERE project=$1 AND owner=$2 AND asset=ANY($3::uuid[])",
        [data.project, owner, data.assets]);
      await touchBook(tx, data.project);
    });
    return;
  }
  if (data.op !== "correct") {
    return editLibrary(owner, data.project, { op: data.op, assets: data.assets });
  }
  await transaction(async (tx) => {
    const assets = [...new Set(data.assets)].sort();
    const owned = await tx.query(`SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[]) AND state='ready'
      AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [owner, assets]);
    if (owned.rowCount !== assets.length) throw new BookError("PHOTO_UNAVAILABLE", "Some photos are still being prepared or were removed.");
    for (const asset of assets) {
      await refreshMetadata(tx, asset, { }, data.fields);
      await regroupAsset(tx, asset, owner);
    }
  });
}
