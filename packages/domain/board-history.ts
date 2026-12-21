import type { Tx } from "@7book/db";
import type { MemoryOrder } from "./memory-order";

export type BoardBefore = { memories: { id: string; hero: string | null; selection_accepted: boolean; protected: boolean; automatic_picks?: boolean; included?: boolean; frame_order?: string[] }[];
  positions: { id: string; position: number }[]; items: unknown[]; picks: unknown[]; stacks: unknown[]; exceptions: unknown[];
  photos: string[]; created?: string; attachments?: { asset: string; imported_at: string | null }[];
  photoPositions?: { asset: string; board_position: number | null }[]; memoryOrder?: MemoryOrder;
  reviewMove?: { asset: string; target: string; revisions: { id: string; revision: number }[];
    beforeRevisions?: { id: string; revision: number }[] };
  parent?: { id: string; trip: string | null; trip_confirmed: boolean };
  venueMerge?: string[];
  venueSplit?: {
    created: string[]; trips: string[];
    sources: { id: string; trip: string | null; grouping: string | null; location: string; start_date: string | null;
      end_date: string | null; place_regions: string[]; automatic_title_attempted: boolean; fingerprint: string }[];
  };
};

export async function captureBoardChange(tx: Tx, project: string, memories: string[], photos: string[]): Promise<BoardBefore> {
  const [{ rows: active }, { rows: positions }, { rows: items }, { rows: picks }, { rows: stacks }, { rows: exceptions }] = await Promise.all([
    tx.query("SELECT id,hero,selection_accepted,protected,automatic_picks,included,frame_order FROM memory WHERE project=$1 AND id=ANY($2::uuid[])", [project, memories]),
    tx.query("SELECT id,position FROM memory WHERE project=$1 ORDER BY position,start_date NULLS LAST,id", [project]),
    tx.query("SELECT * FROM memory_asset WHERE project=$1 AND memory=ANY($2::uuid[])", [project, memories]),
    tx.query("SELECT * FROM selection_item WHERE memory=ANY($1::uuid[])", [memories]),
    tx.query("SELECT * FROM stack_override WHERE memory=ANY($1::uuid[])", [memories]),
    tx.query("SELECT * FROM clustering_exception WHERE project=$1 AND asset=ANY($2::uuid[])", [project, photos]),
  ]);
  return { memories: active, positions, items, picks, stacks, exceptions, photos };
}

export async function saveBoardChange(tx: Tx, owner: string, project: string, before: BoardBefore,
  result: { change: string; revision: number; memory: string | null; message: string; memoryRevision?: number }) {
  await tx.query("INSERT INTO board_change(id,project,owner,before_state,after_revision,result) VALUES ($1,$2,$3,$4,$5,$6)",
    [result.change, project, owner, before, result.revision, result]);
}
