import { createHash, randomUUID } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { z } from "zod";
import { pool } from "@7book/db";
import { readBlob } from "@7book/storage";
import { structuredAI } from "@7book/ai/gateway";
import { lock } from "@7book/ai";
import { hosted } from "./credits";
import { takeHostedProviderBudget } from "./hosted-processing";
import type { IngestionTask } from "./task-state";
import type { ProviderPlace } from "./place-providers";

const transcription = z.strictObject({ sign: z.string().trim().max(100).nullable() });
const validation = z.strictObject({ candidate: z.string(), evidence: z.enum(["visible-sign", "distinctive-site", "contradiction", "none"]) });

/** Optional second image pass. Requires operator enablement and explicit owner permission. */
export async function selectivePlaceVision(owner: string, asset: string, candidates: ProviderPlace[], task: IngestionTask, signal: AbortSignal) {
  if (process.env.PLACE_SELECTIVE_VISION !== "1") return null;
  const publicCandidates = candidates.filter(({ source }) => source !== "personal").sort((a, b) => a.id.localeCompare(b.id)).slice(0, 5);
  if (!publicCandidates.length || candidates.length > 5) return null;
  const { rows: [image] } = await pool.query<{ checksum: string; storage_key: string }>(`SELECT d.checksum,d.storage_key
    FROM asset a JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3
    JOIN app_profile p ON p.id=a.owner AND p.enabled WHERE a.id=$1 AND a.owner=$2 AND a.state='ready' AND a.deleted_at IS NULL
      AND a.processing_canceled_at IS NULL AND EXISTS(SELECT 1 FROM service_setting WHERE key='place_vision_consented_owners' AND value->>($2::uuid::text)='true')
      AND (NOT $4 OR a.assessment_approval IS NOT NULL AND EXISTS(SELECT 1 FROM billing_account WHERE owner=a.owner AND NOT frozen AND inactive_at IS NULL))
      AND NOT EXISTS(SELECT 1 FROM account_data_request WHERE owner=a.owner AND kind='close' AND state='requested')`,
  [asset, owner, lock.preprocessingVersion, hosted]);
  if (!image) return null;
  const numbered = publicCandidates.map(({ id, label }, index) => ({ id: String(index + 1), label, place: id }));
  const key = createHash("sha256").update(JSON.stringify([image.checksum, numbered, process.env.ASSESSMENT_ROUTE_VERSION, "venue-vision-v2"])).digest("hex");
  const token = randomUUID();
  const claim = await pool.query<{ result: { sign?: string | null; transcribed?: boolean } }>(`INSERT INTO place_vision_cache(owner,key,result)
    VALUES ($1,$2,jsonb_build_object('state','reserved','token',$3::text,'attempt',1))
    ON CONFLICT(owner,key) DO UPDATE SET result=place_vision_cache.result||jsonb_build_object('state','reserved','token',$3::text,
      'attempt',coalesce((place_vision_cache.result->>'attempt')::int,0)+1),created_at=now()
    WHERE (place_vision_cache.result->>'state'='retry' OR place_vision_cache.result->>'state'='reserved'
      AND place_vision_cache.created_at<now()-interval '30 minutes') AND coalesce((place_vision_cache.result->>'attempt')::int,0)<3
    RETURNING result`, [owner, key, token]);
  if (!claim.rowCount) {
    const { rows: [cached] } = await pool.query<{ result: { sign?: string | null; candidate?: string; evidence?: string; state?: string } }>(
      "SELECT result FROM place_vision_cache WHERE owner=$1 AND key=$2", [owner, key]);
    return cached?.result.candidate ? { sign: cached.result.sign ?? null, candidate: cached.result.candidate, evidence: cached.result.evidence, calls: 0 } : null;
  }
  let calls = 0;
  async function approved() {
    return Boolean((await pool.query(`SELECT 1 FROM asset a JOIN app_profile p ON p.id=a.owner AND p.enabled
      WHERE a.id=$1 AND a.owner=$2 AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
      AND EXISTS(SELECT 1 FROM service_setting WHERE key='place_vision_consented_owners' AND value->>($2::uuid::text)='true')
      AND EXISTS(SELECT 1 FROM processing_task WHERE id=$3 AND state='running' AND lease_token=$4 AND lease_until>now())
      AND (NOT $5 OR a.assessment_approval IS NOT NULL AND EXISTS(SELECT 1 FROM billing_account WHERE owner=a.owner AND NOT frozen AND inactive_at IS NULL))
      AND NOT EXISTS(SELECT 1 FROM account_data_request WHERE owner=a.owner AND kind='close' AND state='requested')`,
    [asset, owner, task.id, task.lease_token, hosted])).rowCount);
  }
  try {
    const content = (await buffer(await readBlob(image.storage_key))).toString("base64");
    let sign = claim.rows[0].result.sign ?? null;
    if (!claim.rows[0].result.transcribed) {
      if (!await approved() || !await takeHostedProviderBudget(task)) throw new Error("Place evidence budget or permission unavailable");
      calls++;
      const { value: text } = await structuredAI("photo-context-suggestion", transcription,
        "Transcribe a clearly legible name on the photographed venue's premises, such as an entrance or fixed sign. Ignore logos on takeaway bags, products, menus, screens, advertisements and the subject's location if different from the camera. Return null when the premises or name is unclear. Do not guess.", [content], 0, signal, { maxTokens: 160 });
      sign = text.sign;
      await pool.query(`UPDATE place_vision_cache SET result=result||jsonb_build_object('transcribed',true,'sign',$4::text)
        WHERE owner=$1 AND key=$2 AND result->>'token'=$3`, [owner, key, token, sign]);
    }
    // Independent transcription happens before the model sees candidate names.
    if (!await approved() || !await takeHostedProviderBudget(task)) throw new Error("Place evidence budget or permission unavailable");
    calls++;
    const { value: proof } = await structuredAI("photo-context-suggestion", validation,
      "Check the visible evidence for the numbered public venues. Return candidate 'none' when none is clearly supported. A generic room, meal, portrait, product logo, takeaway bag, advertisement or scheduled event is insufficient. Return visible-sign only for a literal identifying sign fixed to the photographed premises, distinctive-site for recognizable unique geometry, contradiction if evidence conflicts, or none. Candidates: " +
      JSON.stringify(numbered.map(({ id, label }) => ({ id, label }))), [content], 0, signal, { maxTokens: 160 });
    const selected = numbered.find(({ id }) => id === proof.candidate);
    const result = { sign, candidate: selected?.place ?? "none", evidence: selected ? proof.evidence : "none" };
    const saved = await pool.query(`UPDATE place_vision_cache SET result=$3 WHERE owner=$1 AND key=$2 AND result->>'token'=$5 AND EXISTS(
      SELECT 1 FROM service_setting WHERE key='place_vision_consented_owners' AND value->>($1::uuid::text)='true')
      AND EXISTS(SELECT 1 FROM asset WHERE id=$4 AND owner=$1 AND deleted_at IS NULL AND processing_canceled_at IS NULL)
      `, [owner, key, result, asset, token]);
    return saved.rowCount ? { ...result, calls } : null;
  } catch (error) {
    await pool.query(`UPDATE place_vision_cache SET result=result||'{"state":"retry"}'::jsonb WHERE owner=$1 AND key=$2 AND result->>'token'=$3`, [owner, key, token]);
    throw error;
  }
}
