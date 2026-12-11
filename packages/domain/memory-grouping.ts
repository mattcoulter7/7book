import type { Tx } from "@7book/db";
import { groupCapture, groupDistance } from "@7book/clustering";
import { queueReadyComparisons } from "./comparison";

export type PhotoBook = { id: string; timezone: string; timezone_confirmed: boolean };
export type PhotoMetadata = { asset: string; raw: Record<string, unknown>; overrides: Record<string, unknown>; currentMemory?: string | null };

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
  const capture = groupCapture(photo.raw, photo.overrides);
  const { rows } = await tx.query<PhotoMetadata & { memory: string; protected: boolean; position: number; undated: boolean }>(`SELECT
      ma.memory,pa.asset,am.raw,pa.overrides,m.protected,m.position,m.start_date IS NULL AND m.title='Undated photos' AS undated
    FROM project_asset pa JOIN asset_metadata am ON am.asset=pa.asset
    JOIN asset a ON a.id=pa.asset AND a.state='ready' AND a.deleted_at IS NULL
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset AND NOT ma.excluded
    LEFT JOIN memory m ON m.id=ma.memory AND m.included
    WHERE pa.project=$1 AND pa.included`, [book.id]);
  const groups = new Map<string, { captures: ReturnType<typeof groupCapture>[]; protected: boolean; position: number; undated: boolean }>();
  let first = capture.day || "9999";
  let last = capture.day;
  for (const member of rows) {
    const parsed = groupCapture(member.raw, member.overrides);
    if (parsed.day) {
      if (parsed.day < first) first = parsed.day;
      if (parsed.day > last) last = parsed.day;
    }
    if (!member.memory || member.position === null) continue;
    const group = groups.get(member.memory) ?? { captures: [], protected: member.protected, position: member.position, undated: member.undated };
    if (member.asset !== photo.asset) group.captures.push(parsed);
    groups.set(member.memory, group);
  }
  const bookDays = last ? (Date.parse(last) - Date.parse(first)) / 86_400_000 : 0;
  const current = photo.currentMemory ? groups.get(photo.currentMemory) : undefined;
  const matches = [...groups].flatMap(([id, group]) => {
    if (id === photo.currentMemory || !group.captures.length) return [];
    const score = groupDistance(capture, group.captures, bookDays);
    if (score === null || (group.protected && score !== -1)) return [];
    if (current && !(current.undated && capture.day) && (score !== -1 || !group.protected && group.position >= current.position)) return [];
    return [{ id, score, position: group.position }];
  }).sort((a, b) => a.score - b.score || a.position - b.position || a.id.localeCompare(b.id));
  if (current && !matches.length && !(current.undated && capture.day)) return false;
  const memory = matches[0]?.id ?? await newMemory(tx, book.id, capture.day ? "Untitled memory" : "Undated photos");
  if (photo.currentMemory) {
    await tx.query(`UPDATE memory SET hero=CASE WHEN hero=$2 THEN NULL ELSE hero END,
      refresh_picks_at=now(),membership_revision=membership_revision+1,selection_revision=selection_revision+1,revision=revision+1 WHERE id=$1`,
    [photo.currentMemory, photo.asset]);
    await tx.query("DELETE FROM memory_asset WHERE memory=$1 AND asset=$2", [photo.currentMemory, photo.asset]);
    await tx.query(`DELETE FROM memory m WHERE m.id=$1 AND m.context_note='' AND NOT m.protected
      AND NOT EXISTS (SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id)
      AND NOT EXISTS (SELECT 1 FROM clustering_exception e WHERE e.suggestion=m.id)`, [photo.currentMemory]);
  }
  await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
    VALUES ($1,$2,$3,'suggested',$3)`, [memory, book.id, photo.asset]);
  await tx.query(`UPDATE memory SET start_date=CASE WHEN date_confirmed THEN start_date ELSE least(start_date,$2) END,
    end_date=CASE WHEN date_confirmed THEN end_date ELSE greatest(end_date,$2) END,refresh_picks_at=now(),
    membership_revision=membership_revision+1,revision=revision+1 WHERE id=$1`, [memory, capture.day || null]);
  await tx.query("DELETE FROM clustering_exception WHERE project=$1 AND asset=$2", [book.id, photo.asset]);
  await queueReadyComparisons(tx, memory, [photo.asset]);
  return true;
}
