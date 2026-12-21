import { z } from "zod";
import { lock } from "@7book/ai";
import { pool, transaction, type Tx } from "@7book/db";
import { hosted } from "./credits";

export const assessmentModel = process.env.LITELLM_URL
  ? [process.env.ASSESSMENT_ROUTE_VERSION, process.env.PHOTO_ASSESSMENT_MODEL].filter(Boolean).join(" · ") || lock.vision.tag
  : process.env.ASSESSMENT_ROUTE_VERSION || lock.vision.tag + "@" + lock.vision.digest;

export const assessmentPrice = z.object({
  currency: z.enum(["AUD", "USD", "EUR", "GBP", "NZD", "CAD"]),
  inputRate: z.number().finite().min(0).max(1_000_000),
  outputRate: z.number().finite().min(0).max(1_000_000),
});
export type AssessmentPrice = z.infer<typeof assessmentPrice>;
export type TokenEstimate = { input: number; output: number };

export function estimateAssessmentCost(tokens: TokenEstimate, rate: AssessmentPrice) {
  return (tokens.input * rate.inputRate + tokens.output * rate.outputRate) / 1_000_000;
}

let proxyRates: { expires: number; promise: Promise<AssessmentPrice | null> } | undefined;
function loadProxyRate() {
  const { LITELLM_URL: url, LITELLM_KEY: key } = process.env;
  if (!url || !key) return null;
  if (proxyRates && Date.now() < proxyRates.expires) return proxyRates.promise;
  const promise = (async () => {
    const response = await fetch(new URL("/model/info", url), { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2000),
      headers: { Authorization: "Bearer " + key } });
    if (!response.ok) return null;
    const model = z.object({ data: z.array(z.object({ model_name: z.string(), model_info: z.object({
      input_cost_per_token: z.number().nonnegative().optional(), output_cost_per_token: z.number().nonnegative().optional(),
    }).optional() })) }).parse(await response.json()).data.filter((entry) => entry.model_name === "photo-assessment");
    if (model.length !== 1) return null;
    return assessmentPrice.safeParse({ currency: "USD", inputRate: (model[0].model_info?.input_cost_per_token ?? NaN) * 1_000_000,
      outputRate: (model[0].model_info?.output_cost_per_token ?? NaN) * 1_000_000 }).data ?? null;
  })().catch(() => null);
  proxyRates = { expires: Date.now() + 60_000, promise };
  return promise;
}

export async function loadAssessmentPrice(owner: string, tx: Tx | typeof pool = pool) {
  if (hosted) return null;
  const { rows: [row] } = await tx.query<AssessmentPrice>(`SELECT currency,input_rate::float8 AS "inputRate",
    output_rate::float8 AS "outputRate" FROM assessment_price WHERE owner=$1 AND model=$2`, [owner, assessmentModel]);
  if (row) return row;
  const { rows: [operator] } = await tx.query<AssessmentPrice>(`SELECT price.currency,price.input_rate::float8 AS "inputRate",price.output_rate::float8 AS "outputRate"
    FROM assessment_price price JOIN app_profile p ON p.id=price.owner AND p.is_owner AND p.enabled WHERE price.model=$1`, [assessmentModel]);
  return operator ?? await loadProxyRate();
}

export async function saveAssessmentPrice(owner: string, price: AssessmentPrice) {
  if (hosted) return;
  await pool.query(`INSERT INTO assessment_price(owner,model,currency,input_rate,output_rate) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT(owner,model) DO UPDATE SET currency=excluded.currency,input_rate=excluded.input_rate,output_rate=excluded.output_rate`,
  [owner, assessmentModel, price.currency, price.inputRate, price.outputRate]);
}

export async function estimateAssessmentTokens(owner: string, tx: Tx | typeof pool = pool): Promise<TokenEstimate> {
  const { rows: [row] } = await tx.query<{ input: number | null; output: number | null }>(`SELECT
    ceil(avg(input_tokens))::int AS input,ceil(avg(output_tokens))::int AS output
    FROM (SELECT input_tokens,output_tokens FROM photo_assessment_usage
      WHERE owner=$1 AND model=$2 AND measured ORDER BY created_at DESC LIMIT 100) recent`, [owner, assessmentModel]);
  return { input: row.input ?? 2200, output: row.output ?? 450 };
}

const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().max(100_000_000),
  completion_tokens: z.number().int().nonnegative().max(100_000_000),
});

export async function recordAssessment(tx: Tx, asset: string, owner: string, reassessment: boolean, usage: unknown, useApproval = !reassessment, costUsd: number | null = null, elapsedMs: number | null = null) {
  const { rows: [approved] } = await tx.query<{ approval: string; quote: { model: string; rate: AssessmentPrice | null; tokens: TokenEstimate | null } }>(
    `SELECT b.id AS approval,b.quote FROM asset a JOIN import_approval b ON b.id=a.assessment_approval
    WHERE a.id=$1 AND a.owner=$2 AND $3 AND NOT EXISTS (
      SELECT 1 FROM photo_assessment_usage u WHERE u.asset=a.id AND u.approval=b.id)`, [asset, owner, useApproval]);
  const initial = approved?.quote.model === (hosted ? null : assessmentModel) ? approved : null;
  const rate = initial ? initial.quote.rate : await loadAssessmentPrice(owner, tx);
  const data = usageSchema.safeParse(usage);
  const tokens = data.success ? { input: data.data.prompt_tokens, output: data.data.completion_tokens }
    : initial?.quote.tokens ?? await estimateAssessmentTokens(owner, tx);
  await tx.query(`INSERT INTO photo_assessment_usage
    (owner,asset,approval,model,reassessment,input_tokens,output_tokens,measured,currency,estimated_cost,actual_cost_usd,elapsed_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  [owner, asset, initial?.approval ?? null, assessmentModel, reassessment, tokens.input, tokens.output, data.success,
    rate?.currency ?? null, rate ? estimateAssessmentCost(tokens, rate) : null, costUsd, elapsedMs]);
}

export async function backfillAssessmentCosts(owner: string) {
  return transaction(async (tx) => {
    const rate = await loadAssessmentPrice(owner, tx);
    if (!rate) return 0;
    const tokens = await estimateAssessmentTokens(owner, tx);
    const { rowCount } = await tx.query(`WITH older AS (
      SELECT DISTINCT ON (aa.asset,aa.created_at) aa.asset,aa.created_at,aa.elapsed_ms,
        concat(aa.asset,':',extract(epoch FROM aa.created_at)) AS source
      FROM asset_analysis aa JOIN asset a ON a.id=aa.asset
      WHERE a.owner=$1 AND aa.result ? 'score'
        AND (aa.result->>'providerModel'=$7 OR aa.result->>'modelResponse'=$8)
        AND NOT EXISTS (SELECT 1 FROM photo_assessment_usage u WHERE u.owner=$1 AND u.asset=aa.asset
          AND u.historical_key IS NULL AND u.created_at BETWEEN aa.created_at-interval '1 second' AND aa.created_at+interval '1 second')
      ORDER BY aa.asset,aa.created_at,aa.kind,aa.version
    ) INSERT INTO photo_assessment_usage(owner,asset,model,created_at,reassessment,input_tokens,output_tokens,measured,currency,estimated_cost,elapsed_ms,historical_key)
      SELECT $1,asset,$2,created_at,false,$3,$4,false,$5,$6,elapsed_ms,source FROM older
      ON CONFLICT (historical_key) DO UPDATE SET input_tokens=excluded.input_tokens,output_tokens=excluded.output_tokens,
        currency=excluded.currency,estimated_cost=excluded.estimated_cost`,
    [owner, assessmentModel, tokens.input, tokens.output, rate.currency, estimateAssessmentCost(tokens, rate),
      process.env.ASSESSMENT_ROUTE_VERSION || lock.vision.tag, process.env.PHOTO_ASSESSMENT_MODEL ?? ""]);
    const changed = await tx.query(`UPDATE photo_assessment_usage SET currency=$3,
      estimated_cost=(input_tokens*$4::numeric+output_tokens*$5::numeric)/1000000
      WHERE owner=$1 AND model=$2 AND actual_cost_usd IS NULL AND estimated_cost IS NULL`,
    [owner, assessmentModel, rate.currency, rate.inputRate, rate.outputRate]);
    return (rowCount ?? 0) + (changed.rowCount ?? 0);
  });
}
