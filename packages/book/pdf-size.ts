import type { Scene } from "./types";

export const pdfMegabyte = 1_000_000;

export function estimateBookPdf(scene: Scene) {
  const images = new Map(scene.pages.flatMap(({ frames }) => frames).map((frame) => [frame.asset, frame]));
  const pixels = [...images.values()].reduce((sum, { width, height }) => sum + width * height, 0);
  const artwork = scene.pages.reduce((sum, { paths }) => sum + (paths?.reduce((bytes, path) => bytes + path.path.length, 0) ?? 0), 0);
  const maps = new Map(scene.pages.flatMap(({ mapSource }) => mapSource?.artwork ? [[mapSource.artwork.key, mapSource.artwork.bytes] as const] : []));
  const mapBytes = [...maps.values()].reduce((sum, bytes) => sum + bytes, 0);
  // JPEG complexity varies by photo. Show a range until the actual render is available.
  const overhead = 250_000 + scene.pages.length * 2_500 + artwork * .45 + mapBytes;
  return { low: Math.round(overhead + pixels * .12), high: Math.round(overhead + pixels * .45) };
}
