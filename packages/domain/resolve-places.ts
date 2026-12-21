import { createHash } from "node:crypto";
import { z } from "zod";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { readableEditorialVersions, rubric } from "@7book/ai/editorial";
import { distanceKm } from "@7book/clustering";
import { matchingSign, normalizedVenue, resolvePlacePhotos, type PlacePhoto, type PlaceCandidate, type ResolutionRule } from "@7book/clustering/place-resolution";
import { normalizeMetadata, type RawMetadata, type Place } from "@7book/clustering/metadata";
import { calendarCandidates, calendarWindow, sameVenue } from "./calendar-place-evidence";
import { calendarEventsForDay, googleCalendarEnabled, calendarRetired, type CalendarConnection, type CalendarEvent } from "./google-calendar";
import { commitAutomaticPlaces, type AutomaticPlacePatch } from "./photo-placement";
import { geoapifyPlaceProvider, personalPlaceProvider, spatialPlaceProvider, type PlaceProvider, type ProviderPlace } from "./place-providers";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";
import { selectivePlaceVision } from "./place-vision";
import { hosted } from "./credits";
import { calendarFileOnly, contextAutomatic, contextEnabled, contextPolicyVersion } from "./context-types";
import { contextEpoch, lockOwnerContext } from "./context-epoch";
import { contextCandidates, loadContextWindow,contextCameraDevice } from "./context-retrieval";
import { contextReceiptAttribution } from "./context-backfill";

type Window = { id: string; owner: string; project: string | null; requested_version: string; local_day: string | null; hour_bucket: number | null };
type Input = {
  asset: string; input_fingerprint: string; capture_fingerprint: string; revision: string | null; mode: string | null;
  place_id: string | null; source: string | null; local_day: string | null; instant: string | null; local_time: string | null;
  latitude: number | null; longitude: number | null; device: string | null; variant_keys: string[]; hash: string | null;
  sign: string | null; observation: string | null; shot_type: string | null; raw: RawMetadata; vector: string | null; target: boolean;
  rejected_ids: string[] | null; prior_fingerprint: string | null; public_approved: boolean;
};
const allRules: ResolutionRule[] = ["gps-sign", "calendar-sign", "variant", "bracket", "continuity", "context-sign"];
const enabledRules = () => new Set<ResolutionRule>(allRules.filter((rule) => (process.env.SEVEN_V2_PLACE_RULES ?? "").split(",").includes(rule)));
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pageSize = 256;
type ResolverOptions = { providers?: PlaceProvider[]; rules?: ReadonlySet<ResolutionRule>; shadow?: boolean; calendar?: CalendarEvent[] };

async function windowInputs(window: Window, after: string | null) {
  const inputTable = window.project ? "book_place_resolution_input" : "place_resolution_input";
  const candidateTable = window.project ? "book_place_resolution_candidate" : "place_resolution_candidate";
  const { rows } = await pool.query<Input>(`WITH target AS (
    SELECT asset,window_id FROM ${inputTable} WHERE window_id=$1 AND ($2::uuid IS NULL OR asset>$2) ORDER BY asset LIMIT $3
  ), nearby AS (
    SELECT i.asset,i.window_id FROM ${inputTable} i JOIN place_resolution_window w ON w.id=i.window_id
    WHERE w.owner=$4 AND w.local_day=$5 AND w.hour_bucket BETWEEN $6::int-1 AND $6::int+1 AND w.project IS NOT DISTINCT FROM $7::uuid
      AND NOT EXISTS(SELECT 1 FROM target WHERE asset=i.asset)
    ORDER BY i.asset LIMIT 512
  ), target_vectors AS MATERIALIZED (
    SELECT e.embedding FROM target t
    JOIN asset_derivative d ON d.asset=t.asset AND d.purpose='analysis' AND d.preprocess_version=$8
    JOIN asset_embedding e ON e.asset=t.asset AND e.space=$9 AND e.preprocess_version=$8 AND e.input_checksum=d.checksum
    ORDER BY t.asset LIMIT 32
  ), ranked_neighbours AS (
    SELECT n.asset,n.window_id,(
      SELECT min(v.embedding <=> e.embedding) FROM target_vectors v
    ) AS visual_distance
    FROM nearby n LEFT JOIN asset_derivative d ON d.asset=n.asset AND d.purpose='analysis' AND d.preprocess_version=$8
    LEFT JOIN asset_embedding e ON e.asset=n.asset AND e.space=$9 AND e.preprocess_version=$8 AND e.input_checksum=d.checksum
  ), visual_neighbours AS (
    SELECT asset,window_id FROM ranked_neighbours WHERE visual_distance IS NOT NULL ORDER BY visual_distance,asset LIMIT 32
  ), neighbours AS (
    SELECT asset,window_id FROM visual_neighbours
    UNION ALL
    (SELECT asset,window_id FROM nearby WHERE NOT EXISTS(SELECT 1 FROM visual_neighbours v WHERE v.asset=nearby.asset)
      ORDER BY asset LIMIT (128-(SELECT count(*) FROM visual_neighbours)))
  ), selected AS (SELECT asset,window_id,true AS target FROM target UNION ALL SELECT asset,window_id,false FROM neighbours)
    SELECT a.id AS asset,i.fingerprint AS input_fingerprint,f.fingerprint AS capture_fingerprint,d.revision,
      CASE WHEN d.mode IN ('manual','clear') THEN d.mode WHEN l.mode IN ('manual','clear') THEN l.mode ELSE d.mode END AS mode,
      CASE WHEN d.mode IN ('manual','clear') THEN d.place_id WHEN l.mode IN ('manual','clear') THEN l.place_id ELSE d.place_id END AS place_id,
      CASE WHEN d.mode IN ('manual','clear') THEN d.source WHEN l.mode IN ('manual','clear') THEN l.source ELSE d.source END AS source,
      (CASE WHEN d.capture_override THEN d.capture_day WHEN l.capture_override THEN l.capture_day ELSE f.local_day END)::text AS local_day,
      (CASE WHEN d.capture_override THEN d.capture_instant WHEN l.capture_override THEN l.capture_instant ELSE f.instant END)::text AS instant,
      CASE WHEN d.capture_override THEN d.capture_local_time WHEN l.capture_override THEN l.capture_local_time ELSE f.local_time END AS local_time,
      f.latitude,f.longitude,f.device,f.variant_keys,md.technical->>'hash' AS hash,md.raw,
      vision.result->>'venueText' AS sign,vision.result->>'observation' AS observation,vision.result->>'shotType' AS shot_type,
      emb.embedding::text AS vector,selected.target,prior.rejected_ids,prior.fingerprint AS prior_fingerprint,
      a.assessment_approval IS NOT NULL AND NOT a.awaiting_assessment_approval AND EXISTS(SELECT 1 FROM billing_account WHERE owner=a.owner AND NOT frozen AND inactive_at IS NULL) AS public_approved
    FROM selected JOIN asset a ON a.id=selected.asset AND a.owner=$4 AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND a.state='ready'
    JOIN ${inputTable} i ON i.asset=a.id AND i.window_id=selected.window_id JOIN photo_capture_fact f ON f.asset=a.id
    JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN photo_place_decision d ON d.asset=a.id AND d.project IS NOT DISTINCT FROM $7::uuid
    LEFT JOIN photo_place_decision l ON l.asset=a.id AND l.project IS NULL
    LEFT JOIN asset_derivative analysis ON analysis.asset=a.id AND analysis.purpose='analysis' AND analysis.preprocess_version=$8
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND kind=$11 AND version=ANY($10::text[])
      AND input_checksum=analysis.checksum ORDER BY array_position($10::text[],version) LIMIT 1) vision ON true
    LEFT JOIN asset_embedding emb ON emb.asset=a.id AND emb.space=$9 AND emb.preprocess_version=$8 AND emb.input_checksum=analysis.checksum
    LEFT JOIN ${candidateTable} prior ON prior.asset=a.id ${window.project ? "AND prior.project=$7" : ""}
    WHERE $7::uuid IS NULL OR EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=$7 AND pa.asset=a.id AND pa.included)
    ORDER BY selected.target DESC,a.id`,
  [window.id, after, pageSize, window.owner, window.local_day, window.hour_bucket, window.project,
    lock.preprocessingVersion, embeddingSpace, readableEditorialVersions, rubric]);
  return rows;
}

async function calendarForWindow(window: Window, signal: AbortSignal) {
  if (!window.local_day || contextEnabled() || calendarFileOnly() || !googleCalendarEnabled() || await calendarRetired()) return { connection: null, events: [] as CalendarEvent[] };
  const { rows: [connection] } = await pool.query<CalendarConnection>(
    "SELECT owner,id AS connection,refresh_secret FROM google_calendar_connection WHERE owner=$1 AND NOT needs_reconnect", [window.owner]);
  if (!connection) return { connection: null, events: [] as CalendarEvent[] };
  return { connection: connection.connection, events: await calendarEventsForDay(connection, window.local_day, signal) };
}

export async function runPlaceResolution(task: IngestionTask, signal: AbortSignal, options: ResolverOptions = {}) {
  const { window: id } = z.object({ window: z.uuid() }).parse(task.payload);
  const { rows: [window] } = await pool.query<Window>(`SELECT w.id,w.owner,w.project,w.requested_version,w.local_day::text,w.hour_bucket
    FROM place_resolution_window w JOIN app_profile p ON p.id=w.owner AND p.enabled
    WHERE w.id=$1 AND NOT EXISTS (SELECT 1 FROM account_data_request r WHERE r.owner=w.owner AND r.kind='close' AND r.state='requested')`, [id]);
  if (!window) return transaction((tx) => finishIngestionTask(tx, task));
  if (window.project && !(await pool.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND pipeline_version=2 AND NOT conversion_draft", [window.project, window.owner])).rowCount)
    return transaction((tx) => finishIngestionTask(tx, task));
  const inputTable = window.project ? "book_place_resolution_input" : "place_resolution_input";
  const candidateTable = window.project ? "book_place_resolution_candidate" : "place_resolution_candidate";
  const started = performance.now();
  const disabled = Boolean((await pool.query("SELECT 1 FROM service_setting WHERE key='v2_automatic_disabled' AND value='true'::jsonb")).rowCount);
  const shadow = options.shadow ?? (disabled || process.env.SEVEN_V2_AUTOMATIC !== "1");
  const contextPaused = process.env.SEVEN_V23_CONTEXT_WRITES==="0" || Boolean((await pool.query("SELECT 1 FROM service_setting WHERE key='v23_context_writes_disabled' AND value='true'::jsonb")).rowCount);
  const contextWrites = !contextPaused && contextAutomatic() && (options.rules ?? enabledRules()).has("context-sign") && !(await pool.query("SELECT 1 FROM service_setting WHERE key='v21_context_writes_disabled' AND value='true'::jsonb")).rowCount;
  const epoch = contextEnabled() ? await contextEpoch(pool, window.owner) : null;
  const contextRefresh = epoch !== null && Boolean((await pool.query(`SELECT 1 FROM place_resolution_window
    WHERE id=$1 AND context_requested_version>completed_version`,[id])).rowCount);
  if(contextPaused&&contextRefresh&&!options.shadow){await releaseIngestionTask(task,120,false);return;}
  // In shadow mode record candidate outcomes with each experimental rule, without changing decisions.
  const rules = new Set(options.rules ?? (shadow ? new Set(allRules) : enabledRules()));
  if (!shadow && !contextWrites) rules.delete("context-sign");
  const providers = options.providers ?? [personalPlaceProvider, spatialPlaceProvider, geoapifyPlaceProvider];
  let providerCalls = 0, assetCount = 0, assignments = 0, visionFrames = 0;
  let requiresVisionConsent = false;
  let retry = false;
  let calendar: { connection: string | null; events: CalendarEvent[] } = { connection: null, events: options.calendar ?? [] };
  if (!options.calendar) try { calendar = await calendarForWindow(window, signal); } catch { retry = true; }
  const cache = new Map<string, Promise<ProviderPlace[]>>();
  const byIdentity = new Map<string, ProviderPlace>();
  let after: string | null = null;
  for (;;) {
    signal.throwIfAborted();
    const inputs = await windowInputs(window, after);
    const targets = inputs.filter((row) => row.target);
    if (!targets.length) break;
    assetCount += targets.length;
    after = targets.at(-1)!.asset;
    const photos: PlacePhoto[] = [];
    const fingerprints = new Map<string, string>();
    const context = contextEnabled() && (contextWrites || shadow) ? await loadContextWindow(window, inputs) : null;
    if(context?.incomplete)retry=true;
    for (const row of inputs) {
      signal.throwIfAborted();
      const point: Place | null = row.latitude != null && row.longitude != null ? { latitude: row.latitude, longitude: row.longitude } : null;
      let sign = row.sign?.trim() || null;
      let premises = Boolean(sign && ["wide", "medium"].includes(row.shot_type ?? "") &&
        /\b(?:entrance|shopfront|storefront|facade|façade|premises|exterior)\b/iu.test(row.observation ?? "") &&
        !/\b(?:bag|cup|wrapper|packaging|menu|product|billboard|logo|screen|advertisement)\b/iu.test(row.observation ?? ""));
      let venues: ProviderPlace[] = [];
      if (row.mode === "manual" && row.place_id) {
        const { rows: [saved] } = await pool.query<{ id: string; label: string; latitude: number | null; longitude: number | null; kind: ProviderPlace["kind"] }>(
          "SELECT id,label,latitude,longitude,kind FROM place WHERE id=$1 AND owner=$2 AND label IS NOT NULL", [row.place_id, window.owner]);
        if (saved) venues = [{ id: saved.id, externalId: saved.id, label: saved.label, point: saved.latitude != null && saved.longitude != null
          ? { latitude: saved.latitude, longitude: saved.longitude } : null, kind: saved.kind, source: "personal" }];
      } else if (row.mode !== "clear") {
        for (const provider of providers) {
          if (provider === geoapifyPlaceProvider && hosted && !row.public_approved) continue;
          const key = providers.indexOf(provider) + ":" + sha([point && (provider === spatialPlaceProvider ? point : [point.latitude.toFixed(4), point.longitude.toFixed(4)]), sign]);
          if (!cache.has(key)) {
            providerCalls++;
            // The same rounded stop shares the request; per-photo coordinates are checked below.
            cache.set(key, provider.lookup({ owner: window.owner, project: window.project, point, sign }, signal));
          }
          try { venues.push(...await cache.get(key)!); } catch { retry = true; }
          if (provider === spatialPlaceProvider && venues.some((v) => v.source === "overture" || v.source === "osm")) break;
        }
      }
      if (!options.providers && !contextRefresh && row.target && !sign && point && venues.length && visionFrames < 3
        && venues.some((venue) => venue.source !== "personal") && process.env.SEVEN_V2_SELECTIVE_VISION === "1") {
        visionFrames++;
        try {
          const proof = await selectivePlaceVision(window.owner, row.asset, venues, task, signal);
          if (proof) {
            providerCalls += proof.calls;
            if (proof.evidence === "visible-sign" && venues.some((venue) => venue.id === proof.candidate && matchingSign(proof.sign, venue.label))) {
              sign = proof.sign;
              premises = true;
              requiresVisionConsent = true;
            }
          }
        } catch { retry = true; }
      }
      const ordinaryIds = new Set(venues.map((v) => v.id));
      const gathered = context && row.mode !== "manual" && row.mode !== "clear" ? await contextCandidates(context, window, row, sign, async (query) => {
        const result: ProviderPlace[] = [];
        for (const provider of providers) {
          if (provider === geoapifyPlaceProvider || provider === personalPlaceProvider) continue;
          const key = "context:" + providers.indexOf(provider) + ":" + sha(query);
          if (!cache.has(key) && providerCalls < 1024) { providerCalls++; cache.set(key, provider.lookup(query, signal)); }
          try { result.push(...await (cache.get(key) ?? Promise.resolve([]))); } catch { retry = true; }
        }
        return result;
      }) : {matches:[],stops:[]};
      const contextual=gathered.matches;
      const qualified = contextual.filter((match) => match.verified);
      if (!options.providers && !contextRefresh && row.target && sign && !premises && qualified.length && visionFrames < 3 &&
        process.env.SEVEN_V2_SELECTIVE_VISION === "1") {
        visionFrames++;
        try {
          const proof = await selectivePlaceVision(window.owner, row.asset, qualified.map(({ venue }) => venue), task, signal);
          if (proof) {
            providerCalls += proof.calls;
            premises = proof.evidence === "visible-sign" && qualified.some(({ venue }) => venue.id === proof.candidate && matchingSign(proof.sign, venue.label));
            if (premises) requiresVisionConsent = true;
          }
        } catch { retry = true; }
      }
      venues.push(...contextual.map((match) => match.venue));
      const meta = normalizeMetadata({ ...row.raw, "7book:Corrections": {} });
      const capture = { ...meta, localDate: row.local_day, instant: row.instant, localDateTime: row.local_time, dateConflict: !row.local_day };
      const at = row.instant ? Date.parse(row.instant) : row.local_time ? Date.parse(row.local_time + "Z") : null;
      const windowForPhoto = calendarWindow(capture);
      const events = windowForPhoto ? calendarCandidates(calendar.events, windowForPhoto, row.local_time) : [];
      const candidates: PlaceCandidate[] = [];
      // Resolve known provider aliases before comparing independent evidence. Distinct
      // provider IDs remain separate until an owner-scoped identity has been recorded.
      const external = venues.filter((venue) => venue.source !== "personal");
      if (external.length) {
        const { rows: aliases } = await pool.query<{ namespace: string; external_id: string; place_id: string }>(`SELECT namespace,external_id,place_id FROM place_alias
          WHERE owner=$1 AND (namespace||':'||external_id)=ANY($2::text[])`, [window.owner, external.map((venue) => venue.source + ":" + venue.externalId)]);
        const canonical = new Map(aliases.map((alias) => [alias.namespace + ":" + alias.external_id, alias.place_id]));
        venues = venues.map((venue) => ({ ...venue, id: canonical.get(venue.source + ":" + venue.externalId) ?? venue.id }));
      }
      for (const venue of venues) {
        if (!byIdentity.has(venue.id) || venue.source === "personal") byIdentity.set(venue.id, venue);
        const signals: PlaceCandidate["signals"] = [];
        const pinFits = point && venue.point && distanceKm(point, venue.point) <= (venue.source === "personal" ? .035 : .075);
        if (pinFits) signals.push({ kind: "pin", origin: "gps:" + row.asset });
        if (point && venue.contained) signals.push({ kind: "site", origin: "gps:" + row.asset });
        if (matchingSign(sign, venue.label)) signals.push({ kind: "sign", origin: "sign:" + row.asset });
        for (const event of events.filter((event) => event.inside && sameVenue(event.location.split(",")[0], venue.label) &&
          (point || venue.source === "personal" || venue.address && normalizedVenue(event.location).length > normalizedVenue(venue.label).length + 5 &&
            normalizedVenue(venue.address).includes(normalizedVenue(event.location))))) {
          signals.push({ kind: "calendar", origin: "calendar:" + sha([calendar.connection, event.start, event.location]) });
        }
        const contextMatches = contextual.filter((match) => match.venue.source === venue.source && match.venue.externalId === venue.externalId);
        const partial = contextMatches.length && sign && normalizedVenue(sign).length >= 4 && normalizedVenue(venue.label).includes(normalizedVenue(sign));
        const contradictions = point && venue.point && !pinFits && !venue.contained ? ["Camera coordinates disagree"]
          : sign && !matchingSign(sign, venue.label) && !partial ? ["Visible name differs"] : [];
        for (const match of contextMatches) signals.push({ kind: match.verified && premises ? "context-presence" : "context-hint", origin:match.origin });
        const contextOnly = contextMatches.length > 0 && !ordinaryIds.has(venue.source + ":" + venue.externalId) && !ordinaryIds.has(venue.id);
        const contextReferences = [...new Set(contextMatches.filter((match)=>match.verified&&premises).flatMap((match)=>match.references))];
        const contextHints=[...new Set(contextMatches.flatMap((match)=>match.references.filter((ref)=>ref.startsWith("context:"))))];
        candidates.push({ id: venue.id, label: venue.label, point: venue.point, source: venue.source, signals, contradictions,
          ...(contextOnly ? { contextOnly: true } : {}), ...(contextReferences.length ? { contextReferences } : {}),...(contextHints.length?{contextHints}:{}) });
      }
      const merged = [...Map.groupBy(candidates, (candidate) => candidate.id).values()].map((same) => {
        const compatible = same.filter((candidate) => !candidate.contradictions?.length);
        const supported = compatible.length ? compatible : same;
        const contextReferences=[...new Set(supported.flatMap((c)=>c.contextReferences??[]))];
        const contextHints=[...new Set(same.flatMap((c)=>c.contextHints??[]))];
        return { ...supported[0], signals: [...new Map(supported.flatMap((candidate) => candidate.signals)
          .map((fact) => [fact.kind + ":" + fact.origin, fact])).values()], ...(contextReferences.length ? {contextReferences} : {}),...(contextHints.length?{contextHints}:{}) };
      });
      const fingerprint = sha([row.input_fingerprint, merged,...(contextual.length?[contextPolicyVersion,[...new Set(contextual.flatMap(({venue})=>venue.indexVersion?[venue.indexVersion]:[]))].sort()]:[])]);
      fingerprints.set(row.asset, fingerprint);
      const filtered = fingerprint === row.prior_fingerprint ? merged.filter(({ id }) => !row.rejected_ids?.includes(id)) : merged;
      photos.push({ id: row.asset, day: row.local_day, at, clock: row.instant ? "instant" : row.device,
        point, sign, manual: row.mode === "manual" ? row.place_id : undefined, cleared: row.mode === "clear", anchorEligible: row.source !== "conversion-copied",
        ...(gathered.stops.length?{contextStops:gathered.stops,device:contextCameraDevice(row)}:{}),
        variantKeys: row.variant_keys, hash: row.hash && /^[a-f0-9]{1,32}$/iu.test(row.hash) ? row.hash : null,
        vector: row.vector ? JSON.parse(row.vector) as number[] : null, candidates: filtered });
    }
    const different = new Set<string>();
    if (window.project) {
      const assets = inputs.map(({ asset }) => asset);
      const { rows: pairs } = await pool.query<{ left_asset: string; right_asset: string }>(`SELECT left_asset,right_asset FROM photo_pair_intent
        WHERE project=$1 AND NOT together AND left_asset=ANY($2::uuid[]) AND right_asset=ANY($2::uuid[])`, [window.project, assets]);
      for (const { left_asset, right_asset } of pairs) different.add([left_asset, right_asset].sort().join(":"));
    }
    const decisions = resolvePlacePhotos(photos, rules, different);
    const scopedConflicts = new Map<string,string[]>();
    if (window.project && contextWrites && context && !context.incomplete && !retry) {
      const {rows} = await pool.query<{asset:string;refs:string[]}>(`SELECT d.asset,array_agg(DISTINCT 'context:'||local.id::text ORDER BY 'context:'||local.id::text) AS refs
        FROM photo_place_decision d JOIN context_decision_dependency dep ON dep.decision=d.id
        JOIN context_observation base ON base.id=dep.observation
        JOIN context_observation local ON local.owner=d.owner AND local.origin_group=base.origin_group AND local.kind=base.kind
        JOIN context_import grant_local ON grant_local.id=local.source AND grant_local.state='active'
        WHERE d.owner=$1 AND d.project IS NULL AND d.mode='automatic' AND d.asset=ANY($3::uuid[])
        AND (grant_local.project=$2 OR grant_local.scope='batch' AND EXISTS(SELECT 1 FROM imported_photo_name n WHERE n.asset=d.asset AND n.batch=grant_local.batch)
          AND (EXISTS(SELECT 1 FROM project_source_batch b WHERE b.project=$2 AND b.batch=grant_local.batch) OR EXISTS(SELECT 1 FROM import_batch b WHERE b.id=grant_local.batch AND b.project=$2)))
        AND ROW(local.start_at,local.end_at,local.status,local.name,local.address,local.latitude,local.longitude)
          IS DISTINCT FROM ROW(base.start_at,base.end_at,base.status,base.name,base.address,base.latitude,base.longitude)
        AND (coalesce((local.details->>'sequence')::int,0),coalesce(local.details->>'modified','')) >=
          (coalesce((base.details->>'sequence')::int,0),coalesce(base.details->>'modified',''))
        GROUP BY d.asset`,[window.owner,window.project,targets.map(row=>row.asset)]);
      for(const row of rows)scopedConflicts.set(row.asset,row.refs);
    }
    const patches: AutomaticPlacePatch[] = targets.flatMap((row) => {
      const decision = decisions.get(row.asset)!;
      if (shadow || decision.outcome === "manual" || (retry||context?.incomplete) && decision.outcome !== "automatic") return [];
      if (!contextWrites && (row.source === "context-sign" || row.source === "context-conflict")) return [];
      // Disconnect removes new Calendar evidence, while saved placements remain available.
      if (!calendar.connection && !options.calendar && row.source === "calendar-sign" && decision.outcome !== "automatic") return [];
      const conflicts = decision.outcome !== "automatic" ? scopedConflicts.get(row.asset) : undefined;
      return [{ asset: row.asset, expectedRevision: row.revision, fingerprint: row.capture_fingerprint,
        place: decision.place ? byIdentity.get(decision.place) ?? null : null, rule: decision.rule,
        evidence: conflicts ?? decision.evidence, suppressInheritance:Boolean(conflicts?.length) }];
    });
    const committed = await transaction(async (tx) => {
      if (epoch !== null) {
        await lockOwnerContext(tx, window.owner);
        if (await contextEpoch(tx, window.owner) !== epoch) return false;
      }
      const valid = async () => {
        // Locks are taken after project and asset locks by the shared commit command.
        if (!(await tx.query("SELECT 1 FROM place_resolution_window WHERE id=$1 AND requested_version=$2 FOR UPDATE", [id, window.requested_version])).rowCount) return false;
        if (!await lockIngestionTask(tx, task) || !(await tx.query("SELECT 1 FROM processing_task WHERE id=$1 AND lease_until>now()", [task.id])).rowCount) return false;
        if (requiresVisionConsent && !(await tx.query("SELECT 1 FROM service_setting WHERE key='v2_vision_owners' AND value->>($1::text)='true'", [window.owner])).rowCount) return false;
        if (hosted && (await tx.query(`SELECT 1 FROM asset a WHERE a.id=ANY($1::uuid[]) AND
          (a.assessment_approval IS NULL OR a.awaiting_assessment_approval OR NOT EXISTS(SELECT 1 FROM billing_account WHERE owner=a.owner AND NOT frozen AND inactive_at IS NULL)) LIMIT 1`,
        [inputs.filter(({ public_approved }) => public_approved).map(({ asset }) => asset)])).rowCount) return false;
        if (calendar.connection && (await calendarRetired() || !(await tx.query("SELECT 1 FROM google_calendar_connection WHERE id=$1 AND owner=$2 AND NOT needs_reconnect", [calendar.connection, window.owner])).rowCount)) return false;
        if (context) {
          if (contextWrites && (await tx.query("SELECT 1 FROM service_setting WHERE key IN ('v21_context_writes_disabled','v23_context_writes_disabled') AND value='true'::jsonb")).rowCount) return false;
          if ((await tx.query(`SELECT 1 FROM jsonb_to_recordset($1::jsonb) x(id uuid,revision bigint)
            LEFT JOIN context_import c ON c.id=x.id AND c.owner=$2 AND c.state='active' WHERE c.revision IS DISTINCT FROM x.revision LIMIT 1`,
          [JSON.stringify(context.versions), window.owner])).rowCount) return false;
          if ((await tx.query(`SELECT 1 FROM jsonb_to_recordset($1::jsonb) x(asset uuid,fingerprint text,revision text)
            LEFT JOIN photo_capture_fact f ON f.asset=x.asset AND f.owner=$2
            LEFT JOIN asset a ON a.id=f.asset AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND a.state='ready'
            LEFT JOIN asset_metadata m ON m.asset=a.id
            LEFT JOIN photo_place_decision b ON b.asset=a.id AND b.project=$3
            LEFT JOIN photo_place_decision l ON l.asset=a.id AND l.project IS NULL
            WHERE a.id IS NULL OR f.fingerprint IS DISTINCT FROM x.fingerprint OR
              concat_ws(':',CASE WHEN b.capture_override OR b.mode IN ('manual','clear') THEN b.revision END,CASE WHEN l.capture_override OR l.mode IN ('manual','clear') THEN l.revision END,m.raw->>'ExifIFD:SerialNumber') IS DISTINCT FROM x.revision LIMIT 1`,
          [JSON.stringify(context.alignment),window.owner,window.project])).rowCount) return false;
        }
        const { rows: stale } = await tx.query(`SELECT 1 FROM jsonb_to_recordset($1::jsonb) x(asset uuid,input_fingerprint text)
          LEFT JOIN ${inputTable} i ON i.asset=x.asset ${window.project ? "AND i.project=$2" : ""}
          WHERE i.fingerprint IS DISTINCT FROM x.input_fingerprint LIMIT 1`,
        window.project ? [JSON.stringify(inputs.map(({ asset, input_fingerprint }) => ({ asset, input_fingerprint }))), window.project]
          : [JSON.stringify(inputs.map(({ asset, input_fingerprint }) => ({ asset, input_fingerprint })))]);
        return !stale.length;
      };
      const receipts=epoch===null?undefined:await contextReceiptAttribution(tx,window.owner,id,patches);
      const changed = await commitAutomaticPlaces(tx, window.owner, patches, valid, window.project, { receipts });
      if (!changed) return false;
      assignments += changed.length;
      const questionChanges: string[] = [];
      for (const row of targets) {
        const decision = decisions.get(row.asset)!;
        const photo = photos.find(({ id }) => id === row.asset)!;
        const fingerprint = fingerprints.get(row.asset)!;
        const contextEvidence=photo.candidates.filter((candidate)=>candidate.contextHints?.length).map((candidate)=>({
          place:candidate.id,observations:candidate.contextHints,contradictions:candidate.contradictions??[],
          contributions:candidate.signals.filter((s)=>s.kind.startsWith("context-")),
        }));
        await tx.query(`DELETE FROM context_candidate_dependency e USING place_resolution_window w WHERE e.window_id=w.id AND e.asset=$1
          AND w.owner=$2 AND w.project IS NOT DISTINCT FROM $3::uuid`,[row.asset,window.owner,window.project]);
        const refs=[...new Set(contextEvidence.flatMap((candidate)=>candidate.observations??[]))];
        if(refs.length)await tx.query(`INSERT INTO context_candidate_dependency(window_id,asset,observation)
          SELECT $1,$2,o.id FROM context_observation o JOIN context_import c ON c.id=o.source AND c.state='active'
          WHERE o.owner=$3 AND ('context:'||o.id::text)=ANY($4::text[]) ON CONFLICT DO NOTHING`,[id,row.asset,window.owner,refs]);
        const output = { ...decision, outcome: retry && (decision.outcome === "unknown" || decision.outcome === "ambiguous") ? "waiting" : decision.outcome,
          options: decision.candidates.flatMap((id) => byIdentity.get(id) ?? []),...(contextEvidence.length?{contextEvidence}:{}) };
        const saved = await tx.query(`INSERT INTO ${candidateTable}(owner,asset,window_id,fingerprint,decision${window.project ? ",project" : ""})
          VALUES ($1,$2,$3,$4,$5${window.project ? ",$6" : ""}) ON CONFLICT(${window.project ? "project,asset" : "asset"}) DO UPDATE SET window_id=excluded.window_id,fingerprint=excluded.fingerprint,
          decision=excluded.decision,updated_at=now(),rejected_ids=CASE WHEN ${candidateTable}.fingerprint=excluded.fingerprint
            THEN ${candidateTable}.rejected_ids ELSE '{}' END
          WHERE ${candidateTable}.fingerprint<>excluded.fingerprint OR ${candidateTable}.decision IS DISTINCT FROM excluded.decision`,
        window.project ? [window.owner, row.asset, id, fingerprint, JSON.stringify(output), window.project]
          : [window.owner, row.asset, id, fingerprint, JSON.stringify(output)]);
        if (saved.rowCount && !changed.includes(row.asset)) questionChanges.push(row.asset);
      }
      if (questionChanges.length && !shadow) await tx.query(`UPDATE project p SET revision=revision+1,updated_at=now()
        WHERE p.owner=$1 AND p.pipeline_version=2 AND p.archived_at IS NULL AND ($4::uuid IS NULL OR p.id=$4) AND EXISTS(
          SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.included AND pa.asset=ANY($2::uuid[]))
        AND NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=p.id AND pa.included AND pa.asset=ANY($3::uuid[]))`,
      [window.owner, questionChanges, changed, window.project]);
      return true;
    });
    if (!committed) {
      await releaseIngestionTask(task, 1, false);
      return;
    }
    if (targets.length < pageSize) break;
  }
  await transaction(async (tx) => {
    const { rows: [current] } = await tx.query<{ requested_version: string }>("SELECT requested_version FROM place_resolution_window WHERE id=$1 FOR UPDATE", [id]);
    if (!await lockIngestionTask(tx, task) || !(await tx.query("SELECT 1 FROM processing_task WHERE id=$1 AND lease_until>now()", [task.id])).rowCount) return;
    await tx.query(`INSERT INTO place_resolution_run(window_id,version,asset_count,provider_calls,elapsed_ms,shadow,assignment_count)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, window.requested_version, assetCount, providerCalls, Math.round(performance.now()-started), shadow, assignments]);
    if (current.requested_version !== window.requested_version || retry) {
      await tx.query(`UPDATE processing_task SET state='pending',lease_token=NULL,lease_until=NULL,dispatched_at=NULL,
        available_at=now()+CASE WHEN $2 THEN interval '2 minutes' ELSE interval '1 second' END WHERE id=$1`, [task.id, retry]);
      return;
    }
    await tx.query("UPDATE place_resolution_window SET completed_version=$2 WHERE id=$1", [id, window.requested_version]);
    await finishIngestionTask(tx, task);
  });
}
