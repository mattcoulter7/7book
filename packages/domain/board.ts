import { z } from "zod";
import { createHash } from "node:crypto";
import { BookError, id, ids, revision } from "@7book/contracts";
import { rememberedName } from "@7book/contracts/memory-name";
import type { Place } from "@7book/clustering/metadata";
import { transaction, type Tx } from "@7book/db";
import { lockProject, touchBook } from "./memories";
import { captureBoardChange, saveBoardChange, type BoardBefore } from "./board-history";
import { memoryEvidence, memoryOrder, orderMemories, type Destination, type MemoryOrder, type MemoryPosition } from "./memory-order";
import { editableProjectOwner } from "./sharing";
import { applyPlacement, placeFromMemory, placementRequest } from "./photo-placement";
import { effectivePhotoPlacement, rememberEditorialIntent } from "./place-day";
import { schedulePlaceEvidence } from "./place-work";

export type BoardPhoto = { id: string; name: string; stack: string | null; excluded: boolean; position: number | null; pinned: boolean;
  score?: number | null; preferred?: boolean; day?: string | null };
export type BoardMemory = { id: string; title: string; day: string | null; location: string; hero: string | null; accent: number;
  included: boolean; revision: number; photos: BoardPhoto[]; place: Place | null; inferred: boolean; distance: number | null;
  destinations?: Destination[];
  titleManual?: boolean;
  captionTitle?: string;
  pick_count?: number; placeId?: string | null; placePickConflict?: string | null };

async function orderedBoardMemories(tx: Tx, project: string, sort: MemoryOrder) {
  const { rows } = await tx.query<MemoryPosition & Pick<BoardMemory, "title" | "hero" | "accent" | "included" | "revision" | "pick_count">
    & { title_manual: boolean; place_pick_conflict: string | null }>(`SELECT
    m.id,m.title,start_date::text,end_date::text,date_confirmed,location,location_confirmed,latitude,longitude,position,hero,accent,included,
    revision,m.pick_count,m.place_regions,m.google_place_id,m.place_identity,m.place_id,m.title_manual,m.place_pick_conflict
    FROM memory m WHERE m.project=$1
      AND EXISTS (SELECT 1 FROM visible_memory_asset ma WHERE ma.memory=m.id)`, [project]);
  return orderMemories(rows, await memoryEvidence(tx, project), sort);
}

const orderKeyFor = (ids: string[]) => createHash("sha256").update(ids.join(",")).digest("hex");

export async function readBoard(actor: string, project: string, editor = false): Promise<{ revision: number; order: MemoryOrder; orderKey: string; memories: BoardMemory[]; tray: BoardPhoto[] }> {
  return transaction(async (tx) => {
  await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const owner = editor ? await editableProjectOwner(tx, actor, project) : actor;
  const { rows: [record] } = await tx.query<{ revision: number; memory_order: MemoryOrder }>(
    "SELECT revision,memory_order FROM project WHERE id=$1 AND owner=$2 AND NOT library_import AND NOT conversion_draft AND archived_at IS NULL", [project, owner]);
  if (!record) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const memories = await orderedBoardMemories(tx, project, record.memory_order);
  const { rows } = await tx.query<BoardPhoto & { memory: string | null }>(`SELECT a.id,a.name,ma.memory,ma.stack,coalesce(ma.excluded,false) AS excluded,
    s.position,coalesce(s.pinned,false) AS pinned, ma.stack_preferred_at IS NOT NULL AS preferred, rating.score
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=a.id
    LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=a.id
    LEFT JOIN LATERAL (SELECT (result->>'score')::int AS score FROM asset_analysis WHERE asset=a.id AND result ? 'score' ORDER BY created_at DESC LIMIT 1) rating ON true
    WHERE pa.project=$1 AND pa.owner=$2 AND pa.included ORDER BY pa.board_position NULLS LAST,s.position NULLS LAST,pa.imported_at,a.id`, [project, owner]);
  {
    const placements = new Map((await effectivePhotoPlacement(tx, owner!, project, rows.map(({ id }) => id))).map((row) => [row.asset, row]));
    for (const row of rows) row.day = placements.get(row.id)?.local_day ?? null;
  }
  const byMemory = Map.groupBy(rows, (row) => row.memory);
  return { revision: record.revision, order: record.memory_order, orderKey: orderKeyFor(memories.map(({ memory }) => memory.id)),
    memories: memories.map(({ memory: { id, title, title_manual, hero, accent, included, revision, pick_count, place_id, place_pick_conflict },
      day, location, place, destinations, inferred, distance }) =>
      ({ id, title: (title_manual ? title : location || rememberedName(title)) || day || "Undated memory", titleManual: title_manual,
        captionTitle: title_manual ? title : rememberedName(title), hero, accent, included, revision, day, location, place, inferred, distance, pick_count, destinations, placeId: place_id, placePickConflict: place_pick_conflict,
        photos: byMemory.get(id) ?? [] })),
    tray: byMemory.get(null) ?? [] };
  });
}

const memoryDestination = z.object({ kind: z.literal("memory"), memory: id, beforePhoto: id.nullable().optional() });
const orderKey = z.string().regex(/^[a-f0-9]{64}$/u).optional();
const destination = z.discriminatedUnion("kind", [memoryDestination, z.object({ kind: z.literal("tray"), beforePhoto: id.nullable().optional() })]);
export const boardAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), revision, request: id, from: id.nullable().optional(), assets: ids, target: destination, orderKey }),
  z.object({ op: z.literal("order"), revision, request: id, memory: id, before: id.nullable(), orderKey }),
  z.object({ op: z.literal("sort"), revision, request: id, order: memoryOrder }),
  z.object({ op: z.literal("undo"), change: id }),
]);
async function positions(tx: Tx, project: string, order: string[]) {
  await tx.query(`UPDATE memory m SET position=new.pos::int,revision=revision+1 FROM unnest($2::uuid[]) WITH ORDINALITY new(id,pos)
    WHERE m.project=$1 AND m.id=new.id AND m.position<>new.pos`, [project, order]);
}
function positionBefore(order: string[], moving: string, before: string | null) {
  const result = order.filter((id) => id !== moving);
  const index = before ? result.indexOf(before) : result.length;
  if (index < 0) throw new BookError("DROP_GONE", "That spot has changed. Pick a new destination.", 409);
  result.splice(index, 0, moving);
  return result;
}

export async function editBoard(owner: string, project: string, action: z.infer<typeof boardAction>) {
  return transaction(async (tx) => {
    const current = await lockProject(tx, owner, project, true);
    await tx.query("UPDATE project SET editorial_pending=false WHERE id=$1 AND editorial_pending", [project]);
      if (action.op === "undo") {
        const placement = await tx.query("SELECT 1 FROM place_change WHERE id=$1 AND project=$2", [action.change, project]);
        if (placement.rowCount) {
          const result = await applyPlacement(tx, owner, project, { op: "undoPlacement", change: action.change, request: placementRequest() });
          return { revision: result.revision, message: "Change undone." };
        }
        const { rows: [editorial] } = await tx.query<{ before_state: BoardBefore }>(`SELECT before_state FROM board_change
          WHERE id=$1 AND project=$2 AND owner=$3 AND NOT undone AND (
            result->>'memoryRevision' IS NULL AND after_revision=$4 OR EXISTS(SELECT 1 FROM memory m WHERE m.id=(result->>'memory')::uuid AND m.project=$2
              AND m.revision=(result->>'memoryRevision')::int))
          AND jsonb_array_length(before_state->'memories')=1 AND jsonb_array_length(before_state->'photos')=0
          AND before_state->>'kind' IS DISTINCT FROM 'photoOmission'
          AND NOT (before_state ? 'created' OR before_state ? 'attachments' OR before_state ? 'venueSplit' OR before_state ? 'venueMerge' OR before_state ? 'parent' OR before_state ? 'bookSettings')
          FOR UPDATE`, [action.change, project, owner, current.revision]);
        if (editorial) {
          const prior = editorial.before_state;
          const memory = prior.memories[0];
          const { rows: [valid] } = await tx.query<{ same: boolean }>(`SELECT NOT EXISTS(
            (SELECT asset FROM memory_asset WHERE memory=$1 EXCEPT SELECT asset FROM jsonb_populate_recordset(NULL::memory_asset,$2::jsonb))
            UNION ALL (SELECT asset FROM jsonb_populate_recordset(NULL::memory_asset,$2::jsonb) EXCEPT SELECT asset FROM memory_asset WHERE memory=$1)
          ) AS same`, [memory.id, JSON.stringify(prior.items)]);
          if (!valid.same) throw new BookError("UNDO_STALE", "The photos in this memory changed.", 409);
          if (prior.crop) {
            const restored = await tx.query(`UPDATE memory_asset ma SET focal_x=old.focal_x,focal_y=old.focal_y,crop_zoom=coalesce(old.crop_zoom,1)
              FROM jsonb_populate_recordset(NULL::memory_asset,$3::jsonb) old,asset a
              WHERE ma.memory=$1 AND ma.asset=$2 AND old.asset=ma.asset AND a.id=ma.asset AND a.deleted_at IS NULL`,
            [memory.id, prior.crop.asset, JSON.stringify(prior.items)]);
            if (!restored.rowCount) throw new BookError("UNDO_STALE", "This photo is no longer available.", 409);
            await tx.query("UPDATE memory SET revision=revision+1 WHERE id=$1", [memory.id]);
            await rememberEditorialIntent(tx, project, [memory.id]);
            await tx.query("UPDATE board_change SET undone=true WHERE id=$1", [action.change]);
            await touchBook(tx, project);
            return { revision: current.revision + 1, message: "Crop undone." };
          }
          await tx.query("UPDATE memory SET hero=NULL WHERE id=$1", [memory.id]);
          await tx.query("DELETE FROM selection_item WHERE memory=$1", [memory.id]);
          await tx.query("DELETE FROM stack_override WHERE memory=$1", [memory.id]);
          await tx.query(`UPDATE memory_asset ma SET stack=old.stack,excluded=old.excluded,focal_x=old.focal_x,focal_y=old.focal_y,crop_zoom=coalesce(old.crop_zoom,1),
            stack_preferred_at=old.stack_preferred_at FROM jsonb_populate_recordset(NULL::memory_asset,$2::jsonb) old
            WHERE ma.memory=$1 AND ma.asset=old.asset`, [memory.id, JSON.stringify(prior.items)]);
          await tx.query("INSERT INTO selection_item SELECT * FROM jsonb_populate_recordset(NULL::selection_item,$1::jsonb)", [JSON.stringify(prior.picks)]);
          await tx.query("INSERT INTO stack_override SELECT * FROM jsonb_populate_recordset(NULL::stack_override,$1::jsonb)", [JSON.stringify(prior.stacks)]);
          await tx.query(`UPDATE memory SET hero=$2,selection_accepted=$3,automatic_picks=$4,protected=$5,frame_order=coalesce($6,frame_order),revision=revision+1,
            stack_revision=stack_revision+1,selection_revision=selection_revision+1 WHERE id=$1`, [memory.id, memory.hero, memory.selection_accepted, memory.automatic_picks, memory.protected, memory.frame_order ?? null]);
          await rememberEditorialIntent(tx, project, [memory.id]);
          const { rows: members } = await tx.query<{ asset: string }>("SELECT asset FROM memory_asset WHERE memory=$1 ORDER BY asset", [memory.id]);
          await schedulePlaceEvidence(tx, current.owner, members.map(({ asset }) => asset), true, project);
          await tx.query("UPDATE board_change SET undone=true WHERE id=$1", [action.change]);
          await touchBook(tx, project);
          return { revision: current.revision + 1, message: "Change undone." };
        }
        const ordering = await tx.query(`SELECT 1 FROM board_change WHERE id=$1 AND project=$2
          AND jsonb_array_length(before_state->'memories')=0 AND jsonb_array_length(before_state->'items')=0
          AND before_state->>'kind' IS DISTINCT FROM 'photoOmission'
          AND NOT (before_state ? 'created' OR before_state ? 'attachments' OR before_state ? 'parent' OR before_state ? 'bookSettings')`, [action.change, project]);
        if (!ordering.rowCount) throw new BookError("UNDO_STALE", "This change cannot be undone on this book.", 409);
      } else if (action.op === "move") {
        const { rows: [replay] } = await tx.query<{ result: { change: string; revision: number; assets: string[]; boardResponse?: { change: string; revision: number; memory: string | null; message: string } }; same: boolean }>(
          "SELECT result,request->'boardRequest'=$3::jsonb AND project=$4 AS same FROM place_change WHERE actor=$1 AND request_id=$2",
          [owner, action.request, JSON.stringify(action), project]);
        if (replay) {
          if (!replay.same) throw new BookError("BOARD_CHANGED", "Use a new request for this move.", 409);
          return replay.result.boardResponse ?? { change: replay.result.change, revision: replay.result.revision, message: "Place updated." };
        }
        const target = action.target.kind === "memory" ? action.target.memory : null;
        const place = target ? await placeFromMemory(tx, project, target) : null;
        const { rows: members } = await tx.query<{ asset: string; memory: string | null; place_id: string | null }>(`SELECT pa.asset,ma.memory,m.place_id
          FROM project_asset pa LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
          LEFT JOIN memory m ON m.id=ma.memory WHERE pa.project=$1 AND pa.included AND pa.asset=ANY($2::uuid[])`, [project, action.assets]);
        if (members.length !== new Set(action.assets).size || action.from !== undefined && members.some((row) => row.memory !== action.from))
          throw new BookError("INVALID_MEMBERSHIP", "Some photos moved. Review the refreshed memories.", 409);
        if (members.some((row) => row.memory !== target)) {
          if (members.every((row) => row.place_id === place) && current.revision === action.revision)
            return { revision: current.revision, message: "These photos already have this place." };
          const result = await applyPlacement(tx, owner, project, {
            ...(place ? { op: "setPlace" as const, place } : { op: "clearPlace" as const }),
            assets: action.assets, revision: action.revision, request: action.request, boardRequest: action,
          });
          const { rows: [destination] } = await tx.query<{ memory: string }>(
            "SELECT memory FROM memory_asset WHERE project=$1 AND asset=ANY($2::uuid[]) ORDER BY memory LIMIT 1", [project, result.assets]);
          const response = { change: result.change, revision: result.revision, memory: destination?.memory ?? null, message: place ? "Place updated." : "Place cleared." };
          await tx.query("UPDATE place_change SET result=result||jsonb_build_object('boardResponse',$2::jsonb) WHERE id=$1", [result.change, JSON.stringify(response)]);
          return response;
        }

    }
    if (action.op === "undo") {
      const { rows: [change] } = await tx.query<{ before_state: BoardBefore; after_revision: number; undone: boolean; suggestion_automatic: boolean }>(
        "SELECT before_state,after_revision,undone,suggestion_automatic FROM board_change WHERE id=$1 AND owner=$2 AND project=$3 FOR UPDATE", [action.change, owner, project]);
      const stale = () => new BookError("UNDO_STALE", "The book has newer changes. Those edits have been kept.", 409);
      if (!change || change.undone) throw stale();
      if (current.revision !== change.after_revision) throw stale();
      const before = change.before_state;
      await tx.query(`UPDATE memory m SET position=p.position,revision=revision+1 FROM jsonb_to_recordset($2::jsonb) p(id uuid,position integer)
        WHERE m.project=$1 AND m.id=p.id AND m.position<>p.position`, [project, JSON.stringify(before.positions)]);
      if (before.photoPositions?.length) await tx.query(`UPDATE project_asset pa SET board_position=prior.board_position
        FROM jsonb_to_recordset($2::jsonb) prior(asset uuid,board_position int) WHERE pa.project=$1 AND pa.asset=prior.asset`,
      [project, JSON.stringify(before.photoPositions)]);
      if (before.memoryOrder) await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [project, before.memoryOrder]);
      await tx.query("UPDATE board_change SET undone=true WHERE id=$1", [action.change]);
      await touchBook(tx, project);
      return { revision: current.revision + 1, message: "Change undone." };
    }
    const { rows: [old] } = await tx.query<{ result: object }>("SELECT result FROM board_change WHERE id=$1 AND project=$2 AND owner=$3",
      [action.request, project, owner]);
    if (old) return old.result;
    if (current.revision !== action.revision) throw new BookError("BOARD_CHANGED", "The board changed. Try the move on the refreshed board.", 409);
    const requested = "target" in action && action.target.kind === "memory" ? action.target.memory : null;
    const assets = "assets" in action ? [...new Set(action.assets)] : [];
    const membership = action.op === "move" ? (await tx.query<{ asset: string; memory: string | null }>(`SELECT pa.asset,ma.memory
      FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.state='ready' AND a.deleted_at IS NULL
      LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
      WHERE pa.project=$1 AND pa.included AND pa.asset=ANY($2::uuid[])`, [project, assets])).rows : [];
    if (action.op === "move" && (membership.length !== assets.length || action.from !== undefined && membership.some((row) => row.memory !== action.from))) {
      throw new BookError("INVALID_MEMBERSHIP", "Some photos moved or became unavailable. Refresh to review them.", 409);
    }
    const sources = Map.groupBy(membership, (row) => row.memory);
    const changed = [...new Set([...sources.keys(), requested].filter((value): value is string => Boolean(value)))];
    const before = await captureBoardChange(tx, project, changed, assets);
    if (before.memories.length !== changed.length) throw new BookError("DROP_GONE", "That memory is unavailable.", 409);
    before.memories = [];
    before.items = [];
    before.picks = [];
    before.stacks = [];
    const reordering = action.op === "order";
    const order = reordering
      ? (await orderedBoardMemories(tx, project, current.memory_order)).map(({ memory }) => memory.id)
      : before.positions.map(({ id }) => id);
    if (reordering && "orderKey" in action && action.orderKey && orderKeyFor(order) !== action.orderKey) {
      throw new BookError("BOARD_CHANGED", "The order changed. Try the move on the refreshed board.", 409);
    }
    if (action.op === "sort" || reordering && current.memory_order.kind !== "manual") {
      before.memoryOrder = current.memory_order;
      await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [project, action.op === "sort" ? action.order : { kind: "manual" }]);
    }
    let target: string | null = null;
    if (action.op === "order") {
      if (!order.includes(action.memory)) throw new BookError("DROP_GONE", "That memory is unavailable.", 409);
      if (action.memory !== action.before) await positions(tx, project, positionBefore(order, action.memory, action.before));
    } else if (action.op !== "sort") {
      target = requested;
      {
        before.photoPositions = (await tx.query<{ asset: string; board_position: number | null }>(`SELECT pa.asset,pa.board_position FROM project_asset pa
          LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
          WHERE pa.project=$1 AND (pa.asset=ANY($2::uuid[]) OR ma.memory IS NOT DISTINCT FROM $3::uuid)`,
        [project, assets, target])).rows;
      }
      const anchor = action.target.beforePhoto;
      if (anchor !== undefined) {
        const { rows: remaining } = await tx.query<{ asset: string }>(`SELECT pa.asset FROM project_asset pa
          JOIN asset a ON a.id=pa.asset AND a.state='ready' AND a.deleted_at IS NULL
          LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset
          LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=pa.asset
          WHERE pa.project=$1 AND pa.included AND ma.memory IS NOT DISTINCT FROM $2::uuid AND NOT(pa.asset=ANY($3::uuid[]))
          ORDER BY pa.board_position NULLS LAST,s.position NULLS LAST,pa.imported_at,pa.asset`, [project, target, assets]);
        const ids = remaining.map((row) => row.asset);
        const index = anchor ? ids.indexOf(anchor) : ids.length;
        if (index === -1) throw new BookError("DROP_GONE", "That spot has changed. Pick a new destination.", 409);
        ids.splice(index, 0, ...assets);
        await tx.query(`UPDATE project_asset pa SET board_position=ordered.position::int
          FROM unnest($2::uuid[]) WITH ORDINALITY ordered(asset,position) WHERE pa.project=$1 AND pa.asset=ordered.asset`, [project, ids]);
      }
    }
    await touchBook(tx, project);
    const result = { change: action.request, revision: current.revision + 1, memory: target,
      message: action.op === "sort" ? "Book order updated." : action.op === "order" ? "Spread moved."
        : target ? "Photos moved." : "Photos reordered." };
    await saveBoardChange(tx, owner, project, before, result);
    return result;
  });
}
