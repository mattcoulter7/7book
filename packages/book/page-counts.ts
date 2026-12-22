import type { Scene } from "./types";

export function bookPageCounts(scene: Pick<Scene, "pages">) {
  const { pages } = scene;
  const cover = pages.filter(page => !page.memory && page.label === "Title").length;
  return { inside: pages.length - cover, exported: pages.length, cover,
    map: pages.filter(page => !page.memory && page.label === "Memory map").length,
    directory: pages.filter(page => !page.memory && page.label === "Places in this book").length,
    visits: pages.filter(page => page.memory).length,
    closing: pages.filter(page => !page.memory && page.label === "Closing").length };
}
