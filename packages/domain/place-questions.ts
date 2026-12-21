import { createHash } from "node:crypto";
import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";
import { canonicalPlace, applyPlacement, placeInput } from "./photo-placement";
import type { ProviderPlace } from "./place-providers";
import { effectivePhotoPlacement } from "./place-day";

export type PlaceQuestion = { id: string; assets: string[]; day: string | null; options: ProviderPlace[]; reason: string };
type QuestionRow = { asset: string; window_id: string; fingerprint: string; day: string | null; local_time: string | null;
  decision: { reason: string; options: ProviderPlace[] }; rejected_ids: string[] };

export async function readPlaceQuestions(owner: string, project: string, db: Pick<Tx, "query"> = pool) {
  const { rows } = await db.query<QuestionRow>(`SELECT c.asset,c.window_id,c.fingerprint,w.local_day::text AS day,f.local_time,c.decision,
    coalesce(choice.rejected_ids,'{}') AS rejected_ids
    FROM (SELECT owner,asset,window_id,fingerprint,decision FROM book_place_resolution_candidate WHERE project=$2
      UNION ALL SELECT owner,asset,window_id,fingerprint,decision FROM place_resolution_candidate lib
      WHERE NOT EXISTS(SELECT 1 FROM book_place_resolution_candidate local WHERE local.project=$2 AND local.asset=lib.asset)) c
    JOIN place_resolution_window w ON w.id=c.window_id
    JOIN project_asset pa ON pa.asset=c.asset AND pa.project=$2 AND pa.owner=$1 AND pa.included
    JOIN project p ON p.id=pa.project AND p.owner=$1 AND p.pipeline_version=2 AND p.archived_at IS NULL
    JOIN asset a ON a.id=c.asset AND a.state='ready' AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    LEFT JOIN photo_capture_fact f ON f.asset=c.asset
    LEFT JOIN photo_place_decision b ON b.asset=c.asset AND b.project=$2
    LEFT JOIN photo_place_decision l ON l.asset=c.asset AND l.project IS NULL
    LEFT JOIN project_place_question_choice choice ON choice.project=$2 AND choice.asset=c.asset AND choice.fingerprint=c.fingerprint
    WHERE c.owner=$1 AND c.decision->>'outcome'='ambiguous' AND NOT coalesce(choice.skipped,false)
      AND (NOT (c.decision ? 'contextEvidence') OR w.requested_version=w.completed_version)
    ORDER BY c.window_id,f.local_time NULLS LAST,c.asset`, [owner, project]);
  const placements = new Map((await effectivePhotoPlacement(db, owner, project, rows.map(({ asset }) => asset))).map((row) => [row.asset, row]));
  const groups: QuestionRow[][] = [];
  for (const row of rows) {
    const effective = placements.get(row.asset);
    if (effective?.place_id || effective?.mode === "clear" || !effective?.eligible || !effective.local_day) continue;
    row.decision.options = row.decision.options.filter(({ id }) => !row.rejected_ids.includes(id));
    if (!row.decision.options.length || row.decision.options.length > 3) continue;
    const key = row.decision.options.map(({ id }) => id).sort().join(",");
    const previous = groups.at(-1);
    const last = previous?.at(-1);
    if (last && last.window_id === row.window_id && row.local_time && last.local_time &&
      previous?.[0].local_time && Date.parse(row.local_time + "Z") - Date.parse(previous[0].local_time + "Z") <= 20 * 60_000 &&
      last.decision.options.map(({ id }) => id).sort().join(",") === key) previous!.push(row);
    else groups.push([row]);
  }
  return groups.map((members): PlaceQuestion => ({
    id: createHash("sha256").update(JSON.stringify([project, members.map(({ asset, fingerprint }) => [asset, fingerprint])])).digest("hex"),
    assets: members.map(({ asset }) => asset), day: members[0].day, options: members[0].decision.options, reason: members[0].decision.reason,
  })).sort((a, b) => b.assets.length - a.assets.length || a.id.localeCompare(b.id));
}

export const groupPlaceAction = z.object({ group: z.string().regex(/^[a-f0-9]{64}$/u), request: id,
  excluded: z.array(id).max(1500).default([]), decision: z.enum(["use", "choose", "skip", "reject"]),
  candidate: z.string().max(600).optional(), place: placeInput.optional(), canonicalPlaceId: id.optional() });

export async function decidePlaceGroup(owner: string, project: string, action: z.infer<typeof groupPlaceAction>) {
  return transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ revision: number }>(`SELECT revision FROM project WHERE id=$1 AND owner=$2
      AND pipeline_version=2 AND archived_at IS NULL FOR UPDATE`, [project, owner]);
    if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    const { rows: [prior] } = await tx.query<{ result: unknown; same: boolean }>(
      "SELECT result,result->'request'=$3::jsonb AS same FROM idempotency WHERE owner=$1 AND scope='place-group' AND key=$2", [owner, action.request, JSON.stringify(action)]);
    if (prior) {
      if (!prior.same) throw new BookError("PLACE_CHANGED", "This question has changed.", 409);
      return prior.result;
    }
    const group = (await readPlaceQuestions(owner, project, tx)).find(({ id }) => id === action.group);
    if (!group || action.excluded.some((asset) => !group.assets.includes(asset))) throw new BookError("PLACE_CHANGED", "This group changed. Review the updated photos.", 409);
    const assets = group.assets.filter((asset) => !action.excluded.includes(asset));
    if (!assets.length) throw new BookError("PHOTO_SELECTION", "Choose at least one photo.", 409);
    const candidate = group.options.find(({ id }) => id === action.candidate);
    await tx.query("SELECT asset FROM place_resolution_candidate WHERE owner=$1 AND asset=ANY($2::uuid[]) ORDER BY asset FOR UPDATE", [owner, group.assets]);
    await tx.query("SELECT asset FROM book_place_resolution_candidate WHERE project=$1 AND asset=ANY($2::uuid[]) ORDER BY asset FOR UPDATE", [project, group.assets]);
    // A source update dirties its dependent window in the same transaction.
    // Serialise a question choice with that update before re-reading the group.
    await tx.query(`SELECT w.id FROM place_resolution_window w WHERE w.owner=$1 AND w.id IN (
      SELECT window_id FROM book_place_resolution_candidate WHERE project=$2 AND asset=ANY($3::uuid[]) AND decision ? 'contextEvidence'
      UNION SELECT window_id FROM place_resolution_candidate WHERE owner=$1 AND asset=ANY($3::uuid[]) AND decision ? 'contextEvidence')
      ORDER BY w.id FOR UPDATE`,[owner,project,group.assets]);
    if (!(await readPlaceQuestions(owner, project, tx)).some(({ id }) => id === group.id)) throw new BookError("PLACE_CHANGED", "This group changed. Review the updated photos.", 409);
    let result: Record<string, unknown> = { request: action };
    if (action.decision === "skip") {
      await tx.query(`INSERT INTO project_place_question_choice(project,asset,fingerprint,skipped)
        SELECT $1,a.asset,coalesce(local.fingerprint,lib.fingerprint),true FROM unnest($3::uuid[]) a(asset)
        LEFT JOIN book_place_resolution_candidate local ON local.project=$1 AND local.owner=$2 AND local.asset=a.asset
        LEFT JOIN place_resolution_candidate lib ON lib.owner=$2 AND lib.asset=a.asset
        ON CONFLICT(project,asset) DO UPDATE SET skipped=true,rejected_ids=CASE WHEN project_place_question_choice.fingerprint=excluded.fingerprint
          THEN project_place_question_choice.rejected_ids ELSE '{}' END,fingerprint=excluded.fingerprint`, [project, owner, assets]);
    } else if (action.decision === "reject") {
      if (!candidate) throw new BookError("PLACE_CHANGED", "That place is unavailable.", 409);
      await tx.query(`INSERT INTO project_place_question_choice(project,asset,fingerprint,rejected_ids)
        SELECT $1,a.asset,coalesce(local.fingerprint,lib.fingerprint),ARRAY[$4::text] FROM unnest($3::uuid[]) a(asset)
        LEFT JOIN book_place_resolution_candidate local ON local.project=$1 AND local.owner=$2 AND local.asset=a.asset
        LEFT JOIN place_resolution_candidate lib ON lib.owner=$2 AND lib.asset=a.asset
        ON CONFLICT(project,asset) DO UPDATE SET skipped=false,rejected_ids=CASE WHEN project_place_question_choice.fingerprint=excluded.fingerprint
          THEN array_append(project_place_question_choice.rejected_ids,$4) ELSE ARRAY[$4::text] END,fingerprint=excluded.fingerprint`, [project, owner, assets, candidate.id]);
    } else {
      const place = action.decision === "choose" && action.canonicalPlaceId ? action.canonicalPlaceId
        : action.decision === "choose" && action.place ? await canonicalPlace(tx, owner, {
        label: action.place.label, point: action.place.point, source: "manual", kind: "private",
        namespace: action.place.googlePlaceId ? "google" : undefined, externalId: action.place.googlePlaceId, live: !action.place.label,
      }) : candidate?.source === "personal" ? candidate.id : candidate ? await canonicalPlace(tx, owner, {
        label: candidate.label, point: candidate.point, kind: candidate.kind, source: candidate.source,
        namespace: candidate.source, externalId: candidate.externalId,
      }) : null;
      if (!place) throw new BookError("PLACE_REQUIRED", "Choose a place for these photos.", 409);
      result = { ...result, ...await applyPlacement(tx, owner, project, { op: "setPlace", assets, request: action.request, revision: book.revision, place }) };
    }
    if (action.decision === "skip" || action.decision === "reject") await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [project]);
    await tx.query("INSERT INTO idempotency(owner,scope,key,result) VALUES ($1,'place-group',$2,$3)", [owner, action.request, result]);
    return result;
  });
}
