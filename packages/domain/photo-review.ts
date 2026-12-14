import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { embeddingSpace, lock } from "@7book/ai";
import { photoTags } from "@7book/ai/photo-tags";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata, point, type RawMetadata } from "@7book/clustering/metadata";
import { BookError, id, revision } from "@7book/contracts";
import { fullCrop, rotationSuggestion, type PhotoTransform } from "@7book/contracts/photo-edit";
import { pool, transaction, type Tx } from "@7book/db";
import { similarity } from "@7book/selection";
import { correctPhotos, updateGallery } from "./account-gallery";
import { editBoard } from "./board";
import { captureBoardChange, saveBoardChange } from "./board-history";
import { lockProject, movePhotos, touchBook } from "./memories";
import { calendarApplies } from "./memory-order";
import { editPhoto } from "./photo-edit";
import { readBook } from "./books";

const dayMs = 86_400_000;
type Place = { latitude: number; longitude: number };
type ReviewChange = { kind: "place"; value: Place & { placeLabel: string } | { placeLabel: string } }
  | { kind: "date"; value: { day: string } | { capture: string } }
  | { kind: "rotation"; value: { revision: number; turn: 90 | 180 | 270 } }
  | { kind: "move"; value: { memory: string } }
  | { kind: "exception"; value: { reason: string } };
export type ReviewCard = { key: string; asset: string; title: string; evidence: string; references: string[];
  change: ReviewChange; alternatives: number; thumbnail: boolean; memory: string | null; repairable?: boolean };

type Row = {
  asset: string; state: string; thumb: boolean; raw: RawMetadata; overrides: RawMetadata; memory: string | null;
  trip: string | null; memory_title: string; location: string; latitude: number | null; longitude: number | null;
  rating: Record<string, unknown> | null; vector: string | null; calendar: string | null; calendar_state: string | null;
  calendar_latitude: number | null; calendar_longitude: number | null; dismissals: string[];
  visual_revision: number;
  original_missing: boolean;
  rotating: boolean;
  embed_checksum: string | null;
  picked: boolean;
};

export type ReviewUndo = { kind: "correction" | "board" | "rotation"; change: string };
export const reviewKey = z.string().regex(/^[0-9a-f]{64}$/u);

function samePlace(left: ReviewChange, right: ReviewChange) {
  if (left.kind !== "place" || right.kind !== "place") return false;
  const name = (label: string) => label.trim().normalize("NFC").toLocaleLowerCase();
  const a = name(left.value.placeLabel);
  const b = name(right.value.placeLabel);
  if (a && b && a !== b) return false;
  if ("latitude" in left.value && "latitude" in right.value) {
    return distanceKm(left.value, right.value) <= (a && b ? .10 : .035);
  }
  return Boolean(a && a === b);
}

async function candidates(db: Tx | typeof pool, owner: string, project: string, focus?: string) {
  const { rows } = await db.query<Row>(`SELECT pa.asset,a.state,a.visual_revision,a.original_missing,selected.asset IS NOT NULL AS picked,thumb.asset IS NOT NULL AS thumb,
    coalesce(md.raw,'{}') AS raw,pa.overrides,ma.memory,m.trip,m.title AS memory_title,
    CASE WHEN m.location_confirmed THEN m.location ELSE '' END AS location,
    CASE WHEN m.location_confirmed THEN m.latitude END AS latitude,
    CASE WHEN m.location_confirmed THEN m.longitude END AS longitude,
    ar.result AS rating,e.embedding::text AS vector,c.name AS calendar,c.state AS calendar_state,d.checksum AS embed_checksum,
    EXISTS(SELECT 1 FROM processing_task t WHERE t.kind='orientation' AND t.input_key=a.id::text||':'||d.checksum
      AND t.state IN ('pending','running','done')) AS rotating,
    c.latitude AS calendar_latitude,c.longitude AS calendar_longitude,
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
    return { ...row, metadata, day, tags: new Set(photoTags(row.rating).map((tag) => tag.toLowerCase())) };
  });
  const memories = Map.groupBy(photos.filter((photo) => photo.memory), (photo) => photo.memory);
  const byDay = Map.groupBy(photos.filter((photo) => photo.day !== null && photo.state === "ready"), (photo) => photo.day);
  const byTrip = Map.groupBy(photos.filter((photo) => photo.trip && photo.memory), (photo) => photo.trip);
  const vectorCache = new Map<string, number[]>();
  function vector(photo: typeof photos[number]) {
    const known = vectorCache.get(photo.asset);
    if (known) return known;
    const values = JSON.parse(photo.vector!) as number[];
    vectorCache.set(photo.asset, values);
    return values;
  }
  const cards: (ReviewCard & { confidence: number })[] = [];
  for (const photo of photos) {
    if (focus && photo.asset !== focus) continue;
    const { asset, memory, metadata } = photo;
    const proposals: (ReviewCard & { confidence: number; support: Map<string, number> })[] = [];
    const add = (confidence: number, change: ReviewChange, title: string, evidence: string, references: string[] = []) => {
      const identity = change.kind === "rotation" ? [change.kind, change.value.turn, photo.embed_checksum] : [change.kind, change.value];
      const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
      if (change.kind === "rotation" &&
        photo.dismissals.includes(createHash("sha256").update(JSON.stringify([change.kind, change.value])).digest("hex"))) return;
      const existing = proposals.findIndex((item) => item.key === key);
      const support = proposals[existing]?.support ?? new Map<string, number>();
      for (const reference of references) support.set(reference, Math.max(support.get(reference) ?? 0, confidence));
      if (existing >= 0 && proposals[existing].confidence >= confidence) return;
      const card = { key, asset, title, evidence, references: [], support, change, confidence, alternatives: 0, thumbnail: photo.thumb, memory,
        repairable: change.kind === "exception" && photo.original_missing && photo.picked };
      if (existing >= 0) proposals[existing] = card;
      else proposals.push(card);
    };
    const addPlace = (confidence: number, place: Place | null, label: string, evidence: string, anchor?: string) => {
      if (place || label) add(confidence, { kind: "place", value: { ...place, placeLabel: label.slice(0, 100) } },
        label || "Use this photo’s location", evidence, anchor ? [anchor] : []);
    };
    if (photo.state === "ready") {
      const rotation = rotationSuggestion.safeParse(photo.rating?.rotation);
      if (!photo.rotating && rotation.success && rotation.data.confidence >= .85) {
        const { turn, evidence } = rotation.data;
        add(1, { kind: "rotation", value: { turn, revision: photo.visual_revision } },
          turn === 180 ? "Turn this photo upright" : `Rotate ${turn === 90 ? "right" : "left"}`, evidence);
      }
      const needsPlace = !metadata.googlePlaceId && metadata.placeSource !== "Your correction" && !metadata.label && (!metadata.place || metadata.placeConflict);
      const peers = memory ? (memories.get(memory) ?? []).filter((item) => item.asset !== asset) : [];
      if (!metadata.googlePlaceId && photo.calendar && calendarApplies(photo.raw, photo.overrides, metadata)) {
        const matched = photo.calendar_state === "matched";
        addPlace(matched ? .99 : .73, metadata.place ?? point(photo.calendar_latitude, photo.calendar_longitude, true),
          photo.calendar, matched ? "The photo and a Google Calendar event point to this place." : "A Google Calendar event lists this place near the capture time.");
      }
      if (needsPlace) {
        addPlace(.79, point(photo.latitude, photo.longitude, true), photo.location, "This memory has a confirmed location.");
        for (const peer of peers) {
          if (!peer.metadata.placeConflict) addPlace(.66, peer.metadata.place, peer.metadata.label ?? "", "Another photo in this memory was taken here.",
            peer.thumb ? peer.asset : undefined);
        }
      }
      const nearby = photo.day === null || !photo.vector ? [] : [...new Map([
        ...Array.from({ length: 5 }, (_, index) => photo.day! + 1 - index).flatMap((day) => byDay.get(day) ?? []), ...peers,
      ].filter((peer) => peer.asset !== asset && peer.vector && peer.day !== null).map((peer) => [peer.asset, peer])).values()];
      for (const peer of nearby) {
        const age = Math.abs(photo.day! - peer.day!);
        const closeness = similarity(vector(photo), vector(peer));
        if (needsPlace && age <= 3 && closeness >= .78 && !peer.metadata.placeConflict) {
          addPlace(.82 + .14 * closeness - .06 * age, peer.metadata.place, peer.metadata.label ?? "",
            age === 0 ? "A visually similar photo from the same day was taken here." : "A visually similar photo from a nearby day was taken here.",
            peer.thumb ? peer.asset : undefined);
        }
        if (age && closeness >= .97 && peer.metadata.localDate && !peer.metadata.dateConflict && metadata.dateSource !== "Your correction") {
          add(.73, { kind: "date", value: { day: peer.metadata.localDate } }, "Use this capture date",
            "These photos look nearly identical and their recorded dates disagree.", peer.thumb ? [peer.asset] : []);
        }
        if (closeness >= .97 && peer.metadata.localDateTime && !peer.metadata.dateConflict
          && metadata.dateSource !== "Your correction" && peer.metadata.localDateTime !== metadata.localDateTime
          && peer.metadata.variantKeys.some((key) => metadata.variantKeys.includes(key))) {
          add(.91, { kind: "date", value: { capture: peer.metadata.localDateTime } }, "Use this capture time",
            "Another version of this photo has this capture time.", peer.thumb ? [peer.asset] : []);
        }
      }
      if ((!metadata.localDate || metadata.dateConflict) && !metadata.dateRange) {
        for (const peer of peers) {
          if (peer.metadata.localDate && !peer.metadata.dateConflict) {
            add(.61, { kind: "date", value: { day: peer.metadata.localDate } }, "Use this capture date",
              "Another photo in the same memory has this date.", peer.thumb ? [peer.asset] : []);
          }
        }
      }
      if (photo.trip && memory && !peers.length && photo.tags.size) {
        const others = Map.groupBy((byTrip.get(photo.trip) ?? []).filter((peer) => peer.memory !== memory), (peer) => peer.memory!);
        for (const [target, members] of others) {
          if (members.length < 2) continue;
          const shared = [...photo.tags].filter((tag) => members.filter((peer) => peer.tags.has(tag)).length >= Math.ceil(members.length / 2));
          if (!shared.length) continue;
          add(.62 + Math.min(shared.length, 4) * .025, { kind: "move", value: { memory: target } },
            "Move to " + members[0].memory_title, "This memory from the same trip shares " + shared.join(", ") + ".",
            members.filter((peer) => peer.thumb && shared.some((tag) => peer.tags.has(tag))).map((peer) => peer.asset));
        }
      }
    }
    const reason = photo.original_missing ? "Full-size photo unavailable" : photo.state === "failed" ? "This photo could not be opened"
      : photo.state !== "ready" ? "" : metadata.dateConflict ? "Capture dates disagree"
      : metadata.placeConflict ? "Photo locations disagree" : !metadata.localDate && !metadata.dateRange ? "Capture date unknown"
      : !metadata.place && !metadata.label && !metadata.googlePlaceId && metadata.placeSource !== "Your correction" ? "Place unknown" : "";
    if (reason) add(0, { kind: "exception", value: { reason } }, reason, photo.original_missing && photo.picked
      ? "The preview is still available. Upload the full-size version to use it in this book." : "Open the photo to review its details.");
    const distinct: typeof proposals = [];
    for (const proposed of proposals.sort((left, right) => right.confidence - left.confidence)) {
      const same = distinct.find((item) => samePlace(item.change, proposed.change));
      if (!same) distinct.push(proposed);
      else for (const [reference, confidence] of proposed.support) {
        same.support.set(reference, Math.max(same.support.get(reference) ?? 0, confidence));
      }
    }
    const active = distinct.filter(({ key }) => !photo.dismissals.includes(key));
    const alternatives = Map.groupBy(active, ({ change }) => change.kind);
    cards.push(...active.map(({ support, ...item }) => ({ ...item, alternatives: (alternatives.get(item.change.kind)?.length ?? 1) - 1,
      references: [...support].sort((left, right) => right[1] - left[1]).slice(0, 4).map(([id]) => id) })));
  }
  return cards.sort((a, b) => b.confidence - a.confidence);
}

export async function photoReview(owner: string, project: string, after?: string, prefer?: string, preferKey?: string, focus?: string) {
  const { rows: [book] } = await pool.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT library_import",
    [project, owner]);
  if (!book) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const [all, print] = await Promise.all([candidates(pool, owner, project, focus), focus ? null : readBook(owner, project)]);
  const reported = new Set<string>();
  for (const warning of print?.warnings.sort((left, right) => left.ppi - right.ppi) ?? []) {
    if (reported.has(warning.asset)) continue;
    reported.add(warning.asset);
    const reason = "Low print resolution";
    all.push({ key: createHash("sha256").update(reason + warning.asset).digest("hex"), asset: warning.asset,
      title: reason, evidence: `This photo prints at ${warning.ppi} PPI after cropping. The print target is 300 PPI.`,
      change: { kind: "exception", value: { reason } }, thumbnail: true, references: [], repairable: true,
      alternatives: 0, confidence: 0, memory: print?.photos.find(({ id }) => id === warning.asset)?.memory ?? null });
  }
  const rank = (item: ReviewCard & { confidence: number }) => item.confidence ? 10 + item.confidence
    : item.title === "Full-size photo unavailable" ? 2 : item.title === "Low print resolution" ? 1 : 0;
  all.sort((left, right) => rank(right) - rank(left));
  const scoped = focus ? all.filter(({ asset, change }) => asset === focus && change.kind !== "exception") : all;
  const assets = [...new Set(scoped.map(({ asset }) => asset))];
  const remaining = new Set(assets.slice(after ? assets.indexOf(after) + 1 : 0));
  const cards = scoped.filter(({ asset }) => remaining.has(asset));
  const alternative = prefer ? cards.find(({ asset, change }) => asset === prefer && change.kind !== "exception") : undefined;
  const requested = preferKey ? cards.find(({ asset, key }) => asset === prefer && key === preferKey) : undefined;
  return { card: (requested ?? alternative ?? cards[0]) as ReviewCard | undefined, revision: book.revision, remaining: remaining.size,
    suggestions: cards.filter(({ change }) => change.kind !== "exception").length,
    exceptions: cards.filter(({ change }) => change.kind === "exception").length };
}

export const reviewDecision = z.discriminatedUnion("decision", [
  z.object({ asset: id, key: reviewKey, decision: z.enum(["apply", "dismiss"]), revision }),
  z.object({ decision: z.literal("undo"), kind: z.enum(["correction", "board", "rotation"]), change: id }),
]);

export async function decidePhotoReview(owner: string, project: string, input: z.infer<typeof reviewDecision>) {
  if (input.decision === "undo") {
    if (input.kind === "board") await editBoard(owner, project, { op: "undo", change: input.change });
    if (input.kind === "correction") await updateGallery(owner, { op: "undoCorrection", change: input.change, project });
    if (input.kind === "rotation") {
      const { rows: [record] } = await pool.query<{ asset: string; visual_revision: number; prior_transform: PhotoTransform | null }>(
        `SELECT u.asset,u.visual_revision,u.prior_transform FROM photo_review_rotation_undo u
          JOIN project p ON p.id=u.project AND p.owner=$3 AND p.archived_at IS NULL
          JOIN project_asset pa ON pa.project=p.id AND pa.asset=u.asset AND pa.included
          WHERE u.id=$1 AND u.project=$2 AND NOT u.undone`, [input.change, project, owner]);
      if (!record) throw new BookError("UNDO_STALE", "This photo edit can no longer be undone.", 409);
      await editPhoto(owner, record.asset, { op: "restoreTransform", revision: record.visual_revision, transform: record.prior_transform },
        async (tx) => { await tx.query("UPDATE photo_review_rotation_undo SET undone=true WHERE id=$1", [input.change]); });
    }
    return { saved: true };
  }
  const pending = await transaction(async (tx) => {
    const book = await lockProject(tx, owner, project);
    if (book.revision !== input.revision) throw new BookError("REVIEW_CHANGED", "The book changed. Refresh this suggestion.", 409);
    const card = (await candidates(tx, owner, project, input.asset)).find(({ asset, key }) => asset === input.asset && key === input.key);
    if (!card) throw new BookError("REVIEW_CHANGED", "This suggestion changed. Refresh to get the latest one.", 409);
    if (input.decision === "dismiss") {
      await tx.query("INSERT INTO photo_review_dismissal(project,asset,suggestion) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [project, card.asset, card.key]);
      await touchBook(tx, project);
      return;
    }
    if (card.change.kind === "move") {
      const target = card.change.value.memory;
      if (!card.memory) throw new BookError("REVIEW_CHANGED", "The source memory changed. Refresh this suggestion.", 409);
      const before = await captureBoardChange(tx, project, [card.memory, target], [card.asset]);
      before.positions = [];
      before.photoPositions = (await tx.query<{ asset: string; board_position: number | null }>(
        "SELECT asset,board_position FROM project_asset WHERE project=$1 AND asset=$2", [project, card.asset])).rows;
      await movePhotos(tx, project, [card.asset], target, card.memory);
      if ((await tx.query("SELECT 1 FROM memory_asset WHERE memory=$1 LIMIT 1", [card.memory])).rowCount) {
        throw new BookError("REVIEW_CHANGED", "The source memory changed. Refresh this suggestion.", 409);
      }
      await tx.query("UPDATE memory SET included=false WHERE project=$1 AND id=$2", [project, card.memory]);
      const { rows: revisions } = await tx.query<{ id: string; revision: number }>(
        "SELECT id,revision FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, [card.memory, target]]);
      before.reviewMove = { asset: card.asset, target, revisions };
      await touchBook(tx, project);
      const change = randomUUID();
      await saveBoardChange(tx, owner, project, before, { change, revision: book.revision + 1, memory: target, message: "Photo moved." });
      return { undo: { kind: "board", change } as ReviewUndo };
    }
    if (card.change.kind === "rotation") return card.change;
    if (card.change.kind === "exception") throw new BookError("REVIEW_ACTION", "Open the photo to correct its details.");
    const { change } = await correctPhotos(tx, owner, { op: "correct", project, assets: [card.asset], fields: card.change.value });
    return { undo: { kind: "correction", change } as ReviewUndo };
  });
  if (pending && "undo" in pending) return { saved: true, undo: pending.undo };
  if (pending?.kind === "rotation") {
    const change = randomUUID();
    await editPhoto(owner, input.asset, { op: "edit", ...pending.value, crop: fullCrop }, async (tx, previous) => {
      await tx.query(`INSERT INTO photo_review_rotation_undo(id,project,asset,visual_revision,prior_transform) VALUES ($1,$2,$3,$4,$5)`,
        [change, project, input.asset, pending.value.revision + 1, previous]);
    });
    return { saved: true, undo: { kind: "rotation", change } as ReviewUndo };
  }
  return { saved: true };
}
