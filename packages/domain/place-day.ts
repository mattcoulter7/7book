import { createHash } from "node:crypto";
import { normalizeMetadata, type RawMetadata } from "@7book/clustering/metadata";
import lookupTimezone from "@photostructure/tz-lookup";
import { BookError } from "@7book/contracts";
import type { Tx } from "@7book/db";
import { refreshPlaceDayPicks } from "./memories";

export function placeDayKey(place: string | null, day: string | null) {
  return place && day ? `${place}/${day}` : null;
}

export function reliableCapture(raw: RawMetadata) {
  // Legacy venue corrections must never influence the v2 camera point or local day.
  const metadata = normalizeMetadata({ ...raw, "7book:Corrections": {} });
  const utcOnly = metadata.dateSource === "GPS time" ||
    metadata.dateSource === "Google Photos" && Boolean(metadata.instant) && !metadata.inferredZone;
  let day = metadata.dateConflict || utcOnly ? null : metadata.localDate;
  let localTime = day ? metadata.localDateTime : null;
  if (utcOnly && !metadata.dateConflict && metadata.instant && metadata.place && !metadata.placeConflict) {
    const timeZone = lookupTimezone(metadata.place.latitude, metadata.place.longitude);
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(metadata.instant));
    const value = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    day = `${value.year}-${value.month}-${value.day}`;
    localTime = `${day}T${value.hour}:${value.minute}:${value.second}`;
  }
  let capturePoint = metadata.place;
  if (capturePoint && "provenance" in capturePoint) {
    // The v2 fingerprint includes the original source-labelled point shape.
    // Provenance enriches observations without invalidating existing decisions
    // whose actual capture coordinates and time are unchanged.
    const {provenance: _provenance,...originalPoint}=capturePoint;
    capturePoint=originalPoint;
  }
  return { day, instant: metadata.dateConflict ? null : metadata.instant,
    localTime, point: metadata.placeConflict ? null : capturePoint,
    variants: metadata.variantKeys, device: [raw["ExifIFD:BodySerialNumber"], raw["MakerNotes:SerialNumber"]]
      .find((item): item is string => typeof item === "string" && Boolean(item.trim())) ?? null };
}

export async function refreshCaptureFacts(tx: Tx, owner: string, assets: readonly string[]) {
  if (!assets.length) return;
  const { rows } = await tx.query<{ asset: string; raw: RawMetadata }>(`SELECT a.id AS asset,md.raw
    FROM asset a JOIN asset_metadata md ON md.asset=a.id WHERE a.owner=$1 AND a.id=ANY($2::uuid[])`, [owner, assets]);
  const facts = rows.map((row) => {
    const fact = reliableCapture(row.raw);
    const fingerprint = createHash("sha256").update(JSON.stringify(fact)).digest("hex");
    return { asset: row.asset, local_day: fact.day, instant: fact.instant, local_time: fact.localTime, device: fact.device,
      variant_keys: fact.variants, latitude: fact.point?.latitude ?? null, longitude: fact.point?.longitude ?? null, fingerprint };
  });
  if (facts.length) await tx.query(`INSERT INTO photo_capture_fact(owner,asset,local_day,instant,local_time,device,variant_keys,latitude,longitude,fingerprint)
      SELECT $1,asset,local_day,instant,local_time,device,variant_keys,latitude,longitude,fingerprint FROM jsonb_to_recordset($2::jsonb)
      x(asset uuid,local_day date,instant timestamptz,local_time text,device text,variant_keys text[],latitude float8,longitude float8,fingerprint text)
      ON CONFLICT (asset) DO UPDATE SET local_day=excluded.local_day,instant=excluded.instant,local_time=excluded.local_time,
        device=excluded.device,variant_keys=excluded.variant_keys,latitude=excluded.latitude,longitude=excluded.longitude,
        fingerprint=excluded.fingerprint,revision=photo_capture_fact.revision+1
      WHERE photo_capture_fact.fingerprint<>excluded.fingerprint`, [owner, JSON.stringify(facts)]);
}

export type EffectivePlacement = {
  asset: string; place_id: string | null; local_day: string | null; instant: string | null; local_time: string | null;
  mode: "manual" | "clear" | "automatic" | "inherit" | null; source: string | null; revision: string | null;
  book_revision: string | null; library_revision: string | null; fingerprint: string | null;
  capture_corrected: boolean;
  label: string | null; latitude: number | null; longitude: number | null; google_place_id: string | null;
  eligible: boolean;
};

export async function effectivePhotoPlacement(tx: Pick<Tx, "query">, owner: string, project: string | null, assets?: readonly string[]) {
  const { rows } = await tx.query<EffectivePlacement>(`SELECT a.id AS asset,d.place_id,
    (CASE WHEN b.capture_override THEN b.capture_day WHEN l.capture_override THEN l.capture_day ELSE f.local_day END)::text AS local_day,
    (CASE WHEN b.capture_override THEN b.capture_instant WHEN l.capture_override THEN l.capture_instant ELSE f.instant END)::text AS instant,
    CASE WHEN b.capture_override THEN b.capture_local_time WHEN l.capture_override THEN l.capture_local_time ELSE f.local_time END AS local_time,
    d.mode,d.source,d.revision,b.revision AS book_revision,l.revision AS library_revision,f.fingerprint,
    coalesce(b.capture_override,false) OR coalesce(l.capture_override,false) AS capture_corrected,
    p.label,p.latitude,p.longitude,g.external_id AS google_place_id,
    (a.state='ready' AND a.deleted_at IS NULL AND ($2::uuid IS NULL OR pa.included)) AS eligible
    FROM asset a
    LEFT JOIN project_asset pa ON pa.asset=a.id AND pa.owner=a.owner AND pa.project=$2
    LEFT JOIN photo_capture_fact f ON f.asset=a.id
    LEFT JOIN photo_place_decision b ON b.asset=a.id AND b.project=$2
    LEFT JOIN photo_place_decision l ON l.asset=a.id AND l.owner=a.owner AND l.project IS NULL
    LEFT JOIN place_resolution_candidate candidate ON candidate.asset=a.id
    LEFT JOIN book_place_resolution_candidate local_candidate ON local_candidate.project=$2 AND local_candidate.asset=a.id
    LEFT JOIN project_place_question_choice choice ON choice.project=$2 AND choice.asset=a.id AND choice.fingerprint=coalesce(local_candidate.fingerprint,candidate.fingerprint)
    LEFT JOIN LATERAL (
      SELECT chosen.* FROM photo_place_decision chosen
      WHERE chosen.id IN (b.id,l.id) AND (chosen.mode IN ('manual','clear') OR
        (chosen.mode='automatic' AND chosen.input_fingerprint=f.fingerprint AND
          (chosen.project IS NOT NULL OR (NOT coalesce(b.capture_override,false) OR chosen.source='gps-sign')
            AND NOT coalesce(b.mode='inherit' AND b.source='context-conflict' AND b.input_fingerprint=f.fingerprint,false)) AND
          NOT (chosen.place_id::text=ANY(coalesce(choice.rejected_ids,'{}')) OR EXISTS (
            SELECT 1 FROM place_alias alias WHERE alias.place_id=chosen.place_id
              AND (alias.namespace||':'||alias.external_id)=ANY(coalesce(choice.rejected_ids,'{}'))))))
      ORDER BY (chosen.mode IN ('manual','clear')) DESC,(chosen.project IS NOT NULL) DESC LIMIT 1
    ) d ON true
    LEFT JOIN place p ON p.id=d.place_id AND p.owner=a.owner
    LEFT JOIN LATERAL (SELECT external_id FROM place_alias WHERE place_id=p.id AND namespace='google' ORDER BY external_id LIMIT 1) g ON true
    WHERE a.owner=$1 AND ($2::uuid IS NULL OR pa.asset IS NOT NULL) AND ($3::uuid[] IS NULL OR a.id=ANY($3))
    ORDER BY a.id`, [owner, project, assets ?? null]);
  return rows;
}

export async function rememberEditorialIntent(tx: Tx, project: string, memories: string[]) {
  if (!memories.length) return;
  await tx.query(`INSERT INTO photo_editorial_intent(project,asset,excluded,focal_x,focal_y,crop_zoom,stack_preferred_at,pinned,reviewed,was_hero,pick_position)
    SELECT ma.project,ma.asset,ma.excluded,ma.focal_x,ma.focal_y,ma.crop_zoom,ma.stack_preferred_at,coalesce(s.pinned,false),
      NOT m.automatic_picks AND s.asset IS NOT NULL,m.hero IS NOT DISTINCT FROM ma.asset,s.position
    FROM memory_asset ma JOIN memory m ON m.id=ma.memory LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
    WHERE ma.project=$1 AND ma.memory=ANY($2::uuid[]) AND m.place_pick_conflict IS NULL
    ON CONFLICT (project,asset) DO UPDATE SET excluded=excluded.excluded,focal_x=excluded.focal_x,focal_y=excluded.focal_y,crop_zoom=excluded.crop_zoom,
      stack_preferred_at=excluded.stack_preferred_at`, [project, memories]);
  // Moving a reviewed photo can temporarily compact the old visit's positions
  // and choose a provisional hero at either place. Remember deliberate picks,
  // but never promote those projection-only choices into enduring intent.
  await tx.query(`UPDATE photo_editorial_intent i SET pinned=coalesce(s.pinned,false),reviewed=NOT m.automatic_picks AND s.asset IS NOT NULL,
    was_hero=m.hero IS NOT DISTINCT FROM ma.asset,pick_position=s.position
    FROM memory_asset ma JOIN memory m ON m.id=ma.memory LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
    LEFT JOIN selection_history h ON h.memory=m.id AND h.revision=m.selection_revision
    WHERE ma.project=$1 AND ma.memory=ANY($2::uuid[]) AND m.place_pick_conflict IS NULL AND i.project=ma.project AND i.asset=ma.asset
    AND coalesce(h.snapshot->>'source','') NOT IN ('place-day reviewed','place-day automatic')`, [project, memories]);
  // A crop made on a printed automatic pick protects that photo. Record only
  // a missing selection position here; never rewrite reviewed order or hero
  // with the temporary projection state during a move/Undo.
  await tx.query(`UPDATE photo_editorial_intent i SET pick_position=s.position
    FROM memory_asset ma JOIN memory m ON m.id=ma.memory JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
    WHERE ma.project=$1 AND ma.memory=ANY($2::uuid[]) AND m.automatic_picks AND m.place_pick_conflict IS NULL
      AND i.project=ma.project AND i.asset=ma.asset AND i.pick_position IS NULL AND NOT i.pinned AND NOT i.reviewed
      AND (ma.crop_zoom<>1 OR ma.focal_x<>.5 OR ma.focal_y<>.5)`, [project, memories]);
  await tx.query(`UPDATE photo_editorial_intent i SET excluded=ma.excluded,focal_x=ma.focal_x,focal_y=ma.focal_y,crop_zoom=ma.crop_zoom,stack_preferred_at=ma.stack_preferred_at
    FROM memory_asset ma JOIN memory m ON m.id=ma.memory WHERE ma.project=$1 AND ma.memory=ANY($2::uuid[])
    AND m.place_pick_conflict IS NOT NULL AND i.project=ma.project AND i.asset=ma.asset`, [project, memories]);
  await tx.query(`DELETE FROM photo_pair_intent i USING memory_asset a,memory_asset b
    WHERE i.project=$1 AND a.project=i.project AND b.project=i.project AND a.asset=i.left_asset AND b.asset=i.right_asset
    AND a.memory=b.memory AND a.memory=ANY($2::uuid[])
    AND NOT EXISTS(SELECT 1 FROM stack_override s WHERE s.memory=a.memory AND s.left_asset=i.left_asset AND s.right_asset=i.right_asset)`, [project, memories]);
  await tx.query(`INSERT INTO photo_pair_intent(project,left_asset,right_asset,together)
    SELECT m.project,s.left_asset,s.right_asset,s.together FROM stack_override s JOIN memory m ON m.id=s.memory
    WHERE m.project=$1 AND m.id=ANY($2::uuid[])
    ON CONFLICT (project,left_asset,right_asset) DO UPDATE SET together=excluded.together`, [project, memories]);
}

/** Caller has the project lock. This is the sole v2 membership projection. */
export async function syncPlaceDayMemories(tx: Tx, project: string, assets?: readonly string[]) {
  const { rows: [book] } = await tx.query<{ owner: string; historical_archive: boolean; pick_count: number }>(
    "SELECT owner,historical_archive,pick_count FROM project WHERE id=$1 FOR UPDATE", [project]);
  if (!book || book.historical_archive) return { changed: [] as string[], memories: [] as string[] };
  if (assets) await refreshCaptureFacts(tx, book.owner, assets);
  const placements = await effectivePhotoPlacement(tx, book.owner, project, assets);
  const { rows: current } = await tx.query<{ asset: string; memory: string; place_id: string; local_day: string }>(
    `SELECT ma.asset,ma.memory,m.place_id,m.local_day::text FROM memory_asset ma JOIN memory m ON m.id=ma.memory
      WHERE ma.project=$1 AND ($2::uuid[] IS NULL OR ma.asset=ANY($2))`, [project, assets ?? null]);
  const existing = new Map(current.map((row) => [row.asset, row]));
  const changes = placements.filter((row) => {
    const prior = existing.get(row.asset);
    return (row.eligible ? placeDayKey(row.place_id, row.local_day) : null) !== placeDayKey(prior?.place_id ?? null, prior?.local_day ?? null);
  });
  if (!changes.length) return { changed: [] as string[], memories: [] as string[] };
  const affected = new Set(changes.flatMap(({ asset }) => existing.get(asset)?.memory ?? []));
  await tx.query("SELECT set_config('seven.place_projection','on',true)");
  const destinations = new Map<string, string>();
  for (const row of changes) {
    const key = row.eligible ? placeDayKey(row.place_id, row.local_day) : null;
    if (!key || destinations.has(key)) continue;
    const { rows: [memory] } = await tx.query<{ id: string }>(`INSERT INTO memory(project,position,title,location,location_confirmed,
      start_date,end_date,date_confirmed,latitude,longitude,place_id,local_day,pick_count,google_place_id,grouping,accent)
      SELECT $1,coalesce(max(position),0)+1,$2,$2,true,$3,$3,true,$4,$5,$6,$3,$7,$8,'place',
        mod(abs(hashtext($6::uuid::text||$3::date::text)::bigint),4)::smallint FROM memory WHERE project=$1
      ON CONFLICT (project,place_id,local_day) WHERE place_id IS NOT NULL DO UPDATE SET place_id=excluded.place_id
      RETURNING id`, [project, row.label ?? "Saved place", row.local_day, row.latitude, row.longitude, row.place_id, book.pick_count, row.google_place_id]);
    affected.add(memory.id);
    destinations.set(key, memory.id);
  }
  await rememberEditorialIntent(tx, project, [...affected]);
  const changed = changes.map(({ asset }) => asset);
  await tx.query("UPDATE memory SET hero=NULL WHERE project=$1 AND hero=ANY($2::uuid[])", [project, changed]);
  await tx.query("DELETE FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[])", [project, changed]);
  const membership = changes.flatMap((row) => {
    const key = row.eligible ? placeDayKey(row.place_id, row.local_day) : null;
    const target = key && destinations.get(key);
    return target ? [{ memory: target, asset: row.asset, provenance: row.mode === "manual" ? "confirmed" : "place-day" }] : [];
  });
  if (membership.length) await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack,excluded,focal_x,focal_y,crop_zoom,stack_preferred_at)
      SELECT x.memory,$1,x.asset,x.provenance,x.asset,coalesce(i.excluded,false),coalesce(i.focal_x,.5),coalesce(i.focal_y,.5),coalesce(i.crop_zoom,1),i.stack_preferred_at
      FROM jsonb_to_recordset($2::jsonb) x(memory uuid,asset uuid,provenance text)
      LEFT JOIN photo_editorial_intent i ON i.project=$1 AND i.asset=x.asset`, [project, JSON.stringify(membership)]);
  for (const memory of affected) {
    await tx.query(`INSERT INTO stack_override(memory,left_asset,right_asset,together)
      SELECT $1,i.left_asset,i.right_asset,i.together FROM photo_pair_intent i
      JOIN memory_asset a ON a.memory=$1 AND a.asset=i.left_asset
      JOIN memory_asset b ON b.memory=$1 AND b.asset=i.right_asset WHERE i.project=$2
      ON CONFLICT DO NOTHING`, [memory, project]);
    await tx.query("UPDATE memory SET membership_revision=membership_revision+1,revision=revision+1 WHERE id=$1", [memory]);
    await refreshPlaceDayPicks(tx, memory);
  }
  await tx.query("SELECT set_config('seven.place_projection','off',true)");
  await tx.query(`UPDATE project SET revision=revision+1,updated_at=now(),editorial_pending=editorial_pending OR (book_composition IS NOT NULL AND length_mode<>'current'),cover_asset=CASE WHEN EXISTS
    (SELECT 1 FROM memory_asset WHERE project=$1 AND asset=cover_asset AND NOT excluded) THEN cover_asset ELSE NULL END WHERE id=$1`, [project]);
  return { changed, memories: [...affected] };
}

export async function auditPlaceDayMemories(tx: Tx, project: string, assets?: readonly string[]) {
  const { rows: [book] } = await tx.query<{ owner: string; historical_archive: boolean }>("SELECT owner,historical_archive FROM project WHERE id=$1", [project]);
  if (!book || book.historical_archive) throw new BookError("BOOK_NOT_FOUND", "This book is unavailable.", 409);
  const expected = new Map((await effectivePhotoPlacement(tx, book.owner, project, assets))
    .filter((row) => row.eligible && row.place_id && row.local_day).map((row) => [row.asset, placeDayKey(row.place_id, row.local_day)]));
  const { rows } = await tx.query<{ asset: string; place_id: string; local_day: string }>(
    "SELECT ma.asset,m.place_id,m.local_day::text FROM memory_asset ma JOIN memory m ON m.id=ma.memory WHERE ma.project=$1 AND ($2::uuid[] IS NULL OR ma.asset=ANY($2))", [project, assets ?? null]);
  const actual = new Map(rows.map((row) => [row.asset, placeDayKey(row.place_id, row.local_day)]));
  return [...new Set([...expected.keys(), ...actual.keys()])].filter((asset) => expected.get(asset) !== actual.get(asset));
}

export async function auditNextPlaceDayBook() {
  const { transaction } = await import("@7book/db");
  await transaction(async (tx) => {
    const { rows: [book] } = await tx.query<{ id: string; place_audit_cursor: string | null }>(`SELECT id,place_audit_cursor FROM project
      WHERE NOT historical_archive AND archived_at IS NULL AND NOT conversion_draft
        AND (place_audit_cursor IS NOT NULL OR place_audited_at IS NULL OR place_audited_at<now()-interval '1 day')
      ORDER BY place_audit_cursor IS NOT NULL DESC,place_audited_at NULLS FIRST,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!book) return;
    const { rows } = await tx.query<{ asset: string }>(`SELECT asset FROM project_asset WHERE project=$1
      AND ($2::uuid IS NULL OR asset>$2) ORDER BY asset LIMIT 500`, [book.id, book.place_audit_cursor]);
    const mismatches = await auditPlaceDayMemories(tx, book.id, rows.map(({ asset }) => asset));
    if (mismatches.length) await syncPlaceDayMemories(tx, book.id, mismatches);
    await tx.query(`UPDATE project SET place_audit_cursor=$2,place_audited_at=CASE WHEN $2::uuid IS NULL THEN now() ELSE place_audited_at END
      WHERE id=$1`, [book.id, rows.length === 500 ? rows.at(-1)!.asset : null]);
  });
}
