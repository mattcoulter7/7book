"use client";

import Link from "next/link";
import { DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useSensor, useSensors, type DragStartEvent } from "@dnd-kit/core";
import { ArrowDownUp, Check, ChevronsDownUp, ChevronsUpDown, GripVertical, Images, Layers, MapPin, Move, Plus, Search, Sparkles, Star, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { BoardMemory, BoardPhoto } from "@7book/domain/board";
import type { readAccountGallery } from "@7book/domain/account-gallery";
import type { MemoryOrder } from "@7book/domain/memory-order";
import { libraryMutation, photoDragType, PhotoGallery } from "../../PhotoGallery";
import { savePhotoPlacement } from "../../place-command-client";
import { PhotoLightbox } from "../../PhotoLightbox";
import { PhotoSearch, type PhotoMatches } from "../../PhotoSearch";
import { PhotoScore } from "../../PhotoScore";
import { PhotoMap } from "../../PhotoMap";
import { emptySelection, extendSelection, selectedIds, toggleSelection } from "@7book/selection/ranges";
import { PlacePicker } from "../../PlacePicker";
import { SimilarityView } from "../../SimilarityView";
import { PhotoStrip } from "./PhotoStrip";
import { useWorkspace, WorkspaceError, workspaceRequest } from "./workspace-client";
import { MapsAttribution, useMemoryPlaces } from "./MemoryPlaces";
import { playMemoryNavigation, rememberMemoryNavigation } from "./memory-motion";
import { animateBoardLayout, boardElementAt, captureBoardLayout, firstInStack, keyboardOrderSpot, memoryTimeline, projectBoard, provisionalMemory, isProvisionalMemory, spotAt, stackPreviews,
  type Board, type Point, type Source, type Spot, type Trip } from "./board-layout";
import { groupingLabel, photoTotal, RegroupPanel, TripBranch, type RegroupPreview, type RegroupState } from "./MemoryTimeline";
import { MemoryScrubber } from "./MemoryScrubber";
import { occurrenceLabel, occurrenceLink, type OccurrenceIndex } from "@7book/book/occurrences";
import { DraftConflict } from "./InlineMemory";
import "./memory-timeline.css";
import "../../photo-search.css";

type Session = { base: Board; source: Source; spot: Spot | null; input: "pointer" | "keyboard" | "library" };
const titleFor = (board: Board, id: string | null) => board.memories.find((memory) => memory.id === id)?.title ?? (board.pipelineVersion === 2 ? "Unplaced" : "Unsorted");
const sameSpot = (left: Spot | null, right: Spot | null) => JSON.stringify(left) === JSON.stringify(right);
const distanceFormat = new Intl.NumberFormat("en-AU", { style: "unit", unit: "kilometer", maximumFractionDigits: 1 });
const searchWords = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();

function MemorySearch({ query, change, disabled, v2 }: { query: string; change: (value: string) => void; disabled: boolean; v2?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="photo-search photo-search-compact memory-search">
    <div className="photo-search-panel"><div className="photo-search-entry">
      <Search size={17} aria-hidden="true" />
      <div className="photo-search-field">
        <input ref={input} type="text" inputMode="search" aria-label={v2 ? "Search memories" : "Search memories and trips"}
          placeholder={v2 ? "Search memories" : "Search memories and trips"} autoComplete="off" maxLength={160} disabled={disabled}
          value={query} onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape" && query) { event.stopPropagation(); change(""); } }} />
      </div>
      {query && <button className="icon-button" type="button" aria-label="Clear memory search" title="Clear memory search"
        onClick={() => { change(""); input.current?.focus({ preventScroll: true }); }}><X size={18} /></button>}
    </div></div>
  </div>;
}

function BoardTile({ photo, beforePhoto, selected, selecting, incoming, hero, muted, stackSize, source, toggle, open, openStack, onKey }: {
  photo: BoardPhoto; selected: boolean; selecting: boolean; incoming: boolean; hero: boolean; muted: boolean; stackSize: number;
  source: Source; toggle: (range: boolean) => void; open: () => void; onKey: (source: Source, event: KeyboardEvent) => void;
  openStack: () => void;
  beforePhoto: string;
}) {
  const drag = useDraggable({ id: "photo:" + photo.id, data: source, disabled: incoming });
  return <div className={"board-tile" + (selected ? " chosen" : "") + (muted && !incoming ? " alternate" : "")}
    data-board-photo={photo.id} data-before-photo={beforePhoto} data-board-shift={"photo:" + photo.id} data-incoming-photo={incoming || undefined}>
    <button ref={drag.setNodeRef} type="button" className="board-picture" {...drag.listeners}
      aria-label={photo.name + (hero ? " · Featured" : photo.pinned ? " · Pinned" : photo.position ? " · Pick " + photo.position : "")}
      aria-pressed={selecting ? selected : undefined} tabIndex={incoming ? -1 : 0} onClick={(event) => {
        if (selecting || event.shiftKey) toggle(event.shiftKey);
        else { event.currentTarget.focus({ preventScroll: true }); open(); }
      }}
      onKeyDown={(event) => onKey(source, event)}>
      <img src={"/api/photos/" + photo.id + "/thumbnail"} alt="" loading={incoming ? "eager" : "lazy"}
        decoding={incoming ? "sync" : "async"} draggable={false} />
      {(hero || photo.position) && <span className="tile-badge curation-featured">
        {hero ? <Star size={14} /> : photo.position}
      </span>}
    </button>
    <PhotoScore score={photo.score} />
    {!incoming && stackSize > 1 && <button className="tile-badge tile-stack stack-trigger" type="button"
      aria-label={`Open stack of ${stackSize} photos`} title={`${stackSize} similar photos`} onClick={openStack}><Layers size={15} />{stackSize}</button>}
    {!incoming && <button className="check-circle tile-select" type="button" aria-pressed={selected}
      aria-label={(selected ? "Deselect " : "Select ") + photo.name} title={selected ? "Deselect photo" : "Select photo"}
      onClick={(event) => toggle(event.shiftKey)}><Check size={16} /></button>}
  </div>;
}

function MemoryCard({ memory, compact, lifted, target, children, open, keyboard, placing, place, project, showDistance, checked, toggleMemory, matchCount, occurrences, orderEditing }: {
  memory: BoardMemory; compact: boolean; lifted?: boolean; target?: boolean; children?: ReactNode; open: string; project: string; showDistance: boolean;
  keyboard: (source: Source, event: KeyboardEvent) => void; placing: boolean; place: () => void;
  checked?: boolean; toggleMemory: () => void; matchCount?: number;
  occurrences?: OccurrenceIndex; orderEditing?: boolean;
}) {
  const source: Source = { kind: "memory", memory: memory.id };
  const drag = useDraggable({ id: memory.id, data: source, disabled: isProvisionalMemory(memory.id) || Boolean(occurrences && !orderEditing) });
  const isPreview = isProvisionalMemory(memory.id);
  const location = useMemoryPlaces(memory.destinations ?? []);
  const title = memory.titleManual ? memory.title : location.text || memory.location || memory.captionTitle ||
    (location.hasUnnamed ? "Saved place" : memory.title);
  const count = memory.photos.filter((photo) => photo.position).length;
  const distance = showDistance ? memory.distance === null ? "Distance unknown" : distanceFormat.format(memory.distance) : "";
  const context = [title !== memory.day ? memory.day : "", distance, matchCount === undefined ? photoTotal(memory.photos.length) : `${matchCount} of ${photoTotal(memory.photos.length)}`,
    memory.included ? "" : "Outside book"].filter(Boolean).join(" · ");
  const grouping = !memory.placeId && memory.grouping && memory.grouping !== memory.trip?.source ? groupingLabel[memory.grouping] : null;
  const Heading = memory.trip ? "h4" : "h3";
  return <article id={isPreview ? undefined : "memory-" + memory.id} ref={drag.setNodeRef}
    data-memory-card={memory.id} data-photo-region={memory.id} data-board-shift={memory.id}
    className={"board-memory accent-" + memory.accent % 4 + (lifted ? " lifted" : "") + (target ? " receiving" : "") + (isPreview ? " new-memory-preview" : "")}>
    <div className="board-heading">
      {isPreview ? <div className="board-title"><Heading><Plus size={18} /> {memory.day ? `${memory.title} · ${memory.day}` : "New memory"}</Heading></div> : <>
        {checked !== undefined ? <button type="button" className="check-circle memory-check" aria-pressed={checked}
          aria-label={(checked ? "Deselect " : "Select ") + title} onClick={toggleMemory}><Check size={17} /></button>
          : (!occurrences || orderEditing) && <button ref={drag.setActivatorNodeRef} className="icon-button order-grip" type="button"
          aria-label={"Reorder " + title} aria-describedby="board-keyboard-help" title="Drag to move" onKeyDown={(event) => keyboard(source, event)}
          {...drag.listeners}><GripVertical size={21} /></button>}
        <Link className="board-title" href={occurrences && memory.placeId && !memory.titleManual ? `/projects/${project}?view=book&place=${memory.placeId}` : open} {...(memory.trip || placing || checked !== undefined || occurrences && !orderEditing ? {} : drag.listeners)}
          onClick={(event) => {
            if (placing) { event.preventDefault(); place(); }
            else if (checked !== undefined) { event.preventDefault(); toggleMemory(); }
          }}
          onNavigate={() => rememberMemoryNavigation(project, memory.id, "detail",
            document.getElementById("memory-" + memory.id)?.querySelector("img") ?? null)}>
          <Heading><span ref={location.ref}>{title}</span></Heading>
          {location.fromGoogle && <MapsAttribution />}
          {!compact && <small>{context}</small>}
        </Link>
        <small className="board-pick-count" aria-label={occurrences ? `${count} picked` : `${count} of ${memory.pick_count ?? 7} picked`}>{occurrences ? `${count} picked` : `${count}/${memory.pick_count ?? 7}`}</small>
        {occurrences && !placing && checked === undefined && <div className="photo-actions"><Link href={open}>View memory</Link>
          {occurrences.byMemory[memory.id]?.length > 0 && <Link href={occurrenceLink(project, occurrences.byMemory[memory.id][0])}>
            {occurrences.byMemory[memory.id][0].page === occurrences.byMemory[memory.id].at(-1)!.page ? occurrenceLabel(occurrences.byMemory[memory.id][0]) : `Pages ${occurrences.byMemory[memory.id][0].page}–${occurrences.byMemory[memory.id].at(-1)!.page}`}</Link>}
        </div>}
      </>}
    </div>
    {children}
    {!isPreview && memory.placePickConflict && <p className="board-feedback"><Link href={open}>Review saved picks</Link> · {memory.placePickConflict}</p>}
    {compact && !isPreview && <small className="board-date">{context}</small>}
    {!isPreview && grouping && <small className={"board-date" + (memory.grouping === "uncertain" ? " timeline-uncertain" : "")}>{grouping}</small>}
  </article>;
}

export function MemoryBoard({ project, initial, collaborator, conversionDraft, occurrences,prototype }: { project: string; initial: Board; collaborator?: boolean; conversionDraft?: boolean; occurrences?: OccurrenceIndex;prototype?:boolean }) {
  const router = useRouter();
  const [optimistic, setOptimistic] = useState<Board | null>(null);
  const [rangeSelection, setRangeSelection] = useState(emptySelection);
  const selected = selectedIds(rangeSelection);
  const selection = [...selected];
  const [selectedMemories, setSelectedMemories] = useState<string[] | null>(null);
  const [byPlace, setByPlace] = useState(false);
  const [orderEditing, setOrderEditing] = useState(false);
  const [browseSort, setBrowseSort] = useState("book");
  useEffect(() => {
    if (occurrences) { try { setByPlace(sessionStorage.getItem(`7book-memory-view:${project}`) === "place"); } catch {} }
  }, [project, Boolean(occurrences)]);
  const [viewStack, setViewStack] = useState<string[] | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [placePhotos, setPlacePhotos] = useState<Extract<Source, { ids: string[] }> | null>(null);
  const [bulkPlace, setBulkPlace] = useState<string[]>();
  const [bulkPlaceSaving, setBulkPlaceSaving] = useState(false);
  const [bulkPlaceError, setBulkPlaceError] = useState("");
  const [bulkPlaceUndo, setBulkPlaceUndo] = useState<string>();
  const [viewing, setViewing] = useState<string | null>(null);
  const [matches, setMatches] = useState<PhotoMatches | null>(null);
  const [memoryQuery, setMemoryQuery] = useState("");
  const [notice, setNotice] = useState<{ message: string; change?: string; memory?: string; before?: Board } | null>(null);
  useEffect(() => {
    const key = "7book-placement-undo-" + project;
    const change = sessionStorage.getItem(key);
    if (change) { setNotice({ message: "Photo places updated in this book.", change }); sessionStorage.removeItem(key); }
  }, [project]);
  const [library, setLibrary] = useState<Awaited<ReturnType<typeof readAccountGallery>> | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [consumedLibrary, setConsumedLibrary] = useState<string[]>();
  const [sortPanel, setSortPanel] = useState<"options" | "distance" | null>(null);
  const [closedTrips, setClosedTrips] = useState<string[]>([]);
  const [jumpTarget, setJumpTarget] = useState<{ anchor: string; focus?: boolean }>();
  const [regroup, setRegroup] = useState<RegroupState | null>(null);
  const [applyingRegroup, setApplyingRegroup] = useState(false);
  const sortTrigger = useRef<HTMLButtonElement>(null);
  const regroupTrigger = useRef<HTMLButtonElement>(null);
  const previewRequest = useRef(0);
  const reparented = useRef<{ id: string; revision: number } | null>(null);
  const board = useRef<HTMLElement>(null);
  const current = useRef<Session | null>(null);
  const pointer = useRef<Point | null>(null);
  const detachTouch = useRef<(() => void) | null>(null);
  const gapIntent = useRef<{ before: string | null; trip?: string; point: Point; since: number } | null>(null);
  const openedGap = useRef<Point | null>(null);
  const beforeLayout = useRef<ReturnType<typeof captureBoardLayout> | null>(null);
  const frame = useRef<number>(0);
  const committing = useRef(false);
  const { busy, error, mutate } = useWorkspace(project);
  const data = optimistic && optimistic.revision > initial.revision ? optimistic : initial;
  const v2 = data.pipelineVersion === 2;
  const latest = useRef(data);
  latest.current = data;
  const rendered = session ? projectBoard(session.base, session.source, session.spot) : data;
  const terms = useMemo(() => searchWords(memoryQuery.trim()).split(/\s+/u).filter(Boolean), [memoryQuery]);
  const filtering = terms.length > 0 || Boolean(matches);
  const matchingAssets = useMemo(() => matches && new Set(matches.ids), [matches]);
  const timeline = useMemo(() => {
    const textMatches = (value: string) => terms.every((term) => searchWords(value).includes(term));
    const groups = memoryTimeline(rendered.memories).flatMap(({ trip, memories }) => {
      const tripMatches = trip && textMatches(trip.title);
      const visible = memories.filter((memory) => (tripMatches || textMatches([memory.title, memory.location, memory.captionTitle, ...(memory.destinations ?? []).flatMap(({ name }) => name ?? [])].filter(Boolean).join(" ")))
        && (!matchingAssets || memory.photos.some(({ id }) => matchingAssets.has(id))));
      return visible.length ? [{ trip, memories: visible }] : [];
    });
    if (occurrences && !orderEditing && !session && browseSort !== "book") groups.sort((left, right) => {
      const a = left.memories[0], b = right.memories[0];
      return browseSort === "name" ? a.title.localeCompare(b.title) : browseSort === "photos" ? b.photos.length - a.photos.length
        : (browseSort === "oldest" ? (a.day ?? "9999").localeCompare(b.day ?? "9999") : (b.day ?? "").localeCompare(a.day ?? ""));
    });
    return groups;
  }, [rendered.memories, terms, matchingAssets, occurrences, orderEditing, session, browseSort]);
  const visibleMemories = timeline.flatMap(({ memories }) => memories);
  const visibleTray = terms.length ? [] : matchingAssets ? rendered.tray.filter(({ id }) => matchingAssets.has(id)) : rendered.tray;
  const visiblePhotoIds = [...visibleTray, ...visibleMemories.flatMap(({ photos }) => photos.filter(({ id }) => !matchingAssets || matchingAssets.has(id)))].map(({ id }) => id);
  const trips = timeline.flatMap(({ trip }) => trip ?? []);
  const revealTrips = Boolean(session || placePhotos || filtering);
  const boardOrder = memoryTimeline(data.memories);
  const scrubStops = useMemo(() => timeline.flatMap(({ trip, memories }) => [
    ...(trip ? [{ anchor: "trip-" + trip.id, label: trip.title, year: memories[0]?.day?.slice(0, 4) }] : []),
    ...memories.map((memory) => ({ anchor: "memory-" + memory.id,
      label: [...new Set([memory.location || memory.title, memory.day].filter(Boolean))].join(" · "),
      year: memory.day?.slice(0, 4), trip: trip?.id })),
  ]), [timeline]);
  const ordered = [...data.tray, ...boardOrder.flatMap(({ memories }) => memories.flatMap((memory) => memory.photos))];
  const orderedSelection = ordered.flatMap(({ id }) => selected.has(id) ? [id] : []);
  const hiddenSelected = boardOrder.reduce((count, { trip, memories }) => count + (trip && closedTrips.includes(trip.id)
    ? memories.reduce((total, memory) => total + memory.photos.filter(({ id }) => selected.has(id)).length, 0) : 0), 0);
  const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
  const visibleIds = new Set(visiblePhotoIds);
  const matched = ranks ? ordered.filter(({ id }) => visibleIds.has(id)) : [];
  if (matches?.visual && ranks) matched.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!);
  const viewerPhotos = viewStack ? ordered.filter(({ id }) => viewStack.includes(id)) : matches ? matched : filtering ? ordered.filter(({ id }) => visibleIds.has(id)) : ordered;
  const compact = false;
  const allTripsClosed = trips.every(({ id }) => closedTrips.includes(id));
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }));
  const path = "/projects/" + project + "?view=memories&memory=";
  const moveLabel = allTripsClosed ? "Expand all trips" : "Collapse all trips";
  const sortLabel = data.order.kind === "distance" ? `Distance from ${data.order.origin.label || "map pin"}`
    : data.order.kind === "manual" ? "Manual order" : "Oldest first";

  useLayoutEffect(() => {
    if (session?.input !== "keyboard" || session.source.kind !== "memory") return;
    board.current?.querySelector<HTMLElement>(`[data-memory-card="${session.source.memory}"] .order-grip`)?.focus({ preventScroll: true });
  }, [session]);

  useLayoutEffect(() => {
    const route = "/projects/" + project;
    const header = document.querySelector<HTMLElement>(".project-head");
    const accountHeader=document.querySelector<HTMLElement>(".horizontal-header");
    function headerOffset(){return [header,accountHeader].reduce((height,element)=>height+(element&&getComputedStyle(element).position==="sticky"?element.offsetHeight:0),15);}
    function measureHeader() {
      board.current?.style.setProperty("--memory-jump-offset", headerOffset() + "px");
    }
    measureHeader();
    const resize = new ResizeObserver(measureHeader);
    if (header) resize.observe(header);
    if(accountHeader)resize.observe(accountHeader);
    const key = "7book-memories-scroll:" + project;
    const hash = window.location.hash.slice(1);
    const destination = /^(memory|trip)-[0-9a-f-]+$/i.test(hash) ? hash : undefined;
    let restored = false;
    let last = window.scrollY;
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem("7book-closed-trips:" + project) ?? "[]");
      const target = destination?.startsWith("trip-") ? destination.slice(5)
        : initial.memories.find(({ id }) => destination === "memory-" + id)?.trip?.id;
      if (Array.isArray(saved)) setClosedTrips(saved.filter((value): value is string => typeof value === "string" && value !== target));
      last = Number(sessionStorage.getItem(key)) || 0;
    } catch {}
    if (destination) setJumpTarget({ anchor: destination, focus: destination.startsWith("trip-") });
    const frame = requestAnimationFrame(() => {
      if (!destination) window.scrollTo({ top: last, behavior: "instant" });
      restored = true;
    });
    function save() {
      const view = new URLSearchParams(window.location.search);
      if (!restored || window.location.pathname !== route || view.get("view") !== "memories" || view.has("memory")) return;
      const list = board.current?.querySelector("[data-board-list]");
      const offset=headerOffset()+12;
      // Activating an offscreen workspace tab can move focus above the timeline.
      // Keep the last position in the memories when the viewport moves up to the tabs.
      if (!list || list.getBoundingClientRect().top > offset) return;
      try { sessionStorage.setItem(key, String(window.scrollY)); } catch {}
    }
    window.addEventListener("scroll", save, { passive: true });
    window.addEventListener("pagehide", save);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener("scroll", save);
      window.removeEventListener("pagehide", save);
    };
  }, [project]);
  useLayoutEffect(() => {
    if (!jumpTarget) return;
    const target = document.getElementById(jumpTarget.anchor);
    if (!target?.getClientRects().length) return;
    target.scrollIntoView({ block: "start", behavior: "instant" });
    try { sessionStorage.setItem("7book-memories-scroll:" + project, String(window.scrollY)); } catch {}
    if (jumpTarget.focus) (target.querySelector<HTMLElement>(".board-title") ?? target).focus({ preventScroll: true });
    setJumpTarget(undefined);
  }, [jumpTarget, closedTrips]);
  useEffect(() => playMemoryNavigation(project, "board", (memory) => document.getElementById("memory-" + memory)?.querySelector("img") ?? null), [project]);
  useEffect(() => () => { cancelAnimationFrame(frame.current); detachTouch.current?.(); }, []);
  useLayoutEffect(() => {
    if (beforeLayout.current && board.current) animateBoardLayout(board.current, beforeLayout.current);
    beforeLayout.current = null;
    const moved = reparented.current;
    if (moved && data.revision >= moved.revision) {
      reparented.current = null;
      if (document.activeElement === document.body) board.current?.querySelector<HTMLElement>(
        `[data-memory-card="${moved.id}"] .timeline-destination summary`,
      )?.focus({ preventScroll: true });
    }
    if (session?.input === "keyboard" && board.current) {
      if (!board.current.contains(document.activeElement)) board.current.focus({ preventScroll: true });
      const moved = session.source.kind === "memory" ? board.current.querySelector('[data-memory-card="' + session.source.memory + '"]')
        : board.current.querySelector("[data-incoming-photo]");
      moved?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });

  function capture() {
    if (board.current && !matchMedia("(prefers-reduced-motion: reduce)").matches) beforeLayout.current = captureBoardLayout(board.current);
  }

  function setTripOpen(id: string, open: boolean) {
    capture();
    const next = open ? closedTrips.filter((trip) => trip !== id) : [...closedTrips, id];
    setClosedTrips(next);
    try { sessionStorage.setItem("7book-closed-trips:" + project, JSON.stringify(next)); } catch {}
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

  function scan(hit?: Element) {
    const active = current.current;
    const point = pointer.current;
    const root = board.current;
    if (!active || !point || !root) return;
    const detected = spotAt(root, active.source, point, active.spot, compact, openedGap.current, active.base.memories, hit);
    const spot = v2 && detected?.kind === "new" ? null : detected;
    if (spot?.kind === "new" && !sameSpot(spot, active.spot)) {
      const intent = gapIntent.current;
      const now = performance.now();
      if (!intent || intent.before !== spot.before || intent.trip !== spot.trip || Math.hypot(point.x - intent.point.x, point.y - intent.point.y) > 5) {
        gapIntent.current = { before: spot.before, trip: spot.trip, point, since: now };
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
    let scrolling = false;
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
      if (!dy && !scrolling && point === lastPoint && lastScroll === window.scrollY && !gapIntent.current) {
        frame.current = requestAnimationFrame(tick);
        return;
      }
      if (dy) window.scrollBy(0, dy);
      const hit = boardElementAt(point);
      const region = active.source.kind !== "memory" ? hit?.closest("[data-photo-region]") : null;
      const strip = region?.querySelector<HTMLElement>("[data-photo-strip]");
      let moved = lastScroll !== window.scrollY;
      lastScroll = window.scrollY;
      scrolling = false;
      if (strip) {
        const box = strip.getBoundingClientRect();
        if (point.y >= box.top && point.y <= box.bottom) {
          const prior = strip.scrollLeft;
          strip.scrollLeft += edge(point.x, box.left, box.right, Math.min(50, box.width / 4), 13);
          scrolling = prior !== strip.scrollLeft;
          moved ||= scrolling;
        }
      }
      if (point !== lastPoint || moved || gapIntent.current) scan(hit);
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
    return { kind: "photos", lead: photo, ids: selected.has(photo) ? orderedSelection : [photo] };
  }

  function select(id: string, range: boolean) {
    const displayed = filtering ? visiblePhotoIds : [...data.tray, ...boardOrder.flatMap(({ trip, memories }) =>
      trip && closedTrips.includes(trip.id) ? [] : memories.flatMap((memory) => memory.photos))].map((photo) => photo.id);
    setRangeSelection((previous) => range ? extendSelection(previous, displayed, id) : toggleSelection(previous, id));
  }

  function closeSort() {
    setSortPanel(null);
    sortTrigger.current?.focus({ preventScroll: true });
  }

  function closeRegroup() {
    previewRequest.current++;
    setRegroup(null);
    requestAnimationFrame(() => regroupTrigger.current?.focus({ preventScroll: true }));
  }

  async function previewRegroup() {
    const request = ++previewRequest.current;
    setSortPanel(null);
    setRegroup({ pending: true });
    try {
      const preview: RegroupPreview = await workspaceRequest(project, { type: "board", input: { op: "regroupPreview", revision: data.revision } });
      if (previewRequest.current === request) setRegroup({ preview });
    } catch (error) {
      if (previewRequest.current === request) {
        setRegroup({ error: error instanceof Error ? error.message : "Could not check the grouping. Try again." });
        if (error instanceof WorkspaceError && error.code === "BOARD_CHANGED") router.refresh();
      }
    }
  }

  async function applyRegroup(revision: number) {
    if (busy || committing.current || revision !== data.revision) return;
    if (!regroup || !("preview" in regroup)) return;
    setApplyingRegroup(true);
    const saved = await mutate({ type: "board", input: { op: "regroup", revision, planKey: regroup.preview.planKey } }, (result) => {
      closeRegroup();
      setRangeSelection(emptySelection());
      setSelectedMemories(null);
      setNotice({ message: result.message });
    });
    setApplyingRegroup(false);
    if (!saved) {
      setRegroup({ error: "Check the grouping again before applying it." });
      router.refresh();
    }
  }

  function reparent(memory: BoardMemory, trip: string | null) {
    if (busy || committing.current) return;
    void mutate({ type: "board", input: { op: "reparent", revision: data.revision, request: crypto.randomUUID(), memory: memory.id, trip } }, (result) => {
      if (trip && closedTrips.includes(trip)) setTripOpen(trip, true);
      reparented.current = { id: memory.id, revision: Number(result.revision) };
      setNotice({ message: result.message, change: result.change, before: data });
    });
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
    next.memories = next.memories.filter(({ photos }) => photos.length > 0);
    if (source.kind === "memory" && next.memories.every((memory, index) =>
      memory.id === base.memories[index]?.id && memory.trip?.id === base.memories[index]?.trip?.id)) return false;
    if (source.kind !== "memory" && source.ids.length > 500) { setNotice({ message: "Choose up to 500 photos for one move." }); return false; }
    if (source.kind === "photos" && spot.kind === "strip" && next.tray.map(({ id }) => id).join() === base.tray.map(({ id }) => id).join()
      && next.memories.length === base.memories.length &&
      next.memories.every((row, i) => row.id === base.memories[i]?.id && row.photos.map(({ id }) => id).join() === base.memories[i]?.photos.map(({ id }) => id).join())) return false;
    let input: object;
    const revision = base.revision;
    const request = crypto.randomUUID();
    const orderKey = base.order.kind === "manual" ? undefined : base.orderKey;
    if (source.kind === "memory" && spot.kind === "order") input = {
      op: "order", revision, request, orderKey, memory: source.memory, before: spot.before, trip: spot.trip,
    };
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
    const trip = spot.kind === "strip" ? base.memories.find(({ id }) => id === spot.memory)?.trip?.id : spot.trip;
    if (trip && closedTrips.includes(trip)) setTripOpen(trip, true);
    if (!automaticCreation) setOptimistic({ ...next, revision: revision + 1 });
    const saved = await mutate({ type: "board", input }, (result) => {
      if (v2 && Number(result.revision) <= revision) setOptimistic(null);
      if (spot.kind === "new" && result.memory && !automaticCreation) setOptimistic({ ...next, revision: revision + 1,
        memories: next.memories.map((memory) => memory.id === provisionalMemory ? { ...memory, id: result.memory, title: "Untitled memory" } : memory) });
      if (source.kind === "library") setConsumedLibrary(source.ids);
      if (source.kind === "photos") setRangeSelection((previous) => ({ ...emptySelection(),
        base: new Set([...selectedIds(previous)].filter((id) => !source.ids.includes(id))) }));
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
      const group = memory ? data.memories.find((item) => item.id === memory) : undefined;
      const photos = group?.photos ?? data.tray;
      const list = stackPreviews(photos, group?.hero ?? null, selected, source.kind !== "memory" ? source.ids : undefined);
      const spot: Spot = source.kind === "memory" ? { kind: "order", before: data.memories[data.memories.findIndex((item) => item.id === memory) + 1]?.id ?? null }
        : { kind: "strip", memory, beforePhoto: list.slice(list.findIndex(({ id }) => id === source.lead) + 1)
          .flatMap(({ id }) => source.ids.includes(id) ? [] : [firstInStack(photos.filter((photo) => !source.ids.includes(photo.id)), id)])[0] ?? null };
      present({ base: data, source, input: "keyboard", spot });
      return;
    }
    if (active.input !== "keyboard" || (!activate && !delta && event.key !== "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" || activate) { finish(activate); return; }
    if (active.source.kind === "memory") {
      const id = active.source.memory;
      const member = rendered.memories.find((memory) => memory.id === id);
      const group = timeline.findIndex(({ memories }) => memories.some((memory) => memory.id === id));
      if (event.key === "ArrowRight") {
        const entry = [...timeline.slice(group + 1), ...timeline.slice(0, group)].find(({ trip }) => trip);
        if (entry?.trip) destination({ kind: "order", trip: entry.trip.id, before: entry.memories[0].id });
        return;
      }
      if (event.key === "ArrowLeft" && member?.trip) {
        destination({ kind: "order", trip: null, before: timeline[group + 1]?.memories[0].id ?? null });
        return;
      }
      const next = keyboardOrderSpot(visibleMemories, id, delta!);
      if (next && next.kind === "order") destination({ ...next, trip: active.spot?.kind === "order" ? active.spot.trip : undefined });
      return;
    }
    if (active.spot?.kind !== "strip") return;
    const currentMemory = active.spot.memory;
    const scope = [null, ...timeline.flatMap(({ memories }) => memories.map((item) => item.id))];
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const index = Math.max(0, Math.min(scope.length - 1, scope.indexOf(currentMemory) + delta!));
      destination({ kind: "strip", memory: scope[index], beforePhoto: null });
      return;
    }
    const moving = new Set(active.source.ids);
    const group = currentMemory ? rendered.memories.find((item) => item.id === currentMemory) : undefined;
    const photos = (group?.photos ?? rendered.tray).filter(({ id }) => !moving.has(id));
    const candidates = stackPreviews(photos, group?.hero ?? null, selected).map(({ id }) => firstInStack(photos, id));
    const anchor = active.spot.beforePhoto;
    const next = Math.max(0, Math.min((anchor ? candidates.indexOf(anchor) : candidates.length) + delta!, candidates.length));
    destination({ kind: "strip", memory: currentMemory, beforePhoto: candidates[next] ?? null });
  }

  function put(spot: Spot) {
    if (placePhotos) void commit({ source: placePhotos, base: data, spot, input: "keyboard" });
  }

  function strip(photos: BoardPhoto[], hero: string | null, muted: boolean, isCompact = false) {
    const counts = Map.groupBy(photos.filter((photo) => photo.stack), (photo) => photo.stack);
    const incoming = session?.source.kind !== "memory" ? session?.source.ids : undefined;
    const representatives = stackPreviews(photos, hero, selected, incoming);
    const available = incoming ? photos.filter(({ id }) => !incoming.includes(id)) : photos;
    const showing = isCompact && !session && !placePhotos ? representatives.slice(0, 3) : representatives;
    return <PhotoStrip compact={isCompact}>{showing.map((photo) => <BoardTile key={photo.id} photo={photo}
      beforePhoto={firstInStack(available, photo.id)} hero={photo.id === hero}
      selected={selected.has(photo.id)} selecting={selection.length > 0} source={photoSource(photo.id)} muted={muted && !photo.position}
      incoming={session?.source.kind !== "memory" && Boolean(session?.source.ids.includes(photo.id))}
      stackSize={counts.get(photo.stack)?.length ?? 0} toggle={(range) => select(photo.id, range)} open={() => { setViewStack(null); setViewing(photo.id); }}
      openStack={() => { setViewStack(counts.get(photo.stack)?.map(({ id }) => id) ?? null); setViewing(photo.id); }} onKey={keyboard} />)}</PhotoStrip>;
  }

  function card(memory: BoardMemory) {
    const photos = matchingAssets ? memory.photos.filter(({ id }) => matchingAssets.has(id)) : memory.photos;
    return <MemoryCard key={memory.id} project={project} memory={memory} compact={compact} keyboard={keyboard} open={path + memory.id}
      occurrences={occurrences} orderEditing={orderEditing}
      matchCount={matchingAssets ? photos.length : undefined}
      checked={selectedMemories?.includes(memory.id)} toggleMemory={() => setSelectedMemories((ids) => ids?.includes(memory.id)
        ? ids.filter((id) => id !== memory.id) : [...ids ?? [], memory.id])}
      showDistance={rendered.order.kind === "distance"} lifted={lifted?.id === memory.id}
      placing={Boolean(placePhotos)} place={() => put({ kind: "strip", memory: memory.id, beforePhoto: null })}
      target={session?.spot?.kind === "strip" && session.spot.memory === memory.id}>
      {strip(photos, memory.hero, memory.photos.some((photo) => photo.position), compact)}
    </MemoryCard>;
  }

  const activeSource = session?.source;
  const lifted = activeSource?.kind === "memory" ? data.memories.find((memory) => memory.id === activeSource.memory) : null;
  const viewerIndex = viewing ? viewerPhotos.findIndex(({ id }) => id === viewing) : -1;
  const selectedCount = selectedMemories?.filter((id) => data.memories.some((memory) => memory.id === id)).length ?? 0;
  const destinationTrip = session?.spot?.kind === "order" ? session.spot.trip : undefined;
  const destinationId = session?.spot?.kind === "strip" ? session.spot.memory : null;
  const destinationMemory = data.memories.find(({ id }) => id === destinationId);
  const movingIds = session?.source.kind !== "memory" ? session?.source.ids : undefined;
  const movingDays = movingIds ? [...new Set(ordered.filter(({ id }) => movingIds.includes(id)).map(({ day }) => day ?? null))] : [];
  const placeLabel = v2 && destinationMemory && session?.source.kind !== "memory"
    ? destinationMemory.location + (movingDays.length === 1 && movingDays[0] ? " · " + movingDays[0]
      : movingDays.filter(Boolean).length ? " · " + movingDays.filter(Boolean).length + " capture days" : "") +
      (movingDays.includes(null) ? " · Missing dates stay in Photos" : "")
    : session?.spot?.kind === "order" ? (destinationTrip ? "Into " + (trips.find(({ id }) => id === destinationTrip)?.title ?? "trip")
    : session.spot.before ? "Before " + titleFor(data, session.spot.before) : "End of the board")
    : session?.spot?.kind === "strip" ? titleFor(data, session.spot.memory) : session?.spot?.kind === "new" ? "New memory" : "";
  return <DndContext sensors={sensors} autoScroll={false} onDragStart={pickup} onDragCancel={() => finish(false)} onDragEnd={() => finish(true)}>
    <div className={library ? "board-with-library" : undefined}>
      {library && <PhotoGallery initial={library} project={project} reuse prototype={prototype} consumed={consumedLibrary} onPhotoDrag={v2 ? undefined : (item) => {
        if (item) present({ base: data, source: { kind: "library", ...item }, spot: null, input: "library" });
        else if (current.current?.input === "library") finish(false);
      }} assign={async (ids) => {
        if (v2) {
          const result = await libraryMutation({ op: "attach", project, assets: ids });
          setConsumedLibrary(result.assets);
          router.refresh();
          return true;
        }
        setPlacePhotos({ kind: "library", ids, lead: ids[0] }); board.current?.focus(); return false;
      }} />}
      <section ref={board} tabIndex={-1} data-board-view="expanded" className={"workspace-section board" + (selection.length ? " is-selecting" : "")+(prototype?" prototype-board":"")}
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
          if (current.current) finish(false);
          else if (sortPanel) { event.stopPropagation(); closeSort(); }
          else if (regroup && !busy) { event.stopPropagation(); closeRegroup(); }
          else if (placePhotos || bulkPlace) { event.stopPropagation(); setPlacePhotos(null); setBulkPlace(undefined); }
          else { setRangeSelection(emptySelection()); setPlacePhotos(null); setSelectedMemories(null); }
        }}>
        <div className="section-heading"><h2>Memories</h2><div className="photo-actions">
          {occurrences && <><button className="quiet" type="button" aria-pressed={!byPlace} onClick={() => { setByPlace(false); sessionStorage.setItem(`7book-memory-view:${project}`, "day"); }}>By day</button>
            <button className="quiet" type="button" aria-pressed={byPlace} disabled={Boolean(session || placePhotos || orderEditing)} onClick={() => { setByPlace(true); sessionStorage.setItem(`7book-memory-view:${project}`, "place"); }}>By place</button>
            {!byPlace && <><select aria-label="Sort memories for browsing" value={browseSort} disabled={orderEditing} onChange={(event) => setBrowseSort(event.target.value)}>
              <option value="book">Book order</option><option value="oldest">Oldest</option><option value="latest">Latest</option><option value="name">Place A–Z</option><option value="photos">Most photos</option>
            </select><button className="quiet" type="button" aria-pressed={orderEditing} onClick={() => { setOrderEditing(!orderEditing); setSortPanel(null); setBrowseSort("book"); }}>{orderEditing ? "Done ordering" : "Edit order"}</button></>}
          </>}
          {!byPlace && data.memories.length > 0 && <button type="button" className="quiet" aria-pressed={selectedMemories !== null}
            disabled={Boolean(session || placePhotos || busy)} onClick={() => { setRangeSelection(emptySelection()); setSelectedMemories(selectedMemories ? null : []); }}>
            {selectedMemories ? "Done selecting" : "Select memories"}</button>}
          {(!occurrences || orderEditing) && data.memories.length > 0 && <button ref={sortTrigger} type="button" className="quiet board-sort-toggle" aria-label={"Sort memories · " + sortLabel}
            title={"Sort memories · " + sortLabel}
            aria-expanded={Boolean(sortPanel)} aria-controls={sortPanel ? "memory-order" : undefined} disabled={Boolean(session || placePhotos)}
            onClick={() => { if (regroup) { previewRequest.current++; setRegroup(null); } setSortPanel(sortPanel ? null : "options"); }}>
            <ArrowDownUp size={17} aria-hidden="true" /> <span>{sortLabel}</span></button>}
          {!v2 && ordered.length > 0 && <button ref={regroupTrigger} type="button" className="quiet" aria-expanded={Boolean(regroup)}
            aria-controls={regroup ? "regroup-preview" : undefined} disabled={busy || Boolean(session || placePhotos)}
            onClick={() => regroup ? closeRegroup() : void previewRegroup()}>Regroup photos</button>}
          {!!trips.length && <button className="icon-button" type="button" aria-label={moveLabel} title={moveLabel} disabled={revealTrips || busy}
            onClick={() => { capture(); setClosedTrips(allTripsClosed ? [] : trips.map(({ id }) => id)); }}>
            {allTripsClosed ? <ChevronsUpDown size={21} /> : <ChevronsDownUp size={21} />}
          </button>}
          {!collaborator && !conversionDraft && <button className="icon-button" type="button" aria-label={library ? "Close library" : "Add from library"}
            title={library ? "Close library" : "Add from library"} aria-expanded={Boolean(library)} disabled={libraryLoading}
            onClick={() => void toggleLibrary()}>{library ? <X size={21} /> : <Images size={21} />}</button>}
          {!!ordered.length && <PhotoSearch project={project} ready shared={collaborator} compact version={data.revision}
            visibleCount={matches ? matched.length : undefined} onChange={(value) => {
              if (!occurrences && JSON.stringify(matches?.ids) !== JSON.stringify(value?.ids)) { setRangeSelection(emptySelection()); setSelectedMemories(null); }
              setMatches(value);
            }} />}
        </div></div>
        {regroup && <RegroupPanel state={regroup} revision={data.revision} busy={busy} applying={applyingRegroup}
          refresh={() => void previewRegroup()} apply={(revision) => void applyRegroup(revision)} close={closeRegroup} />}
        {selectedMemories && <div className="photo-actions memory-batch" role="group" aria-label="Selected memories">
          <span role="status">{selectedCount} selected</span>
          {!v2 && selectedCount === 1 && <button type="button" className="quiet" disabled={busy} onClick={() => {
            const memory = data.memories.find(({ id }) => selectedMemories.includes(id));
            if (memory) { reparent(memory, "new"); setSelectedMemories(null); }
          }}>Create trip</button>}
          <button type="button" className="quiet" disabled={busy || selectedCount === visibleMemories.length}
            onClick={() => setSelectedMemories(visibleMemories.map(({ id }) => id))}>Select all</button>
          {!collaborator && <button type="button" className="quiet" disabled={busy || !selectedCount} onClick={() => {
            void mutate({ type: "storyBatch", memories: selectedCount === data.memories.length ? "all" : selectedMemories }, ({ queued, skipped }) => {
              setSelectedMemories(null);
              const count = Number(queued);
              setNotice({ message: (count ? `Renaming ${count} ${count === 1 ? "memory" : "memories"}.` : "No memories queued.") +
                (Number(skipped) ? ` ${skipped} kept their name or need more place information.` : "") });
            });
          }}><Sparkles size={17} /> Regenerate names</button>}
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
        <div className="photo-view-tools">
          {data.memories.length > 0 && <MemorySearch v2={v2} query={memoryQuery} disabled={Boolean(session || placePhotos)} change={(value) => {
            if (!occurrences) { setRangeSelection(emptySelection()); setSelectedMemories(null); } setMemoryQuery(value);
          }} />}
          {!collaborator && <PhotoMap project={project} assets={visiblePhotoIds} openPhoto={(id, opener) => {
            opener.focus({ preventScroll: true }); setViewing(id);
          }} />}
          <SimilarityView assets={visiblePhotoIds} project={project} openPhoto={(id, opener) => {
            opener.focus(); setViewing(id);
          }} />
        </div>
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
        {filtering && <p role="status">{visibleMemories.length ? `${visibleMemories.length} matching ${visibleMemories.length === 1 ? "memory" : "memories"}` : "No matching memories."}</p>}
        {visibleTray.length > 0 || !filtering && (activeSource?.kind === "photos" || placePhotos?.kind === "photos") ? <section className="board-tray" data-photo-region="">
          <div className="section-heading"><h3>{placePhotos?.kind === "photos" ? <button className="edit-in-place" onClick={() => put({ kind: "strip", memory: null, beforePhoto: null })}>{v2 ? "Clear place" : "Unsorted"}</button> : v2 ? "Unplaced" : "Unsorted"}</h3><small>{visibleTray.length} photos</small></div>
          {data.tray.length > 0 && <p className="field-help">Open a photo to check its date and place, or select photos to move them together.</p>}
          {strip(visibleTray, null, false)}
        </section> : null}
        {(selection.length > 0 || placePhotos) && <div className="gallery-selection-bar" aria-label="Memory photo actions">
          <strong aria-live="polite">{placePhotos ? "Choose a memory" : selection.length + " selected"
            + (hiddenSelected ? ` · ${hiddenSelected} in collapsed trips` : "")}</strong>
          {!placePhotos && <button className="icon-button" aria-label="Move selected photos" title="Move selected photos" onClick={() => {
            setPlacePhotos(photoSource(selection[0]));
            board.current?.focus({ preventScroll: true });
          }}><Move size={20} /></button>}
          {!placePhotos && !collaborator && <button className="icon-button" type="button" aria-label="Set place" title="Set place"
            aria-expanded={Boolean(bulkPlace)} onClick={() => {
              setBulkPlace(bulkPlace ? undefined : orderedSelection);
              setBulkPlaceError("");
            }}><MapPin size={20} /></button>}
          {placePhotos && !v2 && <button className="quiet" onClick={() => put({ kind: "new", before: null, keepPosition: false })}><Plus size={19} /> New memory</button>}
          <button className="icon-button" aria-label={placePhotos ? "Cancel move" : "Clear selection"} title={placePhotos ? "Cancel move" : "Clear selection"}
            onClick={() => placePhotos ? setPlacePhotos(null) : setRangeSelection(emptySelection())}><X size={20} /></button>
        </div>}
        {bulkPlace && <aside className="chip-panel" aria-label="Set place for selected photos">
          <p>{photoTotal(bulkPlace.length)} in this book</p>
          <PlacePicker canonical={v2} focusSearch save={async (value) => {
            if (bulkPlaceSaving) return;
            if (bulkPlace.length > 500) { setBulkPlaceError("Choose up to 500 photos for one change."); return; }
            setBulkPlaceSaving(true);
            setBulkPlaceError("");
            try {
              const fields = {
                placeLabel: value.placeLabel, latitude: value.latitude ?? null, longitude: value.longitude ?? null,
                googlePlaceId: value.googlePlaceId ?? null, canonicalPlaceId: value.canonicalPlaceId,
              };
              const result = v2 ? await savePhotoPlacement(project, bulkPlace, fields, undefined, data.revision)
                : await libraryMutation({ op: "correct", project, assets: bulkPlace, fields });
              setBulkPlaceUndo(result.change);
              setBulkPlace(undefined);
              setRangeSelection(emptySelection());
              router.refresh();
            } catch (error) { setBulkPlaceError(error instanceof Error ? error.message : "Could not update these photo places."); }
            finally { setBulkPlaceSaving(false); }
          }} />
          {bulkPlaceError && <p role="alert">{bulkPlaceError}</p>}
          <button type="button" className="quiet" disabled={bulkPlaceSaving} onClick={() => setBulkPlace(undefined)}>Cancel</button>
        </aside>}
        {bulkPlaceUndo && <div className="photo-actions" role="status">Photo places updated.
          <button type="button" className="quiet" disabled={bulkPlaceSaving} onClick={async () => {
            setBulkPlaceSaving(true);
            try { await libraryMutation({ op: "undoCorrection", project, change: bulkPlaceUndo }); setBulkPlaceUndo(undefined); router.refresh(); }
            catch (error) { setNotice({ message: error instanceof Error ? error.message : "Could not undo the place change." }); }
            finally { setBulkPlaceSaving(false); }
          }}>Undo photo places</button>
        </div>}
        {!rendered.memories.length && !rendered.tray.length && !session && <p>{conversionDraft ? "No photos are available in this preview." : <Link href={"/projects/" + project + (v2 ? "?view=photos" : "") + "#add-photos"}>Add photos to make a memory</Link>}</p>}
        {byPlace && occurrences ? <div className="board-rows" aria-label="Places in this book">
          {[...Map.groupBy(visibleMemories, (item) => item.placeId ?? item.id)].map(([id, entries]) => <article key={id} className="board-memory">
            <div className="section-heading"><h3><Link href={`/projects/${project}?view=book&place=${id}`}>{entries[0].location || entries[0].title}</Link></h3>
              <small>{entries.length} {entries.length === 1 ? "visit" : "visits"} · {entries.reduce((sum, item) => sum + item.photos.length, 0)} photos</small></div>
            {entries.map((item) => <div className="book-visit" key={item.id}>
              {item.photos[0] && <img src={collaborator ? `/api/projects/${project}/shared-photo/${item.photos[0].id}` : `/api/photos/${item.photos[0].id}/thumbnail`} alt="" loading="lazy" />}
              <Link href={path + item.id}>{item.day}</Link>
              {occurrences.byMemory[item.id]?.length ? <Link href={occurrenceLink(project, occurrences.byMemory[item.id][0])}>{occurrenceLabel(occurrences.byMemory[item.id][0])}</Link> : <small>{item.included ? "Updating pages" : "Left out of book"}</small>}
            </div>)}
          </article>)}
        </div> : <div className={"memory-board-flow" + (scrubStops.length > 1 ? " with-scrubber" : "")}>
        {scrubStops.length > 1 && <MemoryScrubber stops={scrubStops} placeDays={v2} jump={({ anchor, trip }) => {
          if (trip && closedTrips.includes(trip)) setTripOpen(trip, true);
          setJumpTarget({ anchor });
        }} />}
        <div data-board-list data-compact={compact} className={trips.length ? "memory-timeline" : compact ? "board-cards" : "board-rows"}>
          {timeline.map(({ trip, memories }) => trip ? <TripBranch key={trip.id} trip={trip} memories={memories}
            open={revealTrips || !closedTrips.includes(trip.id)} busy={revealTrips || busy}
            toggle={() => setTripOpen(trip.id, closedTrips.includes(trip.id))}
            receiving={session?.spot?.kind === "order" && session.spot.trip === trip.id}
            rename={revealTrips ? undefined : { revision: data.revision, storageKey: `7book-trip-${project}-${trip.id}`,
              save: async (title, revision, previous) => {
                const result = await workspaceRequest(project, { type: "board", input: {
                  op: "renameTrip", trip: trip.id, title, previous, revision, request: crypto.randomUUID(),
                } });
                if (result.conflict) throw new DraftConflict(result.title, result.revision);
                router.refresh();
                return result.revision;
              } }}
            addMemory={placePhotos ? () => put({ kind: "new", before: null, keepPosition: false, trip: trip.id }) : undefined}>
            {memories.map(card)}</TripBranch> : card(memories[0]))}
        </div>
        </div>}
        <span className="sr-only" id="board-keyboard-help">{v2 ? "Press Space to pick up. Up and Down reorder. Press Enter to place or Escape to cancel." : "Press Space to pick up. Up and Down reorder. Right enters a trip and Left leaves it. Press Enter to place or Escape to cancel."}</span>
        <span className="sr-only" role="status">{session ? (activeSource?.kind === "memory" ? "Moving memory. " : "Moving photos. ") + placeLabel : ""}</span>
        {session?.input === "library" && <div className="board-native-surface" data-native-drag-surface aria-hidden="true" />}
      </section>
    </div>
    {viewerIndex >= 0 && <PhotoLightbox project={project} asset={viewerPhotos[viewerIndex].id} label={viewerPhotos[viewerIndex].name} collaborator={collaborator}
      occurrences={occurrences ? occurrences.byAsset[viewerPhotos[viewerIndex].id] ?? [] : undefined}
      onCorrection={() => router.refresh()}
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
        <div>{lifted.photos.slice(0, 3).map((photo) => <img key={photo.id} alt="" src={"/api/photos/" + photo.id + "/thumbnail"} />)}</div>
      </div> : activeSource && activeSource.kind !== "memory" ? <div className="drag-photo" data-photo-drag-preview>
        <img alt="" src={"/api/photos/" + activeSource.lead + "/thumbnail"} />
        {activeSource.ids.length > 1 && <span className="pill">{activeSource.ids.length}</span>}
        {v2 && placeLabel && <span className="drag-place-label">{placeLabel}</span>}
      </div> : null)}
    </DragOverlay>, document.body)}
  </DndContext>;
}
