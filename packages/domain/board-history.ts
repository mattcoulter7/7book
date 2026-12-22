import type { Tx } from "@7book/db";
import type { MemoryOrder } from "./memory-order";
import type { BookSettings } from "./books";
import type { SavedComposition } from "./book-editorial";

export type BoardBefore = { memories: { id: string; hero: string | null; selection_accepted: boolean; protected: boolean; automatic_picks?: boolean; included?: boolean; frame_order?: string[]; pick_count?: number; refresh_picks_at?: string | null }[];
  positions: { id: string; position: number }[]; items: unknown[]; picks: unknown[]; stacks: unknown[];
  photos: string[];
  crop?: { asset: string };
  bookSettings?: BookSettings; bookComposition?: SavedComposition | null;
  photoPositions?: { asset: string; board_position: number | null }[]; memoryOrder?: MemoryOrder;
};

export async function captureBoardChange(tx: Tx, project: string, memories: string[], photos: string[]): Promise<BoardBefore> {
  const [{ rows: active }, { rows: positions }, { rows: items }, { rows: picks }, { rows: stacks }] = await Promise.all([
    tx.query("SELECT id,hero,selection_accepted,protected,automatic_picks,included,frame_order,pick_count,refresh_picks_at FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, memories]),
    tx.query("SELECT id,position FROM memory WHERE project=$1 ORDER BY position,start_date NULLS LAST,id", [project]),
    tx.query("SELECT * FROM memory_asset WHERE project=$1 AND memory=ANY($2::uuid[])", [project, memories]),
    tx.query("SELECT * FROM selection_item WHERE memory=ANY($1::uuid[])", [memories]),
    tx.query("SELECT * FROM stack_override WHERE memory=ANY($1::uuid[])", [memories]),
  ]);
  return { memories: active, positions, items, picks, stacks, photos };
}

export async function saveBoardChange(tx: Tx, owner: string, project: string, before: BoardBefore,
  result: { change: string; revision: number; memory: string | null; message: string; memoryRevision?: number }) {
  await tx.query("INSERT INTO board_change(id,project,owner,before_state,after_revision,result) VALUES ($1,$2,$3,$4,$5,$6)",
    [result.change, project, owner, before, result.revision, result]);
}
