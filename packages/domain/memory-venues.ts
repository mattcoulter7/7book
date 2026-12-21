import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata, point, type RawMetadata } from "@7book/clustering/metadata";
import { compareVenues, venueIdentity, venuePairKey, type Venue, type VenueRelation } from "@7book/clustering/venue";
import { pool, transaction, type Tx } from "@7book/db";
import { BookError } from "@7book/contracts";
import { distanceKm } from "@7book/clustering";
import { newMemory, newTrip } from "./memory-grouping";
import { captureBoardChange, saveBoardChange, type BoardBefore } from "./board-history";

const placeId = z.string().min(1).max(512);
export const venueDecisions = z.array(z.object({
  first: placeId, second: placeId, relation: z.enum(["same", "different", "uncertain"]), reviewed: z.boolean().optional(),
}).refine(({ first, second }) => first !== second)).min(1).max(80);

type Member = Venue & { asset: string; day: string | null; excluded: boolean; pin: boolean };
type Pair = { first: string; second: string; firstName: string | null; secondName: string | null; memory: string; checked: boolean;
  acrossMemories?: boolean };
type Visit = { id: string; day: string; trip: string | null; automatic: boolean; venues: Venue[]; members: Member[] };

export async function bookVenueRelations(db: Tx | typeof pool, project: string) {
  const { rows } = await db.query<{ first_id: string; second_id: string; relation: VenueRelation }>(
    "SELECT first_id,second_id,relation FROM project_venue_relation WHERE project=$1", [project]);
  return new Map(rows.map(({ first_id, second_id, relation }) => [venuePairKey(first_id, second_id), relation]));
}

async function venueMembers(db: Tx | typeof pool, project: string) {
  const { rows } = await db.query<{ memory: string; asset: string; raw: RawMetadata | null; overrides: RawMetadata;
    excluded: boolean; pin: boolean; state: string }>(`SELECT ma.memory,ma.asset,md.raw,pa.overrides,ma.excluded,a.state,coalesce(si.pinned,false) AS pin
    FROM memory m JOIN memory_asset ma ON ma.memory=m.id
    JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
    JOIN asset a ON a.id=ma.asset AND a.owner=pa.owner AND a.deleted_at IS NULL
    LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN selection_item si ON si.memory=ma.memory AND si.asset=ma.asset
    WHERE m.project=$1 AND m.included AND m.grouping IS DISTINCT FROM 'theme' ORDER BY m.position,ma.asset`, [project]);
  return Map.groupBy(rows.map(({ memory, asset, raw, overrides, excluded, pin, state }) => {
    const info = normalizeMetadata(raw ?? {}, overrides);
    const usable = state === "ready" && !info.placeConflict;
    return { memory, asset, excluded, pin, day: info.dateConflict ? null : info.localDate,
      googlePlaceId: usable ? info.googlePlaceId : null, placeIdentity: usable ? info.placeIdentity : null,
      label: usable ? info.label : null, place: usable ? info.venuePoint ?? info.place : null };
  }), ({ memory }) => memory);
}

export async function venuePairs(db: Tx | typeof pool, project: string, includeDecided = false) {
  const [groups, decisions, suppressed] = await Promise.all([venueMembers(db, project), bookVenueRelations(db, project),
    db.query<{ id: string }>("SELECT id FROM memory WHERE project=$1 AND venue_split_suppressed IS NOT NULL", [project])]);
  const reviewAgain = new Set(suppressed.rows.map(({ id }) => id));
  const pairs = new Map<string, Pair>();
  for (const [memory, members] of groups) {
    const candidates = new Map<string, string | null>();
    for (const { googlePlaceId, label, excluded } of members) {
      if (googlePlaceId && !excluded) candidates.set(googlePlaceId, candidates.get(googlePlaceId) || label);
    }
    const places = [...candidates].sort(([a], [b]) => a < b ? -1 : 1);
    for (const [index, [first, firstName]] of places.entries()) for (const [second, secondName] of places.slice(index + 1)) {
      const key = venuePairKey(first, second);
      const relation = decisions.get(key);
      if (!pairs.has(key) && (includeDecided || !relation || relation === "uncertain" || relation === "different" && reviewAgain.has(memory)))
        pairs.set(key, { first, second, firstName, secondName, memory, checked: Boolean(relation) });
    }
  }
  const visits = await sameDayVisits(db, project, groups);
  for (const day of Map.groupBy(visits, ({ day }) => day).values()) {
    for (const [index, left] of day.entries()) for (const right of day.slice(index + 1)) {
      if (left.trip && right.trip && left.trip !== right.trip || !left.automatic || !right.automatic) continue;
      for (const a of left.venues) for (const b of right.venues) {
        if (!a.googlePlaceId || !b.googlePlaceId || a.googlePlaceId === b.googlePlaceId ||
          a.place && b.place && distanceKm(a.place, b.place) > .25) continue;
        const key = venuePairKey(a.googlePlaceId, b.googlePlaceId);
        if (decisions.has(key) || pairs.has(key)) continue;
        pairs.set(key, { first: a.googlePlaceId, second: b.googlePlaceId, firstName: a.label ?? null, secondName: b.label ?? null,
          memory: left.id, checked: false, acrossMemories: true });
      }
    }
  }
  return includeDecided ? [...pairs.values()] : [...pairs.values()].slice(0, 160);
}

async function sameDayVisits(db: Tx | typeof pool, project: string, groups: Awaited<ReturnType<typeof venueMembers>>): Promise<Visit[]> {
  const { rows } = await db.query<{ id: string; trip: string | null; day: string; location: string; google_place_id: string | null; place_identity: string | null;
    latitude: number | null; longitude: number | null; automatic: boolean }>(`SELECT m.id,m.trip,m.start_date::text AS day,m.location,
    m.google_place_id,m.place_identity,m.latitude,m.longitude,(m.automatic_picks AND NOT m.protected AND NOT m.title_manual AND NOT m.location_confirmed
      AND NOT m.date_confirmed AND NOT m.trip_confirmed AND m.context_note='' AND m.description=''
      AND NOT EXISTS (SELECT 1 FROM selection_item WHERE memory=m.id AND pinned)
      AND NOT EXISTS (SELECT 1 FROM stack_override WHERE memory=m.id)
      AND NOT EXISTS (SELECT 1 FROM memory_asset ma JOIN asset a ON a.id=ma.asset
        JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset
        WHERE ma.memory=m.id AND (ma.provenance<>'suggested' OR ma.excluded OR ma.focal_x<>.5 OR ma.focal_y<>.5
          OR a.state<>'ready' OR a.deleted_at IS NOT NULL OR p.cover_asset=ma.asset
          OR NOT pa.included OR pa.board_position IS NOT NULL))) AS automatic
    FROM memory m JOIN project p ON p.id=m.project WHERE m.project=$1 AND m.included AND m.start_date IS NOT NULL
      AND (m.end_date IS NULL OR m.end_date=m.start_date) ORDER BY m.position,m.id`, [project]);
  return rows.flatMap(({ id, trip, day, location, google_place_id, place_identity, latitude, longitude, automatic }) => {
    const members = groups.get(id);
    if (!members?.length || members.some((member) => !member.excluded && member.day && member.day !== day)) return [];
    const venues: Venue[] = members.filter((member) => !member.excluded && (venueIdentity(member) || member.label));
    if (google_place_id || place_identity || location && latitude !== null && longitude !== null)
      venues.push({ googlePlaceId: google_place_id, placeIdentity: place_identity, label: location, place: point(latitude, longitude, true) });
    return venues.length ? [{ id, trip, day, automatic, venues, members }] : [];
  });
}

async function combineVisits(tx: Tx, project: string, groups: Awaited<ReturnType<typeof venueMembers>>, decisions: ReadonlyMap<string, VenueRelation>) {
  const visits = await sameDayVisits(tx, project, groups);
  const used = new Set<string>();
  const changes: { target: Visit; source: Visit }[] = [];
  for (const day of Map.groupBy(visits, ({ day }) => day).values()) {
    const ordered = [...day].sort((a, b) => Number(a.automatic) - Number(b.automatic) || Number(!a.trip) - Number(!b.trip)
      || b.members.length - a.members.length);
    for (const target of ordered) {
      if (!target.automatic || used.has(target.id)) continue;
      const combinedPlaces = [...target.venues];
      for (const source of ordered) {
        if (source === target || !source.automatic || used.has(source.id) || source.trip && source.trip !== target.trip) continue;
        const compatible = combinedPlaces.every((a) => source.venues.every((b) =>
          (venueIdentity(a) && venueIdentity(b) || a.place && b.place) && compareVenues(a, b, decisions) === "same"));
        if (!compatible) continue;
        changes.push({ target, source });
        combinedPlaces.push(...source.venues);
        used.add(source.id);
      }
      used.add(target.id);
    }
  }
  if (!changes.length) return null;
  const affected = [...new Map(changes.flatMap(({ target, source }) => [target, source]).map((visit) => [visit.id, visit])).values()];
  const before = await captureBoardChange(tx, project, affected.map(({ id }) => id), affected.flatMap(({ members }) => members.map(({ asset }) => asset)));
  before.venueMerge = changes.map(({ source }) => source.id);
  for (const { target, source } of changes) {
    await tx.query("UPDATE memory SET hero=NULL,included=false,revision=revision+1,membership_revision=membership_revision+1 WHERE id=$1", [source.id]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1", [source.id]);
    await tx.query("UPDATE memory_asset SET memory=$2 WHERE memory=$1", [source.id, target.id]);
    await tx.query(`UPDATE clustering_exception SET suggestion=CASE WHEN suggestion=$1 THEN $2 ELSE suggestion END,
      resolution=CASE WHEN resolution->>'memory'=$1::text THEN jsonb_set(resolution,'{memory}',to_jsonb($2::text)) ELSE resolution END
      WHERE project=$3 AND asset=ANY($4::uuid[]) AND (suggestion=$1 OR resolution->>'memory'=$1::text)`,
    [source.id, target.id, project, source.members.map(({ asset }) => asset)]);
    await tx.query(`UPDATE memory SET revision=revision+1,membership_revision=membership_revision+1,
      refresh_picks_at=CASE WHEN automatic_picks THEN now() ELSE refresh_picks_at END WHERE id=$1`, [target.id]);
  }
  return { before, count: changes.length, target: changes[0].target.id };
}

export function partitionVenues<T extends Member>(members: T[], decisions: ReadonlyMap<string, VenueRelation>) {
  const known = members.filter((member) => !member.excluded && (venueIdentity(member) || member.label));
  const unknown = members.filter((member) => member.excluded || !venueIdentity(member) && !member.label);
  const component = new Map(known.map((member) => [member.asset, member.asset]));
  const root = (id: string) => {
    while (component.get(id) !== id) id = component.get(id)!;
    return id;
  };
  for (const [index, a] of known.entries()) for (const b of known.slice(index + 1)) {
    if (compareVenues(a, b, decisions) === "same") component.set(root(b.asset), root(a.asset));
  }
  const aliases = [...Map.groupBy(known, ({ asset }) => root(asset)).values()];
  const conflict = (left: T[], right: T[]) =>
    left.some((a) => right.some((b) => compareVenues(a, b, decisions) === "different"));
  if (aliases.some((group) => conflict(group, group))) return null;
  const ranked = aliases.map((photos) => ({ photos, conflicts: aliases.filter((other) => conflict(photos, other)).length,
    key: photos.map((photo) => venueIdentity(photo) ?? photo.label ?? photo.asset).sort()[0] }))
    .sort((a, b) => b.conflicts - a.conflicts || a.key.localeCompare(b.key));
  const groups: T[][] = [];
  for (const { photos } of ranked) {
    const compatible = groups.find((group) => !conflict(photos, group));
    if (compatible) compatible.push(...photos);
    else groups.push([...photos]);
  }
  return groups.length > 1 ? { groups, unknown } : null;
}

export async function queueVenueReconciliation(tx: Tx, project: string) {
  await tx.query("UPDATE project SET reconcile_venues_at=coalesce(reconcile_venues_at,now()) WHERE id=$1 AND pipeline_version=1 AND NOT library_import", [project]);
}

export async function checkVenueMove(tx: Tx, project: string, memory: string, assets: string[]) {
  const [{ rows }, relations] = await Promise.all([
    tx.query<{ asset: string; overrides: RawMetadata; raw: RawMetadata | null }>(`SELECT pa.asset,pa.overrides,md.raw
      FROM project_asset pa LEFT JOIN asset_metadata md ON md.asset=pa.asset
      LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset AND NOT ma.excluded
      WHERE pa.project=$1 AND pa.included AND (ma.memory=$2 OR pa.asset=ANY($3::uuid[]))`, [project, memory, assets]),
    bookVenueRelations(tx, project),
  ]);
  const incoming = new Set(assets);
  const venues = rows.map(({ asset, raw, overrides }) => ({ asset, ...normalizeMetadata(raw ?? {}, overrides) }))
    .filter(({ placeConflict }) => !placeConflict);
  const held = venues.filter(({ asset }) => !incoming.has(asset));
  if (venues.some((photo) => incoming.has(photo.asset) && held.some((peer) => compareVenues(photo, peer, relations) === "different"))) {
    throw new BookError("MEMORY_PLACE_CONFLICT", "These photos have a different saved place. Move them between memories to keep that place in the trip.", 409);
  }
}

export async function reconcileBookVenues(tx: Tx, project: string) {
  if ((await tx.query("SELECT 1 FROM project WHERE id=$1 AND pipeline_version=2", [project])).rowCount) return { split: 0, merged: 0 };
  const [groups, decisions] = await Promise.all([venueMembers(tx, project), bookVenueRelations(tx, project)]);
  let split = 0;
  let before: BoardBefore | undefined;
  const created: string[] = [];
  const trips: string[] = [];
  const sources: NonNullable<BoardBefore["venueSplit"]>["sources"] = [];
  for (const [memory, members] of groups) {
    const plan = partitionVenues(members, decisions);
    if (!plan) continue;
    const { rows: [source] } = await tx.query<Omit<NonNullable<BoardBefore["venueSplit"]>["sources"][number], "fingerprint"> &
      { position: number; hero: string | null; pick_count: number; had_picks: boolean;
      automatic_picks: boolean; selection_accepted: boolean; included: boolean; location_confirmed: boolean; venue_split_suppressed: string | null;
      google_place_id: string | null; place_identity: string | null; latitude: number | null; longitude: number | null }>(`SELECT trip,position,hero,automatic_picks,
      id,grouping,start_date::text,end_date::text,place_regions,automatic_title_attempted,pick_count,selection_accepted,venue_split_suppressed,
      EXISTS(SELECT 1 FROM selection_item WHERE memory=$1) AS had_picks,
      included,location_confirmed,location,google_place_id,place_identity,latitude,longitude FROM memory WHERE id=$1 AND project=$2 FOR UPDATE`, [memory, project]);
    if (!source) continue;
    const fingerprint = createHash("sha256").update(JSON.stringify(members.map((photo) => [photo.asset, venueIdentity(photo), photo.label, photo.place, photo.excluded]))).digest("hex");
    if (source.venue_split_suppressed === fingerprint) continue;
    const confirmed = { googlePlaceId: source.google_place_id, placeIdentity: source.place_identity, label: source.location,
      place: point(source.latitude, source.longitude, true) };
    const byDate = (group: Member[]) => group.flatMap(({ day }) => day ?? []).sort()[0] ?? "";
    const { groups: venues, unknown } = plan;
    const primary = source.location_confirmed
      ? venues.find((group) => group.some((photo) => compareVenues(photo, confirmed, decisions) === "same"))
      : venues.find((group) => group.some(({ asset }) => asset === source.hero)) ??
        [...venues].sort((a, b) => b.length - a.length || byDate(a).localeCompare(byDate(b)))[0];
    if (!primary) continue;
    const destinations = new Map(venues.flatMap((group) => group.map(({ asset }) => [asset, group] as const)));
    for (const { asset } of unknown) destinations.set(asset, primary);
    const { rows: stacks } = await tx.query<{ left_asset: string; right_asset: string; together: boolean }>(
      "SELECT left_asset,right_asset,together FROM stack_override WHERE memory=$1", [memory]);
    const destination = (asset: string) => destinations.get(asset) ?? primary;
    if (stacks.some(({ left_asset, right_asset, together }) => together && destination(left_asset) !== destination(right_asset))) continue;
    const allAssets = (await tx.query<{ asset: string }>("SELECT asset FROM memory_asset WHERE memory=$1", [memory])).rows.map(({ asset }) => asset);
    const snapshot = await captureBoardChange(tx, project, [memory], allAssets);
    if (!before) before = snapshot;
    else {
      before.memories.push(...snapshot.memories);
      before.items.push(...snapshot.items);
      before.picks.push(...snapshot.picks);
      before.stacks.push(...snapshot.stacks);
      before.exceptions.push(...snapshot.exceptions);
      before.photos.push(...snapshot.photos);
    }
    const { id, grouping, location, start_date, end_date, place_regions, automatic_title_attempted } = source;
    sources.push({ id, trip: source.trip, grouping, location, start_date, end_date, place_regions, automatic_title_attempted, fingerprint });
    const trip = source.trip ?? await newTrip(tx, project, "Photo trip", "place");
    if (!source.trip) trips.push(trip);
    const siblings = venues.filter((group) => group !== primary).sort((a, b) => byDate(a).localeCompare(byDate(b)));
    await tx.query("UPDATE memory SET position=position+$3 WHERE project=$1 AND position>$2",
      [project, source.position, siblings.length]);
    const ids = new Map<Member[], string>([[primary, memory]]);
    for (const [index, group] of siblings.entries()) {
      const target = await newMemory(tx, project, undefined, trip, "place");
      created.push(target);
      ids.set(group, target);
      await tx.query("UPDATE memory SET position=$2,pick_count=$3 WHERE id=$1", [target, source.position + index + 1, source.pick_count]);
    }
    await tx.query("DELETE FROM stack_override WHERE memory=$1", [memory]);
    for (const [group, target] of ids) {
      const retained = target === memory;
      const photos = retained ? [...group, ...unknown] : group;
      if (!retained) {
        await tx.query("UPDATE memory_asset SET memory=$2 WHERE memory=$1 AND asset=ANY($3::uuid[])", [memory, target, photos.map(({ asset }) => asset)]);
        await tx.query(`UPDATE clustering_exception SET suggestion=CASE WHEN suggestion=$4 THEN $3 ELSE suggestion END,
          resolution=CASE WHEN resolution->>'memory'=$4::text THEN jsonb_set(resolution,'{memory}',to_jsonb($3::text)) ELSE resolution END
          WHERE project=$1 AND asset=ANY($2::uuid[])`, [project, photos.map(({ asset }) => asset), target, memory]);
      }
      const days = photos.flatMap(({ day }) => day ?? []).sort();
      await tx.query(`UPDATE memory SET trip=$2,
        start_date=CASE WHEN date_confirmed THEN start_date ELSE $3 END,
        end_date=CASE WHEN date_confirmed THEN end_date ELSE $4 END,
        location=CASE WHEN location_confirmed THEN location ELSE '' END,place_regions='[]',
        grouping='place', automatic_title_attempted=true,venue_split_suppressed=NULL,
        automatic_picks=$5 OR ($7 AND NOT EXISTS(SELECT 1 FROM selection_item WHERE memory=$1)),
        hero=coalesce((SELECT asset FROM selection_item WHERE memory=$1 AND asset=$6),
          (SELECT asset FROM selection_item WHERE memory=$1 ORDER BY position LIMIT 1)),
        selection_accepted=$8 OR EXISTS(SELECT 1 FROM selection_item WHERE memory=$1),
        refresh_picks_at=now(),revision=revision+1,membership_revision=membership_revision+1,selection_revision=selection_revision+1
        WHERE id=$1`, [target, trip, days[0] ?? null, days.at(-1) ?? null, source.automatic_picks, source.hero,
        !retained && source.had_picks, source.selection_accepted && !source.automatic_picks]);
    }
    for (const { left_asset, right_asset, together } of stacks) {
      const group = destination(left_asset);
      if (group !== destination(right_asset)) continue;
      await tx.query("INSERT INTO stack_override(memory,left_asset,right_asset,together) VALUES ($1,$2,$3,$4)",
        [ids.get(group), left_asset, right_asset, together]);
    }
    split += siblings.length;
  }
  const combined = split ? null : await combineVisits(tx, project, groups, decisions);
  const merged = combined?.count ?? 0;
  const { rows: [book] } = await tx.query<{ owner: string; revision: number }>(`UPDATE project
    SET reconcile_venues_at=CASE WHEN $3 THEN now() ELSE NULL END,
    revision=revision+CASE WHEN $2 THEN 1 ELSE 0 END,updated_at=CASE WHEN $2 THEN now() ELSE updated_at END
    WHERE id=$1 RETURNING owner,revision`, [project, split + merged > 0, split > 0]);
  if (combined) before = combined.before;
  if (!before) return { split, merged };
  if (split) before.venueSplit = { created, trips, sources };
  const undo = randomUUID();
  await saveBoardChange(tx, book.owner, project, before, { change: undo, revision: book.revision,
    memory: combined?.target ?? sources[0].id, message: merged ? "Memories combined by place." : "Memories separated by place." });
  return { split, merged, undo };
}

export async function latestVenueChange(owner: string, project: string) {
  return (await pool.query<{ id: string; merged: boolean }>(`SELECT c.id,c.before_state ? 'venueMerge' AS merged
    FROM board_change c JOIN project p ON p.id=c.project AND p.revision=c.after_revision
    WHERE c.project=$1 AND c.owner=$2 AND NOT c.undone AND (c.before_state ? 'venueSplit' OR c.before_state ? 'venueMerge')
    ORDER BY c.created_at DESC LIMIT 1`, [project, owner])).rows[0];
}

export async function saveVenueDecisions(owner: string, project: string, input: z.infer<typeof venueDecisions>) {
  return transaction(async (tx) => {
    if (!(await tx.query("SELECT 1 FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=1 AND NOT library_import AND archived_at IS NULL FOR UPDATE",
      [project, owner])).rowCount) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
    const available = new Map((await venuePairs(tx, project, input.some(({ reviewed }) => reviewed))).map((pair) => [venuePairKey(pair.first, pair.second), pair]));
    for (const { first, second, relation, reviewed } of input) {
      const key = venuePairKey(first, second);
      const pair = available.get(key);
      if (!pair) {
        if (reviewed) throw new BookError("VENUES_CHANGED", "These places changed. Open the memories to check them again.", 409);
        continue;
      }
      if (pair.checked && !reviewed) continue;
      const [left, right] = JSON.parse(key) as [string, string];
      await tx.query(`INSERT INTO project_venue_relation(project,first_id,second_id,relation,reviewed) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT(project,first_id,second_id) DO UPDATE SET relation=excluded.relation,reviewed=excluded.reviewed
        WHERE excluded.reviewed OR NOT project_venue_relation.reviewed`, [project, left, right, relation, reviewed ?? false]);
      if (reviewed) await tx.query("UPDATE memory SET venue_split_suppressed=NULL WHERE id=$1 AND project=$2", [pair.memory, project]);
    }
    return { ...await reconcileBookVenues(tx, project), pairs: await venuePairs(tx, project) };
  });
}

export async function reconcilePendingVenues() {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM project WHERE pipeline_version=1 AND reconcile_venues_at<=now() AND archived_at IS NULL
    ORDER BY reconcile_venues_at,id LIMIT 4`);
  for (const { id } of rows) await transaction(async (tx) => {
    if ((await tx.query("SELECT 1 FROM project WHERE id=$1 AND reconcile_venues_at<=now() AND archived_at IS NULL FOR UPDATE", [id])).rowCount)
      await reconcileBookVenues(tx, id);
  });
}
