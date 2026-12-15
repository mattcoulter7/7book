import { pool } from "@7book/db";
import { hosted } from "./credits";

type Spend = { currency: string; cost: number };

export async function readProcessingReport(owner: string, days: number, timezone: string) {
  const { rows } = await pool.query<{ day: string; photos: number; runs: number; unpriced: number; credits: number; spend: Spend[] }>(`
    WITH calendar AS (
      SELECT ((now() AT TIME ZONE $3)::date-n)::date AS day FROM generate_series(0,$2::int-1) n
    ), recorded AS (
      SELECT (created_at AT TIME ZONE $3)::date AS day,asset,id,estimated_cost,currency FROM photo_assessment_usage
      WHERE owner=$1 AND created_at>now()-($2::int+1)*interval '1 day'
    ), earlier AS (
      SELECT DISTINCT ON (aa.asset,aa.created_at) (aa.created_at AT TIME ZONE $3)::date AS day,aa.asset
      FROM asset_analysis aa JOIN asset a ON a.id=aa.asset
      WHERE a.owner=$1 AND aa.result ? 'score' AND aa.created_at>now()-($2::int+1)*interval '1 day'
        AND NOT EXISTS (SELECT 1 FROM photo_assessment_usage u WHERE u.asset=aa.asset AND u.owner=$1
          AND abs(extract(epoch FROM u.created_at-aa.created_at))<1)
    ), assessment AS (
      SELECT day,count(DISTINCT asset)::int+count(*) FILTER (WHERE asset IS NULL)::int AS photos,
        count(*)::int AS runs,count(*) FILTER (WHERE estimated_cost IS NULL)::int AS unpriced
      FROM (SELECT day,asset,estimated_cost FROM recorded UNION ALL SELECT day,asset,NULL::numeric FROM earlier) events GROUP BY day
    ), spending AS (
      SELECT day,jsonb_agg(jsonb_build_object('currency',currency,'cost',cost) ORDER BY currency) AS spend
      FROM (SELECT day,currency,sum(estimated_cost) AS cost FROM recorded WHERE currency IS NOT NULL GROUP BY day,currency) costs GROUP BY day
    ), credit_usage AS (
      SELECT (created_at AT TIME ZONE $3)::date AS day,sum(amount)::int AS credits FROM credit_entry
      WHERE owner=$1 AND action='consume' AND created_at>now()-($2::int+1)*interval '1 day' GROUP BY 1
    )
    SELECT c.day::text,coalesce(a.photos,0)::int AS photos,coalesce(a.runs,0)::int AS runs,coalesce(a.unpriced,0)::int AS unpriced,
      coalesce(u.credits,0)::int AS credits,coalesce(s.spend,'[]') AS spend FROM calendar c
    LEFT JOIN assessment a ON a.day=c.day LEFT JOIN credit_usage u ON u.day=c.day LEFT JOIN spending s ON s.day=c.day ORDER BY c.day`, [owner, days, timezone]);
  return rows;
}

export async function readPhotoProcessing(owner: string, asset: string) {
  const history = await pool.query<{ id: string; created_at: Date; reassessment: boolean; input_tokens: number; output_tokens: number;
    measured: boolean; currency: string | null; cost: number | null }>(`SELECT id::text,created_at,reassessment,input_tokens,
    output_tokens,measured,currency,estimated_cost::float8 AS cost FROM photo_assessment_usage
    WHERE owner=$1 AND asset=$2 ORDER BY created_at DESC,id DESC LIMIT 30`, [owner, asset]);
  const { rows: totals } = await pool.query<Spend>(`SELECT currency,sum(estimated_cost)::float8 AS cost FROM photo_assessment_usage
    WHERE owner=$1 AND asset=$2 AND currency IS NOT NULL GROUP BY currency ORDER BY currency`, [owner, asset]);
  const { rows: creditEvents } = hosted ? await pool.query<{ id: string; credits: number; total: number; created_at: Date }>(`
    SELECT id::text,amount AS credits,sum(amount) OVER ()::int AS total,created_at FROM credit_entry
    WHERE owner=$1 AND photo_asset=$2 AND action='consume' ORDER BY created_at DESC,id DESC LIMIT 30`, [owner, asset]) : { rows: [] };
  const credits = hosted ? creditEvents[0]?.total ?? 0 : null;
  return { history: history.rows, totals, credits, creditEvents };
}
