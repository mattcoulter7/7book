import { interpret } from "@7book/clustering";
import { photoPageSize, uploadLifetimeMs, type BookPhotos } from "@7book/contracts/photos";
import { pool, type Tx } from "@7book/db";
import versions from "../../models.lock.json";

type PhotoBook = { id: string; timezone: string; timezone_confirmed: boolean };
type PhotoMetadata = { asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown> };

export async function updatePhotoExceptions(tx: Tx, book: PhotoBook, photos: PhotoMetadata[]) {
  if (!photos.length) return;
  const input = photos.map(({ asset, raw, overrides }) => ({
    asset, reasons: interpret(raw, overrides, book.timezone, book.timezone_confirmed).reasons,
  }));
  await tx.query(`WITH input AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS item(asset uuid,reasons text[])),
    cleared AS (DELETE FROM clustering_exception e USING input i WHERE e.project=$1 AND e.asset=i.asset
      AND cardinality(i.reasons)=0 AND e.resolution IS NULL AND e.suggestion IS NULL)
    INSERT INTO clustering_exception(project,asset,reasons)
    SELECT $1,asset,reasons FROM input WHERE cardinality(reasons)>0
    ON CONFLICT (project,asset) DO UPDATE SET reasons=excluded.reasons
    WHERE clustering_exception.resolution IS NULL AND clustering_exception.suggestion IS NULL`, [book.id, JSON.stringify(input)]);
}

export async function readBookPhotos(owner: string, project: string, after?: string): Promise<BookPhotos | null> {
  const { rows: [counts] } = await pool.query<Omit<BookPhotos, "next" | "photos">>(`SELECT
    count(a.id)::int AS total,
    count(*) FILTER (WHERE a.state='ready')::int AS ready,
    count(*) FILTER (WHERE a.state='queued')::int AS queued,
    count(*) FILTER (WHERE a.state='failed')::int AS failed,
    (SELECT count(*)::int FROM upload_session s WHERE s.project=p.id AND s.owner=p.owner
      AND s.state='transferring' AND s.created_at>now()-($3::bigint * interval '1 millisecond')) AS transferring
    FROM project p LEFT JOIN project_asset pa ON pa.project=p.id AND pa.owner=p.owner AND pa.included
    LEFT JOIN asset a ON a.id=pa.asset AND a.owner=p.owner AND a.deleted_at IS NULL
    WHERE p.id=$1 AND p.owner=$2 GROUP BY p.id`, [project, owner, uploadLifetimeMs]);
  if (!counts) return null;

  const { rows } = await pool.query<BookPhotos["photos"][number]>(`SELECT a.id,a.name,a.state,a.issue,
    (d.asset IS NOT NULL) AS thumbnail,coalesce(e.reasons,'{}') AS reasons
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='thumb' AND d.preprocess_version=$5
    LEFT JOIN clustering_exception e ON e.project=pa.project AND e.asset=a.id AND e.resolution IS NULL
    WHERE pa.project=$1 AND pa.owner=$2 AND pa.included AND a.deleted_at IS NULL
      AND ($3::uuid IS NULL OR (pa.imported_at,pa.asset) < (SELECT cursor.imported_at,cursor.asset
        FROM project_asset cursor WHERE cursor.project=$1 AND cursor.owner=$2 AND cursor.asset=$3))
    ORDER BY pa.imported_at DESC,pa.asset DESC LIMIT $4`, [project, owner, after ?? null, photoPageSize + 1, versions.preprocessingVersion]);
  return { ...counts, photos: rows.slice(0, photoPageSize), next: rows.length > photoPageSize ? rows[photoPageSize - 1].id : null };
}

export async function findPhotoThumbnail(owner: string, asset: string) {
  const { rows: [thumbnail] } = await pool.query<{ storage_key: string }>(`SELECT d.storage_key
    FROM asset_derivative d JOIN asset a ON a.id=d.asset
    WHERE a.id=$1 AND a.owner=$2 AND a.deleted_at IS NULL AND a.state='ready'
      AND d.purpose='thumb' AND d.preprocess_version=$3`, [asset, owner, versions.preprocessingVersion]);
  return thumbnail?.storage_key;
}
