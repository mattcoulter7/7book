import { z } from "zod";
import { BookError, id, ids, revision } from "@7book/contracts";
import { distanceKm } from "@7book/clustering";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction, type Tx } from "@7book/db";
import { lockProject, movePhotos, touchBook } from "./memories";
import { newMemory } from "./memory-grouping";

export type BoardPhoto = { id: string; name: string; stack: string | null; excluded: boolean; position: number | null; pinned: boolean };
export type BoardMemory = { id: string; title: string; day: string | null; location: string; hero: string | null; accent: number;
  included: boolean; revision: number; photos: BoardPhoto[] };

export async function readBoard(owner: string, project: string): Promise<{ revision: number; memories: BoardMemory[]; tray: BoardPhoto[] }> {
  const { rows: [record] } = await pool.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 AND NOT library_import", [project, owner]);
  if (!record) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const { rows: memories } = await pool.query<Omit<BoardMemory, "photos">>(`SELECT id,title,start_date::text AS day,location,hero,accent,included,revision
    FROM memory WHERE project=$1 ORDER BY position,start_date NULLS LAST,id`, [project]);
  const { rows } = await pool.query<BoardPhoto & { memory: string | null }>(`SELECT a.id,a.name,ma.memory,ma.stack,coalesce(ma.excluded,false) AS excluded,
    s.position,coalesce(s.pinned,false) AS pinned
    FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL AND a.state='ready'
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=a.id
    LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=a.id
    WHERE pa.project=$1 AND pa.owner=$2 AND pa.included ORDER BY s.position NULLS LAST,pa.imported_at,a.id`, [project, owner]);
  const byMemory = Map.groupBy(rows, (row) => row.memory);
  return { revision: record.revision, memories: memories.map((memory) => ({ ...memory, photos: byMemory.get(memory.id) ?? [] })),
    tray: byMemory.get(null) ?? [] };
}

const destination = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("memory"), memory: id }),
  z.object({ kind: z.literal("new"), before: id.nullable() }),
  z.object({ kind: z.literal("tray") }),
]);
export const boardAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), revision, request: id, from: id.nullable(), assets: ids, target: destination }),
  z.object({ op: z.literal("order"), revision, request: id, memory: id, before: id.nullable() }),
  z.object({ op: z.literal("undo"), change: id }),
]);
type Before = { memories: { id: string; hero: string | null; selection_accepted: boolean; protected: boolean }[];
  positions: { id: string; position: number }[]; items: unknown[]; picks: unknown[]; stacks: unknown[]; exceptions: unknown[];
  photos: string[]; created?: string };

async function capture(tx: Tx, project: string, memories: string[], photos: string[]): Promise<Before> {
  const [{ rows: active }, { rows: positions }, { rows: items }, { rows: picks }, { rows: stacks }, { rows: exceptions }] = await Promise.all([
    tx.query("SELECT id,hero,selection_accepted,protected FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, memories]),
    tx.query("SELECT id,position FROM memory WHERE project=$1 ORDER BY position,start_date NULLS LAST,id", [project]),
    tx.query("SELECT * FROM memory_asset WHERE project=$1 AND memory=ANY($2::uuid[])", [project, memories]),
    tx.query("SELECT * FROM selection_item WHERE memory=ANY($1::uuid[])", [memories]),
    tx.query("SELECT * FROM stack_override WHERE memory=ANY($1::uuid[])", [memories]),
    tx.query("SELECT * FROM clustering_exception WHERE project=$1 AND asset=ANY($2::uuid[])", [project, photos]),
  ]);
  return { memories: active, positions, items, picks, stacks, exceptions, photos };
}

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
    const current = await lockProject(tx, owner, project);
    if (action.op === "undo") {
      const { rows: [change] } = await tx.query<{ before_state: Before; after_revision: number; undone: boolean }>(
        "SELECT before_state,after_revision,undone FROM board_change WHERE id=$1 AND owner=$2 AND project=$3 FOR UPDATE", [action.change, owner, project]);
      if (!change || change.undone || current.revision !== change.after_revision) throw new BookError("UNDO_STALE", "The book changed after that move. The newer edits have been kept.", 409);
      const before = change.before_state;
      const affected = [...before.memories.map((item) => item.id), ...(before.created ? [before.created] : [])];
      await tx.query("UPDATE memory SET hero=NULL WHERE id=ANY($1::uuid[])", [affected]);
      await tx.query("DELETE FROM memory_asset WHERE memory=ANY($1::uuid[])", [affected]);
      await tx.query("DELETE FROM clustering_exception WHERE project=$1 AND asset=ANY($2::uuid[])", [project, before.photos]);
      if (before.created) await tx.query("DELETE FROM memory WHERE id=$1 AND project=$2", [before.created, project]);
      await tx.query("INSERT INTO memory_asset SELECT * FROM jsonb_populate_recordset(NULL::memory_asset,$1::jsonb)", [JSON.stringify(before.items)]);
      await tx.query("INSERT INTO selection_item SELECT * FROM jsonb_populate_recordset(NULL::selection_item,$1::jsonb)", [JSON.stringify(before.picks)]);
      await tx.query("INSERT INTO stack_override SELECT * FROM jsonb_populate_recordset(NULL::stack_override,$1::jsonb)", [JSON.stringify(before.stacks)]);
      await tx.query("INSERT INTO clustering_exception SELECT * FROM jsonb_populate_recordset(NULL::clustering_exception,$1::jsonb)", [JSON.stringify(before.exceptions)]);
      for (const memory of before.memories) await tx.query(`UPDATE memory SET hero=$2,selection_accepted=$3,protected=$4,
        revision=revision+1,membership_revision=membership_revision+1,selection_revision=selection_revision+1,stack_revision=stack_revision+1
        WHERE id=$1`, [memory.id, memory.hero, memory.selection_accepted, memory.protected]);
      await tx.query(`UPDATE memory m SET position=p.position,revision=revision+1 FROM jsonb_to_recordset($2::jsonb) p(id uuid,position integer)
        WHERE m.project=$1 AND m.id=p.id AND m.position<>p.position`, [project, JSON.stringify(before.positions)]);
      await tx.query("UPDATE board_change SET undone=true WHERE id=$1", [action.change]);
      await touchBook(tx, project);
      return { revision: current.revision + 1, message: "Change undone." };
    }
    const { rows: [old] } = await tx.query<{ result: object }>("SELECT result FROM board_change WHERE id=$1 AND project=$2 AND owner=$3",
      [action.request, project, owner]);
    if (old) return old.result;
    if (current.revision !== action.revision) throw new BookError("BOARD_CHANGED", "The board changed. Try the move on the refreshed board.", 409);
    const requested = action.op === "move" && action.target.kind === "memory" ? action.target.memory : null;
    const changed = action.op === "move" ? [...new Set([action.from, requested].filter((value): value is string => Boolean(value)))] : [];
    const assets = action.op === "move" ? [...new Set(action.assets)] : [];
    const before = await capture(tx, project, changed, assets);
    if (before.memories.length !== changed.length) throw new BookError("DROP_GONE", "That memory is unavailable.", 409);
    const order = before.positions.map((memory) => memory.id);
    let target: string | null = null;
    if (action.op === "order") {
      if (!order.includes(action.memory)) throw new BookError("DROP_GONE", "That memory is unavailable.", 409);
      if (action.memory !== action.before) await positions(tx, project, positionBefore(order, action.memory, action.before));
    } else {
      target = requested;
      if (action.target.kind === "new") {
        target = await newMemory(tx, project);
        before.created = target;
        await positions(tx, project, positionBefore(order, target, action.target.before));
        const { rows } = await tx.query<{ raw: Record<string, unknown>; overrides: Record<string, unknown> }>(`SELECT md.raw,pa.overrides
          FROM project_asset pa JOIN asset_metadata md ON md.asset=pa.asset WHERE pa.project=$1 AND pa.asset=ANY($2::uuid[])`, [project, assets]);
        if (rows.length === assets.length) {
          const evidence = rows.map((row) => normalizeMetadata(row.raw, row.overrides));
          const dates = evidence.flatMap((row) => row.localDate && !row.dateConflict ? [row.localDate] : []).sort();
          const first = evidence[0];
          const place = first.place && evidence.every((row) => row.place && !row.placeConflict && distanceKm(first.place!, row.place) <= 2)
            ? first.place : null;
          const label = first.label && evidence.every((row) => row.label === first.label && !row.placeConflict) ? first.label : "";
          await tx.query("UPDATE memory SET start_date=$2,end_date=$3,location=$4,latitude=$5,longitude=$6 WHERE id=$1",
            [target, dates.length === assets.length ? dates[0] : null, dates.length === assets.length ? dates.at(-1) : null,
              label, place?.latitude ?? null, place?.longitude ?? null]);
        }
      }
      await movePhotos(tx, project, assets, target, action.from ?? undefined);
    }
    await touchBook(tx, project);
    const result = { change: action.request, revision: current.revision + 1, memory: target,
      message: action.op === "order" ? "Spread moved." : target ? "Photos moved." : "Photos returned to Unsorted." };
    await tx.query("INSERT INTO board_change(id,project,owner,before_state,after_revision,result) VALUES ($1,$2,$3,$4,$5,$6)",
      [action.request, project, owner, before, result.revision, result]);
    return result;
  });
}
