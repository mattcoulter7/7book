import { BookError } from "@7book/contracts";
import { pool, type Tx } from "@7book/db";

/** The import-name relation records every authorised import, including reused exact duplicates. */
export async function requirePhotoUploadScope(owner:string,batch:string,db:Pick<Tx,"query">=pool){
  const {rows:[record]}=await db.query<{id:string;title:string;created_at:Date}>(
    `SELECT b.id,b.created_at,coalesce(nullif(array_to_string(b.archive_names,', '),''),
      (SELECT min(u.name) FROM upload_session u WHERE u.batch=b.id),
      (SELECT a.quote->'fileNames'->>0 FROM import_approval a WHERE a.batch=b.id ORDER BY a.approved_at LIMIT 1),
      'Photo upload') AS title
    FROM import_batch b WHERE b.id=$1 AND b.owner=$2`,[batch,owner]);
  if(!record)throw new BookError("UPLOAD_NOT_FOUND","Upload not found.",404);
  return record;
}

export async function photoInUpload(owner:string,batch:string,asset:string,db:Pick<Tx,"query">=pool) {
  const result=await db.query(`SELECT 1 FROM imported_photo_name n JOIN import_batch b ON b.id=n.batch AND b.owner=$1
    JOIN asset a ON a.id=n.asset AND a.owner=$1 AND a.deleted_at IS NULL
    WHERE n.batch=$2 AND n.asset=$3 LIMIT 1`,[owner,batch,asset]);
  return Boolean(result.rowCount);
}

export async function readPhotoUploadReceipt(owner:string,batch:string){
  const scope=await requirePhotoUploadScope(owner,batch);
  const {rows:[summary]}=await pool.query<{photos:number;recordedPhotos:number;representative:string|null;assessed:number;alreadyAssessed:number;unpriced:number;credits:number;costs:{currency:string;cost:number;actual:boolean}[]}>(
    `WITH recorded AS (
      SELECT DISTINCT a.id,a.created_at,a.deleted_at FROM imported_photo_name n JOIN asset a ON a.id=n.asset
      WHERE n.batch=$2 AND a.owner=$1
    ), photos AS (SELECT * FROM recorded WHERE deleted_at IS NULL),
    cutoff AS (
      SELECT coalesce((SELECT min(i.approved_at) FROM import_approval i WHERE i.batch=$2),b.closed_at,b.created_at) AS at FROM import_batch b WHERE b.id=$2 AND b.owner=$1
    ), assessed AS (
      SELECT u.* FROM photo_assessment_usage u JOIN import_approval i ON i.id=u.approval
      WHERE u.owner=$1 AND i.batch=$2
    ), spending AS (
      SELECT CASE WHEN actual_cost_usd IS NOT NULL THEN 'USD' ELSE currency END AS currency,
        actual_cost_usd IS NOT NULL AS actual,sum(coalesce(actual_cost_usd,estimated_cost))::float8 AS cost
      FROM assessed WHERE coalesce(actual_cost_usd,estimated_cost) IS NOT NULL GROUP BY 1,2
    )
    SELECT (SELECT count(*)::int FROM photos) AS photos,(SELECT count(*)::int FROM recorded) AS "recordedPhotos",
      (SELECT p.id FROM photos p JOIN asset_derivative d ON d.asset=p.id AND d.purpose='thumb' ORDER BY p.created_at,p.id LIMIT 1) AS representative,
      (SELECT (count(DISTINCT asset)+count(*) FILTER(WHERE asset IS NULL))::int FROM assessed) AS assessed,
      (SELECT count(*)::int FROM recorded p WHERE NOT EXISTS(SELECT 1 FROM assessed u WHERE u.asset=p.id)
        AND EXISTS(SELECT 1 FROM photo_assessment_usage u,cutoff WHERE u.owner=$1 AND u.asset=p.id AND u.created_at<=cutoff.at)) AS "alreadyAssessed",
      (SELECT count(*)::int FROM assessed WHERE coalesce(actual_cost_usd,estimated_cost) IS NULL) AS unpriced,
      (SELECT coalesce(sum(e.amount),0)::int FROM credit_entry e WHERE e.owner=$1 AND e.action='consume'
        AND EXISTS(SELECT 1 FROM assessed u WHERE u.asset=e.photo_asset AND NOT u.reassessment
          AND NOT EXISTS(SELECT 1 FROM photo_assessment_usage earlier WHERE earlier.owner=u.owner AND earlier.asset=u.asset
            AND NOT earlier.reassessment AND (earlier.created_at,earlier.id)<(u.created_at,u.id)))) AS credits,
      coalesce((SELECT jsonb_agg(jsonb_build_object('currency',currency,'cost',cost,'actual',actual) ORDER BY currency,actual) FROM spending),'[]') AS costs`,[owner,batch]);
  const {rows:books}=await pool.query<{id:string;title:string}>(
    `SELECT DISTINCT p.id,p.title FROM project p JOIN project_asset pa ON pa.project=p.id AND pa.included
      JOIN imported_photo_name n ON n.asset=pa.asset AND n.batch=$2
      JOIN asset a ON a.id=n.asset AND a.owner=$1 AND a.deleted_at IS NULL
      WHERE p.owner=$1 AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft AND p.archived_at IS NULL
      ORDER BY p.title,p.id`,[owner,batch]);
  return {...scope,...summary,books};
}
