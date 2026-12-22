import { createHash } from "node:crypto";
import { z } from "zod";
import { BookError, id, revision } from "@7book/contracts";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { transaction, type Tx } from "@7book/db";
import { suggest } from "@7book/selection";
import { captureBoardChange, saveBoardChange, type BoardBefore } from "./board-history";
import { lockProject, reviewData, savePicks, touchBook, type Memory } from "./memories";
import { rememberEditorialIntent } from "./place-day";

export const photoOmissionInput = z.object({ project: id, assets: z.array(id).min(1).max(galleryPhotoLimit), revision, excluded: z.boolean(), request: id });
type Omission = z.infer<typeof photoOmissionInput>;
type Result = { revision: number; change: string | null; message: string };
type OmissionBefore = BoardBefore & { kind: "photoOmission"; input: Omission; after: string };

async function fingerprint(tx: Tx, project: string, memories: string[]) {
  const { rows } = await tx.query(`SELECT m.id,m.revision,m.hero,m.automatic_picks,m.selection_accepted,m.protected,m.frame_order,
    (SELECT jsonb_agg(to_jsonb(ma) ORDER BY ma.asset) FROM memory_asset ma WHERE ma.memory=m.id) AS items,
    (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.position) FROM selection_item s WHERE s.memory=m.id) AS picks,
    (SELECT jsonb_agg(to_jsonb(so) ORDER BY so.left_asset,so.right_asset) FROM stack_override so WHERE so.memory=m.id) AS stacks
    FROM memory m WHERE m.project=$1 AND m.id=ANY($2::uuid[]) ORDER BY m.id`, [project, memories]);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

/** Leave photos out of the printed book without removing their library or book membership. */
export async function editPhotoOmission(owner: string, input: Omission) {
  return transaction(async tx => {
    const book = await lockProject(tx, owner, input.project);
    const assets = [...new Set(input.assets)].sort();
    const canonical = { ...input, assets };
    const { rows: [replay] } = await tx.query<{ result: Result; same: boolean }>(`SELECT result,
      before_state->>'kind'='photoOmission' AND before_state->'input'=$4::jsonb AS same
      FROM board_change WHERE id=$1 AND project=$2 AND owner=$3`, [input.request, input.project, owner, JSON.stringify(canonical)]);
    if (replay) {
      if (!replay.same) throw new BookError("REQUEST_CHANGED", "Try again with a new photo selection.", 409);
      return replay.result;
    }
    if (book.revision !== input.revision) throw new BookError("BOOK_CHANGED", "Your book changed. Review these photos again.", 409);
    const { rows: members } = await tx.query<{ asset: string; memory: string; excluded: boolean }>(`SELECT ma.asset,ma.memory,ma.excluded FROM memory_asset ma
      JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset AND pa.included
      JOIN asset a ON a.id=ma.asset AND a.owner=$1 AND a.state='ready' AND a.deleted_at IS NULL AND NOT a.original_missing
      WHERE ma.project=$2 AND ma.asset=ANY($3::uuid[])`, [owner, input.project, assets]);
    if (members.length !== assets.length) throw new BookError("PHOTO_NOT_AVAILABLE", "Choose photos that are placed in this book.", 409);
    const changed = members.filter(member => member.excluded !== input.excluded);
    if (!changed.length) return { revision: book.revision, change: null, message: input.excluded ? "These photos are already left out." : "These photos are already available to print." };
    const affected = [...Map.groupBy(changed, member => member.memory).entries()];
    const memoryIds = affected.map(([memory]) => memory).sort();
    const before = await captureBoardChange(tx, input.project, memoryIds, []);
    for (const [memoryId, members] of affected) {
      const { rows: [memory] } = await tx.query<Memory>("SELECT * FROM memory WHERE id=$1 AND project=$2", [memoryId, input.project]);
      if (!memory || memory.place_pick_conflict) throw new BookError("PICK_CHANGED", "Review the saved choices in this visit first.", 409);
      const { candidates, picks } = await reviewData(tx, memoryId, undefined, memory.automatic_picks);
      const selected = new Set(members.map(member => member.asset));
      if (input.excluded && candidates.every(candidate => candidate.excluded || selected.has(candidate.id))) {
        throw new BookError("LAST_PHOTO", "Leave out the entire memory if you do not want any photo from that visit to print.", 409);
      }
      await tx.query("UPDATE memory_asset SET excluded=$3 WHERE memory=$1 AND asset=ANY($2::uuid[])", [memoryId, [...selected], input.excluded]);
      let next = input.excluded ? picks.filter(pick => !selected.has(pick.asset)) : picks;
      if (memory.automatic_picks || !next.length) {
        const refreshed = await reviewData(tx, memoryId, undefined, memory.automatic_picks);
        // Keep the unaffected visible choices, including unpinned cropped or
        // ordered frames. Fill only the holes left by the explicit omission.
        const retained = new Map(next.map(pick => [pick.asset, pick.pinned]));
        next = suggest(refreshed.candidates, next.map(pick => ({ ...pick, pinned: true })), refreshed.overrides, undefined, memory.pick_count).picks
          .map(pick => ({ ...pick, pinned: retained.get(pick.asset) ?? false }));
      }
      const hero = memory.hero && next.some(pick => pick.asset === memory.hero) ? memory.hero : next[0]?.asset ?? null;
      await savePicks(tx, memory, next, hero, "photoOmission", memory.automatic_picks);
    }
    await rememberEditorialIntent(tx, input.project, memoryIds);
    await touchBook(tx, input.project);
    const after = await fingerprint(tx, input.project, memoryIds);
    const result = { revision: book.revision + 1, change: input.request, memory: null, message: input.excluded ? "Photos left out of the book." : "Photos available to print again." };
    await saveBoardChange(tx, owner, input.project, { ...before, kind: "photoOmission", input: canonical, after } as OmissionBefore, result);
    return result;
  });
}

export async function undoPhotoOmission(owner: string, project: string, change: string) {
  return transaction(async tx => {
    const book = await lockProject(tx, owner, project);
    const { rows: [record] } = await tx.query<{ before_state: OmissionBefore; after_revision: number; undone: boolean }>(`SELECT before_state,after_revision,undone FROM board_change
      WHERE id=$1 AND owner=$2 AND project=$3 AND before_state->>'kind'='photoOmission' FOR UPDATE`, [change, owner, project]);
    const stale = () => new BookError("UNDO_STALE", "The book has newer changes. Your newer edits have been kept.", 409);
    if (!record || record.undone || book.revision !== record.after_revision) throw stale();
    const prior = record.before_state;
    const memories = prior.memories.map(memory => memory.id);
    if (!memories.length || await fingerprint(tx, project, memories) !== prior.after) throw stale();
    await tx.query("UPDATE memory SET hero=NULL WHERE project=$1 AND id=ANY($2::uuid[])", [project, memories]);
    await tx.query("DELETE FROM selection_item WHERE memory=ANY($1::uuid[])", [memories]);
    await tx.query("DELETE FROM stack_override WHERE memory=ANY($1::uuid[])", [memories]);
    await tx.query(`UPDATE memory_asset ma SET stack=old.stack,excluded=old.excluded,focal_x=old.focal_x,focal_y=old.focal_y,crop_zoom=coalesce(old.crop_zoom,1),
      stack_preferred_at=old.stack_preferred_at FROM jsonb_populate_recordset(NULL::memory_asset,$3::jsonb) old
      WHERE ma.project=$1 AND ma.memory=ANY($2::uuid[]) AND ma.memory=old.memory AND ma.asset=old.asset`, [project, memories, JSON.stringify(prior.items)]);
    await tx.query("INSERT INTO selection_item SELECT * FROM jsonb_populate_recordset(NULL::selection_item,$1::jsonb)", [JSON.stringify(prior.picks)]);
    await tx.query("INSERT INTO stack_override SELECT * FROM jsonb_populate_recordset(NULL::stack_override,$1::jsonb)", [JSON.stringify(prior.stacks)]);
    await tx.query(`UPDATE memory m SET hero=old.hero,selection_accepted=old.selection_accepted,automatic_picks=old.automatic_picks,protected=old.protected,
      frame_order=coalesce(old.frame_order,m.frame_order),revision=m.revision+1,stack_revision=m.stack_revision+1,selection_revision=m.selection_revision+1
      FROM jsonb_to_recordset($2::jsonb) old(id uuid,hero uuid,selection_accepted boolean,automatic_picks boolean,protected boolean,frame_order uuid[])
      WHERE m.project=$1 AND m.id=old.id`, [project, JSON.stringify(prior.memories)]);
    await rememberEditorialIntent(tx, project, memories);
    await tx.query("UPDATE board_change SET undone=true WHERE id=$1", [change]);
    await touchBook(tx, project);
    return { revision: book.revision + 1, message: "Change undone." };
  });
}
