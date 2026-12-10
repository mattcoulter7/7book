import type { Tx } from "@7book/db";
import { groupingFit, interpret, type Capture } from "@7book/clustering";
import { queueReadyComparisons } from "./comparison";

export type PhotoBook = { id: string; timezone: string; timezone_confirmed: boolean };
export type PhotoMetadata = { asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown> };

export async function queueGrouping(tx: Tx, project: string, asset: string) {
  await tx.query(`INSERT INTO processing_task(kind,input_key,payload)
    SELECT 'group',$1,$2 FROM asset WHERE id=$3 AND processing_canceled_at IS NULL AND deleted_at IS NULL
    ON CONFLICT (kind,input_key) DO UPDATE SET state='pending',attempt=0,available_at=now(),dispatched_at=NULL
    WHERE processing_task.state IN ('done','failed','canceled')`, [project + ":" + asset, { project, asset }, asset]);
}

export async function newMemory(tx: Tx, project: string, title = "Untitled memory") {
  const { rows: [memory] } = await tx.query<{ id: string }>(`INSERT INTO memory(project,position,title)
    SELECT $1,coalesce(max(position),0)+1,$2 FROM memory WHERE project=$1 RETURNING id`, [project, title]);
  const accent = Number.parseInt(memory.id.slice(0, 8), 16) % 4;
  await tx.query("UPDATE memory SET accent=$2 WHERE id=$1", [memory.id, accent]);
  return memory.id;
}

export async function groupPhoto(tx: Tx, book: PhotoBook, photo: PhotoMetadata) {
  const interpreted = interpret(photo.raw, photo.overrides);
  const { capture, reasons } = interpreted;
  let suggestion: string | null = null;
  if (capture) {
    const { rows } = await tx.query<PhotoMetadata & { memory: string; protected: boolean }>(`SELECT
        ma.memory,ma.asset,am.raw,pa.overrides,m.protected
      FROM memory_asset ma JOIN memory m ON m.id=ma.memory
      JOIN asset_metadata am ON am.asset=ma.asset
      JOIN project_asset pa ON pa.project=ma.project AND pa.asset=ma.asset
      WHERE ma.project=$1 AND m.included AND NOT ma.excluded AND pa.included`, [book.id]);
    const groups = new Map<string, { captures: Capture[]; protected: boolean }>();
    for (const member of rows) {
      const parsed = interpret(member.raw, member.overrides).capture;
      if (!parsed) continue;
      const group = groups.get(member.memory) ?? { captures: [], protected: member.protected };
      group.captures.push(parsed);
      groups.set(member.memory, group);
    }
    const matches = Array.from(groups).flatMap(([id, group]) => {
      const ordered = group.captures.sort((a, b) => a.at - b.at);
      const closest = ordered.reduce((best, current) => Math.abs(current.at - capture.at) < Math.abs(best.at - capture.at) ? current : best);
      const first = groupingFit(capture, ordered[0], closest);
      const last = groupingFit(capture, ordered[ordered.length - 1], closest);
      return first === "separate" || last === "separate" ? [] : [{
        id, certain: first === "fit" && last === "fit" && !group.protected,
        gap: Math.abs(closest.at - capture.at),
      }];
    }).sort((a, b) => a.gap - b.gap || a.id.localeCompare(b.id));
    if (matches.length === 0 || (matches.length === 1 && matches[0].certain)) {
      const memory = matches[0]?.id ?? await newMemory(tx, book.id);
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
        VALUES ($1,$2,$3,'suggested',$3)`, [memory, book.id, photo.asset]);
      await tx.query(`UPDATE memory SET start_date=least(start_date,$2),end_date=greatest(end_date,$2),
        membership_revision=membership_revision+1,revision=revision+1 WHERE id=$1`, [memory, capture.day]);
      await tx.query("DELETE FROM clustering_exception WHERE project=$1 AND asset=$2", [book.id, photo.asset]);
      await queueReadyComparisons(tx, memory, [photo.asset]);
      return;
    }
    reasons.push(matches.length > 1 ? "Could fit several memories" : "Confirm this memory");
    suggestion = matches[0].id;
  }
  await tx.query(`INSERT INTO clustering_exception(project,asset,reasons,suggestion) VALUES ($1,$2,$3,$4)
    ON CONFLICT (project,asset) DO UPDATE SET reasons=excluded.reasons,suggestion=excluded.suggestion WHERE clustering_exception.resolution IS NULL`,
  [book.id, photo.asset, reasons, suggestion]);
}
