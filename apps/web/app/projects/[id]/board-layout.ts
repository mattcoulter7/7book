import type { BoardMemory, BoardPhoto, readBoard } from "@7book/domain/board";

export type Board = Awaited<ReturnType<typeof readBoard>>;
export type Trip = NonNullable<BoardMemory["trip"]>;
export type Source = { kind: "memory"; memory: string } | { kind: "photos" | "library"; ids: string[]; lead: string };
export type Spot = { kind: "order"; before: string | null; trip?: string | null } | { kind: "new"; before: string | null; keepPosition?: boolean; trip?: string }
  | { kind: "strip"; memory: string | null; beforePhoto: string | null };
export type Point = { x: number; y: number };
export const provisionalMemory = "new-memory-preview";

export function isProvisionalMemory(id: string) { return id.startsWith(provisionalMemory); }

export function memoryTimeline(memories: BoardMemory[]) {
  const trips = new Map<string, { trip: Trip; memories: BoardMemory[] }>();
  const timeline: { trip: Trip | null; memories: BoardMemory[] }[] = [];
  for (const memory of memories) {
    if (!memory.trip) { timeline.push({ trip: null, memories: [memory] }); continue; }
    const existing = trips.get(memory.trip.id);
    if (existing) existing.memories.push(memory);
    else {
      const entry = { trip: memory.trip, memories: [memory] };
      trips.set(memory.trip.id, entry);
      timeline.push(entry);
    }
  }
  return timeline;
}

export function keyboardOrderSpot(memories: BoardMemory[], id: string, delta: number): Spot | null {
  const trip = memories.find((memory) => memory.id === id)?.trip?.id;
  const blocks = trip ? memories.filter((memory) => memory.trip?.id === trip).map((memory) => [memory])
    : memoryTimeline(memories).map((entry) => entry.memories);
  const index = blocks.findIndex(([memory]) => memory.id === id);
  const next = blocks[index + delta];
  if (index === -1 || !next) return null;
  return { kind: "order", before: delta < 0 ? next[0].id : followingMemory(memories, id, next.at(-1)!.id) };
}

function followingMemory(memories: BoardMemory[], source: string, after: string) {
  if (source === after) return memories[memories.findIndex(({ id }) => id === source) + 1]?.id ?? null;
  const rest = memories.filter((memory) => memory.id !== source);
  return rest[rest.findIndex((memory) => memory.id === after) + 1]?.id ?? null;
}

export function boardPhotos(board: Board, source: Exclude<Source, { kind: "memory" }>) {
  const found = new Map([...board.tray, ...board.memories.flatMap((memory) => memory.photos)].map((photo) => [photo.id, photo]));
  return source.ids.map((id) => found.get(id) ?? { id, name: "Photo from your library", stack: null, excluded: false, position: null, pinned: false });
}

export function stackPreviews(photos: BoardPhoto[], hero: string | null, selected: ReadonlySet<string> = new Set(), incoming?: string[]) {
  const representatives = new Map<string, BoardPhoto>();
  const moving = new Set(incoming);
  const rank = (photo: BoardPhoto) => moving.has(photo.id) ? 6 : selected.has(photo.id) ? 5 : photo.id === hero ? 4
    : photo.position !== null ? 3 : photo.preferred ? 2 : !photo.excluded ? 1 : 0;
  for (const photo of photos) {
    const key = photo.stack ?? photo.id;
    const prior = representatives.get(key);
    if (!prior || rank(photo) > rank(prior)) representatives.set(key, photo);
  }
  return [...representatives.values()];
}

export function firstInStack(photos: BoardPhoto[], id: string) {
  const stack = photos.find((photo) => photo.id === id)?.stack;
  return (stack ? photos.find((photo) => photo.stack === stack)?.id : null) ?? id;
}

export function projectBoard(board: Board, source: Source, spot: Spot | null): Board {
  if (source.kind === "memory") {
    if (spot?.kind !== "order") return board;
    const held = board.memories.find((memory) => memory.id === source.memory);
    if (!held) return board;
    const memories = board.memories.filter((memory) => memory.id !== source.memory);
    const index = spot.before ? memories.findIndex((memory) => memory.id === spot.before) : memories.length;
    if (index < 0) return board;
    const trip = spot.trip === undefined ? held.trip : spot.trip
      ? board.memories.find((memory) => memory.trip?.id === spot.trip)?.trip ?? null : null;
    memories.splice(index, 0, { ...held, trip });
    return { ...board, memories };
  }
  if (!spot) return board;
  const ids = new Set(source.ids);
  const destination = spot?.kind === "strip" ? spot.memory : undefined;
  const photos = boardPhotos(board, source);
  if (board.pipelineVersion === 2 && spot.kind === "new") return board;
  if (board.pipelineVersion === 2 && spot.kind === "strip" && destination) {
    const target = board.memories.find(({ id }) => id === destination);
    if (!target) return board;
    const sourceCards = new Map(board.memories.flatMap((memory) => memory.photos.map(({ id }) => [id, memory] as const)));
    if (photos.some((photo) => sourceCards.get(photo.id)?.id !== target.id)) {
      const changing = photos.filter((photo) => sourceCards.get(photo.id)?.placeId !== target.placeId);
      const moving = new Set(changing.map(({ id }) => id));
      const memories = board.memories.map((memory) => ({ ...memory, photos: memory.photos.filter(({ id }) => !moving.has(id)) }));
      let tray = board.tray.filter(({ id }) => !moving.has(id));
      for (const [day, members] of Map.groupBy(changing, (photo) => photo.day ?? sourceCards.get(photo.id)?.day ?? null)) {
        if (!day) { tray = [...tray, ...members]; continue; }
        let card = memories.find((memory) => memory.placeId === target.placeId && memory.day === day);
        if (!card) {
          card = { ...target, id: provisionalMemory + "-" + day, day, title: target.location || target.title, titleManual: false,
            photos: [], hero: null, revision: 1 };
          const index = memories.findIndex((memory) => memory.day && memory.day > day);
          memories.splice(index < 0 ? memories.length : index, 0, card);
        }
        const anchor = card.id === target.id && spot.beforePhoto ? card.photos.findIndex((photo) => photo.id === spot.beforePhoto) : -1;
        card.photos.splice(anchor < 0 ? card.photos.length : anchor, 0, ...members.map((photo) => ({ ...photo, stack: null, position: photo.pinned ? photo.position : null })));
      }
      return { ...board, memories, tray };
    }
  }
  function strip(items: BoardPhoto[], memory: string | null) {
    if (memory !== destination && !items.some(({ id }) => ids.has(id))) return items;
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
  const memories = board.memories.map((memory) => {
    const photos = strip(memory.photos, memory.id);
    return photos === memory.photos ? memory : { ...memory, photos };
  });
  if (spot?.kind === "new") {
    const index = spot.before ? memories.findIndex((memory) => memory.id === spot.before) : memories.length;
    if (index >= 0) {
      const preview: BoardMemory = { id: provisionalMemory, title: "New memory", accent: 2, day: null, location: "", hero: null,
        included: true, revision: 1, place: null, inferred: false, distance: null,
        trip: spot.trip ? memories.find((memory) => memory.trip?.id === spot.trip)?.trip ?? null : null,
        photos: photos.map((photo) => ({ ...photo, position: photo.pinned ? photo.position : null })) };
      memories.splice(index, 0, preview);
    }
  }
  return { ...board, tray: strip(board.tray, null), memories };
}

export function boardElementAt({ x, y }: Point) {
  return document.elementsFromPoint(x, y).find((element) => !element.hasAttribute("data-native-drag-surface"));
}

export function spotAt(board: HTMLElement, source: Source, point: Point, current: Spot | null, compact: boolean, openedAt: Point | null,
  memories: BoardMemory[], hit = boardElementAt(point)): Spot | null {
  let card = hit?.closest<HTMLElement>("[data-memory-card]");
  const list = board.querySelector<HTMLElement>("[data-board-list]")!;
  const cards = () => [...list.querySelectorAll<HTMLElement>("[data-memory-card]")]
    .filter((node) => !isProvisionalMemory(node.dataset.memoryCard ?? "") && !node.closest("[hidden]"));
  const nearby = (box: DOMRect) => point.x >= box.left && point.x <= box.right && point.y >= box.top - 12 && point.y <= box.bottom + 66;
  const grid = () => compact && getComputedStyle(list).gridTemplateColumns.trim().includes(" ");
  if (source.kind === "memory") {
    const box = list.getBoundingClientRect();
    if (!nearby(box)) return null;
    if (card?.dataset.memoryCard === source.memory) return current;
    const ownTrip = memories.find((memory) => memory.id === source.memory)?.trip?.id;
    const targetTrip = hit?.closest<HTMLElement>("[data-memory-trip]")?.dataset.memoryTrip;
    const group = targetTrip ? memories.filter((memory) => memory.trip?.id === targetTrip && memory.id !== source.memory) : [];
    if (targetTrip && !card) {
      if (targetTrip === ownTrip) return { kind: "order", before: followingMemory(memories, source.memory, source.memory) };
      if (group.length) return { kind: "order", before: followingMemory(memories, source.memory, group.at(-1)!.id), trip: targetTrip };
    }
    if (!card) return point.y >= box.bottom ? { kind: "order", before: null, ...(ownTrip ? { trip: null } : {}) } : current;
    const rect = card.getBoundingClientRect();
    const after = grid() ? point.x > rect.left + rect.width * .5 : point.y > rect.top + rect.height * .5;
    const targetID = card.dataset.memoryCard!;
    return { kind: "order", before: after ? followingMemory(memories, source.memory, targetID) : targetID,
      ...(ownTrip !== targetTrip ? { trip: targetTrip ?? null } : {}) };
  }
  const inPreview = isProvisionalMemory(card?.dataset.memoryCard ?? "");
  if (inPreview) {
    if (current?.kind !== "new" || !current.before || !openedAt || Math.hypot(point.x - openedAt.x, point.y - openedAt.y) < 32) return current;
    card = document.getElementById("memory-" + current.before);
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
    return { kind: "strip", memory, beforePhoto: anchor?.dataset.beforePhoto ?? anchor?.dataset.boardPhoto ?? null };
  }
  if (!nearby(list.getBoundingClientRect())) return null;
  const trip = hit?.closest<HTMLElement>("[data-trip-children]")?.dataset.tripChildren ?? (inPreview && current?.kind === "new" ? current.trip : undefined);
  const across = grid();
  const before = cards().find((node) => {
    const rect = node.getBoundingClientRect();
    return point.y < rect.top || (across && point.y < rect.bottom && point.x < rect.left);
  });
  return { kind: "new", before: before?.dataset.memoryCard ?? null, ...(trip ? { trip } : {}) };
}

type Frame = { node: HTMLElement; rect: DOMRect; parent: string | undefined };
const shifts = new WeakMap<HTMLElement, Animation>();
export function captureBoardLayout(board: HTMLElement) {
  const frames = new Map<string, Frame>();
  const visibleParents = new Set<HTMLElement>();
  const ancestors = new Set<HTMLElement>();
  for (const region of board.querySelectorAll<HTMLElement>("[data-photo-region],[data-memory-trip]")) {
    const rect = region.getBoundingClientRect();
    if (!rect.width || rect.bottom < -160 || rect.top > innerHeight + 160) continue;
    visibleParents.add(region);
    const trip = region.closest<HTMLElement>("[data-memory-trip]");
    if (trip) ancestors.add(trip);
  }
  ancestors.forEach((node) => visibleParents.add(node));
  for (const node of board.querySelectorAll<HTMLElement>("[data-board-shift]")) {
    const parent = node.parentElement?.closest<HTMLElement>("[data-board-shift]");
    if (!visibleParents.has(node) && !(node.dataset.boardPhoto && visibleParents.has(parent ?? node.closest<HTMLElement>("[data-photo-region]") ?? node))) continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || rect.right < 0 || rect.left > innerWidth) continue;
    frames.set(node.dataset.boardShift!, { node, rect, parent: parent?.dataset.boardShift });
  }
  return frames;
}

export function animateBoardLayout(board: HTMLElement, before: Map<string, Frame>) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const { node } of before.values()) shifts.get(node)?.cancel();
  const after = captureBoardLayout(board);
  for (const [key, now] of after) {
    const { node } = now;
    const old = before.get(key);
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
