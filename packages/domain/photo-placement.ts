import { randomUUID } from "node:crypto";
import { z } from "zod";
import { BookError, id, ids } from "@7book/contracts";
import { parseCapture } from "@7book/clustering/metadata";
import { transaction, type Tx } from "@7book/db";
import { editableProjectOwner } from "./sharing";
import { effectivePhotoPlacement, refreshCaptureFacts, syncPlaceDayMemories } from "./place-day";
import { schedulePlaceEvidence } from "./place-work";
import { contextAutomatic,contextPolicyVersion } from "./context-types";

const point = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
export const placeInput = z.object({
  label: z.string().trim().min(1).max(200).nullable(), point: point.nullable().optional(),
  googlePlaceId: z.string().min(1).max(512).optional(),
}).refine((p) => p.label || p.googlePlaceId);
const selection = { assets: ids, request: id, revision: z.number().int().positive().optional(),
  versions: z.record(z.string().uuid(), z.string().regex(/^\d+$/u).nullable()).optional(), boardRequest: z.record(z.string(), z.unknown()).optional() };
export const placementAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("setPlace"), ...selection, place: id }),
  z.object({ op: z.literal("namePlace"), ...selection, place: placeInput }),
  z.object({ op: z.literal("clearPlace"), ...selection }),
  z.object({ op: z.literal("resumePlace"), ...selection }),
  z.object({ op: z.literal("correctCapture"), ...selection,
    day: z.iso.date().nullable(), capture: z.string().max(40).optional() }).refine((value) =>
      !value.capture || parseCapture(value.capture, "Your correction")?.day === value.day),
  z.object({ op: z.literal("undoPlacement"), change: id, request: id }),
]);
export type PlacementAction = z.infer<typeof placementAction>;
export function requirePlacementVersion(project: string | null, action: PlacementAction) {
  if (action.op === "undoPlacement" || project && action.revision !== undefined) return;
  if (!action.versions || action.assets.some((asset) => !Object.hasOwn(action.versions!, asset)))
    throw new BookError("PLACEMENT_CHANGED", "Refresh these photos before changing their place or date.", 409);
}
type Decision = {
  id?: string; place_id: string | null; mode: "manual" | "clear" | "automatic" | "inherit"; source: string;
  evidence: unknown[]; confidence: "unplaced" | "verified" | "high"; algorithm: string | null; input_fingerprint: string | null;
  revision?: string; capture_override: boolean; capture_day: string | null; capture_instant: string | null; capture_local_time: string | null;
};
const inherited = (): Decision => ({ place_id: null, mode: "inherit", source: "inherit", evidence: [], confidence: "unplaced",
  algorithm: null, input_fingerprint: null, capture_override: false, capture_day: null, capture_instant: null, capture_local_time: null });
const conflict = () => new BookError("PLACEMENT_CHANGED", "These photos have newer changes. Review the refreshed photos and try again.", 409);

export async function v2Owner(tx: Pick<Tx, "query">, owner: string) {
  const { rows: [row] } = await tx.query<{ enabled: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM project WHERE owner=$1 AND pipeline_version=2 AND NOT conversion_draft) OR
    EXISTS(SELECT 1 FROM photo_place_decision WHERE owner=$1 AND project IS NULL) OR
    EXISTS(SELECT 1 FROM service_setting WHERE key='v2_enabled_owners' AND value->>($1::uuid::text)='true') AS enabled`, [owner]);
  return row.enabled || await newBookPipelineVersion(tx, owner) === 2;
}

export async function newBookPipelineVersion(tx: Pick<Tx, "query">, owner: string) {
  const { rows: [row] } = await tx.query<{ enabled: boolean; disabled: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM service_setting WHERE key='v2_enabled_owners' AND value->>($1::text)='true') AS enabled,
    EXISTS(SELECT 1 FROM service_setting WHERE key='v2_new_books_disabled' AND value='true'::jsonb) AS disabled`, [owner]);
  return !row.disabled && (row.enabled || process.env.SEVEN_V2_NEW_BOOKS === "1") ? 2 : 1;
}

export async function canonicalPlace(tx: Tx, owner: string, input: {
  label: string | null; point?: { latitude: number; longitude: number } | null; namespace?: string; externalId?: string;
  source: string; kind: "private" | "venue" | "site"; live?: boolean;
}) {
  if (input.namespace && input.externalId) {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`place:${owner}:${input.namespace}:${input.externalId}`]);
    const { rows: [alias] } = await tx.query<{ place_id: string }>(
      "SELECT place_id FROM place_alias WHERE owner=$1 AND namespace=$2 AND external_id=$3", [owner, input.namespace, input.externalId]);
    if (alias) return alias.place_id;
  } else if (input.source === "manual" && input.label && input.point) {
    const key = JSON.stringify([owner, input.label.toLocaleLowerCase(), input.point.latitude, input.point.longitude]);
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["manual-place:" + key]);
    const { rows: [confirmed] } = await tx.query<{ id: string }>(`SELECT id FROM place WHERE owner=$1 AND source='manual'
      AND lower(label)=lower($2) AND latitude=$3 AND longitude=$4 ORDER BY created_at,id LIMIT 1`,
    [owner, input.label, input.point.latitude, input.point.longitude]);
    if (confirmed) return confirmed.id;
  }
  const { rows: [place] } = await tx.query<{ id: string }>(`INSERT INTO place(owner,label,latitude,longitude,kind,source,display_policy)
    VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [owner, input.label, input.point?.latitude ?? null, input.point?.longitude ?? null,
    input.kind, input.source, input.live ? "live" : "durable"]);
  if (input.namespace && input.externalId) await tx.query("INSERT INTO place_alias(owner,place_id,namespace,external_id) VALUES ($1,$2,$3,$4)",
    [owner, place.id, input.namespace, input.externalId]);
  return place.id;
}

async function readDecision(tx: Tx, owner: string, project: string | null, asset: string) {
  const { rows: [row] } = await tx.query<Decision>(`SELECT id,place_id,mode,source,evidence,confidence,algorithm,input_fingerprint,revision,
    capture_override,capture_day::text,capture_instant::text,capture_local_time FROM photo_place_decision
    WHERE owner=$1 AND project IS NOT DISTINCT FROM $2::uuid AND asset=$3 FOR UPDATE`, [owner, project, asset]);
  return row ?? null;
}

async function writeDecision(tx: Tx, owner: string, project: string | null, asset: string, before: Decision | null, next: Decision) {
  const values = [owner, project, asset,next.place_id,next.mode,next.source,JSON.stringify(next.evidence),next.confidence,
    next.algorithm,next.input_fingerprint,next.capture_override,next.capture_day,next.capture_instant,next.capture_local_time];
  const { rows: [saved] } = await tx.query<Decision>(`INSERT INTO photo_place_decision(owner,project,asset,place_id,mode,source,evidence,confidence,
    algorithm,input_fingerprint,capture_override,capture_day,capture_instant,capture_local_time)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    ON CONFLICT ${project ? "(project,asset) WHERE project IS NOT NULL" : "(owner,asset) WHERE project IS NULL"}
    DO UPDATE SET place_id=excluded.place_id,mode=excluded.mode,source=excluded.source,evidence=excluded.evidence,
      confidence=excluded.confidence,algorithm=excluded.algorithm,input_fingerprint=excluded.input_fingerprint,
      capture_override=excluded.capture_override,capture_day=excluded.capture_day,capture_instant=excluded.capture_instant,
      capture_local_time=excluded.capture_local_time,revision=photo_place_decision.revision+1,updated_at=now()
    RETURNING id,revision,place_id,mode,source,evidence,confidence,algorithm,input_fingerprint,capture_override,capture_day::text,
      capture_instant::text,capture_local_time`, values);
  // The same durable writer maintains reverse dependencies for automatic
  // changes, manual replacement and Undo.
  await tx.query("DELETE FROM context_decision_dependency WHERE decision=$1", [saved.id]);
  await tx.query("DELETE FROM place_evidence_dependency WHERE decision=$1", [saved.id]);
  if (saved.mode === "automatic" || saved.source === "context-conflict") await tx.query(`INSERT INTO context_decision_dependency(decision,observation)
    SELECT $1,o.id FROM context_observation o JOIN context_import c ON c.id=o.source
    WHERE o.owner=$2 AND c.state='active' AND ('context:'||o.id::text)=ANY($3::text[])
    ON CONFLICT DO NOTHING`, [saved.id, owner, saved.evidence.filter((value): value is string => typeof value === "string")]);
  if (saved.mode==="automatic") await tx.query(`INSERT INTO place_evidence_dependency(decision,evidence_asset)
    SELECT $1,a.id FROM asset a WHERE a.owner=$2 AND a.id::text=ANY($3::text[]) ON CONFLICT DO NOTHING`,
  [saved.id,owner,saved.evidence.filter((value):value is string=>typeof value==="string")]);
  return saved;
}

export async function applyPlacement(tx: Tx, actor: string, project: string | null, action: PlacementAction, conversionSource?: "conversion-copied" | "conversion-explicit") {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`place-request:${actor}:${action.request}`]);
  const owner = project ? (await tx.query<{ owner: string }>(
    "SELECT owner FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT library_import", [project, actor])).rows[0]?.owner
    ?? await editableProjectOwner(tx, actor, project) : actor;
  if (!owner) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  if (project) {
    const locked = await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2 AND archived_at IS NULL FOR UPDATE", [project, owner]);
    if (!locked.rowCount || owner !== actor && await editableProjectOwner(tx, actor, project) !== owner)
      throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  } else if (!await v2Owner(tx, owner)) {
    throw new BookError("BOOK_VERSION", "Place-day placement is unavailable for this account.", 409);
  }
  const { rows: [account] } = await tx.query("SELECT 1 FROM app_profile WHERE id=$1 AND enabled", [owner]);
  if (!account) throw new BookError("ACCOUNT_UNAVAILABLE", "This account is unavailable.", 403);
  const { rows: [replay] } = await tx.query<{ result: unknown; same: boolean }>(`SELECT result,
    request=$3::jsonb AND project IS NOT DISTINCT FROM $4::uuid AS same FROM place_change WHERE actor=$1 AND request_id=$2`,
    [actor, action.request, JSON.stringify(action), project]);
  if (replay) {
    if (!replay.same) throw conflict();
    return replay.result as PlacementResult;
  }
  let undo: { id: string; items: { asset: string; before_value: Decision | null; after_revision: string }[] } | null = null;
  if (action.op === "undoPlacement") {
    const { rows: [change] } = await tx.query<{ id: string }>(`SELECT id FROM place_change WHERE id=$1 AND owner=$2
      AND project IS NOT DISTINCT FROM $3::uuid AND actor=$4 AND undone_at IS NULL FOR UPDATE`, [action.change, owner, project, actor]);
    if (!change) throw conflict();
    const { rows: items } = await tx.query<{ asset: string; before_value: Decision | null; after_revision: string }>(
      "SELECT asset,before_value,after_revision FROM place_change_item WHERE change_id=$1 ORDER BY asset", [change.id]);
    undo = { ...change, items };
  }
  const assets = [...new Set(action.op === "undoPlacement" ? undo!.items.map(({ asset }) => asset) : action.assets)].sort();
  const { rows: projects } = await tx.query<{ id: string; revision: number }>(`SELECT p.id,p.revision FROM project p
    WHERE p.owner=$1 AND p.pipeline_version=2 AND NOT p.library_import AND p.archived_at IS NULL
    AND ($2::uuid IS NOT NULL AND p.id=$2 OR $2::uuid IS NULL AND EXISTS (
      SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.included AND pa.asset=ANY($3::uuid[])))
    ORDER BY p.id FOR UPDATE`, [owner, project, assets]);
  if (project && !projects.length) throw new BookError("BOOK_VERSION", "This book cannot use this place edit.", 409);
  if (project && action.op !== "undoPlacement" && action.revision !== undefined && projects[0].revision !== action.revision) throw conflict();
  const locked = await tx.query(`SELECT a.id FROM asset a WHERE a.owner=$1 AND a.id=ANY($2::uuid[]) AND a.deleted_at IS NULL AND a.state='ready'
    AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM project_asset pa WHERE pa.asset=a.id AND pa.project=$3 AND pa.included))
    ORDER BY a.id FOR UPDATE`, [owner, assets, project]);
  if (locked.rowCount !== assets.length) throw conflict();
  await refreshCaptureFacts(tx, owner, assets);
  let place: string | undefined;
  if (action.op === "setPlace") {
    // Editing a shared book does not grant directory access. Its existing places remain valid drop targets.
    const allowed = await tx.query(`SELECT 1 FROM place p WHERE id=$1 AND owner=$2 AND ($3=$2 OR EXISTS (
      SELECT 1 FROM memory m WHERE m.project=$4 AND m.place_id=p.id AND EXISTS(SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id)))`,
      [action.place, owner, actor, project]);
    if (!allowed.rowCount) throw new BookError("PLACE_UNAVAILABLE", "That place is unavailable.", 404);
    place = action.place;
  }
  if (action.op === "namePlace") {
    if (actor !== owner) throw new BookError("PLACE_UNAVAILABLE", "Choose a place already in this book.", 403);
    place = await canonicalPlace(tx, owner, { label: action.place.label, point: action.place.point,
      namespace: action.place.googlePlaceId ? "google" : undefined, externalId: action.place.googlePlaceId,
      source: "manual", kind: action.place.googlePlaceId ? "venue" : "private", live: !action.place.label });
  }
  const { rows: [change] } = await tx.query<{ id: string }>(`INSERT INTO place_change(owner,actor,project,request_id,request,source)
    VALUES ($1,$2,$3,$4,$5,'manual') RETURNING id`, [owner, actor, project, action.request, JSON.stringify(action)]);
  for (const asset of assets) {
    const before = await readDecision(tx, owner, project, asset);
    if (action.op !== "undoPlacement" && action.versions && (action.versions[asset] ?? null) !== (before?.revision ?? null)) throw conflict();
    let next: Decision = { ...(before ?? inherited()) };
    if (undo) {
      const item = undo.items.find((row) => row.asset === asset)!;
      if (before?.revision !== item.after_revision) throw conflict();
      next = item.before_value ?? inherited();
      if (next.mode === "automatic" && next.source === "context-sign" || next.source === "context-conflict") {
        const refs = next.evidence.filter((value): value is string => typeof value === "string" && value.startsWith("context:"));
        const versions=next.evidence.filter((value): value is string => typeof value==="string"&&value.startsWith("context-version:"));
        const { rows: [status] } = await tx.query<{ valid: boolean }>(`SELECT $2::int>0 AND
          (SELECT count(*) FROM context_observation o JOIN context_import c ON c.id=o.source AND c.state='active'
            WHERE o.owner=$1 AND ('context:'||o.id::text)=ANY($3::text[]))=$2
          AND NOT EXISTS(SELECT 1 FROM service_setting WHERE key IN ('v21_context_writes_disabled','v23_context_writes_disabled') AND value='true'::jsonb)
          AND (SELECT count(*) FROM context_import c WHERE c.owner=$1 AND c.state='active' AND ('context-version:'||c.id::text||':'||c.revision::text)=ANY($4::text[]))=cardinality($4::text[]) AS valid`,
        [owner,refs.length,refs,versions]);
        if (!status.valid || !contextAutomatic() || process.env.SEVEN_V23_CONTEXT_WRITES==="0") next = { ...next, place_id:null,mode:"inherit",source:"inherit",evidence:[],confidence:"unplaced",algorithm:null,input_fingerprint:null };
      }
    } else if (action.op === "correctCapture") {
      const date = action.capture ? parseCapture(action.capture, "Your correction") : null;
      next = { ...next, capture_override: true, capture_day: action.day, capture_instant: date?.instant ?? null, capture_local_time: date?.wall ?? null };
      if (next.mode === "automatic" && next.source !== "gps-sign" || next.source==="context-conflict") next = { ...next, ...inherited(), capture_override: true, capture_day: action.day,
        capture_instant: date?.instant ?? null, capture_local_time: date?.wall ?? null };
    } else {
      const mode = place ? "manual" : action.op === "clearPlace" ? "clear" : "inherit";
      next = { ...next, place_id: place ?? null, mode, source: conversionSource ?? "manual", evidence: [], confidence: place ? "verified" : "unplaced",
        algorithm: null, input_fingerprint: null };
    }
    const saved = await writeDecision(tx, owner, project, asset, before, next);
    await tx.query(`INSERT INTO place_change_item(change_id,asset,before_value,after_value,after_revision)
      VALUES ($1,$2,$3,$4,$5)`, [change.id, asset, before ? JSON.stringify(before) : null, JSON.stringify(saved), saved.revision]);
  }
  const changedMemories = new Set<string>();
  for (const book of projects) {
    const result = await syncPlaceDayMemories(tx, book.id, assets);
    for (const memory of result.memories) changedMemories.add(memory);
    if (!result.changed.length) await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [book.id]);
  }
  if (undo) await tx.query("UPDATE place_change SET undone_at=now() WHERE id=$1", [undo.id]);
  await schedulePlaceEvidence(tx, owner, assets, true, project);
  if (project && action.op === "correctCapture" && action.day) {
    const { rows: references } = await tx.query<{ asset: string }>(`SELECT pa.asset FROM project_asset pa JOIN photo_capture_fact f ON f.asset=pa.asset
      WHERE pa.project=$1 AND pa.included AND f.local_day=$2 AND EXISTS(
        SELECT 1 FROM photo_place_decision d WHERE d.asset=pa.asset AND d.owner=$3 AND d.mode='manual' AND (d.project IS NULL OR d.project=$1))
      ORDER BY pa.asset LIMIT 128`, [project, action.day, owner]);
    await schedulePlaceEvidence(tx, owner, references.map(({ asset }) => asset), true, project);
  }
  const { rows: [revision] } = project ? await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1", [project]) : { rows: [] };
  const result: PlacementResult = { change: change.id, assets, affected: assets.length, memories: [...changedMemories],
    revision: revision?.revision ?? null, placement: actor === owner ? await effectivePhotoPlacement(tx, owner, project, assets) : [] };
  await tx.query("UPDATE place_change SET result=$2 WHERE id=$1", [change.id, JSON.stringify(result)]);
  return result;
}

export type PlacementResult = { change: string; assets: string[]; affected: number; memories: string[]; revision: number | null;
  placement: Awaited<ReturnType<typeof effectivePhotoPlacement>> };
export async function changePhotoPlacement(actor: string, project: string | null, input: unknown) {
  return transaction((tx) => applyPlacement(tx, actor, project, placementAction.parse(input)));
}

export async function placeFromMemory(tx: Tx, project: string, memory: string) {
  const { rows: [row] } = await tx.query<{ place_id: string }>(`SELECT place_id FROM memory WHERE id=$1 AND project=$2
    AND place_id IS NOT NULL AND EXISTS(SELECT 1 FROM memory_asset WHERE memory=$1)`, [memory, project]);
  if (!row) throw new BookError("MEMORY_NOT_FOUND", "That place is unavailable.", 409);
  return row.place_id;
}

export function placementRequest() { return randomUUID(); }

export type AutomaticPlacePatch = {
  asset: string; expectedRevision: string | null; fingerprint: string;
  place: { id: string; label: string; point: { latitude: number; longitude: number } | null;
    source: "personal" | "geoapify" | "overture" | "osm"; externalId: string; kind: "private" | "venue" | "site" } | null;
  rule?: string; evidence: string[]; suppressInheritance?: boolean;
};

/** The resolver calls this only after collecting evidence outside the transaction. */
export async function commitAutomaticPlaces(tx: Tx, owner: string, patches: AutomaticPlacePatch[],
  guard: () => Promise<boolean>, project: string | null = null, options: { revocation?: boolean; receipt?: string; receipts?:Map<string,string> } = {}) {
  const assets = patches.map(({ asset }) => asset).sort();
  const { rows: books } = await tx.query<{ id: string }>(`SELECT p.id FROM project p WHERE owner=$1 AND pipeline_version=2
    AND archived_at IS NULL AND NOT library_import AND ($3::uuid IS NULL OR p.id=$3) AND EXISTS (
      SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.included AND pa.asset=ANY($2::uuid[]))
    ORDER BY p.id FOR UPDATE`, [owner, assets, project]);
  const { rows: available } = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE owner=$1 AND id=ANY($2::uuid[])
    AND ($3 OR deleted_at IS NULL AND state='ready' AND processing_canceled_at IS NULL) ORDER BY id FOR UPDATE`, [owner, assets, Boolean(options.revocation)]);
  if (!await guard()) return null;
  if (project && !(await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=2 AND (archived_at IS NULL OR $3)", [project, owner, Boolean(options.revocation)])).rowCount) return [];
  if (!options.revocation && (await tx.query("SELECT 1 FROM service_setting WHERE key='v2_automatic_disabled' AND value='true'::jsonb")).rowCount) return [];
  if (!options.revocation && !(await tx.query(`SELECT 1 FROM app_profile a WHERE id=$1 AND enabled AND NOT EXISTS (
    SELECT 1 FROM account_data_request r WHERE r.owner=a.id AND r.kind='close' AND r.state='requested')`, [owner])).rowCount) return [];
  const active = new Set(available.map(({ id }) => id));
  const attributed = options.receipt || options.receipts?.size;
  const receiptScopes = attributed ? [...new Set([project, ...books.map(({ id }) => id)])] : [];
  const beforeReceipt = new Map<string | null, Map<string, string | null>>();
  for (const scope of receiptScopes) beforeReceipt.set(scope, new Map((await effectivePhotoPlacement(tx, owner, scope, assets)).map(({ asset, place_id }) => [asset, place_id])));
  let change: string | null = null;
  const changed: string[] = [];
  for (const patch of patches) {
    if (!active.has(patch.asset)) continue;
    const before = await readDecision(tx, owner, project, patch.asset);
    if (project && !options.revocation && (await tx.query(`SELECT 1 FROM photo_place_decision WHERE owner=$1 AND asset=$2 AND project IS NULL AND mode IN ('manual','clear')
      UNION ALL SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM project_asset WHERE project=$3 AND asset=$2 AND included)`, [owner, patch.asset, project])).rowCount) continue;
    if (before?.mode === "manual" || before?.mode === "clear" || before?.revision && before.revision !== patch.expectedRevision ||
      !before && patch.expectedRevision !== null) continue;
    const { rows: [fact] } = await tx.query<{ fingerprint: string }>("SELECT fingerprint FROM photo_capture_fact WHERE asset=$1", [patch.asset]);
    if (fact?.fingerprint !== patch.fingerprint) continue;
    const place = patch.place ? patch.place.source === "personal" ? patch.place.id : await canonicalPlace(tx, owner, {
      label: patch.place.label, point: patch.place.point, source: patch.place.source, namespace: patch.place.source,
      externalId: patch.place.externalId, kind: patch.place.kind,
    }) : null;
    if (project && place && (!before || before.mode === "inherit" && before.source !== "context-conflict") && (await tx.query(`SELECT 1 FROM photo_place_decision
      WHERE owner=$1 AND asset=$2 AND project IS NULL AND mode='automatic' AND place_id=$3
      AND input_fingerprint=$4 AND (NOT $5::boolean OR source='gps-sign')`,
    [owner, patch.asset, place, patch.fingerprint, before?.capture_override ?? false])).rowCount) continue;
    const suppression = Boolean(project && !place && patch.suppressInheritance);
    if (!place && before?.mode !== "automatic" && !suppression && before?.source !== "context-conflict") continue;
    if (suppression && before?.source === "context-conflict" && before.input_fingerprint === patch.fingerprint &&
      JSON.stringify(before.evidence) === JSON.stringify(patch.evidence)) continue;
    if (before?.place_id === place && before.mode === "automatic" && before.input_fingerprint === patch.fingerprint &&
      JSON.stringify(before.evidence) === JSON.stringify(patch.evidence)) continue;
    if (!change) {
      const { rows: [record] } = await tx.query<{ id: string }>(`INSERT INTO place_change(owner,actor,project,request_id,request,source)
        VALUES ($1,$1,$2,gen_random_uuid(),'{}','automatic') RETURNING id`, [owner, project]);
      change = record.id;
    }
    const next: Decision = { ...(before ?? inherited()), place_id: place, mode: place ? "automatic" : "inherit", source: suppression ? "context-conflict" : patch.rule ?? "retracted",
      evidence: patch.evidence, confidence: place ? "high" : "unplaced", algorithm: patch.rule === "context-sign" ? contextPolicyVersion : "place-resolution-v1", input_fingerprint: patch.fingerprint };
    const saved = await writeDecision(tx, owner, project, patch.asset, before, next);
    await tx.query("INSERT INTO place_change_item(change_id,asset,before_value,after_value,after_revision) VALUES ($1,$2,$3,$4,$5)",
      [change, patch.asset, before ? JSON.stringify(before) : null, JSON.stringify(saved), saved.revision]);
    const receipt=options.receipts?.get(patch.asset)??options.receipt;
    if(receipt)await tx.query("INSERT INTO context_receipt_change(receipt,owner,change_id,asset) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",[receipt,owner,change,patch.asset]);
    changed.push(patch.asset);
  }
  for (const { id } of books) if (changed.length) await syncPlaceDayMemories(tx, id, changed);
  if (attributed && changed.length) for (const scope of receiptScopes) {
    const before = beforeReceipt.get(scope)!;
    const deltas = (await effectivePhotoPlacement(tx, owner, scope, changed)).flatMap(({ asset, place_id }) => {
      const receipt=options.receipts?.get(asset)??options.receipt;
      return receipt&&before.has(asset)&&before.get(asset)!==place_id ? [{ receipt,asset,before_place:before.get(asset),after_place:place_id }] : [];
    });
    if (deltas.length) await tx.query(`INSERT INTO context_receipt_delta(receipt,asset,project,before_place,after_place)
      SELECT x.receipt,x.asset,$1,x.before_place,x.after_place FROM jsonb_to_recordset($2::jsonb) x(receipt uuid,asset uuid,before_place uuid,after_place uuid)
      ON CONFLICT(receipt,asset,project) DO UPDATE SET after_place=excluded.after_place`, [scope, JSON.stringify(deltas)]);
  }
  if (change) await tx.query("UPDATE place_change SET result=$2 WHERE id=$1", [change, { assets: changed }]);
  return changed;
}
