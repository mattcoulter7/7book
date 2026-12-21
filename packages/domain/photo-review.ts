import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { embeddingSpace, lock } from "@7book/ai";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type RawMetadata } from "@7book/clustering/metadata";
import { BookError, id, revision } from "@7book/contracts";
import { fullCrop, rotationSuggestion, type PhotoTransform } from "@7book/contracts/photo-edit";
import { pool, transaction, type Tx } from "@7book/db";
import { similarity } from "@7book/selection";
import { correctPhotos, undoPhotoCorrection, updateGallery } from "./account-gallery";
import { editBoard } from "./board";
import { captureBoardChange, saveBoardChange } from "./board-history";
import { lockProject, movePhotos, touchBook } from "./memories";
import { calendarApplies, destinationNames, independentLocation, memoryDestinations, memoryEvidence, nearbyCapture,
  orderMemories, type MemoryPosition } from "./memory-order";
import { matchPersonalPlaces, readPersonalPlaces, type PersonalPlaceMatch } from "./personal-places";
import { placesAtPin, searchGeoapify, usesGeoapify } from "./geoapify";
import { searchPhotoPlaces } from "./photo-place";
import { editPhoto } from "./photo-edit";
import { readReviewWarnings } from "./books";
import { compareVenues } from "@7book/clustering/venue";
import { bookVenueRelations } from "./memory-venues";
import type { SavedPlace } from "@7book/contracts/saved-place";

const dayMs = 86_400_000;
type Place = { latitude: number; longitude: number };
type PlaceCorrection = Partial<Place> & { placeLabel: string; googlePlaceId?: string; placeDetails?: SavedPlace };
export type PlaceLookup = { text?: string; near?: Place; atPin?: boolean; referencePin?: boolean };
type ReviewChange = { kind: "place"; value: PlaceCorrection; lookup?: PlaceLookup }
  | { kind: "date"; value: { day: string } | { capture: string } }
  | { kind: "rotation"; value: { revision: number; turn: 90 | 180 | 270 } }
  | { kind: "move"; value: { memory: string } }
  | { kind: "exception"; value: { reason: string } };
export const automaticSuggestionTypes = ["gps", "text", "similar", "version", "memory", "place", "calendar", "date", "rotation", "move"] as const;
export const suggestionTypes = [...automaticSuggestionTypes, "placeConflict", "exception"] as const;
type AutomaticType = typeof automaticSuggestionTypes[number];
type SuggestionType = typeof suggestionTypes[number];
export type ReviewCard = { type: SuggestionType; key: string; asset: string; title: string; evidence: string; references: string[];
  change: ReviewChange; lookupKey?: string; guard?: string; affected?: number; rejectedVenues?: string[]; alternatives: number; thumbnail: boolean; memory: string | null; repairable?: boolean;
  choices?: PlaceChoice[] };
type PlaceChoice = { key: string; type: SuggestionType; label: string; point?: Place; venue?: SavedPlaceOption; guard?: string;
  evidence: string; references: string[]; sources?: SuggestionType[]; googlePlaceId?: string };

type Row = {
  asset: string; state: string; thumb: boolean; raw: RawMetadata; overrides: RawMetadata; memory: string | null;
  trip: string | null; grouping: string | null; memory_included: boolean;
  location: string; latitude: number | null; longitude: number | null; memory_place_id: string | null;
  rating: Record<string, unknown> | null; vector: string | null; calendar: string | null; calendar_state: string | null;
  calendar_latitude: number | null; calendar_longitude: number | null; calendar_source: "personal" | "geoapify" | null; dismissals: string[];
  visual_revision: number; stack: string | null; split: string[];
  original_missing: boolean;
  can_rotate: boolean;
  embed_checksum: string | null;
  picked: boolean; spread_picked: boolean;
};

export type ReviewUndo = { kind: "correction" | "board" | "rotation"; change: string };
export const reviewKey = z.string().regex(/^[0-9a-f]{64}$/u);

function samePlace(left: ReviewChange, right: ReviewChange) {
  if (left.kind !== "place" || right.kind !== "place" || left.lookup || right.lookup) return false;
  if (left.value.googlePlaceId || right.value.googlePlaceId) {
    return Boolean(left.value.googlePlaceId && left.value.googlePlaceId === right.value.googlePlaceId);
  }
  const name = (label: string) => label.trim().normalize("NFC").toLocaleLowerCase();
  const a = name(left.value.placeLabel);
  const b = name(right.value.placeLabel);
  if (a && b && a !== b) return false;
  if ("latitude" in left.value && "latitude" in right.value) {
    return distanceKm(left.value as Place, right.value as Place) <= (a && b ? .10 : .035);
  }
  return Boolean(a && a === b);
}

const venuePrefix = (key: string) => "venue:" + key + ":";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export type SavedPlaceOption = { id: string; label: string; address: string; point: Place; source: "geoapify" | "personal";
  regions?: string[]; specific?: boolean; cameraDistanceMeters?: number };
function lookupKey({ text, near, atPin }: PlaceLookup) {
  return hash(["geoapify-v1", atPin && near ? null : text?.normalize("NFC").trim(),
    near?.latitude.toFixed(6), near?.longitude.toFixed(6), Boolean(atPin)]);
}
function savedOptions(rows: (Awaited<ReturnType<typeof searchGeoapify>>[number] | PersonalPlaceMatch)[], request: PlaceLookup): SavedPlaceOption[] {
  return rows.map((row) => ({ id: [row.source, row.latitude, row.longitude, row.placeLabel].join(":"),
    label: row.placeLabel, address: row.detail ?? "", source: row.source,
    point: { latitude: row.latitude, longitude: row.longitude },
    regions: row.regions, specific: row.specific,
    cameraDistanceMeters: request.near ? Math.round(distanceKm(row, request.near) * 1000) : undefined }));
}
type Candidate = ReviewCard & { checksum?: string | null; confidence: number; targets: string[]; fromPhoto?: boolean; conflictingCapturePins?: Place[]; conflictOnly?: boolean; personalAvailable?: boolean };

const placeWords = (label: string) => label.normalize("NFKD").toLowerCase()
  .replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const matchesText = (name: string, text: string) => Boolean(placeWords(text) && (" " + placeWords(name) + " ").includes(" " + placeWords(text) + " "));

async function savedPlaceOptions(db: Tx | typeof pool, owner: string, cards: Candidate[]) {
  const lookups = new Map(cards.flatMap((card) => card.lookupKey && card.change.kind === "place" && card.change.lookup
    ? [[card.lookupKey, card.change.lookup] as const] : []));
  const keys = [...lookups.keys()];
  const { rows } = keys.length ? await db.query<{ key: string; results: SavedPlaceOption[] }>(
    "SELECT key,results FROM photo_review_lookup WHERE key=ANY($1::text[]) AND results IS NOT NULL", [keys]) : { rows: [] };
  const external = new Map(rows.map(({ key, results }) => [key, results]));
  const catalog = keys.length ? await readPersonalPlaces(owner, db) : [];
  const options: Record<string, SavedPlaceOption[]> = {};
  for (const [key, request] of lookups) {
    const personal = savedOptions(matchPersonalPlaces(catalog, request.text, request.near, Boolean(request.near)), request);
    const found = external.get(key);
    if (personal.length || found) options[key] = [...personal, ...(found ?? []).filter((result) =>
      !personal.some((saved) => placeWords(saved.label) === placeWords(result.label) && distanceKm(saved.point, result.point) <= .035))];
  }
  return { options, pending: keys.length - Object.keys(options).length };
}

function placeDisagreement(cards: Candidate[], options: Record<string, SavedPlaceOption[]>) {
  const places = cards.filter((card) => card.change.kind === "place" && card.confidence >= .66);
  const choices = places.flatMap((card): PlaceChoice[] => {
    if (card.change.kind !== "place") return [];
    const { value, lookup } = card.change;
    const venue = card.lookupKey ? options[card.lookupKey]?.find(({ id, label }) =>
      !card.rejectedVenues?.includes(id) && (!lookup?.text || matchesText(label, lookup.text))) : undefined;
    if (lookup && !venue) return [];
    const point = venue?.point ?? value.placeDetails ?? (value.latitude !== undefined && value.longitude !== undefined
      ? { latitude: value.latitude, longitude: value.longitude } : undefined);
    const label = venue?.label || value.placeLabel;
    if (!label && !point) return [];
    return [{ key: card.key, guard: card.guard, type: card.type, label: label || card.title, point, venue, googlePlaceId: venue ? undefined : value.googlePlaceId,
      evidence: card.evidence, references: card.references }];
  });
  const sameDestination = (a: PlaceChoice, b: PlaceChoice) => {
    if (a.googlePlaceId && a.googlePlaceId === b.googlePlaceId) return true;
    const name = placeWords(a.label);
    if (!name || name !== placeWords(b.label) || a.label.startsWith("Use this ")) return false;
    // A point in a reserve or locality can be kilometres from its named map marker.
    return !a.point || !b.point || distanceKm(a.point, b.point) <= 10;
  };
  const disagree = (a: PlaceChoice, b: PlaceChoice) => {
    if (a === b || sameDestination(a, b)) return false;
    if (!a.point || !b.point) return !a.label.startsWith("Use this ") && !b.label.startsWith("Use this ") &&
      !a.label.startsWith("Name unavailable") && !b.label.startsWith("Name unavailable");
    const coarse = a.venue?.specific === false || b.venue?.specific === false;
    return distanceKm(a.point, b.point) > (coarse ? 2 : .12);
  };
  const pending = places.length > 1 && places.some((card) => card.lookupKey && !Object.hasOwn(options, card.lookupKey));
  const grouped: PlaceChoice[][] = [];
  for (const choice of choices) {
    const group = grouped.find((items) => items.every((other) => sameDestination(choice, other)));
    if (group) group.push(choice);
    else grouped.push([choice]);
  }
  const conflicts = grouped.filter((group) => grouped.some((other) =>
    group !== other && group.every((choice) => other.every((alternative) => disagree(choice, alternative)))));
  if (!conflicts.length) return { pending, conflict: undefined };
  const distinct = conflicts.map((group) => {
    const primary = group.find(({ venue }) => venue) ?? group[0];
    return { ...primary, sources: [...new Set(group.map(({ type }) => type))],
      references: [...new Set(group.flatMap(({ references }) => references))] };
  });
  const first = places[0];
  const conflict: Candidate = { ...first, type: "placeConflict", key: hash(["place-conflict", distinct.map(({ key, venue }) => [key, venue?.id]).sort()]),
    title: "Places disagree", evidence: "These suggestions point to different places. Choose the place that fits this photo.",
    choices: distinct, references: [...new Set(distinct.flatMap(({ references }) => references))].slice(0, 4), confidence: 1.1,
    change: { kind: "exception", value: { reason: "Places disagree" } }, lookupKey: undefined, affected: 1, targets: [first.asset] };
  return { pending, conflict };
}

async function savedReferenceNames(db: Tx | typeof pool, owner: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const { rows } = await db.query<{ id: string; label: string }>(`SELECT DISTINCT id,label FROM (
    SELECT pa.overrides->>'googlePlaceId' AS id,pa.overrides->>'placeLabel' AS label FROM project_asset pa
    JOIN project p ON p.id=pa.project AND p.archived_at IS NULL WHERE pa.owner=$1 AND pa.included
    UNION ALL SELECT md.corrections->>'googlePlaceId',md.corrections->>'placeLabel' FROM asset_metadata md
    JOIN asset a ON a.id=md.asset AND a.owner=$1 AND a.deleted_at IS NULL
    UNION ALL SELECT m.google_place_id,m.location FROM memory m JOIN project p ON p.id=m.project AND p.owner=$1
    WHERE m.location_confirmed AND p.archived_at IS NULL
  ) names WHERE id=ANY($2::text[]) AND btrim(label)<>'' ORDER BY label`, [owner, ids]);
  return new Map([...Map.groupBy(rows, ({ id }) => id)].flatMap(([id, names]) =>
    new Set(names.map(({ label }) => placeWords(label))).size === 1 ? [[id, names[0].label] as const] : []));
}

async function candidates(db: Tx | typeof pool, owner: string, project: string, focus?: string, onlyPicked = false) {
  const { rows } = await db.query<Row>(`SELECT pa.asset,a.state,ma.stack,a.visual_revision,
    ARRAY(SELECT CASE WHEN so.left_asset=a.id THEN so.right_asset ELSE so.left_asset END FROM stack_override so
      WHERE so.memory=ma.memory AND NOT so.together AND a.id IN (so.left_asset,so.right_asset)) AS split,a.original_missing,
    (selected.asset IS NOT NULL AND m.included AND m.selection_accepted AND NOT ma.excluded) AS spread_picked,
    ((selected.asset IS NOT NULL AND m.included AND m.selection_accepted AND NOT ma.excluded)
      OR (p.include_cover AND p.cover_asset IS NOT NULL AND p.cover_asset=a.id)) AS picked,thumb.asset IS NOT NULL AS thumb,
    coalesce(md.raw,'{}') AS raw,pa.overrides,ma.memory,m.trip,m.grouping,m.included AS memory_included,
    CASE WHEN m.location_confirmed THEN m.location ELSE '' END AS location,
    CASE WHEN m.location_confirmed THEN m.latitude END AS latitude,
    CASE WHEN m.location_confirmed THEN m.longitude END AS longitude,
    CASE WHEN m.location_confirmed THEN m.google_place_id END AS memory_place_id,
    ar.result AS rating,e.embedding::text AS vector,c.name AS calendar,c.state AS calendar_state,d.checksum AS embed_checksum,
    (NOT a.original_missing AND a.processing_canceled_at IS NULL) AS can_rotate,
    c.latitude AS calendar_latitude,c.longitude AS calendar_longitude,c.lookup_source AS calendar_source,
    ARRAY(SELECT suggestion FROM photo_review_dismissal WHERE project=pa.project AND asset=a.id) AS dismissals
    FROM project_asset pa JOIN project p ON p.id=pa.project AND p.archived_at IS NULL AND NOT p.library_import
    JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL
    LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN memory_asset ma ON ma.asset=a.id AND ma.project=p.id
    LEFT JOIN memory m ON m.id=ma.memory
    LEFT JOIN selection_item selected ON selected.memory=m.id AND selected.asset=a.id
    LEFT JOIN asset_derivative thumb ON thumb.asset=a.id AND thumb.purpose='thumb' AND thumb.preprocess_version=$3
    LEFT JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3
    LEFT JOIN asset_embedding e ON e.asset=a.id AND e.space=$4 AND e.preprocess_version=$3 AND e.input_checksum=d.checksum
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND input_checksum=d.checksum AND result ? 'score'
      ORDER BY created_at DESC LIMIT 1) ar ON true
    LEFT JOIN google_calendar_photo_place c ON c.asset=a.id AND c.owner=a.owner AND c.state IN ('matched','suggested')
    WHERE pa.owner=$1 AND p.owner=$1 AND p.id=$2 AND pa.included
    ORDER BY pa.imported_at DESC,a.id`, [owner, project, lock.preprocessingVersion, embeddingSpace]);
  const photos = rows.map((row) => {
    const metadata = normalizeMetadata(row.raw, row.overrides);
    const day = metadata.localDate ? Date.parse(metadata.localDate) / dayMs : null;
    // Older Google IDs were saved by explicitly choosing a Google result. Older
    // labels or pins alone may have come from a copied suggestion.
    return { ...row, metadata, day, anchor: !metadata.placeConflict && (independentLocation(row.raw, row.overrides)
      || metadata.placeEvidence === "confirmed" || Boolean(metadata.googlePlaceId && !metadata.placeEvidence)) };
  });
  const independentPlaces = usesGeoapify();
  const unnamedReferences = [...new Set(photos.flatMap(({ metadata, memory_place_id, location }) => [
    ...(!metadata.label && metadata.googlePlaceId ? [metadata.googlePlaceId] : []),
    ...(!location && memory_place_id ? [memory_place_id] : []),
  ]))];
  const referenceNames = await savedReferenceNames(db, owner, unnamedReferences);
  const thumbnails = new Set(photos.filter(({ thumb }) => thumb).map(({ asset }) => asset));
  const venueRelations = await bookVenueRelations(db, project);
  const memories = Map.groupBy(photos.filter((photo) => photo.memory), (photo) => photo.memory);
  const pinKey = ({ latitude, longitude }: Place) => `${latitude.toFixed(6)}:${longitude.toFixed(6)}`;
  const pins = Map.groupBy(photos.filter(({ metadata }) => metadata.place && !metadata.placeConflict),
    ({ metadata }) => pinKey(metadata.place!));
  const byDay = Map.groupBy(photos.filter((photo) => photo.day !== null && photo.state === "ready"), (photo) => photo.day);
  const byTrip = Map.groupBy(photos.filter((photo) => photo.trip && photo.memory && photo.memory_included && photo.grouping !== "theme"), (photo) => photo.trip);
  const variants = Map.groupBy(photos.flatMap((photo) => photo.metadata.variantKeys.map((key) => ({ key, photo }))), ({ key }) => key);
  const stacks = Map.groupBy(photos.filter((photo) => photo.memory && photo.stack), (photo) => photo.memory + ":" + photo.stack);
  const vectorCache = new Map<string, number[]>();
  function vector(photo: typeof photos[number]) {
    const known = vectorCache.get(photo.asset);
    if (known) return known;
    const values = JSON.parse(photo.vector!) as number[];
    vectorCache.set(photo.asset, values);
    return values;
  }
  const cards: Candidate[] = [];
  for (const photo of photos) {
    if (focus && photo.asset !== focus || onlyPicked && !photo.picked) continue;
    const { asset, memory, metadata } = photo;
    const automaticPlace = independentPlaces && metadata.label
      ? automaticSuggestionTypes.find((type) => type === metadata.automaticPlaceSource) : undefined;
    const members = stacks.get(memory + ":" + photo.stack) ?? [];
    const siblings = new Set([...members,
      ...metadata.variantKeys.flatMap((key) => (variants.get(key) ?? []).map(({ photo }) => photo))]);
    siblings.delete(photo);
    const stack = [...siblings].filter((peer) => peer.state === "ready" && !photo.split.includes(peer.asset)
      && !members.some((member) => member.split.includes(peer.asset)));
    const proposals: (Candidate & { support: Map<string, number> })[] = [];
    const add = (confidence: number, change: ReviewChange, title: string, evidence: string, references: string[] = [], type: SuggestionType = change.kind) => {
      const identity = change.kind === "rotation" ? [change.kind, change.value.turn, photo.embed_checksum]
        : change.kind === "place" && change.value.googlePlaceId ? [change.kind, change.value.googlePlaceId]
          : change.kind === "place" && change.lookup ? [change.kind, change.value, change.lookup] : [change.kind, change.value];
      const legacyKey = hash(identity);
      const distinguishSource = independentPlaces && change.kind === "place" && ["memory", "version", "similar", "text"].includes(type);
      const key = distinguishSource ? hash([type, identity]) : legacyKey;
      if (key !== legacyKey && photo.dismissals.includes(legacyKey)) return;
      if (change.kind === "rotation" &&
        photo.dismissals.includes(createHash("sha256").update(JSON.stringify([change.kind, change.value])).digest("hex"))) return;
      const existing = proposals.findIndex((item) => item.key === key);
      const support = proposals[existing]?.support ?? new Map<string, number>();
      for (const reference of references) support.set(reference, Math.max(support.get(reference) ?? 0, confidence));
      if (existing >= 0 && proposals[existing].confidence >= confidence) return;
      const related = change.kind === "place" ? stack.filter((peer) => {
        if (!independentLocation(peer.raw, peer.overrides)) return false;
        if (independentPlaces && (peer.rating?.venueText || peer.calendar)) return false;
        if (!peer.metadata.place || peer.metadata.placeConflict) return true;
        return metadata.place && !metadata.placeConflict && distanceKm(metadata.place, peer.metadata.place) <= .035 &&
          (change.value.latitude === undefined || distanceKm(change.value as Place, peer.metadata.place) <= .035);
      }) : change.kind === "date" ? stack.filter((peer) => peer.metadata.dateSource !== "Your correction" &&
        (!peer.metadata.localDate || peer.metadata.dateConflict ||
          !peer.metadata.localDateTime && peer.metadata.localDate === metadata.localDate ||
          "capture" in change.value && peer.metadata.localDateTime === metadata.localDateTime)) : [];
      const samePin = type === "gps" && metadata.place && !metadata.placeConflict ? (pins.get(pinKey(metadata.place)) ?? []).filter((peer) =>
        peer !== photo && peer.state === "ready" && peer.anchor && !peer.metadata.label && !peer.metadata.googlePlaceId
        && peer.metadata.placeSource !== "Your correction" && !peer.rating?.venueText && !peer.calendar) : [];
      const affected = [...new Set([photo, ...related, ...samePin])];
      const targets = affected.map((peer) => peer.asset).sort();
      const guard = change.kind === "date" || change.kind === "place" ? hash([key, change.value, targets, affected
        .sort((a, b) => a.asset.localeCompare(b.asset))
        .map(({ metadata: info }) => change.kind === "place" ? [info.place, info.label, info.googlePlaceId, info.placeConflict]
          : [info.localDate, info.localDateTime, info.dateRange, info.dateConflict, info.dateSource])]) : undefined;
      const rejectedVenues = change.kind === "place" && change.lookup ? photo.dismissals
        .filter((value) => value.startsWith(venuePrefix(key))).map((value) => value.slice(venuePrefix(key).length)) : undefined;
      const card = { type, key, asset, checksum: change.kind === "rotation" ? photo.embed_checksum : undefined,
        conflictOnly: Boolean(automaticPlace && change.kind === "place"),
        lookupKey: change.kind === "place" && change.lookup && usesGeoapify() ? lookupKey(change.lookup) : undefined, title, evidence, references: [], support, change, confidence, targets, guard, rejectedVenues, affected: targets.length,
        fromPhoto: change.kind === "place" && references.length > 0,
        conflictingCapturePins: change.kind === "place" && metadata.placeConflict ? metadata.places : undefined,
        alternatives: 0, thumbnail: photo.thumb, memory,
        repairable: change.kind === "exception" && photo.original_missing && photo.spread_picked };
      if (existing >= 0) proposals[existing] = card;
      else proposals.push(card);
    };
    const addPlace = (confidence: number, place: Place | null, label: string, evidence: string, anchor?: string, googlePlaceId?: string | null,
      type: SuggestionType = "place", placeDetails?: SavedPlace) => {
      if (!label && googlePlaceId) label = referenceNames.get(googlePlaceId) ?? "";
      if (!place && !label && !googlePlaceId) return;
      if (independentPlaces && googlePlaceId && !label && place) {
        add(confidence, { kind: "place", value: { ...place, placeLabel: "", googlePlaceId },
          lookup: { atPin: true, near: place, referencePin: true } }, "Place from the reference pin",
          "The reference supplies a pin. Check the place found at those coordinates.", anchor ? [anchor] : [], type);
        return;
      }
      add(confidence, { kind: "place", value: { ...place, placeLabel: label.slice(0, 100), ...(googlePlaceId ? { googlePlaceId } : {}),
        ...(placeDetails ? { placeDetails } : {}) } },
        label || (googlePlaceId ? "Name unavailable for this saved place" : "Use this reference pin"), evidence, anchor ? [anchor] : [], type);
    };
    if (photo.state === "ready") {
      const rotation = rotationSuggestion.safeParse(photo.rating?.rotation);
      if (photo.can_rotate && rotation.success && rotation.data.confidence >= .85) {
        const { turn, evidence } = rotation.data;
        add(1, { kind: "rotation", value: { turn, revision: photo.visual_revision } },
          turn === 180 ? "Turn this photo upright" : `Rotate ${turn === 90 ? "right" : "left"}`, evidence);
      }
      const unconfirmedPlace = !metadata.googlePlaceId && (Boolean(automaticPlace) ||
        !metadata.label && metadata.placeSource !== "Your correction" && (photo.anchor || metadata.placeConflict));
      const needsPlace = unconfirmedPlace && (!metadata.place || metadata.placeConflict);
      if (needsPlace) for (const version of stack) {
        if (version.anchor) addPlace(.99, version.metadata.place, version.metadata.label ?? "",
          "Another version of this photo has a saved place.", version.asset, version.metadata.googlePlaceId, "version", version.metadata.venuePoint ? { ...version.metadata.venuePoint, regions: version.metadata.placeRegions } : undefined);
      }
      const venueText = typeof photo.rating?.venueText === "string" ? photo.rating.venueText.trim().slice(0, 100) : "";
      if (automaticPlace && metadata.label) addPlace(.81, metadata.place, metadata.label,
        "This place was previously applied automatically.", undefined, undefined, automaticPlace,
        metadata.venuePoint ? { ...metadata.venuePoint, regions: metadata.placeRegions } : undefined);
      if (unconfirmedPlace && (metadata.place && !metadata.placeConflict || venueText)) {
        const sameDay = photo.day === null ? [] : byDay.get(photo.day) ?? [];
        const dated = sameDay.filter((peer) => peer.asset !== asset && peer.anchor && peer.metadata.place);
        const atPin = Boolean(metadata.place && !metadata.placeConflict);
        const regions = Map.groupBy(dated, ({ metadata: { place } }) =>
          [Math.round(place!.latitude * 10), Math.round(place!.longitude * 10)].join(":"));
        const center = [...regions.values()].sort((a, b) => b.length - a.length)[0]?.[0]?.metadata.place;
        const region = center ? { latitude: Math.round(center.latitude * 10) / 10, longitude: Math.round(center.longitude * 10) / 10 } : undefined;
        if (independentPlaces) {
          if (venueText) add(.98, { kind: "place", value: { placeLabel: "" }, lookup: { text: venueText, near: atPin ? metadata.place! : region } },
            venueText, "This name is visible in the photo. Check the matching place.", [], "text");
          if (atPin && !automaticPlace) add(.69, { kind: "place", value: { placeLabel: "" }, lookup: { near: metadata.place!, atPin: true } },
            "Find the place at this pin", "This photo has camera coordinates. Check the place at that pin.", [], "gps");
        } else {
          const lookup = { text: venueText || undefined, near: atPin ? metadata.place ?? undefined : region, atPin };
          add(venueText ? .98 : .69, { kind: "place", value: { placeLabel: "" }, lookup }, venueText || "Find the place at this pin",
            venueText ? "This name is visible in the photo. Check the matching place." : "This photo has camera coordinates. Check the place at that pin.",
            [], atPin ? "gps" : venueText ? "text" : "place");
        }
      }
      if (independentPlaces && unconfirmedPlace && metadata.placeConflict) for (const pin of metadata.places) {
        add(.69, { kind: "place", value: { placeLabel: "" }, lookup: { near: pin, atPin: true } },
          pin.source, `${pin.source} recorded this location.`, [], "gps");
      }
      const peers = memory ? (memories.get(memory) ?? []).filter((item) => item.asset !== asset) : [];
      if (!metadata.googlePlaceId && photo.calendar && calendarApplies(photo.raw, photo.overrides, metadata, Boolean(automaticPlace))) {
        const matched = photo.calendar_state === "matched";
        const calendarPoint = point(photo.calendar_latitude, photo.calendar_longitude, true);
        const source = photo.calendar_source === "personal" ? "Your places" : photo.calendar_source === "geoapify" ? "Geoapify" : null;
        const distance = calendarPoint && metadata.place ? Math.round(distanceKm(calendarPoint, metadata.place) * 1000) + " m from the camera pin" : null;
        const evidence = [matched ? "The photo and a Google Calendar event point to this place." : "A Google Calendar event lists this place near the capture time.", source, distance].filter(Boolean).join(" · ");
        addPlace(matched ? .99 : .73, calendarPoint ?? metadata.place, photo.calendar, evidence, undefined, undefined, "calendar");
      }
      if (needsPlace && photo.grouping !== "theme") {
        const recent = peers.filter((peer) => nearbyCapture(metadata, peer.metadata));
        const memoryPoint = point(photo.latitude, photo.longitude, true);
        const independentPeers = recent.filter((peer) => peer.anchor && (peer.metadata.label || peer.metadata.googlePlaceId));
        const sameSavedPlace = (a: typeof metadata, b: typeof metadata) => compareVenues(a, b, venueRelations) === "same";
        const representative = independentPeers[0];
        const agreed = representative && independentPeers.length > 1 &&
          independentPeers.every((peer) => sameSavedPlace(representative.metadata, peer.metadata));
        if (recent.length === peers.length) {
          const confirmed = normalizeMetadata({}, { placeLabel: photo.location, ...memoryPoint, googlePlaceId: photo.memory_place_id });
          const supported = Boolean(photo.location || photo.memory_place_id) && independentPeers.some((peer) => sameSavedPlace(confirmed, peer.metadata));
          addPlace(supported ? .91 : .79, memoryPoint, photo.location,
            supported ? "This memory’s confirmed place agrees with another photo taken around the same time."
              : "This memory has a confirmed location.", undefined, photo.memory_place_id, "memory");
        }
        for (const peer of recent) {
          if (!peer.anchor) continue;
          const corroborated = agreed && sameSavedPlace(representative.metadata, peer.metadata);
          addPlace(corroborated ? .90 : .66, peer.metadata.place, peer.metadata.label ?? "",
            corroborated ? "More than one photo from around the same time in this memory was taken here."
              : "Another photo from around the same time in this memory was taken here.",
            peer.asset, peer.metadata.googlePlaceId, "place",
            peer.metadata.venuePoint ? { ...peer.metadata.venuePoint, regions: peer.metadata.placeRegions } : undefined);
        }
      }
      const nearby = photo.day === null || !photo.vector ? [] : [...new Map([
        ...Array.from({ length: 5 }, (_, index) => photo.day! + 1 - index).flatMap((day) => byDay.get(day) ?? []), ...peers,
      ].filter((peer) => peer.asset !== asset && peer.vector && peer.day !== null).map((peer) => [peer.asset, peer])).values()]
        .sort((a, b) => Math.abs(photo.day! - a.day!) - Math.abs(photo.day! - b.day!));
      for (const peer of nearby) {
        const age = Math.abs(photo.day! - peer.day!);
        const closeness = similarity(vector(photo), vector(peer));
        if ((needsPlace || independentPlaces && unconfirmedPlace && age === 0 && closeness >= .9 && Boolean(peer.metadata.label)) &&
          age <= 3 && closeness >= .78 && peer.anchor) {
          addPlace(.80 + .17 * closeness - .007 * age, peer.metadata.place, peer.metadata.label ?? "",
            age === 0 ? "A visually similar photo from the same day was taken here." : "A visually similar photo from a nearby day was taken here.",
            peer.asset, peer.metadata.googlePlaceId, "similar", peer.metadata.venuePoint ? { ...peer.metadata.venuePoint, regions: peer.metadata.placeRegions } : undefined);
        }
        if (age && closeness >= .97 && peer.metadata.dateSource !== "Your correction" && peer.metadata.localDate && !peer.metadata.dateConflict && metadata.dateSource !== "Your correction") {
          add(.73, { kind: "date", value: { day: peer.metadata.localDate } }, "Use this capture date",
            "These photos look nearly identical and their recorded dates disagree.", peer.thumb ? [peer.asset] : []);
        }
        if (closeness >= .97 && peer.metadata.dateSource !== "Your correction" && peer.metadata.localDateTime && !peer.metadata.dateConflict
          && metadata.dateSource !== "Your correction" && peer.metadata.localDateTime !== metadata.localDateTime
          && peer.metadata.variantKeys.some((key) => metadata.variantKeys.includes(key))) {
          const capture = peer.metadata.localDateTime + (peer.metadata.offset ?? "");
          add(.91, { kind: "date", value: { capture } }, "Use this capture time",
            "Another version of this photo has this capture time.", peer.thumb ? [peer.asset] : []);
        }
      }
      if ((!metadata.localDateTime || metadata.dateConflict) && metadata.dateSource !== "Your correction") {
        for (const version of stack) {
          const time = version.metadata.localDateTime;
          if (time && version.metadata.dateSource !== "Your correction" && !version.metadata.dateConflict &&
            version.metadata.variantKeys.some((key) => metadata.variantKeys.includes(key))) {
            const capture = time + (version.metadata.offset ?? "");
            add(.91, { kind: "date", value: { capture } }, "Use this capture time",
              "Another version of this photo has this capture time.", version.thumb ? [version.asset] : []);
          }
        }
      }
      if (!metadata.localDate && !metadata.dateRange && photo.grouping !== "theme") {
        const dated = peers.filter(({ metadata: info }) => info.localDate && !info.dateConflict && info.dateSource !== "Your correction");
        const days = new Set(dated.map(({ metadata: info }) => info.localDate!));
        if (days.size === 1) add(.61, { kind: "date", value: { day: dated[0].metadata.localDate! } }, "Use this capture date",
          "The dated photos in this memory were taken on this day.", dated.filter(({ thumb }) => thumb).map(({ asset }) => asset));
      }
      if (photo.trip && memory && photo.memory_included && !peers.length && metadata.localDate && !metadata.dateConflict) {
        const others = Map.groupBy((byTrip.get(photo.trip) ?? []).filter((peer) => peer.memory !== memory), (peer) => peer.memory!);
        for (const [target, members] of others) {
          if (members.length < 2 || members.some(({ metadata: peer }) => !peer.placeConflict && compareVenues(metadata, peer, venueRelations) === "different")) continue;
          const match = members.flatMap((peer) => {
            if (!nearbyCapture(metadata, peer.metadata)) return [];
            const gap = metadata.place && peer.metadata.place && !metadata.placeConflict && !peer.metadata.placeConflict
              ? distanceKm(metadata.place, peer.metadata.place) : null;
            if (gap !== null && gap > .6) return [];
            const visual = photo.vector && peer.vector ? similarity(vector(photo), vector(peer)) : 0;
            return visual >= .86 || gap !== null && gap <= .15 && metadata.localDateTime && peer.metadata.localDateTime
              ? [{ peer, visual }] : [];
          }).sort((a, b) => b.visual - a.visual);
          if (!match.length) continue;
          add(.66 + Math.max(0, match[0].visual) * .1, { kind: "move", value: { memory: target } },
            "Move to " + (destinationNames(memoryDestinations(members.map(({ metadata }) => metadata))) ||
              members[0].location || members[0].metadata.localDate || "this memory"), match[0].visual >= .86
              ? "This memory from the same trip contains visually similar photos taken around the same time."
              : "This memory from the same trip contains photos taken around the same time and place.",
            match.filter(({ peer }) => peer.thumb).map(({ peer }) => peer.asset));
        }
      }
    }
    const reason = photo.original_missing ? "Full-size photo unavailable" : photo.state === "failed" ? "This photo could not be opened"
      : photo.state !== "ready" ? "" : metadata.dateConflict ? "Capture dates disagree"
      : metadata.placeConflict ? "Photo locations disagree" : !metadata.localDate && !metadata.dateRange ? "Capture date unknown"
      : !metadata.place && !metadata.label && !metadata.googlePlaceId && metadata.placeSource !== "Your correction" ? "Place unknown" : "";
    if (reason) add(0, { kind: "exception", value: { reason } }, reason, photo.original_missing && photo.spread_picked
      ? "The preview is still available. Upload the full-size version to use it in this book."
      : reason === "Place unknown" || reason === "Photo locations disagree" ? "Choose where this photo was taken." : "Open the photo to review its details.",
      [], independentPlaces && reason === "Photo locations disagree" ? "placeConflict" : "exception");
    const distinct: typeof proposals = [];
    for (const proposed of proposals.sort((left, right) => right.confidence - left.confidence)) {
      const same = distinct.find((item) => (!independentPlaces || item.type === proposed.type) && samePlace(item.change, proposed.change));
      if (!same) distinct.push(proposed);
      else for (const [reference, confidence] of proposed.support) {
        same.support.set(reference, Math.max(same.support.get(reference) ?? 0, confidence));
      }
    }
    const active = distinct.filter(({ key }) => !photo.dismissals.includes(key));
    const alternatives = Map.groupBy(active, ({ change }) => change.kind);
    cards.push(...active.map(({ support, ...item }) => ({ ...item, alternatives: (alternatives.get(item.change.kind)?.length ?? 1) - 1,
      references: [...support].filter(([id]) => thumbnails.has(id)).sort((left, right) => right[1] - left[1]).slice(0, 4).map(([id]) => id) })));
  }
  return cards.sort((a, b) => b.confidence - a.confidence);
}

export async function photoReview(owner: string, project: string, after?: string, prefer?: string, preferKey?: string, focus?: string, onlyPicked = false, placeFirst = false, printOnly = false, type?: SuggestionType) {
  const { rows: [book] } = await pool.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT library_import AND pipeline_version=1",
    [project, owner]);
  if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const [candidatesForView, print, settings, applying] = await Promise.all([candidates(pool, owner, project, focus, onlyPicked || printOnly),
    focus && !printOnly ? [] : readReviewWarnings(owner, project), readSuggestionSettings(pool, project),
    pool.query("SELECT 1 FROM photo_review_activity WHERE project=$1 AND kind='review_apply' AND remaining>0", [project])]);
  const { options: lookupOptions, pending: pendingPlaceLookups } = await savedPlaceOptions(pool, owner, candidatesForView);
  const all = usesGeoapify() ? [...Map.groupBy(candidatesForView, ({ asset }) => asset).values()].flatMap((cards) => {
    const { conflict } = placeDisagreement(cards, lookupOptions);
    return conflict ? [conflict, ...cards.filter(({ change, title }) => change.kind !== "place" && title !== "Photo locations disagree")]
      : cards.filter(({ conflictOnly }) => !conflictOnly);
  }) : candidatesForView;
  const reported = new Set(all.filter((item) => item.title === "Full-size photo unavailable").map(({ asset }) => asset));
  for (const warning of print.sort((left, right) => left.ppi - right.ppi)) {
    if (reported.has(warning.asset)) continue;
    reported.add(warning.asset);
    const reason = "Low print resolution";
    all.push({ type: "exception", key: createHash("sha256").update(reason + warning.asset).digest("hex"), asset: warning.asset,
      title: reason, evidence: `This photo prints at ${warning.ppi} PPI after cropping. The print target is 300 PPI.`,
      change: { kind: "exception", value: { reason } }, thumbnail: true, references: [], repairable: Boolean(warning.memory),
      alternatives: 0, confidence: 0, targets: [warning.asset], memory: warning.memory });
  }
  const rank = (item: ReviewCard & { confidence: number }) => item.confidence ? 10 + item.confidence
    : item.title === "Full-size photo unavailable" ? 2 : item.title === "Low print resolution" ? -1 : 0;
  all.sort((left, right) => rank(right) - rank(left));
  const scoped = printOnly ? all.filter(({ title, change }) => change.kind === "exception" &&
    (title === "Full-size photo unavailable" || title === "Low print resolution"))
    : focus ? all.filter(({ asset, change, type }) => asset === focus && (change.kind !== "exception" || type === "placeConflict")) : all;
  const counts: Partial<Record<SuggestionType, number>> = {};
  for (const item of scoped) counts[item.type] = (counts[item.type] ?? 0) + 1;
  const filtered = type ? scoped.filter((item) => item.type === type) : scoped;
  const assets = [...new Set(filtered.map(({ asset }) => asset))];
  const remaining = new Set(assets.slice(after ? assets.indexOf(after) + 1 : 0));
  const cards = filtered.filter(({ asset }) => remaining.has(asset));
  const alternative = prefer ? cards.find(({ asset, change }) => asset === prefer && change.kind !== "exception") : undefined;
  const nextPlace = placeFirst ? filtered.find(({ asset, change }) => asset === prefer && change.kind === "place") : undefined;
  const requested = preferKey ? filtered.find(({ asset, key }) => asset === prefer && key === preferKey) : undefined;
  const current = requested ?? nextPlace ?? alternative ?? cards[0];
  const publicCard = ({ targets: _, confidence: __, conflictingCapturePins: ___, fromPhoto: ____, checksum: _____, ...card }: Candidate) => card;
  const queue = [...Map.groupBy(filtered, ({ asset, change, key }) => change.kind === "exception" ? asset + ":" + key : asset).values()]
    .map(([item]) => publicCard(item));
  return { counts, settings, lookupOptions, pendingPlaceLookups, applyingSuggestions: Boolean(applying.rowCount), geoapifyMode: usesGeoapify(),
    card: current ? publicCard(current) : undefined, queue, revision: book.revision, remaining: remaining.size,
    nextAsset: cards.find(({ asset, thumbnail }) => asset !== current?.asset && thumbnail)?.asset,
    placeExhausted: Boolean(placeFirst && !nextPlace),
    suggestions: cards.filter(({ change, type }) => change.kind !== "exception" || type === "placeConflict").length,
    exceptions: new Set(cards.filter(({ type }) => type === "exception").map(({ asset }) => asset)).size };
}

const reviewNavigation = z.object({ after: id.optional(), focus: id.optional(), onlyPicked: z.boolean().optional(), printOnly: z.boolean().optional(), type: z.enum(suggestionTypes).optional() });
export const reviewDecision = z.discriminatedUnion("decision", [
  z.object({ asset: id, key: reviewKey, decision: z.enum(["apply", "dismiss"]), revision,
    conflictKey: reviewKey.optional(),
    automatic: z.literal(true).optional(), guard: reviewKey.optional(), rejectVenue: z.string().min(1).max(512).optional(), venue: z.object({ source: z.enum(["geoapify", "personal"]).optional(), id: z.string().min(1).max(512), label: z.string().max(350), text: z.string().max(100).optional(),
      point: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).optional() }).optional(),
    navigation: reviewNavigation.optional() }),
  z.object({ decision: z.literal("undo"), kind: z.enum(["correction", "board", "rotation"]), change: id }),
]);

export async function decidePhotoReview(owner: string, project: string, input: z.infer<typeof reviewDecision>, automatic = false) {
  if ((await pool.query("SELECT 1 FROM project WHERE id=$1 AND pipeline_version=2", [project])).rowCount)
    throw new BookError("BOOK_VERSION", "This suggestion has expired.", 409);
  if ("automatic" in input && input.automatic && !automatic) throw new BookError("REVIEW_ACTION", "Automatic suggestions run in the background.", 409);
  if (input.decision === "undo") {
    if (input.kind === "board") await editBoard(owner, project, { op: "undo", change: input.change });
    if (input.kind === "correction") await updateGallery(owner, { op: "undoCorrection", change: input.change, project });
    if (input.kind === "rotation") {
      const { rows: [record] } = await pool.query<{ asset: string; visual_revision: number; prior_transform: PhotoTransform | null }>(
        `SELECT u.asset,u.visual_revision,u.prior_transform FROM photo_review_rotation_undo u
          JOIN project p ON p.id=u.project AND p.owner=$3 AND p.archived_at IS NULL
          JOIN project_asset pa ON pa.project=p.id AND pa.asset=u.asset AND pa.included
          WHERE u.id=$1 AND u.project=$2 AND NOT u.undone
            AND NOT EXISTS (SELECT 1 FROM project_asset other JOIN project b ON b.id=other.project
              WHERE u.automatic AND other.asset=u.asset AND other.included AND other.project<>p.id AND b.archived_at IS NULL AND NOT b.library_import)`, [input.change, project, owner]);
      if (!record) throw new BookError("UNDO_STALE", "This photo edit can no longer be undone.", 409);
      await editPhoto(owner, record.asset, { op: "restoreTransform", revision: record.visual_revision, transform: record.prior_transform },
        async (tx) => { await tx.query("UPDATE photo_review_rotation_undo SET undone=true WHERE id=$1", [input.change]); });
    }
    return { saved: true };
  }
  // Signed place names are ours to keep. Look for independently mapped coordinates
  // before locking the book so the provider never holds up other edits.
  const visible = !usesGeoapify() && input.venue?.point && input.venue.text
    ? await searchPhotoPlaces(input.venue.text, input.venue.point, AbortSignal.timeout(450)).catch(() => []) : [];
  const pending = await transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.pipeline_version === 2) throw new BookError("BOOK_VERSION", "This suggestion has expired.", 409);
    const cards = await candidates(tx, owner, project, input.asset);
    const card = cards.find(({ asset, key }) => asset === input.asset && key === input.key);
    if (!card || input.guard && card.guard !== input.guard || card.change.kind === "move" && book.revision !== input.revision) {
      throw new BookError("REVIEW_CHANGED", "This suggestion changed. Refresh to get the latest one.", 409);
    }
    if (automatic) {
      const enabled = await tx.query("SELECT 1 FROM book_suggestion_preference WHERE project=$1 AND type=$2 AND enabled", [project, card.type]);
      if (!enabled.rowCount || input.decision !== "apply" || !eligibleForAutomation(card))
        throw new BookError("REVIEW_CHANGED", "This automatic suggestion changed.", 409);
    }
    if (card.change.kind === "place" && usesGeoapify() && input.decision === "apply") {
      const { options } = await savedPlaceOptions(tx, owner, cards);
      const { conflict, pending } = placeDisagreement(cards, options);
      if (automatic && pending) throw new BookError("REVIEW_PENDING", "Waiting for other place suggestions.", 409);
      const choice = conflict?.choices?.find((option) => option.key === card.key && option.venue?.id === input.venue?.id);
      if (conflict && (automatic || !choice || conflict.key !== input.conflictKey) || input.conflictKey && !conflict) {
        throw new BookError("REVIEW_CHANGED", "The place suggestions changed. Review the possible places again.", 409);
      }
      if (conflict) card.targets = [card.asset];
    }
    if (input.decision === "dismiss") {
      if (input.rejectVenue && (card.change.kind !== "place" || !card.change.lookup)) {
        throw new BookError("REVIEW_ACTION", "This suggestion has no place matches.");
      }
      const dismissed = input.rejectVenue ? venuePrefix(card.key) + input.rejectVenue : card.key;
      await tx.query("INSERT INTO photo_review_dismissal(project,asset,suggestion) SELECT $1,asset,$3 FROM unnest($2::uuid[]) asset ON CONFLICT DO NOTHING",
        [project, card.targets, dismissed]);
      return { placeDismissed: card.change.kind === "place" && !input.rejectVenue };
    }
    if (card.change.kind === "move") {
      const target = card.change.value.memory;
      if (!card.memory) throw new BookError("REVIEW_CHANGED", "The source memory changed. Refresh this suggestion.", 409);
      if (automatic) {
        const safe = await tx.query(`SELECT 1 FROM memory_asset ma JOIN memory m ON m.id=ma.memory
          JOIN memory destination ON destination.id=$4 AND destination.project=$1
          WHERE ma.project=$1 AND ma.asset=$2 AND ma.memory=$3 AND ma.provenance='suggested' AND NOT ma.excluded
            AND NOT m.protected AND m.automatic_picks AND m.context_note=''
            AND NOT destination.protected AND destination.automatic_picks AND destination.included`, [project, card.asset, card.memory, target]);
        if (!safe.rowCount) throw new BookError("REVIEW_CHANGED", "This memory has manual edits.", 409);
      }
      const before = await captureBoardChange(tx, project, [card.memory, target], [card.asset]);
      before.positions = [];
      before.photoPositions = (await tx.query<{ asset: string; board_position: number | null }>(
        "SELECT asset,board_position FROM project_asset WHERE project=$1 AND asset=$2", [project, card.asset])).rows;
      const beforeRevisions = automatic ? (await tx.query<{ id: string; revision: number }>(
        "SELECT id,revision FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, [card.memory, target]])).rows : undefined;
      await movePhotos(tx, project, [card.asset], target, card.memory, automatic);
      if ((await tx.query("SELECT 1 FROM memory_asset WHERE memory=$1 LIMIT 1", [card.memory])).rowCount) {
        throw new BookError("REVIEW_CHANGED", "The source memory changed. Refresh this suggestion.", 409);
      }
      await tx.query("UPDATE memory SET included=false WHERE project=$1 AND id=$2", [project, card.memory]);
      const { rows: revisions } = await tx.query<{ id: string; revision: number }>(
        "SELECT id,revision FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, [card.memory, target]]);
      before.reviewMove = { asset: card.asset, target, revisions, beforeRevisions };
      await touchBook(tx, project);
      const change = randomUUID();
      await saveBoardChange(tx, owner, project, before, { change, revision: book.revision + 1, memory: target, message: "Photo moved." });
      if (automatic) await tx.query("UPDATE board_change SET suggestion_automatic=true WHERE id=$1", [change]);
      return { undo: { kind: "board", change } as ReviewUndo };
    }
    if (card.change.kind === "rotation") return { ...card.change, checksum: card.checksum };
    if (card.change.kind === "exception") throw new BookError("REVIEW_ACTION", "Open the photo to correct its details.");
    let fields: Parameters<typeof correctPhotos>[2]["fields"] = card.change.value;
    if (card.change.kind === "place") {
      const lookup = card.change.lookup;
      const { latitude, longitude, placeLabel, googlePlaceId, placeDetails } = card.change.value;
      fields = { placeLabel, placeDetails, googlePlaceId: googlePlaceId ?? null, ...(latitude !== undefined ? { latitude, longitude }
        : googlePlaceId && card.conflictingCapturePins ? { latitude: null, longitude: null } : {}) };
      if (lookup) {
        if (!input.venue || card.rejectedVenues?.includes(input.venue.id)) {
          throw new BookError("REVIEW_ACTION", "Choose the matching place first.");
        }
        if (usesGeoapify()) {
          const { options } = await savedPlaceOptions(tx, owner, [card]);
          const option = options[card.lookupKey!]?.find(({ id }) => id === input.venue!.id);
          if (!option || input.venue.source !== option.source) {
            throw new BookError("REVIEW_ACTION", "Choose a place from the current results.");
          }
          fields = { googlePlaceId: null, placeLabel: option.label, placeDetails: { ...option.point, regions: option.regions },
            ...(!lookup.atPin || lookup.referencePin ? option.point : card.conflictingCapturePins && lookup.near ? lookup.near : {}) };
        } else {
          const clean = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
          const text = lookup.text;
          const label = text && (" " + clean(input.venue.label) + " ").includes(" " + clean(text) + " ") ? text : "";
          const match = text && input.venue.text === text && input.venue.point && visible.find(({ placeLabel, ...candidate }) =>
            clean(placeLabel) === clean(input.venue!.label) && distanceKm(candidate, input.venue!.point!) <= .15);
          const venuePoint = input.venue.point;
          const recorded = venuePoint ? card.conflictingCapturePins?.find((pin) => distanceKm(pin, venuePoint) <= .075) : undefined;
          const confirmed = !lookup.atPin && (match || recorded);
          fields = { googlePlaceId: input.venue.id, placeLabel: label,
            ...(confirmed ? { latitude: confirmed.latitude, longitude: confirmed.longitude }
              : card.conflictingCapturePins ? { latitude: null, longitude: null } : {}) };
        }
      }
    }
    const { change } = await correctPhotos(tx, owner, { op: "correct", project, assets: card.targets, fields },
      card.change.kind === "place" && card.fromPhoto ? "reference" : undefined, { type: card.type, automatic });
    return { undo: { kind: "correction", change } as ReviewUndo };
  });
  let undo = "undo" in pending ? pending.undo : undefined;
  if ("kind" in pending && pending.kind === "rotation") {
    const change = randomUUID();
    await editPhoto(owner, input.asset, { op: automatic ? "orient" : "edit", ...pending.value, crop: fullCrop }, async (tx, previous) => {
      if (automatic) {
        const active = await tx.query(`SELECT 1 FROM book_suggestion_preference s WHERE s.project=$1 AND s.type='rotation' AND s.enabled
          AND (SELECT count(*) FROM project_asset pa JOIN project p ON p.id=pa.project
            WHERE pa.asset=$2 AND pa.included AND p.archived_at IS NULL AND NOT p.library_import)=1
          AND EXISTS(SELECT 1 FROM project_asset WHERE project=$1 AND asset=$2 AND included)`, [project, input.asset]);
        if (!active.rowCount) throw new BookError("REVIEW_CHANGED", "Automatic rotation settings or photo membership changed.", 409);
        await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms,created_at)
          SELECT prior.asset,prior.kind,prior.version,d.checksum,prior.result-'rotation',prior.elapsed_ms,prior.created_at
          FROM asset_analysis prior JOIN asset_derivative d ON d.asset=prior.asset AND d.purpose='analysis' AND d.preprocess_version=$3
          WHERE prior.asset=$1 AND prior.input_checksum=$2 AND prior.result?'score' ON CONFLICT DO NOTHING`,
        [input.asset, pending.checksum, lock.preprocessingVersion]);
      }
      await tx.query(`INSERT INTO photo_review_rotation_undo(id,project,asset,visual_revision,prior_transform,automatic)
        VALUES ($1,$2,$3,$4,$5,$6)`, [change, project, input.asset, pending.value.revision + 1, previous, automatic]);
    });
    undo = { kind: "rotation", change };
  }
  const next = input.navigation ? await photoReview(owner, project, input.decision === "apply" ? undefined : input.navigation.after, input.asset, undefined,
    input.navigation.focus, input.navigation.onlyPicked, "placeDismissed" in pending && pending.placeDismissed, input.navigation.printOnly, input.navigation.type)
    .catch(() => undefined) : undefined;
  return { saved: true, undo, next };
}


export const suggestionPreference = z.object({
  type: z.enum(automaticSuggestionTypes), enabled: z.boolean(), undo: z.boolean().optional(),
});

async function readSuggestionSettings(db: Tx | typeof pool, project: string) {
  const { rows } = await db.query<{ type: AutomaticType; enabled: boolean; applied: number }>(`
    SELECT types.type,coalesce(p.enabled,false) AS enabled,
      (CASE types.type
        WHEN 'move' THEN (SELECT count(*) FROM board_change WHERE project=$1 AND suggestion_automatic AND NOT undone)
        WHEN 'rotation' THEN (SELECT count(*) FROM photo_review_rotation_undo WHERE project=$1 AND automatic AND NOT undone)
        ELSE (SELECT count(*) FROM photo_metadata_change c WHERE c.project=$1 AND c.suggestion_type=types.type
          AND c.automatic AND c.undone_at IS NULL) END)::int AS applied
    FROM unnest($2::text[]) types(type) LEFT JOIN book_suggestion_preference p ON p.project=$1 AND p.type=types.type`,
  [project, automaticSuggestionTypes]);
  return rows;
}

export async function saveSuggestionPreference(owner: string, project: string, input: z.infer<typeof suggestionPreference>) {
  return transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.pipeline_version === 2) throw new BookError("BOOK_VERSION", "This suggestion has expired.", 409);
    await tx.query(`INSERT INTO book_suggestion_preference(project,type,enabled) VALUES ($1,$2,$3)
      ON CONFLICT(project,type) DO UPDATE SET enabled=excluded.enabled,checked_at=NULL`, [project, input.type, input.enabled]);
    if (input.enabled) {
      await tx.query("UPDATE photo_review_candidate SET available_at=now() WHERE project=$1 AND type=$2", [project, input.type]);
    }
    if (!input.enabled && input.undo) {
      if (input.type === "rotation") {
        await tx.query(`INSERT INTO photo_review_undo_task(project,kind,change)
          SELECT project,'rotation',id FROM photo_review_rotation_undo WHERE project=$1 AND automatic AND NOT undone ON CONFLICT DO NOTHING`, [project]);
      } else if (input.type === "move") {
        await tx.query(`INSERT INTO photo_review_undo_task(project,kind,change)
          SELECT project,'board',id FROM board_change WHERE project=$1 AND suggestion_automatic AND NOT undone ON CONFLICT DO NOTHING`, [project]);
      } else {
        const { rows } = await tx.query<{ id: string }>(`SELECT id FROM photo_metadata_change WHERE project=$1 AND owner=$2
          AND suggestion_type=$3 AND automatic AND undone_at IS NULL ORDER BY created_at DESC,id DESC`, [project, owner, input.type]);
        for (const { id } of rows) await undoPhotoCorrection(tx, owner, id, project, undefined, true);
      }
    }
    await refreshPhotoReviewActivity(tx, project);
    return readSuggestionSettings(tx, project);
  });
}

function eligibleForAutomation(card: Candidate) {
  if (card.conflictOnly || card.conflictingCapturePins) return false;
  if (card.change.kind === "place" && card.change.lookup?.referencePin) return false;
  if (card.type === "gps") return Boolean(card.lookupKey && !card.rejectedVenues?.length);
  if (card.type === "move") return card.alternatives === 0 && card.confidence >= .745;
  if (card.type === "rotation") return card.change.kind === "rotation" && card.change.value.revision === 1;
  if (card.change.kind === "place" && card.lookupKey) return !card.rejectedVenues?.length && card.confidence >= .9;
  return card.confidence >= .9 && (card.change.kind === "date" ||
    card.change.kind === "place" && Boolean(card.change.value.placeLabel) && !card.change.lookup);
}

async function scanBook() {
  const { rows: [book] } = await pool.query<{ id: string; owner: string; revision: number; indexed_revision: number | null }>(
    `SELECT p.id,p.owner,p.revision,s.revision AS indexed_revision FROM project p
    LEFT JOIN photo_review_scan s ON s.project=p.id
    WHERE p.pipeline_version=1 AND p.archived_at IS NULL AND NOT p.library_import
      AND (s.project IS NULL OR s.scanned_at<now()-interval '5 minutes'
        OR s.revision<>p.revision AND s.scanned_at<now()-interval '30 seconds')
    ORDER BY s.scanned_at NULLS FIRST,p.id LIMIT 1`);
  if (!book) return;
  const cards = await candidates(pool, book.owner, book.id);
  const catalog = cards.some((card) => card.lookupKey) ? await readPersonalPlaces(book.owner) : [];
  const byKey = new Map(cards.flatMap((card) => card.lookupKey && card.change.kind === "place" && card.change.lookup
    ? [[card.lookupKey, { key: card.lookupKey, request: card.change.lookup }] as const] : []));
  const savedCards = cards.filter((card) => card.type !== "exception").map((card) =>
    ({ asset: card.asset, key: card.key, type: card.type, card: { ...card,
      ...(card.lookupKey && card.change.kind === "place" && card.change.lookup && matchPersonalPlaces(catalog,
        card.change.lookup.text, card.change.lookup.near, Boolean(card.change.lookup.near)).length ? { personalAvailable: true } : {}) },
      lookup: card.lookupKey ?? null }));
  await transaction(async (tx) => {
    const current = await tx.query("SELECT id FROM project WHERE id=$1 AND revision=$2 AND archived_at IS NULL FOR SHARE", [book.id, book.revision]);
    if (!current.rowCount) return;
    await tx.query(`INSERT INTO photo_review_lookup(key,request)
      SELECT key,request FROM jsonb_to_recordset($1::jsonb) AS x(key text,request jsonb)
      ON CONFLICT DO NOTHING`, [JSON.stringify([...byKey.values()])]);
    await tx.query(`INSERT INTO photo_review_candidate(project,asset,key,type,card,lookup)
      SELECT $1,asset,key,type,card,lookup FROM jsonb_to_recordset($2::jsonb) AS x(asset uuid,key text,type text,card jsonb,lookup text)
      ON CONFLICT(project,asset,key) DO UPDATE SET card=excluded.card,lookup=excluded.lookup,
        available_at=CASE WHEN photo_review_candidate.card IS DISTINCT FROM excluded.card THEN now() ELSE photo_review_candidate.available_at END`,
    [book.id, JSON.stringify(savedCards)]);
    await tx.query(`DELETE FROM photo_review_candidate c WHERE c.project=$1 AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS x(asset uuid,key text) WHERE x.asset=c.asset AND x.key=c.key)`,
    [book.id, JSON.stringify(savedCards.map(({ asset, key }) => ({ asset, key })))]);
    if (book.revision !== book.indexed_revision) await refreshSavedPlaces(tx, book.id);
    await tx.query(`INSERT INTO photo_review_scan(project,scanned_at,revision) VALUES ($1,now(),$2)
      ON CONFLICT(project) DO UPDATE SET scanned_at=excluded.scanned_at,revision=excluded.revision`, [book.id, book.revision]);
    await refreshPhotoReviewActivity(tx, book.id);
  });
}

async function refreshSavedPlaces(tx: Tx, project: string) {
  const { rows } = await tx.query<MemoryPosition>(`SELECT id,position,start_date::text,end_date::text,date_confirmed,
    location,location_confirmed,latitude,longitude,trip,place_regions,google_place_id,place_identity FROM memory WHERE project=$1`, [project]);
  const summaries = orderMemories(rows, await memoryEvidence(tx, project), { kind: "date" });
  const memories = summaries.map(({ memory, place, places, destinations }) => {
    const saved = places.filter(({ name }) => name);
    if (memory.location_confirmed && memory.location && place && !saved.some(({ name }) => name === memory.location)) {
      saved.unshift({ ...place, name: memory.location, photos: 0, regions: memory.place_regions ?? [] });
    }
    return { id: memory.id, places: [...saved, ...destinations.filter(({ name }) => name && !saved.some((pin) => pin.name === name))] };
  });
  const trips = [...new Map(summaries.flatMap(({ memory, tripPlaces, tripDestinations }) => memory.trip ? [[memory.trip,
    { id: memory.trip, places: [...tripPlaces.filter(({ name }) => name),
      ...tripDestinations.filter(({ name }) => name && !tripPlaces.some((pin) => pin.name === name))] }] as const] : [])).values()];
  await tx.query(`UPDATE memory m SET saved_places=s.places FROM jsonb_to_recordset($2::jsonb) s(id uuid,places jsonb)
    WHERE m.project=$1 AND m.id=s.id AND m.saved_places IS DISTINCT FROM s.places`, [project, JSON.stringify(memories)]);
  await tx.query(`UPDATE memory_trip t SET saved_places=coalesce(s.places,'[]'::jsonb)
    FROM memory_trip source LEFT JOIN jsonb_to_recordset($2::jsonb) s(id uuid,places jsonb) ON s.id=source.id
    WHERE t.id=source.id AND t.project=$1 AND t.saved_places IS DISTINCT FROM coalesce(s.places,'[]'::jsonb)`, [project, JSON.stringify(trips)]);
}

async function resolveSavedLookup(signal: AbortSignal) {
  if (!usesGeoapify() || !process.env.GEOAPIFY_API_KEY?.trim()) return;
  const { rows: [work] } = await pool.query<{ key: string; request: PlaceLookup; lease: string }>(`WITH next AS (
      SELECT l.key FROM photo_review_lookup l WHERE results IS NULL AND available_at<=now() AND (lease_until IS NULL OR lease_until<now())
        AND EXISTS(SELECT 1 FROM photo_review_candidate c JOIN project p ON p.id=c.project WHERE c.lookup=l.key AND p.pipeline_version=1 AND p.archived_at IS NULL)
      ORDER BY EXISTS (SELECT 1 FROM photo_review_candidate c JOIN book_suggestion_preference s
        ON s.project=c.project AND s.type=c.type AND s.enabled WHERE c.lookup=l.key) DESC,available_at,l.key
      LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE photo_review_lookup l SET lease=gen_random_uuid(),lease_until=now()+interval '45 seconds'
    FROM next WHERE l.key=next.key RETURNING l.key,l.request,l.lease`);
  if (!work) return;
  try {
    const { text, near, atPin } = work.request;
    const rows = atPin && near ? await placesAtPin(near, signal, true)
      : text ? await searchGeoapify(text, near, signal, true) : [];
    await pool.query("UPDATE photo_review_lookup SET results=$3,lease=NULL,lease_until=NULL WHERE key=$1 AND lease=$2",
      [work.key, work.lease, JSON.stringify(savedOptions(rows, work.request))]);
  } catch (error) {
    const capped = error instanceof BookError && error.code === "PLACE_LIMIT";
    await pool.query(`UPDATE photo_review_lookup SET lease=NULL,lease_until=NULL,
      available_at=CASE WHEN $3 THEN ((now() AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC' ELSE now()+interval '2 minutes' END
      WHERE key=$1 AND lease=$2`, [work.key, work.lease, capped]);
  }
}

async function applySavedSuggestion() {
  const { rows: [work] } = await pool.query<{ project: string; owner: string; revision: number; card: Candidate; results: SavedPlaceOption[] | null }>(`WITH next AS (
    SELECT c.project,c.asset,c.key,c.card,p.owner,p.revision,l.results FROM photo_review_candidate c
      JOIN project p ON p.id=c.project AND p.pipeline_version=1 AND p.archived_at IS NULL
      JOIN book_suggestion_preference s ON s.project=c.project AND s.type=c.type AND s.enabled
      LEFT JOIN photo_review_lookup l ON l.key=c.lookup
    WHERE c.available_at<=now() AND (c.lookup IS NULL OR l.results IS NOT NULL OR c.card->>'personalAvailable'='true') AND c.card->>'conflictOnly' IS DISTINCT FROM 'true'
      AND NOT EXISTS(SELECT 1 FROM photo_review_undo_task u WHERE u.project=c.project)
    ORDER BY c.available_at,c.project,c.asset,c.key LIMIT 1 FOR UPDATE OF c SKIP LOCKED
    ) UPDATE photo_review_candidate c SET available_at=now()+interval '3 minutes'
      FROM next WHERE (c.project,c.asset,c.key)=(next.project,next.asset,next.key) RETURNING next.*`);
  if (!work) return;
  const { project, owner, card, revision, results } = work;
  let done = true;
  let applied = false;
  let waiting = false;
  try {
    if (!eligibleForAutomation(card)) return;
    if (card.type === "rotation") {
      const exclusive = await pool.query(`SELECT 1 WHERE
        (SELECT count(*) FROM project_asset pa JOIN project p ON p.id=pa.project
          WHERE pa.asset=$1 AND pa.included AND NOT p.library_import AND p.archived_at IS NULL)=1`, [card.asset]);
      if (!exclusive.rowCount) return;
    }
    const text = card.change.kind === "place" ? card.change.lookup?.text : undefined;
    const options = card.lookupKey ? (await savedPlaceOptions(pool, owner, [card])).options[card.lookupKey] : results;
    const valid = options?.filter(({ id, label }) => !card.rejectedVenues?.includes(id) && (!text || matchesText(label, text))) ?? [];
    const personal = valid.filter(({ source }) => source === "personal");
    if (personal.length > 1 && personal[1].cameraDistanceMeters !== undefined && personal[0].cameraDistanceMeters !== undefined && personal[1].cameraDistanceMeters - personal[0].cameraDistanceMeters < 15) return;
    const option = valid[0];
    if (card.lookupKey && !option) { if (!results) waiting = true; return; }
    await decidePhotoReview(owner, project, { decision: "apply", asset: card.asset, key: card.key, guard: card.guard,
      revision, venue: option }, true);
    applied = true;
  } catch (error) {
    waiting = error instanceof BookError && error.code === "REVIEW_PENDING";
    done = error instanceof BookError && error.status < 500;
    if (!done) throw error;
  } finally {
    if (waiting) await pool.query(`UPDATE photo_review_candidate SET available_at=now()+interval '5 seconds'
      WHERE project=$1 AND asset=$2 AND key=$3 AND card=$4::jsonb`, [project, card.asset, card.key, JSON.stringify(card)]);
    else if (done) await pool.query(`UPDATE photo_review_candidate SET available_at=NULL WHERE project=$1
      AND (asset=$2 AND key=$3 AND card=$4::jsonb OR $5 AND lookup=$6 AND asset=ANY($7::uuid[]))`,
    [project, card.asset, card.key, JSON.stringify(card), applied, card.lookupKey ?? null, card.targets]);
  }
}

async function undoSavedSuggestion() {
  const { rows: [item] } = await pool.query<{ owner: string; project: string; kind: "board" | "rotation"; change: string }>(`WITH next AS (
    SELECT u.*,p.owner FROM photo_review_undo_task u JOIN project p ON p.id=u.project AND p.pipeline_version=1 AND p.archived_at IS NULL
    LEFT JOIN board_change b ON u.kind='board' AND b.id=u.change
    WHERE u.available_at<=now() ORDER BY u.available_at,b.created_at DESC NULLS LAST,u.project,u.change LIMIT 1 FOR UPDATE OF u SKIP LOCKED
  ) UPDATE photo_review_undo_task u SET available_at=now()+interval '3 minutes'
    FROM next WHERE (u.project,u.kind,u.change)=(next.project,next.kind,next.change) RETURNING next.*`);
  if (!item) return;
  try {
    await decidePhotoReview(item.owner, item.project, { decision: "undo", kind: item.kind, change: item.change });
  } catch (error) {
    if (!(error instanceof BookError) || !["UNDO_STALE", "PHOTO_CHANGED", "PHOTO_NOT_FOUND", "BOOK_NOT_FOUND"].includes(error.code)) throw error;
  }
  await pool.query("DELETE FROM photo_review_undo_task WHERE project=$1 AND kind=$2 AND change=$3", [item.project, item.kind, item.change]);
}

export async function processPhotoReviewWork(signal: AbortSignal) {
  const tasks = await Promise.allSettled([scanBook(), resolveSavedLookup(signal), applySavedSuggestion(), undoSavedSuggestion()]);
  if (Date.now() - activityCheckedAt >= 2000) {
    activityCheckedAt = Date.now();
    await refreshPhotoReviewActivity();
  }
  for (const task of tasks) if (task.status === "rejected") throw task.reason;
}

let activityCheckedAt = 0;
export async function refreshPhotoReviewActivity(db: Tx | typeof pool = pool, project?: string) {
  await db.query(`WITH counts AS (
    SELECT c.project,'review_places' AS kind,count(DISTINCT c.lookup)::int AS remaining
    FROM photo_review_candidate c JOIN photo_review_lookup l ON l.key=c.lookup AND l.results IS NULL
    WHERE ($1::uuid IS NULL OR c.project=$1) GROUP BY c.project
    UNION ALL SELECT c.project,'review_apply',count(*)::int
    FROM photo_review_candidate c JOIN book_suggestion_preference s
      ON s.project=c.project AND s.type=c.type AND s.enabled
    WHERE c.available_at IS NOT NULL AND c.card->>'conflictOnly' IS DISTINCT FROM 'true'
      AND ($1::uuid IS NULL OR c.project=$1) GROUP BY c.project
    UNION ALL SELECT project,'review_undo',count(*)::int FROM photo_review_undo_task WHERE ($1::uuid IS NULL OR project=$1) GROUP BY project
  ), changed AS (
    INSERT INTO photo_review_activity AS a(project,kind,remaining)
    SELECT coalesce(c.project,w.project),coalesce(c.kind,w.kind),coalesce(c.remaining,0)
    FROM counts c FULL JOIN photo_review_activity w USING (project,kind)
    JOIN project p ON p.id=coalesce(c.project,w.project) AND p.archived_at IS NULL
    WHERE ($1::uuid IS NULL OR p.id=$1) AND w.remaining IS DISTINCT FROM coalesce(c.remaining,0)
    ON CONFLICT(project,kind) DO UPDATE SET remaining=excluded.remaining,updated_at=now(),
      started_at=CASE WHEN a.remaining=0 THEN now() ELSE a.started_at END
    WHERE a.remaining<>excluded.remaining
    RETURNING id,project,kind,remaining
  ) INSERT INTO workflow_transition(owner,project,stage,kind,state,attempt)
    SELECT p.owner,c.project,c.id,c.kind,CASE WHEN c.remaining=0 THEN 'done' ELSE 'running' END,0
    FROM changed c JOIN project p ON p.id=c.project`, [project ?? null]);
}
