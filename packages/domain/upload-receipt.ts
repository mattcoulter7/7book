import { BookError } from "@7book/contracts";
import { pool, type Tx } from "@7book/db";
import { lock } from "@7book/ai";

const uploadTitle=`coalesce(
  (SELECT p.title FROM project p WHERE p.id=b.project AND p.owner=b.owner AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft),
  (SELECT p.title FROM book_import_intent intent JOIN project p ON p.id=intent.project AND p.owner=b.owner AND NOT p.historical_archive AND NOT p.conversion_draft
    WHERE intent.owner=b.owner AND intent.request_key=b.book_intent),
  nullif(array_to_string(b.archive_names,', '),''),
  (SELECT min(u.name) FROM upload_session u WHERE u.batch=b.id),
  (SELECT a.quote->'fileNames'->>0 FROM import_approval a WHERE a.batch=b.id ORDER BY a.approved_at LIMIT 1),
  (SELECT min(p.title) FROM project_source_batch source JOIN project p ON p.id=source.project AND p.owner=b.owner
    AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft AND p.archived_at IS NULL
    WHERE source.owner=b.owner AND source.batch=b.id HAVING count(*)=1),
  (SELECT min(n.filename) FROM imported_photo_name n JOIN asset a ON a.id=n.asset AND a.owner=b.owner WHERE n.batch=b.id),
  'Photo upload')`;

/** The import-name relation records every authorised import, including reused exact duplicates. */
export async function requirePhotoUploadScope(owner:string,batch:string,db:Pick<Tx,"query">=pool){
  const {rows:[record]}=await db.query<{id:string;title:string;created_at:Date}>(
    `SELECT b.id,b.created_at,${uploadTitle} AS title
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

export type PhotoUploadSummary={id:string;title:string;created_at:Date;photos:number;recordedPhotos:number;representative:string|null;assessed:number;alreadyAssessed:number;unpriced:number;credits:number;costs:{currency:string;cost:number;actual:boolean}[]};

/** One owner-scoped query for all listed uploads, with exactly the same counts
 * and recorded costs used by the individual receipt. */
export async function readPhotoUploadSummaries(owner:string,batches:string[],db:Pick<Tx,"query">=pool){
  if(!batches.length)return new Map<string,PhotoUploadSummary>();
  const {rows}=await db.query<PhotoUploadSummary>(
    `WITH scope AS (
      SELECT b.id,b.created_at,b.closed_at,${uploadTitle} AS title FROM import_batch b WHERE b.owner=$1 AND b.id=ANY($2::uuid[])
    ), recorded AS (
      SELECT DISTINCT n.batch,a.id,a.created_at,a.deleted_at,a.state FROM scope s JOIN imported_photo_name n ON n.batch=s.id
      JOIN asset a ON a.id=n.asset AND a.owner=$1
    ), photos AS (SELECT * FROM recorded WHERE deleted_at IS NULL),
    cutoff AS (
      SELECT s.id,coalesce((SELECT min(i.approved_at) FROM import_approval i WHERE i.batch=s.id),s.closed_at,s.created_at) AS at FROM scope s
    ), assessed AS (
      SELECT u.*,i.batch AS receipt_batch FROM scope s JOIN import_approval i ON i.batch=s.id JOIN photo_assessment_usage u ON u.approval=i.id
      WHERE u.owner=$1
    ), spending AS (
      SELECT receipt_batch,CASE WHEN actual_cost_usd IS NOT NULL THEN 'USD' ELSE currency END AS currency,
        actual_cost_usd IS NOT NULL AS actual,sum(coalesce(actual_cost_usd,estimated_cost))::float8 AS cost
      FROM assessed WHERE coalesce(actual_cost_usd,estimated_cost) IS NOT NULL GROUP BY 1,2,3
    )
    SELECT s.id,s.title,s.created_at,(SELECT count(*)::int FROM photos WHERE batch=s.id) AS photos,(SELECT count(*)::int FROM recorded WHERE batch=s.id) AS "recordedPhotos",
      (SELECT p.id FROM photos p JOIN asset_derivative d ON d.asset=p.id AND d.purpose='thumb' AND d.preprocess_version=$3 WHERE p.batch=s.id AND p.state='ready' ORDER BY p.created_at,p.id LIMIT 1) AS representative,
      (SELECT (count(DISTINCT asset)+count(*) FILTER(WHERE asset IS NULL))::int FROM assessed WHERE receipt_batch=s.id) AS assessed,
      (SELECT count(*)::int FROM recorded p WHERE p.batch=s.id AND NOT EXISTS(SELECT 1 FROM assessed u WHERE u.receipt_batch=s.id AND u.asset=p.id)
        AND EXISTS(SELECT 1 FROM photo_assessment_usage u,cutoff WHERE cutoff.id=s.id AND u.owner=$1 AND u.asset=p.id AND u.created_at<=cutoff.at)) AS "alreadyAssessed",
      (SELECT count(*)::int FROM assessed WHERE receipt_batch=s.id AND coalesce(actual_cost_usd,estimated_cost) IS NULL) AS unpriced,
      (SELECT coalesce(sum(e.amount),0)::int FROM credit_entry e WHERE e.owner=$1 AND e.action='consume'
        AND EXISTS(SELECT 1 FROM assessed u WHERE u.receipt_batch=s.id AND u.asset=e.photo_asset AND NOT u.reassessment
          AND NOT EXISTS(SELECT 1 FROM photo_assessment_usage earlier WHERE earlier.owner=u.owner AND earlier.asset=u.asset
            AND NOT earlier.reassessment AND (earlier.created_at,earlier.id)<(u.created_at,u.id)))) AS credits,
      coalesce((SELECT jsonb_agg(jsonb_build_object('currency',currency,'cost',cost,'actual',actual) ORDER BY currency,actual) FROM spending WHERE receipt_batch=s.id),'[]') AS costs FROM scope s`,[owner,batches,lock.preprocessingVersion]);
  return new Map(rows.map(row=>[row.id,row]));
}

export async function readPhotoUploadReceipt(owner:string,batch:string){
  const summary=(await readPhotoUploadSummaries(owner,[batch])).get(batch);
  if(!summary)throw new BookError("UPLOAD_NOT_FOUND","Upload not found.",404);
  const {rows:books}=await pool.query<{id:string;title:string}>(
    `SELECT DISTINCT p.id,p.title FROM project p JOIN project_asset pa ON pa.project=p.id AND pa.included
      JOIN imported_photo_name n ON n.asset=pa.asset AND n.batch=$2
      JOIN asset a ON a.id=n.asset AND a.owner=$1 AND a.deleted_at IS NULL
      WHERE p.owner=$1 AND NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft AND p.archived_at IS NULL
      ORDER BY p.title,p.id`,[owner,batch]);
  return {...summary,books};
}
