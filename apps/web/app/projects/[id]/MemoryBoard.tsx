"use client";

import Link from "next/link";
import { DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useSensor, useSensors, type DragStartEvent } from "@dnd-kit/core";
import { ArrowDownUp, Check, Grid2X2, GripVertical, Images, Layers, List, Move, Plus, Sparkles, Star, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { BoardMemory, BoardPhoto } from "@7book/domain/board";
import type { readAccountGallery } from "@7book/domain/account-gallery";
import type { MemoryOrder } from "@7book/domain/memory-order";
import { photoDragType, PhotoGallery } from "../../PhotoGallery";
import { PhotoLightbox } from "../../PhotoLightbox";
import { PlacePicker } from "../../PlacePicker";
import { SimilarityView } from "../../SimilarityView";
import { PhotoStrip } from "./PhotoStrip";
import { useWorkspace } from "./workspace-client";
import { playMemoryNavigation, rememberMemoryNavigation } from "./memory-motion";
import { animateBoardLayout, boardElementAt, captureBoardLayout, projectBoard, provisionalMemory, spotAt,
  type Board, type Point, type Source, type Spot } from "./board-layout";

type Session = { base: Board; source: Source; spot: Spot | null; input: "pointer" | "keyboard" | "library" };
const titleFor = (board: Board, id: string | null) => board.memories.find((memory) => memory.id === id)?.title ?? "Unsorted";
const sameSpot = (left: Spot | null, right: Spot | null) => JSON.stringify(left) === JSON.stringify(right);
const distanceFormat = new Intl.NumberFormat("en-AU", { style: "unit", unit: "kilometer", maximumFractionDigits: 1 });

function BoardTile({ photo, selected, selecting, incoming, hero, muted, stackSize, source, toggle, open, openStack, onKey }: {
  photo: BoardPhoto; selected: boolean; selecting: boolean; incoming: boolean; hero: boolean; muted: boolean; stackSize: number;
  source: Source; toggle: () => void; open: () => void; onKey: (source: Source, event: KeyboardEvent) => void;
  openStack: () => void;
}) {
  const drag = useDraggable({ id: "photo:" + photo.id, data: source, disabled: incoming });
  return <div className={"board-tile" + (selected ? " chosen" : "") + (muted && !incoming ? " alternate" : "")}
    data-board-photo={photo.id} data-board-shift={"photo:" + photo.id} data-incoming-photo={incoming || undefined}>
    <button ref={drag.setNodeRef} type="button" className="board-picture" {...drag.listeners}
      aria-label={photo.name + (hero ? " · Featured" : photo.pinned ? " · Pinned" : photo.position ? " · Pick " + photo.position : "")}
      aria-pressed={selecting ? selected : undefined} tabIndex={incoming ? -1 : 0} onClick={(event) => {
        if (selecting) toggle();
        else { event.currentTarget.focus({ preventScroll: true }); open(); }
      }}
      onKeyDown={(event) => onKey(source, event)}>
      <img src={"/api/photos/" + photo.id + "/thumbnail"} alt="" loading={incoming ? "eager" : "lazy"}
        decoding={incoming ? "sync" : "async"} draggable={false} />
      {(hero || photo.position) && <span className="tile-badge curation-featured">
        {hero ? <Star size={14} /> : photo.position}
      </span>}
    </button>
    {!incoming && stackSize > 1 && <button className="tile-badge tile-stack stack-trigger" type="button"
      aria-label={`Open stack of ${stackSize} photos`} title={`${stackSize} similar photos`} onClick={openStack}><Layers size={15} />{stackSize}</button>}
    {!incoming && <button className="check-circle tile-select" type="button" aria-pressed={selected}
      aria-label={(selected ? "Deselect " : "Select ") + photo.name} title={selected ? "Deselect photo" : "Select photo"}
      onClick={toggle}><Check size={16} /></button>}
  </div>;
}

function MemoryCard({ memory, compact, lifted, target, children, open, keyboard, placing, place, project, showDistance, checked, toggleMemory }: {
  memory: BoardMemory; compact: boolean; lifted?: boolean; target?: boolean; children?: ReactNode; open: string; project: string; showDistance: boolean;
  keyboard: (source: Source, event: KeyboardEvent) => void; placing: boolean; place: () => void;
  checked?: boolean; toggleMemory: () => void;
}) {
  const source: Source = { kind: "memory", memory: memory.id };
  const drag = useDraggable({ id: memory.id, data: source, disabled: memory.id === provisionalMemory });
  const isPreview = memory.id === provisionalMemory;
  const count = memory.photos.filter((photo) => photo.position).length;
  const distance = showDistance ? memory.distance === null ? "Distance unknown" : distanceFormat.format(memory.distance) : "";
  const context = [memory.day, memory.location || (memory.inferred ? "Place from photos" : ""), distance].filter(Boolean).join(" · ");
  return <article id={isPreview ? undefined : "memory-" + memory.id} ref={drag.setNodeRef}
    data-memory-card={memory.id} data-photo-region={memory.id} data-board-shift={memory.id}
    className={"board-memory accent-" + memory.accent % 4 + (lifted ? " lifted" : "") + (target ? " receiving" : "") + (isPreview ? " new-memory-preview" : "")}>
    <div className="board-heading">
      {isPreview ? <div className="board-title"><h3><Plus size={18} /> New memory</h3></div> : <>
        {checked !== undefined ? <button type="button" className="check-circle memory-check" aria-pressed={checked}
          aria-label={(checked ? "Deselect " : "Select ") + memory.title} onClick={toggleMemory}><Check size={17} /></button>
          : <button ref={drag.setActivatorNodeRef} className="icon-button order-grip" type="button"
          aria-label={"Reorder " + memory.title} aria-describedby="board-keyboard-help" title="Drag to reorder" onKeyDown={(event) => keyboard(source, event)}
          {...drag.listeners}><GripVertical size={21} /></button>}
        <Link className="board-title" href={open} {...(placing || checked !== undefined ? {} : drag.listeners)}
          onClick={(event) => {
            if (placing) { event.preventDefault(); place(); }
            else if (checked !== undefined) { event.preventDefault(); toggleMemory(); }
          }}
          onNavigate={() => rememberMemoryNavigation(project, memory.id, "detail",
            document.getElementById("memory-" + memory.id)?.querySelector("img") ?? null)}>
          <h3>{memory.title}</h3>
          {!compact && context && <small>{context}</small>}
        </Link>
        {!memory.included ? <small>Outside book</small> : <small className="board-pick-count" aria-label={count + " of 7 picked"}>{count}/7</small>}
      </>}
    </div>
    {children}
    {compact && !isPreview && context && <small className="board-date">{context}</small>}
  </article>;
}

export function MemoryBoard({ project, initial }: { project: string; initial: Board }) {
  const [view, setView] = useState<"compact" | "expanded" | null>(null);
  const [optimistic, setOptimistic] = useState<Board | null>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [selectedMemories, setSelectedMemories] = useState<string[] | null>(null);
  const [viewStack, setViewStack] = useState<string[] | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [placePhotos, setPlacePhotos] = useState<Extract<Source, { ids: string[] }> | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ message: string; change?: string; memory?: string; before?: Board } | null>(null);
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof readAccountGallery>> | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [consumedLibrary, setConsumedLibrary] = useState<string[]>();
  const [sortPanel, setSortPanel] = useState<"options" | "distance" | null>(null);
  const sortTrigger = useRef<HTMLButtonElement>(null);
  const board = useRef<HTMLElement>(null);
  const current = useRef<Session | null>(null);
  const pointer = useRef<Point | null>(null);
  const detachTouch = useRef<(() => void) | null>(null);
  const gapIntent = useRef<{ before: string | null; point: Point; since: number } | null>(null);
  const openedGap = useRef<Point | null>(null);
  const beforeLayout = useRef<ReturnType<typeof captureBoardLayout> | null>(null);
  const frame = useRef<number>(0);
  const committing = useRef(false);
  const { busy, error, mutate } = useWorkspace(project);
  const data = optimistic && optimistic.revision > initial.revision ? optimistic : initial;
  const rendered = session ? projectBoard(session.base, session.source, session.spot) : data;
  const ordered = [...data.tray, ...data.memories.flatMap((memory) => memory.photos)];
  const viewerPhotos = viewStack ? ordered.filter(({ id }) => viewStack.includes(id)) : ordered;
  const compact = view !== "expanded";
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }));
  const path = "/projects/" + project + "?view=memories&memory=";
  const moveLabel = compact ? "Expand memory strips" : "Show compact memory cards";
  const sortLabel = data.order.kind === "distance" ? `Distance from ${data.order.origin.label || "map pin"}`
    : data.order.kind === "manual" ? "Manual order" : "Oldest first";

  useEffect(() => { setView(localStorage.getItem("7book-board-view") === "expanded" ? "expanded" : "compact"); }, []);
  useEffect(() => playMemoryNavigation(project, "board", (memory) => document.getElementById("memory-" + memory)?.querySelector("img") ?? null), [project]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); detachTouch.current?.(); }, []);
  useLayoutEffect(() => {
    if (beforeLayout.current && board.current) animateBoardLayout(board.current, beforeLayout.current);
    beforeLayout.current = null;
    if (session?.input === "keyboard" && board.current) {
      if (!board.current.contains(document.activeElement)) board.current.focus({ preventScroll: true });
      const moved = session.source.kind === "memory" ? board.current.querySelector('[data-memory-card="' + session.source.memory + '"]')
        : board.current.querySelector("[data-incoming-photo]");
      moved?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });

  function capture() {
    if (board.current) beforeLayout.current = captureBoardLayout(board.current);
  }

  function present(next: Session | null) {
    capture();
    current.current = next;
    setSession(next);
  }

  function destination(spot: Spot | null) {
    const active = current.current;
    if (active && !sameSpot(spot, active.spot)) present({ ...active, spot });
  }

  function scan() {
    const active = current.current;
    const point = pointer.current;
    const root = board.current;
    if (!active || !point || !root) return;
    const spot = spotAt(root, active.source, point, active.spot, compact, openedGap.current);
    if (spot?.kind === "new" && !sameSpot(spot, active.spot)) {
      const intent = gapIntent.current;
      const now = performance.now();
      if (!intent || intent.before !== spot.before || Math.hypot(point.x - intent.point.x, point.y - intent.point.y) > 5) {
        gapIntent.current = { before: spot.before, point, since: now };
        return;
      }
      if (now - intent.since < 160) return;
      openedGap.current = point;
    }
    if (spot?.kind !== "new") openedGap.current = null;
    gapIntent.current = null;
    destination(spot);
  }

  useEffect(() => {
    if (!session || session.input === "keyboard") return;
    let lastPoint: Point | null = null;
    let lastScroll = window.scrollY;
    const track = (event: MouseEvent | TouchEvent) => {
      const point = "touches" in event ? event.touches[0] : event;
      if (!point) return;
      pointer.current = { x: point.clientX, y: point.clientY };
    };
    const tracked = session.input === "library" ? ["dragover"] as const : ["mousemove", "touchmove"] as const;
    for (const name of tracked) window.addEventListener(name, track, { passive: true, capture: true });
    const edge = (value: number, start: number, end: number, span: number, speed: number) => {
      if (value < start + span) return -Math.min(speed, Math.max(0, (start + span - value) / span * speed));
      if (value > end - span) return Math.min(speed, Math.max(0, (value - end + span) / span * speed));
      return 0;
    };
    function tick() {
      const active = current.current;
      const point = pointer.current;
      if (!active || !point) { frame.current = requestAnimationFrame(tick); return; }
      const dy = edge(point.y, 0, window.innerHeight, 85, 19);
      if (dy) window.scrollBy(0, dy);
      const region = active.source.kind !== "memory" ? boardElementAt(point)?.closest("[data-photo-region]") : null;
      const strip = region?.querySelector<HTMLElement>("[data-photo-strip]");
      let moved = lastScroll !== window.scrollY;
      lastScroll = window.scrollY;
      if (strip) {
        const box = strip.getBoundingClientRect();
        if (point.y >= box.top && point.y <= box.bottom) {
          const prior = strip.scrollLeft;
          strip.scrollLeft += edge(point.x, box.left, box.right, Math.min(50, box.width / 4), 13);
          moved ||= prior !== strip.scrollLeft;
        }
      }
      if (point !== lastPoint || moved || gapIntent.current) scan();
      lastPoint = point;
      frame.current = requestAnimationFrame(tick);
    }
    frame.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame.current);
      for (const name of tracked) window.removeEventListener(name, track, true);
    };
  }, [session?.input, compact]);

  function photoSource(photo: string): Extract<Source, { ids: string[] }> {
    return { kind: "photos", lead: photo, ids: selection.includes(photo) ? ordered.filter(({ id }) => selection.includes(id)).map(({ id }) => id) : [photo] };
  }

  function select(id: string) {
    setSelection((previous) => previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]);
  }

  function closeSort() {
    setSortPanel(null);
    sortTrigger.current?.focus({ preventScroll: true });
  }

  async function setOrder(order: MemoryOrder) {
    if (busy || committing.current) return;
    await mutate({ type: "board", input: { op: "sort", revision: data.revision, request: crypto.randomUUID(), order } }, (result) => {
      closeSort();
      setNotice({ message: result.message, change: result.change, before: data });
    });
  }

  async function toggleLibrary() {
    if (library) { setLibrary(null); setPlacePhotos(null); return; }
    setLibraryLoading(true);
    try {
      const response = await fetch("/api/library?project=" + project + "&reuse=1", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setLibrary(await response.json());
      setConsumedLibrary(undefined);
    } catch { setNotice({ message: "Could not open your library. Try again." }); }
    finally { setLibraryLoading(false); }
  }

  async function commit({ source, spot, base }: Session) {
    if (!spot || committing.current || busy) return false;
    const next = projectBoard(base, source, spot);
    if (source.kind === "memory" && next.memories.every((memory, index) => memory.id === base.memories[index]?.id)) return false;
    if (source.kind !== "memory" && source.ids.length > 500) { setNotice({ message: "Choose up to 500 photos for one move." }); return false; }
    if (source.kind === "photos" && spot.kind === "strip" && next.tray.map(({ id }) => id).join() === base.tray.map(({ id }) => id).join()
      && next.memories.every((row, i) => row.photos.map(({ id }) => id).join() === base.memories[i].photos.map(({ id }) => id).join())) return false;
    let input: object;
    const revision = base.revision;
    const request = crypto.randomUUID();
    const orderKey = base.order.kind === "manual" ? undefined : base.orderKey;
    if (source.kind === "memory" && spot.kind === "order") input = { op: "order", revision, request, orderKey, memory: source.memory, before: spot.before };
    else if (source.kind !== "memory" && spot.kind !== "order") {
      const target = spot.kind === "new" ? spot : spot.memory ? { kind: "memory", memory: spot.memory, beforePhoto: spot.beforePhoto }
        : { kind: "tray", beforePhoto: spot.beforePhoto };
      if (source.kind === "library" && target.kind === "tray") return false;
      input = { op: source.kind === "library" ? "add" : "move", revision, request, orderKey, assets: source.ids, target };
    } else return false;
    const automaticCreation = spot.kind === "new" && spot.keepPosition === false && base.order.kind !== "manual";
    if (source.kind === "memory" || spot.kind === "new" && !automaticCreation) {
      next.order = { kind: "manual" };
      next.memories = next.memories.map((memory) => ({ ...memory, distance: null }));
    }
    committing.current = true;
    if (!automaticCreation) setOptimistic({ ...next, revision: revision + 1 });
    const saved = await mutate({ type: "board", input }, (result) => {
      if (spot.kind === "new" && result.memory && !automaticCreation) setOptimistic({ ...next, revision: revision + 1,
        memories: next.memories.map((memory) => memory.id === provisionalMemory ? { ...memory, id: result.memory, title: "Untitled memory" } : memory) });
      if (source.kind === "library") setConsumedLibrary(source.ids);
      if (source.kind === "photos") setSelection((previous) => previous.filter((id) => !source.ids.includes(id)));
      setPlacePhotos(null);
      setNotice({ message: result.message, change: result.change, memory: spot.kind === "new" ? result.memory : undefined, before: base });
    });
    if (!saved) { capture(); setOptimistic(null); }
    committing.current = false;
    return saved;
  }

  function finish(save: boolean) {
    const active = current.current;
    if (!active) return;
    present(null);
    pointer.current = null;
    gapIntent.current = null;
    openedGap.current = null;
    detachTouch.current?.();
    detachTouch.current = null;
    if (save) void commit(active);
    if (active.input === "keyboard") {
      requestAnimationFrame(() => {
        const key = active.source.kind === "memory" ? active.source.memory : "photo:" + active.source.lead;
        board.current?.querySelector<HTMLElement>('[data-board-shift="' + key + '"] button')?.focus({ preventScroll: true });
      });
    }
  }

  function pickup(event: DragStartEvent) {
    if (busy || committing.current || placePhotos) return;
    const native = event.activatorEvent;
    const point = "touches" in native ? (native as TouchEvent).touches[0] : native as MouseEvent;
    pointer.current = { x: point.clientX, y: point.clientY };
    if ("touches" in native && native.target) {
      const target = native.target;
      // The touch still targets its original element when a photo moves to a different strip.
      const track = (event: Event) => {
        const finger = (event as TouchEvent).touches[0];
        if (finger) pointer.current = { x: finger.clientX, y: finger.clientY };
      };
      target.addEventListener("touchmove", track, { passive: true });
      detachTouch.current = () => target.removeEventListener("touchmove", track);
    }
    present({ base: data, source: event.active.data.current as Source, spot: null, input: "pointer" });
  }

  function keyboard(source: Source, event: KeyboardEvent) {
    const active = current.current;
    const activate = event.key === " " || event.key === "Enter";
    const delta = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 })[event.key];
    if (!active) {
      if (busy || event.key !== " ") return;
      event.preventDefault();
      const memory = source.kind === "memory" ? source.memory : data.memories.find((item) => item.photos.some(({ id }) => id === source.lead))?.id ?? null;
      const list = memory ? data.memories.find((item) => item.id === memory)?.photos ?? [] : data.tray;
      const spot: Spot = source.kind === "memory" ? { kind: "order", before: data.memories[data.memories.findIndex((item) => item.id === memory) + 1]?.id ?? null }
        : { kind: "strip", memory, beforePhoto: list.slice(list.findIndex(({ id }) => id === source.lead) + 1).find(({ id }) => !source.ids.includes(id))?.id ?? null };
      present({ base: data, source, input: "keyboard", spot });
      return;
    }
    if (active.input !== "keyboard" || (!activate && !delta && event.key !== "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" || activate) { finish(activate); return; }
    if (active.source.kind === "memory") {
      const id = active.source.memory;
      const index = rendered.memories.findIndex((item) => item.id === id);
      const candidates = rendered.memories.filter((item) => item.id !== id);
      const next = Math.max(0, Math.min(index + delta!, candidates.length));
      destination({ kind: "order", before: candidates[next]?.id ?? null });
      return;
    }
    if (active.spot?.kind !== "strip") return;
    const currentMemory = active.spot.memory;
    const scope = [null, ...rendered.memories.map((item) => item.id)];
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const index = Math.max(0, Math.min(scope.length - 1, scope.indexOf(currentMemory) + delta!));
      destination({ kind: "strip", memory: scope[index], beforePhoto: null });
      return;
    }
    const moving = new Set(active.source.ids);
    const photos = currentMemory ? rendered.memories.find((item) => item.id === currentMemory)?.photos ?? [] : rendered.tray;
    const candidates = photos.filter(({ id }) => !moving.has(id));
    const anchor = active.spot.beforePhoto;
    const next = Math.max(0, Math.min((anchor ? candidates.findIndex(({ id }) => id === anchor) : candidates.length) + delta!, candidates.length));
    destination({ kind: "strip", memory: currentMemory, beforePhoto: candidates[next]?.id ?? null });
  }

  function put(spot: Spot) {
    if (placePhotos) void commit({ source: placePhotos, base: data, spot, input: "keyboard" });
  }

  function strip(photos: BoardPhoto[], hero: string | null, muted: boolean, isCompact = false) {
    const counts = Map.groupBy(photos.filter((photo) => photo.stack), (photo) => photo.stack);
    const showing = isCompact && !session && !placePhotos ? photos.slice(0, 3) : photos;
    return <PhotoStrip compact={isCompact}>{showing.map((photo) => <BoardTile key={photo.id} photo={photo} hero={photo.id === hero}
      selected={selection.includes(photo.id)} selecting={selection.length > 0} source={photoSource(photo.id)} muted={muted && !photo.position}
      incoming={session?.source.kind !== "memory" && Boolean(session?.source.ids.includes(photo.id))}
      stackSize={counts.get(photo.stack)?.length ?? 0} toggle={() => select(photo.id)} open={() => { setViewStack(null); setViewing(photo.id); }}
      openStack={() => { setViewStack(counts.get(photo.stack)?.map(({ id }) => id) ?? null); setViewing(photo.id); }} onKey={keyboard} />)}</PhotoStrip>;
  }

  const activeSource = session?.source;
  const lifted = activeSource?.kind === "memory" ? data.memories.find((memory) => memory.id === activeSource.memory) : null;
  const viewerIndex = viewing ? viewerPhotos.findIndex(({ id }) => id === viewing) : -1;
  const selectedCount = selectedMemories?.filter((id) => data.memories.some((memory) => memory.id === id)).length ?? 0;
  const placeLabel = session?.spot?.kind === "order" ? (session.spot.before ? "Before " + titleFor(data, session.spot.before) : "End of the board")
    : session?.spot?.kind === "strip" ? titleFor(data, session.spot.memory) : session?.spot?.kind === "new" ? "New memory" : "";
  return <DndContext sensors={sensors} autoScroll={false} onDragStart={pickup} onDragCancel={() => finish(false)} onDragEnd={() => finish(true)}>
    <div className={library ? "board-with-library" : undefined}>
      {library && <PhotoGallery initial={library} project={project} reuse consumed={consumedLibrary} onPhotoDrag={(item) => {
        if (item) present({ base: data, source: { kind: "library", ...item }, spot: null, input: "library" });
        else if (current.current?.input === "library") finish(false);
      }} assign={async (ids) => { setPlacePhotos({ kind: "library", ids, lead: ids[0] }); board.current?.focus(); return false; }} />}
      <section ref={board} tabIndex={-1} data-board-view={view ?? undefined} className={"workspace-section board" + (selection.length ? " is-selecting" : "")}
        aria-label="Memory board" onDragOver={(event) => {
          if (current.current?.input !== "library" || !event.dataTransfer.types.includes(photoDragType)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          pointer.current = { x: event.clientX, y: event.clientY };
        }} onDrop={(event) => {
          if (current.current?.input !== "library") return;
          event.preventDefault();
          finish(true);
        }} onKeyDown={(event) => {
          if (current.current?.input === "keyboard" && !event.defaultPrevented) { keyboard(current.current.source, event); return; }
          if (event.key !== "Escape") return;
          if (sortPanel) { event.stopPropagation(); closeSort(); }
          else if (current.current) finish(false);
          else { setSelection([]); setPlacePhotos(null); setSelectedMemories(null); }
        }}>
        <div className="section-heading"><h2>Memories</h2><div className="photo-actions">
          {data.memories.length > 0 && <button type="button" className="quiet" aria-pressed={selectedMemories !== null}
            disabled={Boolean(session || placePhotos || busy)} onClick={() => { setSelection([]); setSelectedMemories(selectedMemories ? null : []); }}>
            {selectedMemories ? "Done selecting" : "Select memories"}</button>}
          {data.memories.length > 0 && <button ref={sortTrigger} type="button" className="quiet board-sort-toggle" aria-label={"Sort memories · " + sortLabel}
            title={"Sort memories · " + sortLabel}
            aria-expanded={Boolean(sortPanel)} aria-controls={sortPanel ? "memory-order" : undefined} disabled={Boolean(session || placePhotos)}
            onClick={() => setSortPanel(sortPanel ? null : "options")}><ArrowDownUp size={17} aria-hidden="true" /> <span>{sortLabel}</span></button>}
          <button className="icon-button board-toggle" type="button" aria-label={moveLabel} title={moveLabel} aria-pressed={!compact}
            onClick={() => { capture(); const next = compact ? "expanded" : "compact"; setView(next); localStorage.setItem("7book-board-view", next); }}>
            <span aria-hidden="true" data-expanded={!compact}><Grid2X2 size={21} /><List size={22} /></span>
          </button>
          <button className="icon-button" type="button" aria-label={library ? "Close library" : "Add from library"}
            title={library ? "Close library" : "Add from library"} aria-expanded={Boolean(library)} disabled={libraryLoading}
            onClick={() => void toggleLibrary()}>{library ? <X size={21} /> : <Images size={21} />}</button>
        </div></div>
        {selectedMemories && <div className="photo-actions memory-batch" role="group" aria-label="Selected memories">
          <span role="status">{selectedCount} selected</span>
          <button type="button" className="quiet" disabled={busy || selectedCount === data.memories.length}
            onClick={() => setSelectedMemories(data.memories.map(({ id }) => id))}>Select all</button>
          <button type="button" className="quiet" disabled={busy || !selectedCount} onClick={() => {
            void mutate({ type: "storyBatch", memories: selectedCount === data.memories.length ? "all" : selectedMemories }, ({ queued, skipped }) => {
              setSelectedMemories(null);
              const count = Number(queued);
              setNotice({ message: (count ? `Renaming ${count} ${count === 1 ? "memory" : "memories"}.` : "No memories queued.") +
                (Number(skipped) ? ` ${skipped} need a photo pick or a story note first.` : "") });
            });
          }}><Sparkles size={17} /> Regenerate names</button>
        </div>}
        {sortPanel && <div className="chip-panel board-order" id="memory-order" aria-label="Book order">
          <p>This order is used in your book.</p>
          <div className="photo-actions">
            <button type="button" className="quiet" aria-pressed={data.order.kind === "date"} disabled={busy}
              onClick={() => data.order.kind === "date" ? closeSort() : void setOrder({ kind: "date" })}>Oldest first</button>
            <button type="button" className="quiet" aria-expanded={sortPanel === "distance"} disabled={busy}
              onClick={() => setSortPanel(sortPanel === "distance" ? "options" : "distance")}>Distance from a place</button>
            <button type="button" className="quiet" aria-pressed={data.order.kind === "manual"} disabled={busy}
              onClick={() => data.order.kind === "manual" ? closeSort() : void setOrder({ kind: "manual" })}>Manual order</button>
          </div>
          {sortPanel === "distance" && <PlacePicker purpose="distance" centre={data.memories.find((memory) => memory.place)?.place ?? undefined}
            initial={data.order.kind === "distance" ? { ...data.order.origin, placeLabel: data.order.origin.label } : undefined}
            save={({ latitude, longitude, placeLabel }) => {
              if (latitude !== undefined && longitude !== undefined) void setOrder({ kind: "distance", origin: { latitude, longitude, label: placeLabel } });
            }} />}
        </div>}
        <SimilarityView assets={ordered.map(({ id }) => id)} openPhoto={(id, opener) => { opener.focus(); setViewing(id); }} />
        {error && <p role="alert" className="board-feedback">{error}</p>}
        {notice && !session && !placePhotos && <div className="board-toast photo-actions" role="status"><span>{notice.message}</span>
          {notice.change && <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "board",
            input: { op: "undo", change: notice.change } }, (result) => {
              setOptimistic(notice.before ? { ...notice.before, revision: Number(result.revision) } : null);
              setConsumedLibrary([]);
              setNotice({ message: result.message });
            })}>Undo</button>}
          {notice.memory && <Link href={path + notice.memory}>Open memory</Link>}
          <button className="icon-button" aria-label="Dismiss move message" title="Dismiss" onClick={() => setNotice(null)}><X size={17} /></button>
        </div>}
        {rendered.tray.length > 0 || activeSource?.kind === "photos" || placePhotos?.kind === "photos" ? <section className="board-tray" data-photo-region="">
          <div className="section-heading"><h3>{placePhotos?.kind === "photos" ? <button className="edit-in-place" onClick={() => put({ kind: "strip", memory: null, beforePhoto: null })}>Unsorted</button> : "Unsorted"}</h3><small>{rendered.tray.length} photos</small></div>
          {strip(rendered.tray, null, false)}
        </section> : null}
        {(selection.length > 0 || placePhotos) && <div className="gallery-selection-bar" aria-label="Memory photo actions">
          <strong aria-live="polite">{placePhotos ? "Choose a memory" : selection.length + " selected"}</strong>
          {!placePhotos && <button className="icon-button" aria-label="Move selected photos" title="Move selected photos" onClick={() => setPlacePhotos(photoSource(selection[0]))}><Move size={20} /></button>}
          {placePhotos && <button className="quiet" onClick={() => put({ kind: "new", before: null, keepPosition: false })}><Plus size={19} /> New memory</button>}
          <button className="icon-button" aria-label={placePhotos ? "Cancel move" : "Clear selection"} title={placePhotos ? "Cancel move" : "Clear selection"}
            onClick={() => placePhotos ? setPlacePhotos(null) : setSelection([])}><X size={20} /></button>
        </div>}
        {!rendered.memories.length && !rendered.tray.length && !session && <p><Link href={"/projects/" + project + "#add-photos"}>Add photos to make a memory</Link></p>}
        <div data-board-list className={compact ? "board-cards" : "board-rows"}>
          {rendered.memories.map((memory) => <MemoryCard key={memory.id} project={project} memory={memory} compact={compact} keyboard={keyboard} open={path + memory.id}
            checked={selectedMemories?.includes(memory.id)} toggleMemory={() => setSelectedMemories((ids) => ids?.includes(memory.id)
              ? ids.filter((id) => id !== memory.id) : [...ids ?? [], memory.id])}
            showDistance={rendered.order.kind === "distance"}
            lifted={lifted?.id === memory.id} placing={Boolean(placePhotos)} place={() => put({ kind: "strip", memory: memory.id, beforePhoto: null })}
            target={session?.spot?.kind === "strip" && session.spot.memory === memory.id}>
            {strip(memory.photos, memory.hero, memory.photos.some((photo) => photo.position), compact)}
          </MemoryCard>)}
        </div>
        <span className="sr-only" id="board-keyboard-help">Press Space to pick up, arrow keys to move, Enter to place, or Escape to cancel.</span>
        <span className="sr-only" role="status">{session ? (activeSource?.kind === "memory" ? "Moving memory. " : "Moving photos. ") + placeLabel : ""}</span>
        {session?.input === "library" && <div className="board-native-surface" data-native-drag-surface aria-hidden="true" />}
      </section>
    </div>
    {viewerIndex >= 0 && <PhotoLightbox project={project} asset={viewerPhotos[viewerIndex].id} label={viewerPhotos[viewerIndex].name}
      close={() => { setViewing(null); setViewStack(null); }}
      previous={viewerIndex ? () => setViewing(viewerPhotos[viewerIndex - 1].id) : undefined}
      next={viewerIndex < viewerPhotos.length - 1 ? () => setViewing(viewerPhotos[viewerIndex + 1].id) : undefined}>
      {viewStack && <div className="lightbox-info" aria-label="Photo stack"><PhotoStrip>{viewerPhotos.map((photo) =>
        <button className="suggestion-photo" key={photo.id} aria-label={photo.name} aria-pressed={photo.id === viewing} onClick={() => setViewing(photo.id)}>
          <img src={`/api/photos/${photo.id}/thumbnail`} alt="" />
        </button>)}</PhotoStrip></div>}
    </PhotoLightbox>}
    {typeof document !== "undefined" && createPortal(<DragOverlay dropAnimation={null} zIndex={20} style={{ pointerEvents: "none" }}>
      {session?.input === "pointer" && (lifted ? <div className={"board-memory drag-memory accent-" + lifted.accent % 4}>
        <h3>{lifted.title}</h3>
        <div>{lifted.photos.slice(0, compact ? 3 : 8).map((photo) => <img key={photo.id} alt="" src={"/api/photos/" + photo.id + "/thumbnail"} />)}</div>
      </div> : activeSource && activeSource.kind !== "memory" ? <div className="drag-photo" data-photo-drag-preview>
        <img alt="" src={"/api/photos/" + activeSource.lead + "/thumbnail"} />
        {activeSource.ids.length > 1 && <span className="pill">{activeSource.ids.length}</span>}
      </div> : null)}
    </DragOverlay>, document.body)}
  </DndContext>;
}
