import { createHash } from "node:crypto";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, previousEditorialVersion } from "@7book/ai/editorial";
import { photoTags } from "@7book/ai/photo-tags";
import { groupCapture } from "@7book/clustering";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { captureTime, collectTrips, combineTagOutliers, momentFit, splitMoments, tripFit, type Grouping, type Moment, type MomentPhoto, type Trip, type TripSource } from "@7book/clustering/memory-tree";
import { pool, transaction, type Tx } from "@7book/db";
import { calendarApplies } from "./memory-order";

export type PhotoBook = { id: string; timezone: string; timezone_confirmed: boolean };
export type PhotoMetadata = { asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown>; currentMemory?: string | null };
type GroupingRow = PhotoMetadata & { memory: string | null; fixed: boolean; held: boolean; vector: string | null; signals: unknown;
  inferred_name: string | null; inferred_latitude: number | null; inferred_longitude: number | null };
type MemoryRow = { id: string; title: string; start_date: string | null; trip: string | null; grouping: Grouping | null;
  title_confirmed: boolean; trip_confirmed: boolean; included: boolean; theme_tag: string | null };

export async function queueGrouping(tx: Tx, project: string, photos: string | readonly string[]) {
  const assets = typeof photos === "string" ? [photos] : photos;
  if (!assets.length) return;
  await tx.query(`INSERT INTO processing_task(kind,input_key,payload)
    SELECT 'group',$1::text || ':' || id,jsonb_build_object('project',$1::text,'asset',id)
    FROM asset WHERE id=ANY($2::uuid[]) AND processing_canceled_at IS NULL AND deleted_at IS NULL
    ORDER BY id
    ON CONFLICT (kind,input_key) DO UPDATE SET state='pending',attempt=0,available_at=now(),dispatched_at=NULL
    WHERE processing_task.state IN ('done','failed','canceled')`, [project, assets]);
}

export async function newMemory(tx: Tx, project: string, title = "Untitled memory", trip: string | null = null, grouping: Grouping | null = null, theme?: string) {
  const { rows: [memory] } = await tx.query<{ id: string }>(`INSERT INTO memory(project,position,title,trip,grouping,theme_tag)
    SELECT $1,coalesce(max(position),0)+1,$2,$3,$4,$5 FROM memory WHERE project=$1 RETURNING id`, [project, title, trip, grouping, theme ?? null]);
  const accent = Number.parseInt(memory.id.slice(0, 8), 16) % 4;
  await tx.query("UPDATE memory SET accent=$2 WHERE id=$1", [memory.id, accent]);
  return memory.id;
}

export async function newTrip(tx: Tx, project: string, title: string, source: TripSource) {
  const { rows: [trip] } = await tx.query<{ id: string }>("INSERT INTO memory_trip(project,title,source) VALUES ($1,$2,$3) RETURNING id",
    [project, title, source]);
  return trip.id;
}

function tripTitle(trip: Trip) {
  const photos = trip.moments.flatMap((moment) => moment.photos);
  const labels = [...new Set(photos.flatMap((photo) => photo.label ?? []))];
  if (labels.length === 1) return ("Trip to " + labels[0]).slice(0, 100);
  const first = photos.map((photo) => photo.day).filter(Boolean).sort()[0];
  if (!first) return "Photo trip";
  const date = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return date.format(new Date(first)) + " trip";
}

async function groupingRows(tx: Tx, project: string, vectors: boolean, themesOnly = false) {
  const { rows } = await tx.query<GroupingRow>(`SELECT pa.asset,coalesce(am.raw,'{}') AS raw,pa.overrides,ma.memory,
    (a.processing_canceled_at IS NOT NULL OR ce.resolution IS NOT NULL) AS held,
    coalesce(m.protected OR NOT m.automatic_picks OR NOT m.included OR m.trip_confirmed OR m.context_note<>'' OR m.date_confirmed
      OR m.location_confirmed OR manual.id IS NOT NULL OR EXISTS (
        SELECT 1 FROM memory_asset other WHERE other.memory=m.id AND
          (other.provenance<>'suggested' OR other.excluded OR other.focal_x<>0.5 OR other.focal_y<>0.5 OR p.cover_asset=other.asset)
      ) OR EXISTS (SELECT 1 FROM selection_item si WHERE si.memory=m.id AND si.pinned)
      OR EXISTS (SELECT 1 FROM memory_asset item JOIN project_asset ordered ON ordered.project=item.project AND ordered.asset=item.asset
        WHERE item.memory=m.id AND ordered.board_position IS NOT NULL)
      OR EXISTS (SELECT 1 FROM stack_override so WHERE so.memory=m.id),false) AS fixed,
    ${vectors ? "ae.embedding::text" : "NULL::text"} AS vector,${vectors ? "analysis.result" : "NULL::jsonb"} AS signals,
    calendar.name AS inferred_name,calendar.latitude AS inferred_latitude,calendar.longitude AS inferred_longitude
    FROM project_asset pa JOIN project p ON p.id=pa.project
    JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    LEFT JOIN asset_metadata am ON am.asset=a.id
    LEFT JOIN google_calendar_photo_place calendar ON calendar.asset=a.id AND calendar.owner=a.owner AND calendar.state='matched'
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
    LEFT JOIN memory m ON m.id=ma.memory
    LEFT JOIN memory_trip manual ON manual.id=m.trip AND manual.title_confirmed
    LEFT JOIN clustering_exception ce ON ce.project=pa.project AND ce.asset=pa.asset
    ${vectors ? `LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$2
    LEFT JOIN asset_embedding ae ON ae.asset=a.id AND ae.space=$3 AND ae.preprocess_version=$2 AND ae.input_checksum=d.checksum
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis ar WHERE ar.asset=a.id AND ar.input_checksum=d.checksum
      AND ar.version IN ($4,$5) ORDER BY (ar.version=$4) DESC,ar.created_at DESC LIMIT 1) analysis ON true` : ""}
    WHERE pa.project=$1 AND pa.included ${themesOnly ? `AND m.id IS NOT NULL AND m.trip IS NULL AND (m.grouping='theme' OR NOT EXISTS (
      SELECT 1 FROM memory_asset peer WHERE peer.memory=m.id AND peer.asset<>pa.asset))` : ""} ORDER BY pa.asset`,
  vectors ? [project, lock.preprocessingVersion, embeddingSpace, editorialVersion, previousEditorialVersion] : [project]);
  return rows;
}

function asPhoto(row: GroupingRow): MomentPhoto {
  const metadata = normalizeMetadata(row.raw, row.overrides);
  const capture = groupCapture(row.raw, row.overrides);
  const inferred = row.inferred_latitude !== null && row.inferred_longitude !== null && calendarApplies(row.raw, row.overrides, metadata)
    ? { latitude: row.inferred_latitude, longitude: row.inferred_longitude } : null;
  return { ...capture, id: row.asset, day: metadata.dateConflict ? "" : capture.day,
    place: metadata.placeConflict ? null : capture.place ?? inferred, label: metadata.placeConflict ? null : metadata.label ?? (inferred ? row.inferred_name : null),
    vector: row.vector ? JSON.parse(row.vector) as number[] : null, subjects: photoTags(row.signals) };
}

type ExistingMoment = Moment & { memory: MemoryRow; fixed: boolean; held: boolean };
async function currentMoments(tx: Tx, project: string, rows: GroupingRow[], photos: Map<string, MomentPhoto>) {
  const { rows: memories } = await tx.query<MemoryRow>(`SELECT m.id,m.title,m.start_date::text,m.trip,m.grouping,m.included,m.trip_confirmed,m.theme_tag,
    coalesce(t.title_confirmed,false) AS title_confirmed
    FROM memory m LEFT JOIN memory_trip t ON t.id=m.trip WHERE m.project=$1 ORDER BY m.position,m.id`, [project]);
  const members = Map.groupBy(rows, (row) => row.memory);
  return memories.flatMap((memory): ExistingMoment[] => {
    const group = members.get(memory.id);
    return group?.length ? [{ memory, photos: group.map((row) => photos.get(row.asset)!),
      grouping: memory.grouping ?? "manual", fixed: group.some((row) => row.fixed), held: group.some((row) => row.held) }] : [];
  });
}

async function flagUnsorted(tx: Tx, project: string, photos: MomentPhoto[]) {
  if (!photos.length) return false;
  const result = await tx.query(`INSERT INTO clustering_exception(project,asset,reasons)
    SELECT $1,asset,ARRAY['Capture date needs review'] FROM unnest($2::uuid[]) asset
    ON CONFLICT (project,asset) DO NOTHING`, [project, photos.map((photo) => photo.id)]);
  return Boolean(result.rowCount);
}

async function refreshMembership(tx: Tx, memory: string, days: string[], grouping: Grouping) {
  await tx.query(`UPDATE memory SET start_date=CASE WHEN date_confirmed THEN start_date ELSE $2 END,
    end_date=CASE WHEN date_confirmed THEN end_date ELSE $3 END,grouping=CASE WHEN protected THEN grouping ELSE $4 END,
    automatic_title_attempted=automatic_title_attempted AND title<>'Untitled memory',
    membership_revision=membership_revision+1,revision=revision+1,refresh_picks_at=now()
    WHERE id=$1`, [memory, days[0] || null, days.at(-1) || null, grouping]);
}

async function insertMembers(tx: Tx, project: string, memory: string, photos: MomentPhoto[]) {
  await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
    SELECT $1,$2,asset,'suggested',asset FROM unnest($3::uuid[]) asset`, [memory, project, photos.map((photo) => photo.id)]);
  await tx.query("DELETE FROM clustering_exception WHERE project=$1 AND asset=ANY($2::uuid[]) AND resolution IS NULL",
    [project, photos.map((photo) => photo.id)]);
}

export async function groupPhoto(tx: Tx, book: PhotoBook, incoming: PhotoMetadata) {
  const rows = await groupingRows(tx, book.id, false);
  const incomingRow = rows.find((row) => row.asset === incoming.asset);
  if (!incomingRow || incomingRow.held) return false;
  const photos = new Map(rows.map((row) => [row.asset, asPhoto(row)]));
  const photo = photos.get(incoming.asset)!;
  const near = rows.filter((row) => photos.get(row.asset)?.day === photo.day).map((row) => row.asset);
  if (photo.day && near.length > 1) {
    const { rows: evidence } = await tx.query<{ asset: string; vector: string | null; signals: unknown }>(`SELECT d.asset,
      ae.embedding::text AS vector,analysis.result AS signals FROM asset_derivative d
      LEFT JOIN asset_embedding ae ON ae.asset=d.asset AND ae.preprocess_version=$2 AND ae.input_checksum=d.checksum AND ae.space=$3
      LEFT JOIN LATERAL (SELECT result FROM asset_analysis ar WHERE ar.asset=d.asset AND ar.input_checksum=d.checksum
        AND ar.version IN ($4,$5) ORDER BY (ar.version=$4) DESC,ar.created_at DESC LIMIT 1) analysis ON true
      WHERE d.asset=ANY($1::uuid[]) AND d.preprocess_version=$2 AND d.purpose='analysis'`,
    [near, lock.preprocessingVersion, embeddingSpace, editorialVersion, previousEditorialVersion]);
    for (const row of evidence) {
      const candidate = photos.get(row.asset)!;
      candidate.vector = row.vector ? JSON.parse(row.vector) as number[] : null;
      candidate.subjects = photoTags(row.signals);
    }
  }
  const existing = await currentMoments(tx, book.id, rows, photos);
  const current = existing.find((item) => item.memory.id === incomingRow.memory);
  if (current?.fixed || current?.held) return false;
  const datedNow = photo.day && current && current.memory.title === "Undated photos" && !current.memory.start_date;
  const available = existing.filter((moment) => moment.memory.included && moment.grouping !== "theme" && !moment.held && (!datedNow || moment !== current));
  const matches = available.flatMap((moment) => {
    const fit = momentFit(photo, moment.photos.filter((item) => item.id !== photo.id));
    return fit && (!moment.fixed || fit.distance === -1) ? [{ moment, ...fit }] : [];
  }).sort((a, b) => a.distance - b.distance || a.moment.memory.id.localeCompare(b.moment.memory.id));
  const approximate = !matches.length && photo.day && photo.clock === null ? available.find((moment) =>
    !moment.fixed && moment.grouping === "uncertain" && moment.photos.every((item) => item.day === photo.day && item.clock === null)) : null;
  const best = matches[0] ?? (approximate ? { moment: approximate, grouping: "uncertain" as const } : null);
  // Existing placements only move for a clear improvement as more evidence arrives.
  if (current && !datedNow && (!best || best.moment === current ||
    (best.grouping !== "similarity" && current.grouping !== "uncertain" && current.grouping !== "theme"))) return false;
  if (!photo.day && !best) return flagUnsorted(tx, book.id, [photo]);

  const grouping = best?.moment.grouping === "uncertain" ? "uncertain" :
    best?.grouping ?? (photo.clock === null ? "uncertain" : photo.place ? "place" : "time");
  let memory = best?.moment.memory.id;
  if (!memory) {
    const moment: Moment = { photos: [photo], grouping };
    const tripGroups = Map.groupBy(existing.filter((item) => item.memory.trip && item.memory.included), (item) => item.memory.trip!);
    let parent: string | null = null;
    for (const [trip, moments] of tripGroups) {
      if (moments.some((item) => item.memory.title_confirmed)) continue;
      if (tripFit(moment, { moments, source: "time" })) { parent = trip; break; }
    }
    if (!parent) {
      const neighbor = existing.filter((item) => !item.memory.trip && item.grouping !== "theme" && !item.fixed && !item.held && item !== current)
        .map((item) => ({ item, source: tripFit(moment, { moments: [item], source: "time" }) }))
        .filter((item) => item.source)
        .sort((a, b) => Math.abs(captureTime(photo) - captureTime(a.item.photos[0])) - Math.abs(captureTime(photo) - captureTime(b.item.photos[0])))[0];
      if (neighbor?.source) {
        parent = await newTrip(tx, book.id, tripTitle({ moments: [neighbor.item, moment], source: neighbor.source }), neighbor.source);
        await tx.query("UPDATE memory SET trip=$2,revision=revision+1 WHERE id=$1", [neighbor.item.memory.id, parent]);
      }
    }
    memory = await newMemory(tx, book.id, "Untitled memory", parent, grouping);
  }
  if (current) {
    await tx.query("UPDATE memory SET hero=CASE WHEN hero=$2 THEN NULL ELSE hero END,selection_revision=selection_revision+1 WHERE id=$1",
      [current.memory.id, photo.id]);
    await tx.query("DELETE FROM memory_asset WHERE memory=$1 AND asset=$2", [current.memory.id, photo.id]);
    await refreshMembership(tx, current.memory.id, current.photos.filter((item) => item.id !== photo.id).map((item) => item.day).filter(Boolean).sort(), current.grouping);
    await tx.query(`DELETE FROM memory m WHERE m.id=$1 AND NOT EXISTS (SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id)
      AND NOT EXISTS (SELECT 1 FROM clustering_exception e WHERE e.suggestion=m.id)`, [current.memory.id]);
  }
  await insertMembers(tx, book.id, memory, [photo]);
  await refreshMembership(tx, memory, [...(best?.moment.photos ?? []), photo].map((item) => item.day).filter(Boolean).sort(), grouping);
  return true;
}

const membershipKey = (photos: MomentPhoto[]) => photos.map((photo) => photo.id).sort().join(",");
const earliest = (moment: Moment) => moment.photos.reduce((first, photo) => Math.min(first, captureTime(photo) || Infinity), Infinity);

export async function planRegroup(tx: Tx, project: string) {
  const rows = await groupingRows(tx, project, true);
  const photos = new Map(rows.map((row) => [row.asset, asPhoto(row)]));
  const existing = await currentMoments(tx, project, rows, photos);
  const fixed = existing.filter((item) => item.fixed || item.held);
  const pinnedMembership = new Set(fixed.flatMap((item) => item.photos.map((photo) => photo.id)));
  const movable = rows.filter((row) => !row.held && !pinnedMembership.has(row.asset)).map((row) => photos.get(row.asset)!);
  const { moments: captureMoments, review } = splitMoments(movable);
  const moments = combineTagOutliers(captureMoments);
  const adjustable = existing.filter((item) => !item.fixed && !item.held);
  const exact = new Map(adjustable.map((item) => [membershipKey(item.photos), item]));
  const planned = [...moments.map((moment) => ({ ...moment, previous: exact.get(membershipKey(moment.photos)), fixed: false })),
    ...fixed.filter((item) => item.memory.included && !item.memory.trip && !item.memory.trip_confirmed)
      .map((item) => ({ ...item, previous: item, fixed: true }))]
    .sort((a, b) => earliest(a) - earliest(b) || a.photos[0].id.localeCompare(b.photos[0].id));
  const fixedTrips = new Set(fixed.flatMap(({ memory }) => memory.trip ?? []));
  const used = new Set<string>();
  const trips = collectTrips(planned).map((trip) => {
    const parent = trip.moments[0].grouping === "theme" ? null : trip.moments.flatMap((moment) => moment.previous?.memory.trip ?? [])
      .find((candidate) => (trip.moments.length > 1 || fixedTrips.has(candidate)) && !used.has(candidate)) ?? null;
    if (parent) used.add(parent);
    return { ...trip, parent };
  });
  const reused = new Set(moments.flatMap((moment) => exact.get(membershipKey(moment.photos))?.memory.id ?? []));
  const retired = adjustable.filter((item) => !reused.has(item.memory.id)).map((item) => item.memory.id);
  const keptTrips = new Set([...fixedTrips, ...trips.flatMap(({ parent }) => parent ?? [])]);
  const themes = planned.filter((moment) => !moment.fixed && moment.grouping === "theme");
  const summary = { trips: keptTrips.size + trips.filter((trip) => !trip.parent && trip.moments.length > 1).length, memories: moments.length + fixed.length,
    themes: themes.length,
    photos: movable.length, preserved: fixed.length, review: review.length + moments.filter((item) => item.grouping === "uncertain").length };
  const key = createHash("sha256").update(JSON.stringify([retired, trips.map((trip) => [trip.parent, trip.moments.map((moment) =>
    [membershipKey(moment.photos), moment.previous?.memory.id, moment.grouping, moment.theme])]), membershipKey(review)])).digest("hex");
  return { summary, key, trips, review, retired };
}

type RegroupChanges = Pick<Awaited<ReturnType<typeof planRegroup>>, "retired" | "trips" | "review">;

export async function applyRegroup(tx: Tx, project: string, plan: RegroupChanges) {
  // Retired memories contain automatic picks only. Manual selections, notes and crops
  // keep their existing memory IDs and photo assignments.
  if (plan.retired.length) await tx.query("DELETE FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, plan.retired]);
  for (const trip of plan.trips) {
    const parent = trip.parent ?? (trip.moments.length > 1 ? await newTrip(tx, project, tripTitle(trip), trip.source) : null);
    for (const moment of trip.moments) {
      const title = moment.theme ? moment.theme[0].toUpperCase() + moment.theme.slice(1) : "Untitled memory";
      if (moment.previous) {
        await tx.query(`UPDATE memory SET trip=$2,grouping=CASE WHEN $4 THEN grouping ELSE $3 END,
          title=CASE WHEN NOT $4 AND theme_tag IS DISTINCT FROM $5 AND (theme_tag IS NOT NULL OR $5 IS NOT NULL) THEN $6 ELSE title END,
          theme_tag=CASE WHEN $4 THEN theme_tag ELSE $5 END,revision=revision+1
          WHERE id=$1 AND (trip IS DISTINCT FROM $2 OR NOT $4 AND (grouping IS DISTINCT FROM $3 OR theme_tag IS DISTINCT FROM $5))`,
        [moment.previous.memory.id, parent, moment.grouping, moment.fixed, moment.theme ?? null, title]);
      } else {
        const memory = await newMemory(tx, project, title, parent, moment.grouping, moment.theme);
        await insertMembers(tx, project, memory, moment.photos);
        await refreshMembership(tx, memory, moment.photos.map((photo) => photo.day).filter(Boolean).sort(), moment.grouping);
      }
    }
  }
  await flagUnsorted(tx, project, plan.review);
  await tx.query(`DELETE FROM memory_trip t WHERE t.project=$1 AND NOT t.title_confirmed
    AND NOT EXISTS (SELECT 1 FROM memory m WHERE m.trip=t.id)`, [project]);
}

async function planThemeChanges(tx: Tx, project: string): Promise<RegroupChanges | null> {
  const rows = await groupingRows(tx, project, true, true);
  const byAsset = new Map(rows.map((row) => [row.asset, asPhoto(row)]));
  const existing = await currentMoments(tx, project, rows, byAsset);
  const outliers = existing.filter((item) => !item.fixed && !item.held && !item.memory.trip &&
    (item.grouping === "theme" || item.photos.length === 1));
  const exact = new Map(outliers.map((item) => [membershipKey(item.photos), item]));
  const capture = splitMoments(outliers.flatMap((item) => item.photos));
  const grouped = combineTagOutliers(capture.moments);
  const retainedThemes = new Set<string>();
  const changing = new Set<string>();
  for (const group of grouped) {
    if (!group.theme) continue;
    const previous = exact.get(membershipKey(group.photos));
    if (previous?.memory.theme_tag === group.theme) retainedThemes.add(previous.memory.id);
    else for (const photo of group.photos) changing.add(photo.id);
  }
  for (const item of outliers) {
    if (item.grouping === "theme" && !retainedThemes.has(item.memory.id)) {
      for (const photo of item.photos) changing.add(photo.id);
    }
  }
  if (!changing.size) return null;
  const trips: RegroupChanges["trips"] = grouped.filter((group) => group.photos.some((photo) => changing.has(photo.id)))
    .map((group) => ({ parent: null, source: "time", moments: [{ ...group, previous: exact.get(membershipKey(group.photos)), fixed: false }] }));
  const retained = new Set(trips.flatMap((trip) => trip.moments.flatMap(({ previous }) => previous?.memory.id ?? [])));
  const related = new Set(trips.flatMap((trip) => trip.moments.flatMap((group) => group.photos.map((photo) => photo.id))));
  const retired = outliers.filter((item) => !retained.has(item.memory.id) &&
    item.photos.some((photo) => changing.has(photo.id) || related.has(photo.id))).map((item) => item.memory.id);
  return { retired, trips, review: capture.review.filter((photo) => changing.has(photo.id)) };
}

export async function refreshThemeMemories() {
  const result = await pool.query<{ id: string }>(`SELECT id FROM project WHERE refresh_themes_at<=now() AND archived_at IS NULL
    ORDER BY refresh_themes_at,id LIMIT 4`);
  for (const { id } of result.rows) await transaction(async (tx) => {
    const book = await tx.query<{ manual: boolean }>(`SELECT memory_order->>'kind'='manual' AS manual FROM project
      WHERE id=$1 AND refresh_themes_at<=now() AND archived_at IS NULL FOR UPDATE`, [id]);
    if (!book.rowCount) return;
    if (book.rows[0].manual) {
      await tx.query("UPDATE project SET refresh_themes_at=NULL WHERE id=$1", [id]);
      return;
    }
    const pending = await tx.query(`SELECT 1 FROM processing_task t JOIN project_asset pa ON pa.project=$1 AND pa.included
      AND pa.asset::text=t.payload->>'asset' WHERE t.kind IN ('group','prepare','vision','embedding') AND t.state IN ('pending','running')
      AND t.available_at<now()+interval '1 minute' LIMIT 1`, [id]);
    if (pending.rowCount) {
      await tx.query("UPDATE project SET refresh_themes_at=now()+interval '30 seconds' WHERE id=$1", [id]);
      return;
    }
    const plan = await planThemeChanges(tx, id);
    if (plan) {
      await applyRegroup(tx, id, plan);
      await tx.query("UPDATE project SET revision=revision+1,updated_at=now() WHERE id=$1", [id]);
    }
    await tx.query("UPDATE project SET refresh_themes_at=NULL WHERE id=$1", [id]);
  });
}
