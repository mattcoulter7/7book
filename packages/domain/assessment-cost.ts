import { z } from "zod";
import { lock } from "@7book/ai";
import { pool, type Tx } from "@7book/db";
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

export async function loadAssessmentPrice(owner: string, tx: Tx | typeof pool = pool) {
  if (hosted) return null;
  const { rows: [row] } = await tx.query<AssessmentPrice>(`SELECT currency,input_rate::float8 AS "inputRate",
    output_rate::float8 AS "outputRate" FROM assessment_price WHERE owner=$1 AND model=$2`, [owner, assessmentModel]);
  return row ?? null;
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

export async function recordAssessment(tx: Tx, asset: string, owner: string, reassessment: boolean, usage: unknown, useApproval = !reassessment) {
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
    (owner,asset,approval,model,reassessment,input_tokens,output_tokens,measured,currency,estimated_cost)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [owner, asset, initial?.approval ?? null, assessmentModel, reassessment, tokens.input, tokens.output, data.success,
    rate?.currency ?? null, rate ? estimateAssessmentCost(tokens, rate) : null]);
}
