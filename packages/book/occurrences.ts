import type { CropIntent, Page, Rect, Scene, SceneFrame } from "./types";

export type Occurrence = {
  asset: string; memory?: string; page: number; side: Page["side"]; role: "cover" | "interior";
  frame: number; bounds: Rect; revision: number;
};
export type OccurrenceIndex = { byAsset: Record<string, Occurrence[]>; byMemory: Record<string, Occurrence[]> };

export function bookOccurrences(scene: Scene): OccurrenceIndex {
  const byAsset: Record<string, Occurrence[]> = Object.create(null);
  const byMemory: Record<string, Occurrence[]> = Object.create(null);
  for (const page of scene.pages) {
    if (!page.memory && page.label !== "Title") continue;
    for (const [frame, { asset, x, y, w, h }] of page.frames.entries()) {
      const occurrence: Occurrence = { asset, memory: page.memory, page: page.number, side: page.side,
        role: page.memory ? "interior" : "cover", frame, bounds: { x, y, w, h }, revision: scene.revision };
      (byAsset[asset] ??= []).push(occurrence);
      if (page.memory) (byMemory[page.memory] ??= []).push(occurrence);
    }
  }
  return { byAsset: { ...byAsset }, byMemory: { ...byMemory } };
}

export function resolveOccurrence(index: OccurrenceIndex, target: Pick<Occurrence, "asset"> & Partial<Occurrence>) {
  const candidates = (index.byAsset[target.asset] ?? []).filter((item) => !target.role || item.role === target.role);
  return candidates.find((item) => target.frame !== undefined && item.frame === target.frame && item.page === target.page &&
      (!target.side || item.side === target.side) && (target.revision === undefined || item.revision === target.revision))
    ?? candidates.find((item) => item.page === target.page && (!target.side || item.side === target.side))
    ?? candidates.find((item) => target.side && item.side === target.side)
    ?? candidates[0];
}

export function occurrenceLabel(item: Occurrence) {
  return item.role === "cover" ? "Cover" : `Page ${item.page}`;
}

export function occurrenceLink(project: string, item: Occurrence, zoom = false) {
  return `/projects/${project}?view=book&page=${item.page}&photo=${item.asset}&side=${item.side}&role=${item.role}&frame=${item.frame}&revision=${item.revision}${zoom ? "&zoom=1" : ""}#book-pages`;
}

/** The two rendered halves of a panorama share one source-image region. */
export function cropRegion(spread: readonly Page[], page: Page, frame: SceneFrame): Rect {
  const facing = spread.find((other) => page.memory && other.memory === page.memory && other.side !== page.side &&
    other.number === page.number + (page.side === "left" ? 1 : -1));
  const other = facing?.frames.find((candidate) => candidate.asset === frame.asset && candidate.width === frame.width && candidate.height === frame.height);
  if (!other) return frame.crop;
  const left = page.side === "left" ? frame.crop : other.crop;
  const right = page.side === "left" ? other.crop : frame.crop;
  if (Math.abs(left.x + left.w - right.x) > .00001 || left.y !== right.y || left.h !== right.h) return frame.crop;
  return { x: left.x, y: left.y, w: left.w + right.w, h: left.h };
}

/** Project a draft from the original Fill framing, including both halves of a panorama.
 * The current zoom is undone before applying the proposed zoom, so repeated previews
 * or reopening a saved crop cannot accumulate magnification. */
export function projectCropTransform(frame: SceneFrame, region: Rect, intent: CropIntent): { crop: Rect; ppi: number } {
  const scale = (frame.cropIntent?.zoom ?? 1) / intent.zoom;
  const width = region.w * scale;
  const height = region.h * scale;
  const x = Math.max(0, Math.min(frame.width - width, intent.x * frame.width - width / 2));
  const y = Math.max(0, Math.min(frame.height - height, intent.y * frame.height - height / 2));
  const crop = { x: x + (frame.crop.x - region.x) * scale, y: y + (frame.crop.y - region.y) * scale,
    w: frame.crop.w * scale, h: frame.crop.h * scale };
  return { crop, ppi: Math.floor(72 * Math.min(crop.w / frame.w, crop.h / frame.h)) };
}

export function projectCrop(frame: SceneFrame, region: Rect, point: { x: number; y: number }): Rect {
  return projectCropTransform(frame, region, { ...point, zoom: frame.cropIntent?.zoom ?? 1 }).crop;
}
