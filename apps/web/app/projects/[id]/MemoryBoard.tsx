"use client";

import Link from "next/link";
import { DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useSensor, useSensors, type DragStartEvent } from "@dnd-kit/core";
import { ArrowDownUp, ArrowLeft, BookOpen, Check, GripVertical, Images, Layers, MapPin, Move, Plus, Search, Sparkles, Star, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { BoardMemory, BoardPhoto } from "@7book/domain/board";
import type { readAccountGallery } from "@7book/domain/account-gallery";
import type { MemoryOrder } from "@7book/domain/memory-order";
import { libraryMutation, PhotoGallery } from "../../PhotoGallery";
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
import { animateBoardLayout, boardElementAt, captureBoardLayout, firstInStack, keyboardOrderSpot, projectBoard, provisionalMemory, isProvisionalMemory, spotAt, stackPreviews,
  type Board, type Point, type Source, type Spot } from "./board-layout";
const photoTotal = (count: number) => `${count} ${count === 1 ? "photo" : "photos"}`;
import { MemoryScrubber } from "./MemoryScrubber";
import { occurrenceLabel, occurrenceLink, type OccurrenceIndex } from "@7book/book/occurrences";
import "./memory-timeline.css";
import "../../photo-search.css";
import browse from "./MemoryBrowse.module.css";

type Session = { base: Board; source: Source; spot: Spot | null; input: "pointer" | "keyboard" };
const titleFor = (board: Board, id: string | null) => board.memories.find((memory) => memory.id === id)?.title ?? "Unplaced";
const sameSpot = (left: Spot | null, right: Spot | null) => JSON.stringify(left) === JSON.stringify(right);
const distanceFormat = new Intl.NumberFormat("en-AU", { style: "unit", unit: "kilometer", maximumFractionDigits: 1 });
const searchWords = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
const memoryDateFormat = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const memoryDate = (day: string | null) => day ? memoryDateFormat.format(new Date(day + "T12:00:00Z")) : "Date unknown";

function MemorySearch({ query, change, disabled, browsing = false }: { query: string; change: (value: string) => void; disabled: boolean; browsing?: boolean; }) {
  const input = useRef<HTMLInputElement>(null);
  return <div className="photo-search photo-search-compact memory-search">
    <div className="photo-search-panel"><div className="photo-search-entry">
      <Search size={17} aria-hidden="true" />
      <div className="photo-search-field">
        <input ref={input} type="text" inputMode="search" aria-label={"Search memories"}
          placeholder={browsing ? "Find a place or date" : "Search memories"} autoComplete="off" maxLength={160} disabled={disabled}
          value={query} onChange={(event) => change(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape" && query) { event.stopPropagation(); change(""); } }} />
      </div>
      {query && <button className="icon-button" type="button" aria-label="Clear memory search" title="Clear memory search"
        onClick={() => { change(""); input.current?.focus({ preventScroll: true }); }}><X size={18} /></button>}
    </div></div>
  </div>;
}

function BrowseVisit({ memory, project, collaborator, occurrences, remember }: {
  memory: BoardMemory; project: string; collaborator?: boolean; occurrences: OccurrenceIndex; remember: (key: string) => void;
}) {
  const location = useMemoryPlaces(memory.destinations ?? []);
  const title = memory.titleManual ? memory.title : location.text || memory.location || memory.captionTitle || (location.hasUnnamed ? "Saved place" : memory.title);
  const photo = memory.photos.find(item => item.id === memory.hero) ?? memory.photos.find(item => item.position !== null) ?? memory.photos[0];
  const visit = `/projects/${project}?view=memories&memory=${memory.id}`;
  const pages = occurrences.byMemory[memory.id] ?? [];
  const firstPage = pages[0];
  const finalPage = pages.at(-1);
  const place = memory.placeId ? `/projects/${project}?view=book&place=${memory.placeId}` : visit;
  function save(key: string) {
    remember(`${memory.id}:${key}`);
    rememberMemoryNavigation(project, memory.id, "detail", document.getElementById("memory-" + memory.id)?.querySelector("img") ?? null);
  }
  return <article id={`memory-${memory.id}`} className={browse.visit} data-memory-card={memory.id}>
    {photo && <Link href={visit} aria-label={`View ${title}, ${memoryDate(memory.day)}`} className={browse.visitImage} data-visit-focus={`${memory.id}:photo`} onNavigate={() => save("photo")}>
      <img alt="" src={collaborator ? `/api/projects/${project}/shared-photo/${photo.id}` : `/api/photos/${photo.id}/thumbnail`} loading="lazy" />
    </Link>}
    <div className={browse.visitText}>
      <h3><Link className="board-title" data-visit-focus={`${memory.id}:place`} onNavigate={() => save("place")} href={place}><MapPin size={19} /><span ref={location.ref}>{title}</span></Link></h3>
      {location.fromGoogle && <MapsAttribution />}
      <small>{memoryDate(memory.day)} · {photoTotal(memory.photos.length)}{!memory.included && " · Left out"}</small>
    </div>
    <div className={browse.visitActions}>
      <Link className={browse.viewLink} href={visit} onNavigate={() => save("memory")} data-visit-focus={`${memory.id}:memory`}>View memory</Link>
      {firstPage && finalPage ? <Link href={occurrenceLink(project, firstPage)} onNavigate={() => save("page")} data-visit-focus={`${memory.id}:page`} className={browse.pageLink}>
        <BookOpen size={18} />{firstPage.page === finalPage.page ? occurrenceLabel(firstPage) : `Pages ${firstPage.page}–${finalPage.page}`}
      </Link> : <small>{memory.included ? "No page yet" : "Left out"}</small>}
      {memory.placePickConflict && <Link className={browse.viewLink} href={visit} onNavigate={() => save("memory")}>Review saved picks</Link>}
    </div>
  </article>;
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
  occurrences: OccurrenceIndex; orderEditing?: boolean;
}) {
  const source: Source = { kind: "memory", memory: memory.id };
  const drag = useDraggable({ id: memory.id, data: source, disabled: isProvisionalMemory(memory.id) || !orderEditing });
  const isPreview = isProvisionalMemory(memory.id);
  const location = useMemoryPlaces(memory.destinations ?? []);
  const title = memory.titleManual ? memory.title : location.text || memory.location || memory.captionTitle ||
    (location.hasUnnamed ? "Saved place" : memory.title);
  const count = memory.photos.filter((photo) => photo.position).length;
  const distance = showDistance ? memory.distance === null ? "Distance unknown" : distanceFormat.format(memory.distance) : "";
  const context = [title !== memory.day ? memory.day : "", distance, matchCount === undefined ? photoTotal(memory.photos.length) : `${matchCount} of ${photoTotal(memory.photos.length)}`,
    memory.included ? "" : "Outside book"].filter(Boolean).join(" · ");
  const Heading = "h3";
  return <article id={isPreview ? undefined : "memory-" + memory.id} ref={drag.setNodeRef}
    data-memory-card={memory.id} data-photo-region={memory.id} data-board-shift={memory.id}
    className={"board-memory accent-" + memory.accent % 4 + (lifted ? " lifted" : "") + (target ? " receiving" : "") + (isPreview ? " new-memory-preview" : "")}>
    <div className="board-heading">
      {isPreview ? <div className="board-title"><Heading><Plus size={18} /> {memory.day ? `${memory.title} · ${memory.day}` : "New memory"}</Heading></div> : <>
        {checked !== undefined ? <button type="button" className="check-circle memory-check" aria-pressed={checked}
          aria-label={(checked ? "Deselect " : "Select ") + title} onClick={toggleMemory}><Check size={17} /></button>
          : orderEditing && <button ref={drag.setActivatorNodeRef} className="icon-button order-grip" type="button"
          aria-label={"Reorder " + title} aria-describedby="board-keyboard-help" title="Drag to move" onKeyDown={(event) => keyboard(source, event)}
          {...drag.listeners}><GripVertical size={21} /></button>}
        <Link className="board-title" href={memory.placeId && !memory.titleManual ? `/projects/${project}?view=book&place=${memory.placeId}` : open} {...(placing || checked !== undefined || !orderEditing ? {} : drag.listeners)}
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
        <small className="board-pick-count" aria-label={`${count} picked`}>{count} picked</small>
        {!placing && checked === undefined && <div className="photo-actions"><Link href={open}>View memory</Link>
          {occurrences.byMemory[memory.id]?.length > 0 && <Link href={occurrenceLink(project, occurrences.byMemory[memory.id][0])}>
            {occurrences.byMemory[memory.id][0].page === occurrences.byMemory[memory.id].at(-1)!.page ? occurrenceLabel(occurrences.byMemory[memory.id][0]) : `Pages ${occurrences.byMemory[memory.id][0].page}–${occurrences.byMemory[memory.id].at(-1)!.page}`}</Link>}
        </div>}
      </>}
    </div>
    {children}
    {!isPreview && memory.placePickConflict && <p className="board-feedback"><Link href={open}>Review saved picks</Link> · {memory.placePickConflict}</p>}
    {compact && !isPreview && <small className="board-date">{context}</small>}
  </article>;
}

const emptyOccurrences: OccurrenceIndex = { byAsset: {}, byMemory: {} };

export function MemoryBoard({ project, initial, collaborator, occurrences = emptyOccurrences }: { project: string; initial: Board; collaborator?: boolean; occurrences?: OccurrenceIndex }) {
  const router = useRouter();
  const [optimistic, setOptimistic] = useState<Board | null>(null);
  const [rangeSelection, setRangeSelection] = useState(emptySelection);
  const selected = selectedIds(rangeSelection);
  const selection = [...selected];
  const [selectedMemories, setSelectedMemories] = useState<string[] | null>(null);
  const [byPlace, setByPlace] = useState(false);
  const [organising, setOrganising] = useState(false);
  const beforeOrganise = useRef<{ byPlace: boolean; sort: string; query: string; scroll: number } | undefined>(undefined);
  const [advancedBrowse, setAdvancedBrowse] = useState(false);
  const [orderEditing, setOrderEditing] = useState(false);
  const [browseSort, setBrowseSort] = useState("oldest");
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
  const [proofReturn, setProofReturn] = useState(`/projects/${project}?view=book`);
  const restoredBrowseFocus = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    try {
      const previous = sessionStorage.getItem(`7book-proof-tab:${project}`);
      if (previous?.startsWith(`/projects/${project}?view=book`)) setProofReturn(previous);
      if (new URLSearchParams(location.search).get("organise") === "1") {
        setOrganising(true); setByPlace(sessionStorage.getItem(`7book-organise-view:${project}`) === "place"); setBrowseSort("book");
        beforeOrganise.current = JSON.parse(sessionStorage.getItem(`7book-organise-return:${project}`) ?? "null") ?? undefined;
        return;
      }
      setOrganising(false);
      const saved = JSON.parse(sessionStorage.getItem(`7book-memory-browse:${project}`) ?? "null");
      if (saved) {
        setMemoryQuery(saved.query); setBrowseSort(saved.sort);
        setByPlace(saved.byPlace);
        restoredBrowseFocus.current = saved.focus;
        sessionStorage.removeItem(`7book-memory-browse:${project}`);
      } else setByPlace(sessionStorage.getItem(`7book-memory-view:${project}`) === "place");
    } catch {}
  }, [project]);
  function rememberBrowse(focus: string) {
    try { sessionStorage.setItem(`7book-memory-browse:${project}`, JSON.stringify({ query: memoryQuery, sort: browseSort, byPlace, focus })); } catch {}
  }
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
  const [jumpTarget, setJumpTarget] = useState<{ anchor: string; focus?: boolean }>();
  const sortTrigger = useRef<HTMLButtonElement>(null);
  const board = useRef<HTMLElement>(null);
  const current = useRef<Session | null>(null);
  const pointer = useRef<Point | null>(null);
  const detachTouch = useRef<(() => void) | null>(null);
  const beforeLayout = useRef<ReturnType<typeof captureBoardLayout> | null>(null);
  const frame = useRef<number>(0);
  const committing = useRef(false);
  const { busy, error, mutate } = useWorkspace(project);
  const data = optimistic && optimistic.revision > initial.revision ? optimistic : initial;
  const latest = useRef(data);
  latest.current = data;
  const rendered = session ? projectBoard(session.base, session.source, session.spot) : data;
  const terms = useMemo(() => searchWords(memoryQuery.trim()).split(/\s+/u).filter(Boolean), [memoryQuery]);
  const filtering = terms.length > 0 || Boolean(matches);
  const matchingAssets = useMemo(() => matches && new Set(matches.ids), [matches]);
  const visibleMemories = useMemo(() => {
    const textMatches = (value: string) => terms.every((term) => searchWords(value).includes(term));
    const visible = rendered.memories.filter(memory => textMatches([memory.title, memory.location, memory.captionTitle, memory.day, memoryDate(memory.day), ...(memory.destinations ?? []).flatMap(({ name }) => name ?? [])].filter(Boolean).join(" "))
      && (!matchingAssets || memory.photos.some(({ id }) => matchingAssets.has(id))));
    if (!orderEditing && !session && browseSort !== "book") visible.sort((a,b) => browseSort === "name" ? a.title.localeCompare(b.title) : browseSort === "photos" ? b.photos.length - a.photos.length
      : browseSort === "oldest" ? (a.day ?? "9999").localeCompare(b.day ?? "9999") : (b.day ?? "").localeCompare(a.day ?? ""));
    return visible;
  }, [rendered.memories, terms, matchingAssets, orderEditing, session, browseSort]);
  const visibleTray = terms.length ? [] : matchingAssets ? rendered.tray.filter(({ id }) => matchingAssets.has(id)) : rendered.tray;
  const visiblePhotoIds = [...visibleTray, ...visibleMemories.flatMap(({ photos }) => photos.filter(({ id }) => !matchingAssets || matchingAssets.has(id)))].map(({ id }) => id);
  const scrubStops = useMemo(() => visibleMemories.map(memory => ({ anchor: "memory-" + memory.id,
    label: [...new Set([memory.location || memory.title, memory.day].filter(Boolean))].join(" \u00b7 "), year: memory.day?.slice(0,4) })), [visibleMemories]);
  const ordered = [...data.tray, ...data.memories.flatMap(memory => memory.photos)];
  const orderedSelection = ordered.flatMap(({ id }) => selected.has(id) ? [id] : []);
  const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
  const visibleIds = new Set(visiblePhotoIds);
  const matched = ranks ? ordered.filter(({ id }) => visibleIds.has(id)) : [];
  if (matches?.visual && ranks) matched.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!);
  const viewerPhotos = viewStack ? ordered.filter(({ id }) => viewStack.includes(id)) : matches ? matched : filtering ? ordered.filter(({ id }) => visibleIds.has(id)) : ordered;
  const compact = false;
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }));
  const path = "/projects/" + project + "?view=memories&memory=";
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
    const destination = /^memory-[0-9a-f-]+$/i.test(hash) ? hash : undefined;
    let restored = false;
    let last = window.scrollY;
    try {
      last = Number(sessionStorage.getItem(key)) || 0;
    } catch {}
    if (destination) setJumpTarget({ anchor: destination, focus: true });
    const frame = requestAnimationFrame(() => {
      if (!destination) window.scrollTo({ top: last, behavior: "instant" });
      if (restoredBrowseFocus.current) {
        const link = [...(board.current?.querySelectorAll<HTMLElement>("[data-visit-focus]") ?? [])].find(element => element.dataset.visitFocus === restoredBrowseFocus.current);
        link?.focus({ preventScroll: true });
        restoredBrowseFocus.current = undefined;
      }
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
  }, [jumpTarget]);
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
    if (board.current && !matchMedia("(prefers-reduced-motion: reduce)").matches) beforeLayout.current = captureBoardLayout(board.current);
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
    destination(spotAt(root, active.source, point, active.spot, compact, active.base.memories, hit));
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
    const tracked = ["mousemove", "touchmove"] as const;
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
      if (!dy && !scrolling && point === lastPoint && lastScroll === window.scrollY) {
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
      if (point !== lastPoint || moved) scan(hit);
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
    const displayed = filtering ? visiblePhotoIds : ordered.map((photo) => photo.id);
    setRangeSelection((previous) => range ? extendSelection(previous, displayed, id) : toggleSelection(previous, id));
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
    next.memories = next.memories.filter(({ photos }) => photos.length > 0);
    if (source.kind === "memory" && next.memories.every((memory, index) =>
      memory.id === base.memories[index]?.id)) return false;
    if (source.kind !== "memory" && source.ids.length > 500) { setNotice({ message: "Choose up to 500 photos for one move." }); return false; }
    if (source.kind === "photos" && spot.kind === "strip" && next.tray.map(({ id }) => id).join() === base.tray.map(({ id }) => id).join()
      && next.memories.length === base.memories.length &&
      next.memories.every((row, i) => row.id === base.memories[i]?.id && row.photos.map(({ id }) => id).join() === base.memories[i]?.photos.map(({ id }) => id).join())) return false;
    let input: object;
    const revision = base.revision;
    const request = crypto.randomUUID();
    const orderKey = base.order.kind === "manual" ? undefined : base.orderKey;
    if (source.kind === "memory" && spot.kind === "order") input = {
      op: "order", revision, request, orderKey, memory: source.memory, before: spot.before,
    };
    else if (source.kind !== "memory" && spot.kind !== "order") {
      const target = spot.memory ? { kind: "memory", memory: spot.memory, beforePhoto: spot.beforePhoto }
        : { kind: "tray", beforePhoto: spot.beforePhoto };
      input = { op: "move", revision, request, orderKey, assets: source.ids, target };
    } else return false;
    if (source.kind === "memory") {
      next.order = { kind: "manual" };
      next.memories = next.memories.map((memory) => ({ ...memory, distance: null }));
    }
    committing.current = true;
    setOptimistic({ ...next, revision: revision + 1 });
    const saved = await mutate({ type: "board", input }, (result) => {
      if (Number(result.revision) <= revision) setOptimistic(null);
      if (source.kind === "photos") setRangeSelection((previous) => ({ ...emptySelection(),
        base: new Set([...selectedIds(previous)].filter((id) => !source.ids.includes(id))) }));
      setPlacePhotos(null);
      setNotice({ message: result.message, change: result.change, before: base });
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
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const next = keyboardOrderSpot(visibleMemories, id, delta!);
      if (next && next.kind === "order") destination(next);
      return;
    }
    if (active.spot?.kind !== "strip") return;
    const currentMemory = active.spot.memory;
    const scope = [null, ...visibleMemories.map(item => item.id)];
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
  const destinationId = session?.spot?.kind === "strip" ? session.spot.memory : null;
  const destinationMemory = data.memories.find(({ id }) => id === destinationId);
  const movingIds = session?.source.kind !== "memory" ? session?.source.ids : undefined;
  const movingDays = movingIds ? [...new Set(ordered.filter(({ id }) => movingIds.includes(id)).map(({ day }) => day ?? null))] : [];
  const placeLabel = destinationMemory && session?.source.kind !== "memory"
    ? destinationMemory.location + (movingDays.length === 1 && movingDays[0] ? " · " + movingDays[0]
      : movingDays.filter(Boolean).length ? " · " + movingDays.filter(Boolean).length + " capture days" : "") +
      (movingDays.includes(null) ? " · Missing dates stay in Photos" : "")
    : session?.spot?.kind === "order" ? (session.spot.before ? "Before " + titleFor(data, session.spot.before) : "End of the board")
    : session?.spot?.kind === "strip" ? titleFor(data, session.spot.memory) : "";
  function changeOrganising() {
    const url = new URL(location.href);
    if (organising) {
      setOrderEditing(false); setSelectedMemories(null); setRangeSelection(emptySelection()); setPlacePhotos(null); setBulkPlace(undefined); setSortPanel(null);
      setLibrary(null);
      const prior = beforeOrganise.current;
      setBrowseSort(prior?.sort ?? "oldest"); setByPlace(prior?.byPlace ?? false);
      if (prior) setMemoryQuery(prior.query);
      beforeOrganise.current = undefined;
      sessionStorage.removeItem(`7book-organise-return:${project}`);
      sessionStorage.removeItem(`7book-organise-view:${project}`);
      url.searchParams.delete("organise");
      requestAnimationFrame(() => { if (prior) window.scrollTo({ top: prior.scroll, behavior: "instant" }); board.current?.querySelector<HTMLElement>(`button.${browse.organise}`)?.focus({ preventScroll: true }); });
    } else {
      beforeOrganise.current = { byPlace, sort: browseSort, query: memoryQuery, scroll: window.scrollY };
      sessionStorage.setItem(`7book-organise-return:${project}`, JSON.stringify(beforeOrganise.current));
      sessionStorage.removeItem(`7book-organise-view:${project}`);
      setByPlace(false); setBrowseSort("book");
      url.searchParams.set("organise", "1");
    }
    window.history.replaceState(window.history.state, "", url);
    setOrganising(!organising);
  }
  const modeSwitch = <div className={browse.segmented} aria-label="Browse memories by">
    <button type="button" aria-pressed={!byPlace} onClick={() => { setByPlace(false); sessionStorage.setItem(`7book-memory-view:${project}`, "day"); }}>By day</button>
    <button type="button" aria-pressed={byPlace} onClick={() => { setByPlace(true); sessionStorage.setItem(`7book-memory-view:${project}`, "place"); }}>By place</button>
  </div>;
  const places = [...Map.groupBy(visibleMemories, (item) => item.placeId ?? item.id)];
  return <DndContext sensors={sensors} autoScroll={false} onDragStart={pickup} onDragCancel={() => finish(false)} onDragEnd={() => finish(true)}>
    <div className={library ? "board-with-library" : undefined}>
      {library && <PhotoGallery initial={library} project={project} reuse  consumed={consumedLibrary} assign={async (ids) => {
        const result = await libraryMutation({ op: "attach", project, assets: ids });
        setConsumedLibrary(result.assets);
        router.refresh();
        return true;
      }} />}
      <section ref={board} tabIndex={-1} data-board-view={organising ? "expanded" : "browse"} className={"workspace-section board" + (selection.length ? " is-selecting" : "")+(" memory-board") + (!organising ? ` ${browse.board}` : "")}
        aria-label="Memory board" onKeyDown={(event) => {
          if (current.current?.input === "keyboard" && !event.defaultPrevented) { keyboard(current.current.source, event); return; }
          if (event.key !== "Escape") return;
          if (current.current) finish(false);
          else if (sortPanel) { event.stopPropagation(); closeSort(); }
          else if (placePhotos || bulkPlace) { event.stopPropagation(); setPlacePhotos(null); setBulkPlace(undefined); }
          else { setRangeSelection(emptySelection()); setPlacePhotos(null); setSelectedMemories(null); }
        }}>
        {!organising ? <>
          <div className={browse.heading}>
            <Link className={browse.back} href={proofReturn}><ArrowLeft size={18} />Back</Link>
            <h2>{byPlace ? `${places.length} ${places.length === 1 ? "place" : "places"}` : `${data.memories.length} ${data.memories.length === 1 ? "memory" : "memories"}`}</h2>
            {modeSwitch}
            <button type="button" className={browse.organise} onClick={changeOrganising}>Organise</button>
          </div>
          <div className={browse.filters}>
            <MemorySearch query={memoryQuery} disabled={false} change={setMemoryQuery} browsing />
            <select aria-label="Sort memories for browsing" value={browseSort} onChange={(event) => setBrowseSort(event.target.value)}>
              <option value="oldest">Oldest first</option><option value="latest">Latest first</option><option value="book">Book order</option><option value="name">Place A–Z</option><option value="photos">Most photos</option>
            </select>
          </div>
          <div className={browse.secondary}>
            {data.tray.length > 0 && (collaborator ? <button className="quiet" type="button" onClick={changeOrganising}>{data.tray.length} unplaced {data.tray.length === 1 ? "photo" : "photos"}</button>
              : <Link href={`/projects/${project}?view=photos&unplaced=1`}>{data.tray.length} unplaced {data.tray.length === 1 ? "photo" : "photos"}</Link>)}
            <button className="quiet" type="button" aria-expanded={advancedBrowse} onClick={() => { setAdvancedBrowse(!advancedBrowse); if (advancedBrowse) setMatches(null); }}>Photo filters</button>
          </div>
          {advancedBrowse && <div className="photo-view-tools">
            {!!ordered.length && <PhotoSearch project={project} ready shared={collaborator} version={data.revision} visibleCount={matches ? matched.length : undefined} onChange={setMatches} />}
            {!collaborator && <PhotoMap project={project} assets={visiblePhotoIds} openPhoto={(id, opener) => { opener.focus({ preventScroll: true }); setViewing(id); }} />}
            <SimilarityView assets={visiblePhotoIds} project={project} openPhoto={(id, opener) => { opener.focus(); setViewing(id); }} />
          </div>}
        </> : <><div className="section-heading"><h2>Organise memories</h2><div className="photo-actions">
          <button className="quiet" type="button" disabled={Boolean(session || placePhotos || busy)} onClick={changeOrganising}>Done</button>
          {<><button className="quiet" type="button" aria-pressed={!byPlace} onClick={() => { setByPlace(false); sessionStorage.setItem(`7book-organise-view:${project}`, "day"); }}>By day</button>
            <button className="quiet" type="button" aria-pressed={byPlace} disabled={Boolean(session || placePhotos || orderEditing)} onClick={() => { setByPlace(true); sessionStorage.setItem(`7book-organise-view:${project}`, "place"); }}>By place</button>
            {!byPlace && <><select aria-label="Sort memories for browsing" value={browseSort} disabled={orderEditing} onChange={(event) => setBrowseSort(event.target.value)}>
              <option value="book">Book order</option><option value="oldest">Oldest</option><option value="latest">Latest</option><option value="name">Place A–Z</option><option value="photos">Most photos</option>
            </select><button className="quiet" type="button" aria-pressed={orderEditing} onClick={() => { setOrderEditing(!orderEditing); setSortPanel(null); setBrowseSort("book"); }}>{orderEditing ? "Done ordering" : "Edit order"}</button></>}
          </>}
          {!byPlace && data.memories.length > 0 && <button type="button" className="quiet" aria-pressed={selectedMemories !== null}
            disabled={Boolean(session || placePhotos || busy)} onClick={() => { setRangeSelection(emptySelection()); setSelectedMemories(selectedMemories ? null : []); }}>
            {selectedMemories ? "Done selecting" : "Select memories"}</button>}
          {orderEditing && data.memories.length > 0 && <button ref={sortTrigger} type="button" className="quiet board-sort-toggle" aria-label={"Sort memories · " + sortLabel}
            title={"Sort memories · " + sortLabel}
            aria-expanded={Boolean(sortPanel)} aria-controls={sortPanel ? "memory-order" : undefined} disabled={Boolean(session || placePhotos)}
            onClick={() => { setSortPanel(sortPanel ? null : "options"); }}>
            <ArrowDownUp size={17} aria-hidden="true" /> <span>{sortLabel}</span></button>}

          {!collaborator && <button className="icon-button" type="button" aria-label={library ? "Close library" : "Add from library"}
            title={library ? "Close library" : "Add from library"} aria-expanded={Boolean(library)} disabled={libraryLoading}
            onClick={() => void toggleLibrary()}>{library ? <X size={21} /> : <Images size={21} />}</button>}
          {!!ordered.length && <PhotoSearch project={project} ready shared={collaborator} compact version={data.revision}
            visibleCount={matches ? matched.length : undefined} onChange={(value) => {
              setMatches(value);
            }} />}
        </div></div>
        {selectedMemories && <div className="photo-actions memory-batch" role="group" aria-label="Selected memories">
          <span role="status">{selectedCount} selected</span>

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
          {data.memories.length > 0 && <MemorySearch  query={memoryQuery} disabled={Boolean(session || placePhotos)} change={(value) => {
            setMemoryQuery(value);
          }} />}
          {!collaborator && <PhotoMap project={project} assets={visiblePhotoIds} openPhoto={(id, opener) => {
            opener.focus({ preventScroll: true }); setViewing(id);
          }} />}
          <SimilarityView assets={visiblePhotoIds} project={project} openPhoto={(id, opener) => {
            opener.focus(); setViewing(id);
          }} />
        </div></>}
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
        {organising && (visibleTray.length > 0 || !filtering && (activeSource?.kind === "photos" || placePhotos?.kind === "photos")) ? <section className="board-tray" data-photo-region="">
          <div className="section-heading"><h3>{placePhotos?.kind === "photos" ? <button className="edit-in-place" onClick={() => put({ kind: "strip", memory: null, beforePhoto: null })}>{"Clear place"}</button> : "Unplaced"}</h3><small>{visibleTray.length} photos</small></div>
          {data.tray.length > 0 && <p className="field-help">Open a photo to check its date and place, or select photos to move them together.</p>}
          {strip(visibleTray, null, false)}
        </section> : null}
        {(selection.length > 0 || placePhotos) && <div className="gallery-selection-bar" aria-label="Memory photo actions">
          <strong aria-live="polite">{placePhotos ? "Choose a memory" : selection.length + " selected"}</strong>
          {!placePhotos && <button className="icon-button" aria-label="Move selected photos" title="Move selected photos" onClick={() => {
            setPlacePhotos(photoSource(selection[0]));
            board.current?.focus({ preventScroll: true });
          }}><Move size={20} /></button>}
          {!placePhotos && !collaborator && <button className="icon-button" type="button" aria-label="Set place" title="Set place"
            aria-expanded={Boolean(bulkPlace)} onClick={() => {
              setBulkPlace(bulkPlace ? undefined : orderedSelection);
              setBulkPlaceError("");
            }}><MapPin size={20} /></button>}

          <button className="icon-button" aria-label={placePhotos ? "Cancel move" : "Clear selection"} title={placePhotos ? "Cancel move" : "Clear selection"}
            onClick={() => placePhotos ? setPlacePhotos(null) : setRangeSelection(emptySelection())}><X size={20} /></button>
        </div>}
        {bulkPlace && <aside className="chip-panel" aria-label="Set place for selected photos">
          <p>{photoTotal(bulkPlace.length)} in this book</p>
          <PlacePicker focusSearch save={async (value) => {
            if (bulkPlaceSaving) return;
            if (bulkPlace.length > 500) { setBulkPlaceError("Choose up to 500 photos for one change."); return; }
            setBulkPlaceSaving(true);
            setBulkPlaceError("");
            try {
              const fields = {
                placeLabel: value.placeLabel, latitude: value.latitude ?? null, longitude: value.longitude ?? null,
                googlePlaceId: value.googlePlaceId ?? null, canonicalPlaceId: value.canonicalPlaceId,
              };
              const result = await savePhotoPlacement(project, bulkPlace, fields, undefined, data.revision);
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
        {!rendered.memories.length && !rendered.tray.length && !session && <p><Link href={"/projects/" + project + "?view=photos#add-photos"}>Add photos to make a memory</Link></p>}
        {!organising ? <div data-board-list className={browse.list} aria-label={byPlace ? "Places in this book" : "Visits in this book"}>
          {byPlace ? places.map(([id, entries]) => <section key={id} className={browse.place}>
            <header><h3><Link href={`/projects/${project}?view=book&place=${id}`} data-visit-focus={`${id}:all-visits`} onNavigate={() => rememberBrowse(`${id}:all-visits`)}><MapPin size={19} /> {entries[0].location || entries[0].title}</Link></h3>
              <small>{entries.length} {entries.length === 1 ? "visit" : "visits"} · {photoTotal(entries.reduce((total, memory) => total + memory.photos.length, 0))}</small>
            </header>
            {entries.map(memory => <BrowseVisit key={memory.id} project={project} memory={memory} collaborator={collaborator} occurrences={occurrences} remember={rememberBrowse} />)}
          </section>) : visibleMemories.map(memory => <BrowseVisit key={memory.id} project={project} memory={memory} collaborator={collaborator} occurrences={occurrences} remember={rememberBrowse} />)}
        </div> : byPlace ? <div className="board-rows" aria-label="Places in this book">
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
        {scrubStops.length > 1 && <MemoryScrubber stops={scrubStops} jump={({ anchor }) => setJumpTarget({ anchor })} />}
        <div data-board-list data-compact={compact} className="board-rows">{visibleMemories.map(card)}</div>
        </div>}
        <span className="sr-only" id="board-keyboard-help">{"Press Space to pick up. Up and Down reorder. Press Enter to place or Escape to cancel."}</span>
        <span className="sr-only" role="status">{session ? (activeSource?.kind === "memory" ? "Moving memory. " : "Moving photos. ") + placeLabel : ""}</span>
      </section>
    </div>
    {viewerIndex >= 0 && <PhotoLightbox project={project} asset={viewerPhotos[viewerIndex].id} label={viewerPhotos[viewerIndex].name} collaborator={collaborator}
      occurrences={occurrences.byAsset[viewerPhotos[viewerIndex].id] ?? []}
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
        {placeLabel && <span className="drag-place-label">{placeLabel}</span>}
      </div> : null)}
    </DragOverlay>, document.body)}
  </DndContext>;
}
