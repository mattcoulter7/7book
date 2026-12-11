import type { BoardMemory, BoardPhoto, readBoard } from "@7book/domain/board";

export type Board = Awaited<ReturnType<typeof readBoard>>;
export type Source = { kind: "memory"; memory: string } | { kind: "photos" | "library"; ids: string[]; lead: string };
export type Spot = { kind: "order"; before: string | null } | { kind: "new"; before: string | null; keepPosition?: boolean }
  | { kind: "strip"; memory: string | null; beforePhoto: string | null };
export type Point = { x: number; y: number };
export const provisionalMemory = "new-memory-preview";

export function boardPhotos(board: Board, source: Exclude<Source, { kind: "memory" }>) {
  const found = new Map([...board.tray, ...board.memories.flatMap((memory) => memory.photos)].map((photo) => [photo.id, photo]));
  return source.ids.map((id) => found.get(id) ?? { id, name: "Photo from your library", stack: null, excluded: false, position: null, pinned: false });
}

export function projectBoard(board: Board, source: Source, spot: Spot | null): Board {
  if (source.kind === "memory") {
    if (spot?.kind !== "order") return board;
    const held = board.memories.find((memory) => memory.id === source.memory);
    if (!held) return board;
    const memories = board.memories.filter((memory) => memory.id !== source.memory);
    const index = spot.before ? memories.findIndex((memory) => memory.id === spot.before) : memories.length;
    if (index < 0) return board;
    memories.splice(index, 0, held);
    return { ...board, memories };
  }
  if (!spot) return board;
  const ids = new Set(source.ids);
  const destination = spot?.kind === "strip" ? spot.memory : undefined;
  const photos = boardPhotos(board, source);
  function strip(items: BoardPhoto[], memory: string | null) {
    const remaining = items.filter((item) => !ids.has(item.id));
    if (memory !== destination) return remaining;
    const anchor = spot?.kind === "strip" ? spot.beforePhoto : null;
    const index = anchor ? remaining.findIndex((photo) => photo.id === anchor) : remaining.length;
    if (index < 0) return remaining;
    const original = new Set(items.map((item) => item.id));
    remaining.splice(index, 0, ...photos.map((photo) => original.has(photo.id) ? photo : {
      ...photo, position: photo.pinned ? photo.position : null, stack: null,
    }));
    return remaining;
  }
  const memories = board.memories.map((memory) => ({ ...memory, photos: strip(memory.photos, memory.id) }));
  if (spot?.kind === "new") {
    const index = spot.before ? memories.findIndex((memory) => memory.id === spot.before) : memories.length;
    if (index >= 0) {
      const preview: BoardMemory = { id: provisionalMemory, title: "New memory", accent: 2, day: null, location: "", hero: null,
        included: true, revision: 1, place: null, inferred: false, distance: null,
        photos: photos.map((photo) => ({ ...photo, position: photo.pinned ? photo.position : null })) };
      memories.splice(index, 0, preview);
    }
  }
  return { ...board, tray: strip(board.tray, null), memories };
}

export function boardElementAt({ x, y }: Point) {
  return document.elementsFromPoint(x, y).find((element) => !element.hasAttribute("data-native-drag-surface"));
}

export function spotAt(board: HTMLElement, source: Source, point: Point, current: Spot | null, compact: boolean, openedAt: Point | null): Spot | null {
  const hit = boardElementAt(point);
  let card = hit?.closest<HTMLElement>("[data-memory-card]");
  const list = board.querySelector<HTMLElement>("[data-board-list]")!;
  const cards = [...list.querySelectorAll<HTMLElement>("[data-memory-card]")].filter((node) => node.dataset.memoryCard !== provisionalMemory);
  const box = list.getBoundingClientRect();
  const across = compact && getComputedStyle(list).gridTemplateColumns.trim().includes(" ");
  const near = point.x >= box.left && point.x <= box.right && point.y >= box.top - 12 && point.y <= box.bottom + 66;
  if (source.kind === "memory") {
    if (!near) return null;
    if (card?.dataset.memoryCard === source.memory) return current;
    if (!card) return point.y >= box.bottom ? { kind: "order", before: null } : current;
    const rect = card.getBoundingClientRect();
    const after = across ? point.x > rect.left + rect.width * .5 : point.y > rect.top + rect.height * .5;
    const candidates = cards.filter((node) => node.dataset.memoryCard !== source.memory);
    const index = candidates.indexOf(card);
    return { kind: "order", before: candidates[index + Number(after)]?.dataset.memoryCard ?? null };
  }
  const inPreview = card?.dataset.memoryCard === provisionalMemory;
  if (inPreview) {
    if (current?.kind !== "new" || !current.before || !openedAt || Math.hypot(point.x - openedAt.x, point.y - openedAt.y) < 32) return current;
    card = cards.find((node) => node.dataset.memoryCard === current.before) ?? null;
  }
  const region = inPreview ? card : hit?.closest<HTMLElement>("[data-photo-region]");
  if (region && board.contains(region)) {
    const memory = region.dataset.photoRegion || null;
    if (!memory && source.kind === "library") return null;
    const strip = region.querySelector<HTMLElement>("[data-photo-strip]");
    const rect = strip?.getBoundingClientRect();
    if (!strip || !rect) return { kind: "strip", memory, beforePhoto: null };
    const held = hit?.closest<HTMLElement>("[data-incoming-photo]");
    if (held && current?.kind === "strip" && current.memory === memory) return current;
    const tiles = [...strip.querySelectorAll<HTMLElement>("[data-board-photo]:not([data-incoming-photo])")];
    const anchor = tiles.find((tile) => {
      const rect = tile.getBoundingClientRect();
      return point.x < rect.left + rect.width / 2;
    });
    return { kind: "strip", memory, beforePhoto: anchor?.dataset.boardPhoto ?? null };
  }
  if (!near) return null;
  const before = cards.find((node) => {
    const rect = node.getBoundingClientRect();
    return point.y < rect.top || (across && point.y < rect.bottom && point.x < rect.left);
  });
  return { kind: "new", before: before?.dataset.memoryCard ?? null };
}

type Frame = { rect: DOMRect; parent: string | undefined };
const shifts = new WeakMap<HTMLElement, Animation>();
export function captureBoardLayout(board: HTMLElement) {
  const frames = new Map<string, Frame>();
  for (const node of board.querySelectorAll<HTMLElement>("[data-board-shift]")) {
    frames.set(node.dataset.boardShift!, { rect: node.getBoundingClientRect(), parent: node.parentElement?.closest<HTMLElement>("[data-board-shift]")?.dataset.boardShift });
  }
  return frames;
}

export function animateBoardLayout(board: HTMLElement, before: Map<string, Frame>) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const nodes = [...board.querySelectorAll<HTMLElement>("[data-board-shift]")];
  for (const node of nodes) shifts.get(node)?.cancel();
  const after = captureBoardLayout(board);
  for (const node of nodes) {
    const key = node.dataset.boardShift!;
    const old = before.get(key);
    const now = after.get(key)!;
    if (!old || old.parent !== now.parent) continue;
    const oldParent = old.parent ? before.get(old.parent)?.rect : null;
    const newParent = now.parent ? after.get(now.parent)?.rect : null;
    if (oldParent && newParent && Math.abs(oldParent.width - newParent.width) > 8) continue;
    const x = old.rect.left - now.rect.left - (oldParent && newParent ? oldParent.left - newParent.left : 0);
    const y = old.rect.top - now.rect.top - (oldParent && newParent ? oldParent.top - newParent.top : 0);
    const sx = old.parent || !now.rect.width ? 1 : old.rect.width / now.rect.width;
    const sy = old.parent || !now.rect.height ? 1 : old.rect.height / now.rect.height;
    if (Math.abs(x) + Math.abs(y) < 1 && Math.abs(sx - 1) + Math.abs(sy - 1) < .02) continue;
    shifts.set(node, node.animate([{ transform: `translate(${x}px, ${y}px) scale(${sx}, ${sy})`, transformOrigin: "0 0" },
      { transform: "none", transformOrigin: "0 0" }],
      { duration: 190, easing: "cubic-bezier(.2,.72,.3,1)" }));
  }
}
