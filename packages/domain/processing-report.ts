import { pool } from "@7book/db";
import { hosted } from "./credits";

type Spend = { currency: string; cost: number };

export const reportingPeriods = ["today", "week", "month", "year", "all", "custom"] as const;
export type ReportingPeriod = typeof reportingPeriods[number];

export async function reportBounds(period: ReportingPeriod, timezone: string, from?: string, through?: string) {
  const { rows: [range] } = await pool.query<{ first: Date | null; last: Date | null }>(`WITH local AS (SELECT (now() AT TIME ZONE $2)::date AS today), dates AS (
    SELECT CASE $1 WHEN 'today' THEN today WHEN 'week' THEN date_trunc('week',today)::date WHEN 'month' THEN date_trunc('month',today)::date
      WHEN 'year' THEN date_trunc('year',today)::date WHEN 'custom' THEN $3::date END AS first,
      CASE WHEN $1='custom' THEN $4::date WHEN $1<>'all' THEN today END AS last FROM local)
    SELECT first::timestamp AT TIME ZONE $2 AS first,(last+1)::timestamp AT TIME ZONE $2 AS last FROM dates`, [period, timezone, from ?? null, through ?? null]);
  return range;
}

export async function readDownloadReport(owner: string, range: { first: Date | null; last: Date | null }, offset = 0, limit = 26) {
  return (await pool.query<{ id: string; project: string; title: string; created_at: Date; expires_at: Date; state: string; size: string; pages: number | null; revision: number; pageImages: boolean | null }>(`SELECT e.id,e.project,s.scene->>'title' AS title,e.created_at,e.expires_at,e.state,
    s.scene->>'format' AS size,(e.artifact->>'pages')::int AS pages,(e.artifact->>'pageImages')::boolean AS "pageImages",s.revision FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot AND s.owner=e.owner
    WHERE e.owner=$1 AND ($2::timestamptz IS NULL OR e.created_at>=$2) AND ($3::timestamptz IS NULL OR e.created_at<$3)
    ORDER BY e.created_at DESC,e.id OFFSET $4 LIMIT $5`, [owner, range.first, range.last, offset, limit])).rows;
}

export async function readProcessingReport(owner: string, period: ReportingPeriod, timezone: string, from?: string, through?: string) {
  const { rows } = await pool.query<{ day: string; photos: number; runs: number; unpriced: number; credits: number;
    input: number; output: number; elapsed: number; spend: (Spend & { actual: boolean })[] }>(`
    WITH local AS (SELECT (now() AT TIME ZONE $3)::date AS today), dates AS (
      SELECT CASE $2 WHEN 'today' THEN today WHEN 'week' THEN date_trunc('week',today)::date
        WHEN 'month' THEN date_trunc('month',today)::date WHEN 'year' THEN date_trunc('year',today)::date
        WHEN 'custom' THEN $4::date END AS first,
        CASE WHEN $2='custom' THEN $5::date WHEN $2<>'all' THEN today END AS last FROM local
    ), limits AS (
      SELECT first::timestamp AT TIME ZONE $3 AS first,(last+1)::timestamp AT TIME ZONE $3 AS last FROM dates
    ), recorded AS (
      SELECT (created_at AT TIME ZONE $3)::date AS day,asset,
        CASE WHEN actual_cost_usd IS NOT NULL THEN 'USD' ELSE currency END AS currency,
        coalesce(actual_cost_usd,estimated_cost) AS cost,actual_cost_usd IS NOT NULL AS actual,input_tokens,output_tokens
      FROM photo_assessment_usage, limits WHERE owner=$1 AND (first IS NULL OR created_at>=first) AND (last IS NULL OR created_at<last)
    ), earlier AS (
      SELECT DISTINCT ON (aa.asset,aa.created_at) (aa.created_at AT TIME ZONE $3)::date AS day,aa.asset
      FROM asset_analysis aa JOIN asset a ON a.id=aa.asset CROSS JOIN limits
      WHERE a.owner=$1 AND aa.result ? 'score' AND (first IS NULL OR aa.created_at>=first) AND (last IS NULL OR aa.created_at<last)
        AND NOT EXISTS (SELECT 1 FROM photo_assessment_usage u WHERE u.asset=aa.asset AND u.owner=$1
          AND (u.historical_key=concat(aa.asset,':',extract(epoch FROM aa.created_at))
            OR u.created_at BETWEEN aa.created_at-interval '1 second' AND aa.created_at+interval '1 second'))
    ), assessment AS (
      SELECT day,(count(DISTINCT asset)+count(*) FILTER (WHERE asset IS NULL))::int AS photos,
        count(*)::int AS runs,count(*) FILTER (WHERE cost IS NULL)::int AS unpriced,
        sum(input_tokens)::float8 AS input,sum(output_tokens)::float8 AS output
      FROM (SELECT day,asset,cost,input_tokens,output_tokens FROM recorded
        UNION ALL SELECT day,asset,NULL,NULL,NULL FROM earlier) events GROUP BY day
    ), spending AS (
      SELECT day,jsonb_agg(jsonb_build_object('currency',currency,'cost',cost,'actual',actual) ORDER BY currency,actual) AS spend
      FROM (SELECT day,currency,actual,sum(cost) AS cost FROM recorded WHERE cost IS NOT NULL GROUP BY day,currency,actual) costs GROUP BY day
    ), credit_usage AS (
      SELECT (created_at AT TIME ZONE $3)::date AS day,sum(amount)::int AS credits FROM credit_entry, limits
      WHERE owner=$1 AND action='consume' AND (first IS NULL OR created_at>=first) AND (last IS NULL OR created_at<last) GROUP BY 1
    ), processing AS (
      SELECT (recorded_at AT TIME ZONE $3)::date AS day,sum(elapsed_ms)::float8 AS elapsed FROM processing_attempt, limits
      WHERE owner=$1 AND (first IS NULL OR recorded_at>=first) AND (last IS NULL OR recorded_at<last) GROUP BY 1
    ), calendar AS (
      SELECT day FROM assessment UNION SELECT day FROM credit_usage UNION SELECT day FROM processing
    )
    SELECT c.day::text,coalesce(a.photos,0)::int AS photos,coalesce(a.runs,0)::int AS runs,coalesce(a.unpriced,0)::int AS unpriced,
      coalesce(a.input,0) AS input,coalesce(a.output,0) AS output,coalesce(p.elapsed,0) AS elapsed,
      coalesce(u.credits,0)::int AS credits,coalesce(s.spend,'[]') AS spend FROM calendar c
    LEFT JOIN assessment a USING(day) LEFT JOIN credit_usage u USING(day)
    LEFT JOIN spending s USING(day) LEFT JOIN processing p USING(day) ORDER BY c.day`, [owner, period, timezone, from ?? null, through ?? null]);
  return rows;
}

export async function readPhotoProcessing(owner: string, asset: string) {
  const history = await pool.query<{ id: string; created_at: Date; reassessment: boolean; input_tokens: number; output_tokens: number;
    measured: boolean; actual: boolean; elapsed_ms: number | null; currency: string | null; cost: number | null }>(`SELECT id::text,created_at,reassessment,input_tokens,
    output_tokens,measured,actual_cost_usd IS NOT NULL AS actual,elapsed_ms,
    CASE WHEN actual_cost_usd IS NOT NULL THEN 'USD' ELSE currency END AS currency,coalesce(actual_cost_usd,estimated_cost)::float8 AS cost FROM photo_assessment_usage
    WHERE owner=$1 AND asset=$2 ORDER BY created_at DESC,id DESC LIMIT 30`, [owner, asset]);
  const { rows: totals } = await pool.query<Spend>(`SELECT CASE WHEN actual_cost_usd IS NOT NULL THEN 'USD' ELSE currency END AS currency,
    sum(coalesce(actual_cost_usd,estimated_cost))::float8 AS cost FROM photo_assessment_usage
    WHERE owner=$1 AND asset=$2 AND coalesce(actual_cost_usd,estimated_cost) IS NOT NULL GROUP BY 1 ORDER BY 1`, [owner, asset]);
  const { rows: creditEvents } = hosted ? await pool.query<{ id: string; credits: number; total: number; created_at: Date }>(`
    SELECT id::text,amount AS credits,sum(amount) OVER ()::int AS total,created_at FROM credit_entry
    WHERE owner=$1 AND photo_asset=$2 AND action='consume' ORDER BY created_at DESC,id DESC LIMIT 30`, [owner, asset]) : { rows: [] };
  const credits = hosted ? creditEvents[0]?.total ?? 0 : null;
  return { history: history.rows, totals, credits, creditEvents };
}
