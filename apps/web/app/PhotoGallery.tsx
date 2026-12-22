"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, BookOpen, BookPlus, CalendarDays, Check, CircleDashed, ImageOff, Layers, ListFilter, MapPin, Minus, Plus, Share2, Star, Trash2, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { emptySelection, selectedIds, toggleGroup, toggleSelection } from "@7book/selection/ranges";
import type { GalleryPhoto, readAccountGallery } from "@7book/domain/account-gallery";
import type { photoRemovalImpact } from "@7book/domain/photo-removal";
import type { PhotoSearch as PhotoSearchQuery } from "@7book/contracts/photo-search";
import { PlacePicker } from "./PlacePicker";
import { GalleryThumbnail } from "./GalleryThumbnail";
import { mouseHover } from "./mouse-hover";
import { photoPlacementInput, savePhotoPlacement } from "./place-command-client";
import { compareGalleryPhotos, galleryPhotoMatches } from "@7book/contracts/gallery-filter";
import { UploadBatchProgress } from "./UploadBatchProgress";
import { PhotoLightbox } from "./PhotoLightbox";
import { occurrenceLabel, occurrenceLink, type Occurrence } from "@7book/book/occurrences";
import { PhotoScore } from "./PhotoScore";
import { PhotoAccessControls } from "./PhotoAccessControls";
import { PhotoMap, type PhotoMapTarget } from "./PhotoMap";
import { PhotoSearch, type PhotoMatches } from "./PhotoSearch";
import { SimilarityView } from "./SimilarityView";
import { layoutGallery, type GalleryGrouping } from "./gallery-layout";
import { useProjectPhotoCount } from "./ProjectPhotoCount";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";
import { withProofReturn } from "./projects/[id]/book-navigation";
import { consumeGalleryForward } from "./gallery-forward-navigation";
import "./gallery-groups.css";
import browse from "./BrowseGallery.module.css";

type Book = { id: string; title: string; };
type Gallery = Awaited<ReturnType<typeof readAccountGallery>>;
const stageText = { done: "Ready", running: "In progress", pending: "Waiting", failed: "Could not finish",
  retrying: "Will try again", waiting: "Awaiting preparation", previous: "Earlier rating", blocked: "Will try again", canceled: "Canceled" };
const formatDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const dayLabel = (day: string | null) => day ? formatDate.format(new Date(day + "T12:00:00Z")) : "Date unknown";
const formatCardDate = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const cardDay = (day: string | null) => day ? formatCardDate.format(new Date(day + "T12:00:00Z")) : "Date unknown";
const fullCardDate = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export async function libraryMutation(data: unknown) {
  const response = await fetch("/api/library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.message ?? "Could not save your photo changes.");
  return result;
}

export function PhotoGallery({ initial, project, reuse = false, books = [], assign, consumed, headerAction, initialPhoto, initialDay, initialMap, uploadTimezone, placeScope, placePresentation, occurrences, initialFilter, accountScope, receiptSurface = false, batchScope }: {
  initial: Gallery; project?: string; reuse?: boolean; books?: Book[]; initialPhoto?: string;
  initialDay?: string; initialMap?: PhotoMapTarget; placeScope?: string;
  placePresentation?: { title: string; returnPath: string };
  assign?: (assets: string[]) => Promise<boolean>;
  consumed?: string[];
  headerAction?: ReactNode;
  uploadTimezone?: string;
  occurrences?: Record<string, Occurrence[]>;
  initialFilter?: "unplaced" | "unpicked-standouts";
  accountScope?: string;
  receiptSurface?: boolean;
  batchScope?: { id: string; title: string; returnPath: string };
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const browseCards = !reuse && !assign && Boolean(accountScope || project && occurrences !== undefined);
  const thumbnailStatusId=useId();
  const accountBrowse = browseCards && !project;
  const GroupHeading = accountBrowse ? "h2" : "h3";
  const formatUpload = useMemo(() => new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium", timeStyle: "short", timeZone: uploadTimezone ?? "UTC",
  }), [uploadTimezone]);
  const [gallery, setGallery] = useState(initial);
  const batchRequests = useRef(new Map<string, string>());
  const [attachBatch, setAttachBatch] = useState<string | null>(null);
  const batchOpener = useRef<HTMLButtonElement | null>(null);
  const [selection, setSelection] = useState(emptySelection);
  const [selectionMode,setSelectionMode]=useState(false);
  const selectionVersions = useRef(new Map<string, string | null>());
  const previousLocalSelection = useRef(new Set<string>());
  const [snapshot, setSnapshot] = useState<{ token: string; count: number; except: string[] }>();
  const [resultView, setResultView] = useState<{ key: string; gallery: Gallery & { signature: string; resultIds: string[] } }>();
  const [findingResults, setFindingResults] = useState(false);
  const previousFilter = useRef("all");
  const scopeKey = `${accountScope ?? project ?? "local"}:${project ?? "library"}:${placeScope ?? ""}:${batchScope?.id ?? ""}`;
  const historyEnabled = !reuse && (occurrences !== undefined || Boolean(accountScope));
  const closingFromGallery = useRef(false);
  const restoredGalleryEntry = useRef<string|undefined>(undefined);
  const galleryReturnKey = accountBrowse ? searchParams.get("galleryReturn") : null;
  const [restoreSearch, setRestoreSearch] = useState<PhotoSearchQuery>();
  const [loadingMore, setLoadingMore] = useState(false);
  const paged = useRef(false);
  const [filter, setFilter] = useState<string>(initialFilter ?? "all");
  useEffect(() => { if (initialFilter) setFilter(initialFilter); }, [initialFilter]);
  const [sort, setSort] = useState("default");
  const [groupBy, setGroupBy] = useState<GalleryGrouping | null>(null);
  const [similarPhotos, setSimilarPhotos] = useState<string[] | null>(null);
  const [mapTarget, setMapTarget] = useState(initialMap);
  const [visibleOnMap, setVisibleOnMap] = useState<string[] | null>(null);
  const [day, setDay] = useState("");
  const [membership, setMembership] = useState("");
  const [matches, setMatches] = useState<PhotoMatches | null>(null);
  const [targetBook, setTargetBook] = useState(project ?? "");
  const newBookRequest = useRef<{ key: string; request: string } | undefined>(undefined);
  const [action, setAction] = useState<"attach" | "date" | "place" | "remove" | "trash" | "reassess" | "share" | null>(null);
  const [singleReuse, setSingleReuse] = useState<string | null>(null);
  const [destinations, setDestinations] = useState<{ project: string; already: number; add: number }[] | null>();
  const [destinationAttempt, setDestinationAttempt] = useState(0);
  const [removal, setRemoval] = useState<Awaited<ReturnType<typeof photoRemovalImpact>> | null>();
  const [impactAttempt, setImpactAttempt] = useState(0);
  const [inspecting, setInspecting] = useState<string | null>(initialPhoto ?? null);
  useEffect(() => { setInspecting(initialPhoto ?? null); }, [initialPhoto]);
  useEffect(() => {
    if (!historyEnabled) return;
    const target = searchParams.get("photo");
    if (!target) closingFromGallery.current = false;
    setInspecting(target && (initialPhoto === target || gallery.photos.some(({ id }) => id === target)) ? target : null);
  }, [historyEnabled, searchParams, initialPhoto]);
  const [reviewing, setReviewing] = useState(false);
  const [stackOpen, setStackOpen] = useState(false);
  const [showFilters, setShowFilters] = useState(Boolean(initialFilter));
  const [controlsReady, setControlsReady] = useState(false);
  // A native select accepts DOM changes before hydration, but React can lose
  // those early choices. Enable it only once its real change handler is ready.
  useEffect(() => { setControlsReady(true); }, []);
  const [width, setWidth] = useState(280);
  const [notice, setNotice] = useState("");
  const [reusePhoto, setReusePhoto] = useState<string>();
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<{ id: string; count: number; removed_at: string }[] | null>(null);
  const [undo, setUndo] = useState<{ op: "undoAttachment" | "undoBookRemoval" | "undoPhotoOmission"; project: string; change: string }
    | { op: "undoCorrection" | "undoTrash"; change: string } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const photoButtons = useRef(new Map<string, HTMLButtonElement>());
  const rangeOrigin = useRef<string>(null);
  const omissionRequest = useRef<{ key: string; request: string } | undefined>(undefined);
  const lightboxOpener = useRef<HTMLButtonElement | null>(null);
  const actionOpener = useRef<HTMLButtonElement | null>(null);
  const actionPanel = useRef<HTMLDivElement>(null);
  const moreActions = useRef<HTMLDetailsElement>(null);
  const moreReturnScroll = useRef<number | null>(null);
  const reuseDialog = useRef<HTMLDialogElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const selectButton = useRef<HTMLButtonElement>(null);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const longPressed = useRef(false);
  const countUpdate = useProjectPhotoCount()?.update;
  const fetchSeq = useRef(0);
  const previousPhotos = useRef(new Set(initial.photos.map(({ id }) => id)));
  const query = useMemo(() => new URLSearchParams({ ...(project ? { project } : {}), ...(reuse ? { reuse: "1" } : {}), ...(placeScope ? { place: placeScope } : {}), ...(batchScope ? { batch: batchScope.id } : {}) }), [project, reuse, placeScope, batchScope?.id]);
  const [proofReturn, setProofReturn] = useState(project ? `/projects/${project}?view=book` : "/");
  useEffect(() => {
    if (!project) return;
    const path = `/projects/${project}?view=book`;
    try {
      const saved = sessionStorage.getItem(`7book-proof-tab:${project}`);
      if (saved?.startsWith(path)) setProofReturn(saved);
    } catch {}
  }, [project]);

  useLayoutEffect(() => {
    if (!historyEnabled) return;
    const entry = window.history.state?.sevenGallery;
    const url = new URL(window.location.href);
    const linkedKey = galleryReturnKey;
    const key = linkedKey ?? (entry?.scope === scopeKey ? entry.key : undefined);
    if (!key) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(`7book-gallery-return:${scopeKey}:${key}`) ?? "null");
      if (linkedKey) {
        url.searchParams.delete("galleryReturn");
        window.history.replaceState(saved ? { sevenGallery: { scope: scopeKey, key } } : null, "", url);
      }
      if (!saved || !linkedKey && restoredGalleryEntry.current === `${scopeKey}:${key}`) return;
      restoredGalleryEntry.current = `${scopeKey}:${key}`;
      setFilter(saved.filter); setSort(saved.sort); setGroupBy(saved.groupBy); setDay(saved.day); setMembership(saved.membership);
      selectionVersions.current = new Map(Object.entries(saved.versions ?? {}) as [string, string | null][]);
      setShowFilters(saved.showFilters); setSelection({ ...emptySelection(), base: new Set(saved.selection) });
      setSnapshot(saved.snapshot);
      setRestoreSearch(saved.search);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        window.scrollTo({ top: saved.scroll, behavior: "instant" });
        if (saved.focus) photoButtons.current.get(saved.focus)?.focus({ preventScroll: true });
      }));
    } catch {}
  }, [scopeKey, historyEnabled, galleryReturnKey]);

  useLayoutEffect(() => {
    if ((!placeScope && !batchScope) || !accountScope) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (consumeGalleryForward(accountScope)) window.scrollTo({ top: 0, behavior: "instant" });
      });
    });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(second); };
  }, [placeScope, batchScope?.id, accountScope]);

  function saveReturn(fresh = false) {
    if (!historyEnabled) return;
    const entry = window.history.state?.sevenGallery;
    const key = !fresh && entry?.scope === scopeKey && entry.key ? entry.key : crypto.randomUUID();
    try {
      sessionStorage.setItem(`7book-gallery-return:${scopeKey}:${key}`, JSON.stringify({ filter, sort, groupBy, day, membership, showFilters,
        selection: [...selectedIds(selection)], versions: Object.fromEntries(selectionVersions.current), snapshot, search: matches?.query, scroll: window.scrollY, focus: [...photoButtons.current].find(([, button]) => button === lightboxOpener.current)?.[0] }));
      window.history.replaceState({ ...window.history.state, sevenGallery: { scope: scopeKey, key } }, "");
      return key;
    } catch {}
  }

  async function refresh(signal?: AbortSignal) {
    const seq = ++fetchSeq.current;
    try {
      const response = await fetch("/api/library?" + query, { signal, cache: "no-store" });
      if (!response.ok) return;
      const next: Gallery = await response.json();
      if (seq === fetchSeq.current && !signal?.aborted) setGallery((current) => (next.revision ?? 0) >= (current.revision ?? 0) ? next : current);
    } catch {}
  }

  async function loadRemoved() {
    try {
      const response = await fetch("/api/library?removed=1", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setRemoved(await response.json());
    } catch { setError("Could not open recently removed photos."); }
  }

  async function restoreRemoved(change: string) {
    setBusy(true);
    setError("");
    try {
      await libraryMutation({ op: "undoTrash", change });
      setUndo(null);
      setNotice("Photos restored to your library.");
      await Promise.all([refresh(), loadRemoved()]);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not restore the photos."); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    const cancel = new AbortController();
    const sync = () => { if (!document.hidden && !loadingMore && !paged.current) void refresh(cancel.signal); };
    const timer = window.setInterval(sync, 6000);
    window.addEventListener("7book-photo-activity", sync);
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("7book-transfer-finished", sync);
    return () => {
      cancel.abort(); window.clearInterval(timer);
      window.removeEventListener("7book-photo-activity", sync);
      window.removeEventListener("7book-transfer-finished", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [query, snapshot, loadingMore]);
  useEffect(() => { setGallery((current) => (initial.revision ?? 0) > (current.revision ?? 0) || (initial.revision ?? 0) === (current.revision ?? 0) && initial.photos.length >= current.photos.length ? initial : current); }, [initial]);
  useLayoutEffect(() => { if (project && !reuse) countUpdate?.({ revision: gallery.revision, total: gallery.total }); }, [countUpdate, gallery.revision, gallery.total, project, reuse]);
  useEffect(() => {
    if (!consumed) return;
    const ids = new Set(consumed);
    setGallery((current) => ({ ...current, photos: current.photos.filter((photo) => !ids.has(photo.id)) }));
    setSelection((current) => ({ base: new Set([...current.base].filter((id) => !ids.has(id))),
      range: new Set([...current.range].filter((id) => !ids.has(id))), anchor: current.anchor && !ids.has(current.anchor) ? current.anchor : null }));
    if (!ids.size) void refresh();
  }, [consumed]);

  const allSelected = useMemo(() => selectedIds(selection), [selection]);
  useEffect(() => {
    if (action !== "remove" && action !== "trash") return;
    const controller = new AbortController();
    setRemoval(undefined);
    void fetch("/api/library", { method: "POST", signal: controller.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot ? { op: "snapshotImpact", token: snapshot.token, except: snapshot.except, target: action === "remove" ? project : undefined }
        : { op: "removalImpact", project: action === "remove" ? project : undefined, assets: [...allSelected] }) })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const impact = await response.json();
        if (!controller.signal.aborted) setRemoval(impact);
      }).catch(() => { if (!controller.signal.aborted) setRemoval(null); });
    return () => controller.abort();
  }, [action, allSelected, project, impactAttempt, snapshot]);
  const selectionCount = snapshot ? snapshot.count - snapshot.except.length : allSelected.size;
  const selecting = selectionCount > 0 || selectionMode;
  const selectionToolbarVisible = selectionCount > 0 || browseCards && selectionMode;
  const selectionBar = useRef<HTMLDivElement>(null);
  const [selectionBarHeight, setSelectionBarHeight] = useState(0);
  const [selectionTop, setSelectionTop] = useState(68);
  const previousGrid = useRef<{ selected: boolean; count: number; barHeight: number; layout: string; top: number; scroll: number } | undefined>(undefined);
  const tileSelectionAnchor = useRef(false);
  function currentGridLayout(){
    return JSON.stringify([scopeKey,window.innerWidth,window.innerHeight,filter,sort,groupBy,showFilters,day,membership,matches?.query,Boolean(visibleOnMap),Boolean(similarPhotos)]);
  }
  useLayoutEffect(() => {
    if (!browseCards) return;
    const header = document.querySelector<HTMLElement>(".horizontal-header");
    if (!header) return;
    const measure = () => setSelectionTop(header.getBoundingClientRect().height + 8);
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(header);
    return () => observer.disconnect();
  }, [browseCards]);
  useLayoutEffect(() => {
    if (!browseCards || !scroll.current) return;
    const viewportTop=scroll.current.getBoundingClientRect().top;
    const top=viewportTop+window.scrollY,barHeight=selectionBar.current?.getBoundingClientRect().height??0;
    const layout=currentGridLayout();
    const previous = previousGrid.current;
    if(previous&&previous.layout===layout&&(previous.scroll>0||tileSelectionAnchor.current)&&(previous.selected!==selectionToolbarVisible||previous.count!==selectionCount||previous.barHeight!==barHeight)){
      // Native scroll anchoring may already compensate some of the toolbar's
      // changed height. Move only the remaining viewport difference.
      const residual=viewportTop-(previous.top-previous.scroll);
      if(Math.abs(residual)>0.5)window.scrollBy({top:residual,behavior:"instant"});
    }
    previousGrid.current={selected:selectionToolbarVisible,count:selectionCount,barHeight,layout,top,scroll:window.scrollY};
    tileSelectionAnchor.current=false;
  });
  function rememberGridPosition(){
    if(!browseCards||!previousGrid.current||!scroll.current)return;
    previousGrid.current.scroll=window.scrollY;
    previousGrid.current.top=scroll.current.getBoundingClientRect().top+window.scrollY;
  }
  function captureGridPosition(){
    rememberGridPosition();
    if(!browseCards||!previousGrid.current)return;
    // On a wide screen the capped gallery width can remain unchanged during
    // a viewport resize, so no React render will record the new viewport.
    // Take both measurements from the physical input's current layout.
    previousGrid.current.layout=currentGridLayout();
    previousGrid.current.barHeight=selectionBar.current?.getBoundingClientRect().height??0;
  }
  function captureGridInput(){tileSelectionAnchor.current=false;captureGridPosition();}
  useLayoutEffect(()=>{
    if(!browseCards)return;
    window.addEventListener("scroll",rememberGridPosition,{passive:true});
    return()=>window.removeEventListener("scroll",rememberGridPosition);
  },[browseCards]);
  useLayoutEffect(() => {
    const bar = selectionBar.current;
    if (!bar) return;
    const measure = () => setSelectionBarHeight(bar.getBoundingClientRect().height);
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(bar);
    return () => observer.disconnect();
  }, [selectionToolbarVisible]);
  useLayoutEffect(() => {
    if(!browseCards||!selectionCount)return;
    const details=moreActions.current;
    const summary=details?.querySelector("summary"),menu=details?.querySelector("div");
    if(!details||!summary||!menu)return;
    const header=document.querySelector<HTMLElement>(".horizontal-header"),screen=window.visualViewport;
    const measure=()=>{
      if(!details.open)return;
      const visibleTop=screen?.offsetTop??0,visibleLeft=screen?.offsetLeft??0;
      const top=Math.max(visibleTop,header?.getBoundingClientRect().bottom??visibleTop)+8;
      const bottom=Math.min(window.innerHeight,visibleTop+(screen?.height??window.innerHeight))-8;
      const bounds=summary.getBoundingClientRect();
      const above=Math.max(0,bounds.top-4-top),below=Math.max(0,bottom-bounds.bottom-4);
      const opensAbove=below<menu.scrollHeight&&above>below;
      details.toggleAttribute("data-menu-above",opensAbove);
      menu.style.setProperty("--more-height",`${opensAbove?above:below}px`);
      const left=visibleLeft+8,right=Math.min(window.innerWidth,visibleLeft+(screen?.width??window.innerWidth))-8;
      const desiredLeft=Math.max(left,Math.min(bounds.right-menu.offsetWidth,right-menu.offsetWidth));
      menu.style.setProperty("--more-right",`${bounds.right-desiredLeft-menu.offsetWidth}px`);
    };
    const observer=new ResizeObserver(measure);
    observer.observe(summary);if(header)observer.observe(header);if(selectionBar.current)observer.observe(selectionBar.current);
    details.addEventListener("toggle",measure);window.addEventListener("scroll",measure,{passive:true});window.addEventListener("resize",measure);
    screen?.addEventListener("scroll",measure);screen?.addEventListener("resize",measure);measure();
    return()=>{
      observer.disconnect();details.removeEventListener("toggle",measure);window.removeEventListener("scroll",measure);window.removeEventListener("resize",measure);
      screen?.removeEventListener("scroll",measure);screen?.removeEventListener("resize",measure);
    };
  }, [browseCards,selectionCount]);
  useLayoutEffect(() => {
    if(!browseCards||!action)return;
    const bar=selectionBar.current,panel=actionPanel.current;
    if(!bar||!panel)return;
    const header=document.querySelector<HTMLElement>(".horizontal-header");
    const screen=window.visualViewport;
    const measure=()=>{
      const visibleTop=screen?.offsetTop??0;
      const top=Math.max(visibleTop,header?.getBoundingClientRect().bottom??visibleTop)+12;
      const bottom=Math.min(window.innerHeight,visibleTop+(screen?.height??window.innerHeight))-12;
      const bounds=bar.getBoundingClientRect();
      // The inline toolbar only sticks when it reaches the account header.
      // Use its actual position to keep the action accessible on either side.
      const aboveBottom=Math.min(bottom,bounds.top-12);
      const belowTop=Math.max(top,bounds.bottom+12);
      const above=Math.max(0,aboveBottom-top),below=Math.max(0,bottom-belowTop);
      const room=Math.max(above,below);
      const end=above>below?aboveBottom:bottom;
      panel.style.setProperty("--gallery-action-bottom",`${window.innerHeight-end}px`);
      panel.style.setProperty("--gallery-action-room",`${room}px`);
    };
    const observer=new ResizeObserver(measure);
    observer.observe(bar);if(header)observer.observe(header);if(bar.parentElement)observer.observe(bar.parentElement);
    measure();
    window.addEventListener("scroll",measure,{passive:true});window.addEventListener("resize",measure);
    screen?.addEventListener("scroll",measure);screen?.addEventListener("resize",measure);
    return()=>{
      observer.disconnect();window.removeEventListener("scroll",measure);window.removeEventListener("resize",measure);
      screen?.removeEventListener("scroll",measure);screen?.removeEventListener("resize",measure);
    };
  },[browseCards,action,selectionToolbarVisible]);
  useEffect(() => {
    const present = new Set(gallery.photos.map(({ id }) => id));
    const removed = new Set([...previousPhotos.current].filter((id) => !present.has(id)));
    previousPhotos.current = present;
    if (!removed.size) return;
    setSelection((current) => {
      if ([...selectedIds(current)].every((id) => !removed.has(id))) return current;
      return { base: new Set([...current.base].filter((id) => !removed.has(id))),
        range: new Set([...current.range].filter((id) => !removed.has(id))), anchor: current.anchor && !removed.has(current.anchor) ? current.anchor : null };
    });
  }, [gallery.photos]);
  useEffect(() => {
    if (!action) return;
    if ((selecting || singleReuse) && reuseDialog.current && !reuseDialog.current.open) reuseDialog.current.showModal();
    if (selecting) actionPanel.current?.focus({ preventScroll: true });
    else if (!singleReuse) setAction(null);
  }, [action, selecting, singleReuse]);
  useEffect(() => {
    if (project || action !== "attach" || !selectionCount && !singleReuse) return;
    const abort = new AbortController();
    setDestinations(undefined);
    const selected = singleReuse ? { assets: [singleReuse] } : snapshot ? { token: snapshot.token, except: snapshot.except } : { assets: [...allSelected] };
    void fetch("/api/library", { method: "POST", signal: abort.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "reuseDestinations", ...selected }) })
      .then(async response => { if (!response.ok) throw new Error(); const result = await response.json(); if (!abort.signal.aborted) setDestinations(result); })
      .catch(() => { if (!abort.signal.aborted) setDestinations(null); });
    return () => abort.abort();
  }, [project, action, singleReuse, selectionCount, allSelected, snapshot, destinationAttempt]);
  const effectiveSort = browseCards && sort === "default" ? project ? "earliest" : "latest" : sort;
  const useCompleteQuery = !matches?.visual &&
    (filter === "selected" ? selectionCount > 0 : (gallery.truncated || matches?.gallery?.truncated) && (accountBrowse || Boolean(batchScope) || filter !== "all" || day || membership || sort !== "default" || visibleOnMap || similarPhotos));
  const restricted = visibleOnMap && similarPhotos ? visibleOnMap.filter((id) => similarPhotos.includes(id)) : visibleOnMap ?? similarPhotos ?? undefined;
  const browseInput = filter === "selected" ? { project, reuse, place: placeScope, batch: batchScope?.id, filter: "all", day: "", membership: "", sort: effectiveSort,
    ...(snapshot ? { selected: { token: snapshot.token, except: snapshot.except } } : { ids: [...allSelected] }) }
    : { project, reuse, place: placeScope, batch: batchScope?.id, filter, day, membership, sort: effectiveSort, search: matches?.query, ids: restricted };
  const browseKey = useCompleteQuery ? JSON.stringify([browseInput, gallery.revision, gallery.total]) : "";
  const complete = resultView?.key === browseKey ? resultView.gallery : undefined;
  useEffect(() => {
    if (!browseKey) { setFindingResults(false); setResultView(undefined); return; }
    const abort = new AbortController();
    setFindingResults(true); setError("");
    void fetch("/api/library", { method: "POST", signal: abort.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "browseResults", ...browseInput }) })
      .then(async (response) => { const result = await response.json(); if (!response.ok) throw new Error(result.message); if (!abort.signal.aborted) setResultView({ key: browseKey, gallery: result }); })
      .catch((error) => { if (!abort.signal.aborted) setError(error instanceof Error ? error.message : "Could not open matching photos."); })
      .finally(() => { if (!abort.signal.aborted) setFindingResults(false); });
    return () => abort.abort();
  }, [browseKey]);
  const searchPhotos = complete?.photos ?? (filter === "selected" ? gallery.photos : matches?.gallery?.photos ?? gallery.photos);
  useLayoutEffect(() => {
    if (snapshot) { selectionVersions.current.clear(); previousLocalSelection.current.clear(); return; }
    for (const id of previousLocalSelection.current) if (!allSelected.has(id)) selectionVersions.current.delete(id);
    for (const photo of searchPhotos) if (allSelected.has(photo.id) && !selectionVersions.current.has(photo.id))
      selectionVersions.current.set(photo.id, photo.placementRevision ?? null);
    previousLocalSelection.current = new Set(allSelected);
  }, [allSelected, searchPhotos, snapshot]);
  useEffect(() => {
    if (!snapshot) return;
    const ids = searchPhotos.map(({ id }) => id);
    let canceled = false;
    void (async () => {
      const selected = new Set<string>();
      for (let start = 0; start < ids.length; start += 20000) {
        const result = await libraryMutation({ op: "snapshotMembership", token: snapshot.token, project, reuse, assets: ids.slice(start, start + 20000) });
        for (const asset of result.selected) selected.add(asset);
      }
      if (canceled) return;
      setSelection((current) => {
        const loaded = new Set(ids);
        return { ...current, base: new Set([...current.base].filter((asset) => !loaded.has(asset)).concat([...selected].filter((asset) => !snapshot.except.includes(asset)))) };
      });
    })().catch((error) => { if (!canceled) setError(error instanceof Error ? error.message : "Could not check the selected results."); });
    return () => { canceled = true; };
  }, [snapshot?.token, searchPhotos, project, reuse, snapshot?.except]);
  const filtered = useMemo(() => {
    if (complete) return complete.photos;
    const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
    const found = searchPhotos.filter((photo) => filter === "selected" ? allSelected.has(photo.id) : (!ranks || ranks.has(photo.id)) &&
      galleryPhotoMatches(photo, filter, day, membership, Boolean(occurrences?.[photo.id]?.length)));
    return found.sort((a, b) => {
      if (matches?.visual && ranks && sort === "default") return ranks.get(a.id)! - ranks.get(b.id)!;
      return compareGalleryPhotos(a, b, effectiveSort, Boolean(project)) || (matches?.visual && ranks ? ranks.get(a.id)! - ranks.get(b.id)! : 0);
    });
  }, [searchPhotos, matches, day, membership, filter, allSelected, sort, effectiveSort, project, occurrences, complete]);
  const uploadReviews = gallery.uploadReviews ?? [];
  const hasUploads = (!project || reuse) && (uploadReviews.length > 0 || gallery.photos.some((photo) => photo.upload));
  const grouping = matches?.visual ? "matches" : groupBy === "upload" && !hasUploads ? "date"
    : groupBy ?? (browseCards && project ? "all" : "date");
  const geographic = useMemo(() => {
    if (!visibleOnMap) return filtered;
    const mapped = new Set(visibleOnMap);
    return filtered.filter(({ id }) => mapped.has(id));
  }, [filtered, visibleOnMap]);
  const similarityAssets = useMemo(() => geographic.map((photo) => photo.id), [geographic]);
  const mapScope = useRef<string[] | undefined>(undefined);
  if (!visibleOnMap && !similarPhotos) mapScope.current = !placeScope && !batchScope && !matches && filter === "all" && !day && !membership ? undefined
    : complete?.resultIds ?? (!day && !membership && filter === "all" ? matches?.ids : undefined) ?? filtered.map(({ id }) => id);
  const similarityQuery = (gallery.truncated || matches?.gallery?.truncated) && !matches?.visual && filter !== "selected" ? { project, reuse, place: placeScope, batch: batchScope?.id, filter, day, membership, sort, search: matches?.query, ids: visibleOnMap ?? undefined } : undefined;
  const visible = useMemo(() => {
    if (!similarPhotos) return geographic;
    const nearby = new Set(similarPhotos);
    return geographic.filter(({ id }) => nearby.has(id));
  }, [geographic, similarPhotos]);
  const groups = useMemo(() => layoutGallery(visible, width, grouping, books, membership || project, browseCards),
    [visible, width, grouping, books, membership, project, browseCards]);
  // The responsive grid can reflow from two to five columns during hydration.
  // Request a bounded set of leading photos immediately; lower rows and
  // specialist dense views retain normal lazy loading.
  const firstViewPhotos = useMemo(() => new Set(groups.flatMap(group => group.photos).slice(0, 12).map(photo => photo.id)), [groups]);
  async function makeBatchBook(batch: string, title: string) {
    if (busy) return;
    const requestKey = batchRequests.current.get(batch) ?? crypto.randomUUID();
    batchRequests.current.set(batch, requestKey);
    setBusy(true);
    setError("");
    try {
      const result = await libraryMutation({ op: "makeBookFromBatch", batches: [batch], title: title.slice(0, 100), requestKey });
      window.location.assign("/projects/" + result.project);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not make a book from this batch.");
    } finally { setBusy(false); }
  }
  async function addBatch(batch: string, book: Book) {
    if (busy) return;
    const key = batch + ":" + book.id;
    const request = batchRequests.current.get(key) ?? crypto.randomUUID();
    batchRequests.current.set(key, request);
    setBusy(true);
    setError("");
    try {
      const result = await libraryMutation({ op: "attachBatch", project: book.id, batch, request });
      setNotice(result.assets.length ? `Batch added to ${book.title}.` : `This batch is already in ${book.title}.`);
      setAttachBatch(null);
      await refresh();
      requestAnimationFrame(() => batchOpener.current?.focus({ preventScroll: true }));
    } catch (error) { setError(error instanceof Error ? error.message : "Could not add this batch to the book."); }
    finally { setBusy(false); }
  }
  function batchActions(batch: string, title: string, pending = false) {
    const available = books;
    if (project || placeScope || !gallery.batchBooks && !available.length) return null;
    const receipt = uploadReviews.find((entry) => entry.id === batch);
    return <div className="photo-actions batch-book-actions">
      {receiptSurface && receipt?.intent ? receipt.draft && receipt.intent !== searchParams.get("intent") && <Link href={`/projects/${receipt.draft}`}>View book</Link>
        : gallery.batchBooks && <button type="button" className="quiet" disabled={busy || pending} onClick={() => void makeBatchBook(batch, title)}>Make book from batch</button>}
      {!!available.length && <button type="button" className="quiet" disabled={busy || pending} aria-expanded={attachBatch === batch}
        onClick={(event) => { batchOpener.current = event.currentTarget; setAttachBatch(attachBatch === batch ? null : batch); }}>Add batch to book</button>}
      {attachBatch === batch && <div className="photo-actions" aria-label="Choose a book for this batch">
        {available.map((book) => <button key={book.id} type="button" className="quiet" disabled={busy} onClick={() => void addBatch(batch, book)}>{book.title}</button>)}
      </div>}
    </div>;
  }
  const visibleTiles = useMemo(() => groups.flatMap((group) => group.photos.map(({ id }) => ({ id, key: group.key + ":" + id }))), [groups]);
  const visibleIds = useMemo(() => [...new Set(visibleTiles.map(({ id }) => id))], [visibleTiles]);
  const hidden = Math.max(0, selectionCount - visibleIds.filter((id) => allSelected.has(id)).length);
  const selectedPhoto = searchPhotos.find((photo) => photo.id === inspecting) ?? gallery.photos.find((photo) => photo.id === inspecting);
  const inspectedIndex = inspecting ? visibleIds.indexOf(inspecting) : -1;
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.max(1, Math.floor(entry.contentRect.width)));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible.length > 0]);

  function openPhoto(id: string, review = false) {
    if (historyEnabled) {
      saveReturn();
      const url = new URL(window.location.href); url.searchParams.set("photo", id);
      if (inspecting) window.history.replaceState(window.history.state?.sevenGalleryPhoto === scopeKey ? { sevenGalleryPhoto: scopeKey } : null, "", url);
      else window.history.pushState({ sevenGalleryPhoto: scopeKey }, "", url);
    }
    setInspecting(id); setStackOpen(false); setReviewing(review);
  }
  function rangeKeys(first: string, last = first) {
    const origin = visibleTiles.findIndex(({ key }) => key === rangeOrigin.current);
    if (origin < 0) return null;
    const start = visibleTiles.findIndex(({ key }) => key === first);
    const end = visibleTiles.findIndex(({ key }) => key === last);
    return new Set(visibleTiles.slice(Math.min(origin, start), Math.max(origin, end) + 1).map(({ id }) => id));
  }
  function toggle(id: string, tile: string, extend = false) {
    if (busy || action) return;
    captureGridPosition();tileSelectionAnchor.current=true;
    if (snapshot) {
      if (!allSelected.has(id) && !snapshot.except.includes(id)) { setNotice("Clear the results selection to choose newly arriving photos."); return; }
      const range = extend ? rangeKeys(tile) : null;
      rangeOrigin.current = tile;
      setSnapshotChoices(range ? [...range] : [id], !allSelected.has(id));
      return;
    }
    const range = extend ? rangeKeys(tile) : null;
    if (range) setSelection((current) => ({ ...current, range }));
    else {
      rangeOrigin.current = tile;
      setSelection((current) => toggleSelection(current, id));
    }
  }

  function setSnapshotChoices(ids: string[], included: boolean) {
    if (!snapshot) return;
    const eligible = ids.filter((asset) => allSelected.has(asset) || snapshot.except.includes(asset));
    const excluded = new Set(snapshot.except);
    const selected = new Set(allSelected);
    for (const asset of eligible) {
      if (included) { excluded.delete(asset); selected.add(asset); }
      else { excluded.add(asset); selected.delete(asset); }
    }
    if (excluded.size > 5000) { setNotice("Narrow the results before excluding more photos."); return; }
    setSnapshot({ ...snapshot, except: [...excluded] });
    setSelection({ ...emptySelection(), base: selected });
  }

  function cancelPress() {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  }

  function choose(photo: GalleryPhoto, tile: string, event: MouseEvent<HTMLButtonElement>) {
    if (longPressed.current && event.detail > 0) { longPressed.current = false; return; }
    if (event.shiftKey || selecting || event.metaKey || event.ctrlKey) toggle(photo.id, tile, event.shiftKey);
    else { lightboxOpener.current = event.currentTarget; openPhoto(photo.id); }
  }

  function openAction(next: NonNullable<typeof action>, event: MouseEvent<HTMLButtonElement>) {
    actionOpener.current = event.currentTarget;
    const details=moreActions.current;
    moreReturnScroll.current=null;
    if(details?.open){
      if(details.contains(event.currentTarget))moreReturnScroll.current=details.querySelector("div")?.scrollTop??0;
      details.open=false;
    }
    setActionError("");
    setAction(next);
  }
  function closeAction() {
    if (busy) return;
    reuseDialog.current?.close();
    setAction(null);
    setSingleReuse(null);
    const details=moreActions.current,menuScroll=moreReturnScroll.current;
    moreReturnScroll.current=null;
    if(details&&menuScroll!==null&&details.contains(actionOpener.current)){
      details.open=true;
      const menu=details.querySelector("div");if(menu)menu.scrollTop=menuScroll;
    }
    actionOpener.current?.focus({ preventScroll: true });
  }
  function clear(restoreFocus = false) {
    reuseDialog.current?.close();
    moreReturnScroll.current=null;
    if (restoreFocus) {
      const anchor = rangeOrigin.current && photoButtons.current.get(rangeOrigin.current);
      if(anchor)anchor.focus({ preventScroll: true });
      else requestAnimationFrame(()=> (selectButton.current ?? filterButton.current)?.focus({ preventScroll: true }));
    }
    setSelection(emptySelection());
    setSelectionMode(false);
    setSnapshot(undefined);
    selectionVersions.current.clear();
    if (filter === "selected") setFilter(previousFilter.current);
    paged.current = false;
    rangeOrigin.current = null;
    setAction(null);
    setSingleReuse(null);
  }
  function closeInspector() {
    if (closingFromGallery.current) return;
    const url = new URL(window.location.href);
    if (historyEnabled && window.history.state?.sevenGalleryPhoto === scopeKey && url.searchParams.has("photo")) {
      closingFromGallery.current = true;
      // Keep the modal active until the history entry has actually returned.
      // Otherwise an immediate next action can race the pending popstate.
      router.back();
      return;
    }
    setInspecting(null);
    if (!url.searchParams.has("photo")) return;
    url.searchParams.delete("photo");
    window.history.replaceState(historyEnabled ? null : window.history.state, "", url);
  }

  async function apply(op: string, extras: Record<string, unknown>, ids = singleReuse ? [singleReuse] : [...allSelected]) {
    if ((!ids.length && !snapshot) || busy) return;
    if (!snapshot && op !== "attach" && op !== "reassess" && ids.length > 500) { setActionError("Choose up to 500 photos for one change."); return; }
    setBusy(true);
    setError("");
    setActionError("");
    try {
      const snapshotOp = { attach: "snapshotAttach", remove: "snapshotRemove", trash: "snapshotTrash", reassess: "snapshotReassess", correct: "snapshotPlacement" }[op as "attach" | "remove" | "trash" | "reassess" | "correct"];
      const response = snapshot ? await libraryMutation({ op: snapshotOp, token: snapshot.token, except: snapshot.except, target: extras.project,
        impactKey: extras.impactKey, placement: op === "correct" ? photoPlacementInput(extras.fields as Record<string, unknown>, { request: crypto.randomUUID() }) : undefined })
        : op === "correct" ? await savePhotoPlacement(reuse ? undefined : project, ids, extras.fields as Record<string, unknown>,
        Object.fromEntries([...selectionVersions.current].filter(([asset]) => ids.includes(asset))),
        project && !reuse ? gallery.revision : undefined)
        : await libraryMutation({ op, assets: ids, ...(op === "correct" && project && !reuse ? { project } : {}), ...extras });
      if (op === "attach" && typeof response.change === "string") {
        setUndo({ op: "undoAttachment", project: String(extras.project), change: response.change });
      } else if (op === "correct" && typeof response.change === "string") {
        setUndo({ op: "undoCorrection", change: response.change });
      } else if (op === "trash" && typeof response.change === "string") {
        setUndo({ op: "undoTrash", change: response.change });
      } else if (op === "remove" && project && typeof response.change === "string") {
        setUndo({ op: "undoBookRemoval", project, change: response.change });
      } else setUndo(null);
      setNotice(op === "attach" ? response.assets?.length ? "Photos added to the book." : "These photos are already in this book."
        : op === "remove" ? "Photos removed from this book."
        : op === "reassess" ? `${Number(response.queued)} queued for a new assessment.${Number(response.skipped) ? ` ${Number(response.skipped)} unavailable or already waiting.` : ""}`
        : op === "trash" ? "Photos moved out of your library." : "Photo details saved.");
      if (op === "attach") setReusePhoto(ids[0] ?? response.assets?.[0]);
      if (singleReuse) {
        const opener = actionOpener.current;
        clear();
        requestAnimationFrame(() => opener?.focus({ preventScroll: true }));
      } else if (op === "remove" || op === "trash" || reuse) {
        filterButton.current?.focus({ preventScroll: true });
        clear();
      } else clear(true);
      setInspecting(null);
      if (op === "reassess") window.dispatchEvent(new Event("7book-photo-activity"));
      await refresh();
      if (op === "trash" && removed) await loadRemoved();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not save the change.");
      if (op === "remove" || op === "trash") setRemoval(null);
      actionPanel.current?.focus({ preventScroll: true });
    }
    finally { setBusy(false); }
  }

  async function assignSelected() {
    if (!assign || busy) return;
    setBusy(true);
    try {
      if (await assign([...allSelected])) { clear(); await refresh(); }
    } finally { setBusy(false); }
  }

  async function applyOmission(excluded: boolean, asset?: string) {
    if (!project || busy || gallery.revision == null) return;
    setBusy(true); setError("");
    const selected = asset ? [asset] : [...allSelected].sort();
    const key = JSON.stringify([gallery.revision, excluded, asset || (snapshot ? [snapshot.token, snapshot.except] : selected)]);
    if (omissionRequest.current?.key !== key) omissionRequest.current = { key, request: crypto.randomUUID() };
    try {
      const fields = { revision: gallery.revision, excluded, request: omissionRequest.current.request };
      const result = await libraryMutation(!asset && snapshot ? { op: "snapshotOmission", target: project, token: snapshot.token, except: snapshot.except, ...fields }
        : { op: "photoOmission", project, assets: selected, ...fields });
      setNotice(result.message);
      setUndo(result.change ? { op: "undoPhotoOmission", project, change: result.change } : null);
      omissionRequest.current = undefined;
      if (!asset) clear(true);
      await refresh(); router.refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not change these photos."); }
    finally { setBusy(false); }
  }

  function clearFilters() {
    setFilter("all"); setSort("default"); setGroupBy(null); setDay(""); setMembership(""); setMapTarget(undefined);
    setVisibleOnMap(null); setSimilarPhotos(null); setMatches(null); setRestoreSearch({ text: "", facets: [] }); setShowFilters(false);
  }

  async function selectResults(makeBook=false) {
    if (busy || matches?.visual || visibleOnMap || similarPhotos || assign) return;
    setBusy(true); setError("");
    try {
      const result = await libraryMutation({ op: "selectResults", project, reuse, place: placeScope, batch: batchScope?.id, filter, day, membership, search: matches?.query,
        loaded: searchPhotos.slice(0, 20000).map((photo) => photo.id) });
      const selectedSnapshot={ token: result.token, count: result.count, except: [] as string[], firstAsset: (result.selected as string[])[0] };
      setSnapshot(selectedSnapshot);
      setSelection({ ...emptySelection(), base: new Set<string>(result.selected) });
      if (makeBook && result.count) {
        const returned = new Set(result.selected as string[]);
        if (result.count !== photoCount || visible.some(photo => !returned.has(photo.id))) setNotice("These results changed. Check the selected photos before making the book.");
        else await makeSelectedBook(selectedSnapshot);
      }
    } catch (error) { setError(error instanceof Error ? error.message : "Could not select the results."); }
    finally { setBusy(false); }
  }

  async function toggleDates(days: (string | null)[], extend: boolean) {
    if (busy || action) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const selectedOnly = filter === "selected";
      const prior = snapshot && selectionCount > 0 ? { token: snapshot.token, except: snapshot.except } : undefined;
      const current = prior ? [] : [...allSelected];
      const currentIds = new Set(current);
      const result = await libraryMutation({ op: "toggleGalleryDays", project, reuse, place: placeScope, batch: batchScope?.id,
        filter: selectedOnly ? "all" : filter, day: selectedOnly ? "" : day, membership: selectedOnly ? "" : membership,
        search: selectedOnly ? undefined : matches?.query, groupDays: days, includeGroup: extend || undefined, selectedOnly, prior, current,
        currentVersions: Object.fromEntries([...selectionVersions.current].filter(([asset]) => currentIds.has(asset))),
        // Loaded IDs are only display hints; the server returns a fixed snapshot
        // of the full date group and membership refresh covers all loaded pages.
        loaded: searchPhotos.slice(0, Math.max(0, Math.min(600, 19_000 - current.length))).map(({ id }) => id) });
      if (!result.token) { clear(); setNotice("Photos deselected for these dates."); }
      else {
        setSnapshot({ token: result.token, count: result.count, except: [] });
        setSelection({ ...emptySelection(), base: new Set<string>(result.selected) });
      }
    } catch (error) { setError(error instanceof Error ? error.message : "Could not select these dates."); }
    finally { setBusy(false); }
  }

  async function clearHiddenSelection() {
    const visible = visibleIds.filter((id) => allSelected.has(id));
    if (!visible.length) { clear(); return; }
    if (!snapshot) { setSelection({ ...emptySelection(), base: new Set(visible) }); return; }
    setBusy(true); setError("");
    try {
      const result = await libraryMutation({ op: "narrowGallerySelection", project, reuse, token: snapshot.token, except: snapshot.except, keep: visible });
      setSnapshot({ token: result.token, count: result.count, except: [] });
      setSelection({ ...emptySelection(), base: new Set<string>(result.selected) });
    } catch (error) { setError(error instanceof Error ? error.message : "Could not update the selection."); }
    finally { setBusy(false); }
  }

  async function makeSelectedBook(fresh?:{token:string;count:number;except:string[];firstAsset?:string}) {
    if (busy&&!fresh || project || !gallery.batchBooks) return;
    const currentSnapshot=fresh??snapshot;
    setBusy(true); setActionError("");
    const chosen = singleReuse ? [singleReuse] : [...allSelected];
    const key = JSON.stringify(currentSnapshot ? [currentSnapshot.token, [...currentSnapshot.except].sort()] : chosen.sort());
    if (newBookRequest.current?.key !== key) newBookRequest.current = { key, request: crypto.randomUUID() };
    const { request } = newBookRequest.current;
    try {
      const result = await libraryMutation(currentSnapshot ? { op: "snapshotMakeBook", token: currentSnapshot.token, except: currentSnapshot.except, request }
        : { op: "makeBookFromPhotos", assets: chosen, request });
      const firstAsset = fresh?.firstAsset ?? chosen[0];
      const returnKey = saveReturn(true);
      const source = new URL(window.location.href);
      source.searchParams.delete("photo");
      if (returnKey) source.searchParams.set("galleryReturn", returnKey);
      const target = `/projects/${result.project}${firstAsset ? `?view=book&photo=${firstAsset}&role=interior#book-pages` : ""}`;
      clear();
      router.push(withProofReturn(target, accountBrowse && source.pathname === "/photos" ? source.pathname + source.search + source.hash : undefined));
    } catch (error) { (fresh?setError:setActionError)(error instanceof Error ? error.message : "Could not make the book."); }
    finally { setBusy(false); }
  }

  async function loadMore() {
    const cursor = complete ? complete.next : matches?.gallery?.next ?? (!matches ? gallery.next : null);
    if (!cursor || loadingMore) return;
    setLoadingMore(true); setError("");
    try {
      if (complete) {
        const response = await libraryMutation({ op: "browseResults", ...browseInput, after: cursor, signature: complete.signature });
        setResultView((current) => current?.key === browseKey ? { key: browseKey, gallery: { ...response, photos: [...current.gallery.photos, ...response.photos] } } : current);
        return;
      }
      if (matches?.query && matches.gallery) {
        const response = await fetch("/api/photo-search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...matches.query, details: true, after: cursor, selection: snapshot?.token }) });
        if (!response.ok) throw new Error("Could not open more matches.");
        const next = await response.json();
        if (next.gallery.revision !== matches.gallery.revision) throw new Error("Your book changed. Search again to see the current matches.");
        setMatches({ ...matches, ...next, query: matches.query, gallery: { ...next.gallery, photos: [...new Map([...matches.gallery.photos, ...next.gallery.photos].map((photo: GalleryPhoto) => [photo.id, photo])).values()] } });
        if (snapshot && next.selected) setSelection((current) => ({ ...current, base: new Set([...current.base, ...next.selected.filter((asset: string) => !snapshot.except.includes(asset))]) }));
        return;
      }
      const request = new URLSearchParams(query); request.set("after", cursor);
      if (snapshot) request.set("selection", snapshot.token);
      const response = await fetch(`/api/library?${request}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not open more photos. Try again.");
      const next: Gallery & { selected?: string[] } = await response.json();
      if (next.revision !== gallery.revision) throw new Error("The book changed. Refresh the photos before loading more.");
      setGallery((current) => ({ ...current, ...next, photos: [...new Map([...current.photos, ...next.photos].map((photo) => [photo.id, photo])).values()], uploadReviews: current.uploadReviews }));
      paged.current = true;
      if (next.selected && snapshot) setSelection((current) => ({ ...current, base: new Set([...current.base, ...next.selected!.filter((asset) => !snapshot.except.includes(asset))]) }));
    } catch (error) { setError(error instanceof Error ? error.message : "Could not open more photos."); }
    finally { setLoadingMore(false); }
  }

  const groupSelect=(!browseCards || accountBrowse || showFilters || groupBy !== null && groupBy !== "all") && (gallery.total > 0 || hasUploads) && !matches?.visual && (!reuse || hasUploads) && <select className="gallery-grouping" aria-label="Group photos by" value={grouping} disabled={!controlsReady}
    onChange={(event)=>setGroupBy(event.target.value as GalleryGrouping)}>
    {hasUploads&&<option value="upload">Upload batch</option>}<option value="date">{"By day"}</option>
    {!reuse&&<>{!project&&<option value="book">Photo book</option>}<option value="place">Place</option><option value="memory">Memory</option><option value="all">All together</option></>}
  </select>;
  const selectControl=gallery.total>0&&<button ref={selectButton} type="button" className={browseCards ? browse.select : "quiet"} disabled={!controlsReady} aria-pressed={selecting} aria-label={selecting?"Cancel selection":"Select"} onClick={()=>selecting?clear():setSelectionMode(true)}><Check size={18}/>{selecting && browseCards ? "Done" : "Select"}</button>;
  const filterControl=<button ref={filterButton} className="icon-button" type="button" aria-label="Filter photos" title="Filter photos" aria-expanded={showFilters} disabled={!controlsReady} onClick={()=>setShowFilters(!showFilters)}><ListFilter size={18}/></button>;
  const viewTools=<div className="photo-view-tools">
    {!reuse&&<PhotoMap project={project} assets={mapScope.current} target={mapTarget} onVisible={setVisibleOnMap} openPhoto={(id,opener)=>{lightboxOpener.current=opener;openPhoto(id);}}/>}
    <SimilarityView assets={similarityAssets} photos={geographic} areaFiltered={Boolean(visibleOnMap)} inBook={Boolean(project&&!reuse)} project={reuse?undefined:project} scopeQuery={similarityQuery}
      onFilter={setSimilarPhotos} openPhoto={(id,opener)=>{lightboxOpener.current=opener;openPhoto(id);}}/>
  </div>;
  const canSelectResults=gallery.total>0&&!assign&&!visibleOnMap&&!similarPhotos&&!matches?.visual&&filter!=="selected";
  const selectResultsLabel=complete?`Select all ${complete.total.toLocaleString("en-AU")} results`:filter==="all"&&!day&&!membership?`Select all ${(matches?.ids.length??gallery.total).toLocaleString("en-AU")} results`:"Select all results";
  const usePhotos = !project && action === "attach" && Boolean(selecting || singleReuse);
  const reuseCount = singleReuse ? 1 : selectionCount;
  const photoCount = complete?.total ?? matches?.gallery?.total ?? (matches || filter !== "all" || day || membership ? visible.length : gallery.total);
  const changedGroup = groupBy && groupBy !== (accountBrowse ? "date" : "all");
  const filterDetails = !browseCards || showFilters || Boolean(day || mapTarget || visibleOnMap || similarPhotos || changedGroup);
  const activeFilters = Boolean(filter !== "all" || day || membership || matches || sort !== "default" || visibleOnMap || similarPhotos || changedGroup);
  const outside = !gallery.truncated && activeFilters ? visible.filter(photo => !photo.projects.length).length : !activeFilters ? gallery.outsideCount : undefined;
  const anyExcluded = project && searchPhotos.some(photo => allSelected.has(photo.id) && photo.excluded);
  const scopeLabel=(batchScope||placePresentation)&&<div className={browse.batch}><strong>{batchScope?.title??placePresentation?.title} · {photoCount.toLocaleString("en-AU")} {photoCount===1?"photo":"photos"}</strong><Link href="/photos" onNavigate={()=>{saveReturn();}}>Clear filters</Link></div>;
  const currentSelectionToolbar = selectionToolbarVisible && (browseCards ? <div ref={selectionBar} className={`gallery-selection-bar ${browse.selectionBar}`} role="toolbar" aria-label="Selected photo actions">
      <strong aria-live="polite">{selectionCount} selected{hidden > 0 && ` · ${hidden} hidden or outside the loaded photos`}</strong>
      {canSelectResults && <button type="button" className="quiet" aria-label={selectResultsLabel} disabled={busy || Boolean(snapshot)} onClick={() => void selectResults()}>{snapshot ? "All results selected" : `Select all ${photoCount.toLocaleString("en-AU")}`}</button>}
      {hidden > 0 && filter !== "selected" && <button type="button" className="quiet" onClick={() => { previousFilter.current = filter; setFilter("selected"); }}>Show selected</button>}
      {filter === "selected" && <button type="button" className="quiet" onClick={() => setFilter(previousFilter.current)}>Back to results</button>}
      {hidden > 0 && <button type="button" className="quiet" disabled={busy} onClick={() => void clearHiddenSelection()}>Clear hidden</button>}
      <div className={browse.selectionCommands}>
        {selectionCount>0&&<>{project ? <><button type="button" className="quiet" disabled={busy} onClick={() => void applyOmission(true)}>Leave out</button>
          {anyExcluded && <button type="button" className="quiet" disabled={busy} onClick={() => void applyOmission(false)}>Restore</button>}
          <button type="button" className={browse.selectionPrimary} disabled={busy} onClick={event => openAction("place", event)}>Set place</button></>
          : <button type="button" className={browse.selectionPrimary} disabled={busy} onClick={event => openAction("attach", event)}>Use in book</button>}
        <details ref={moreActions} className={browse.moreActions}><summary aria-disabled={Boolean(action)} onClick={event=>{if(action)event.preventDefault();}}>More</summary><div>
          {project ? <button type="button" className="quiet" disabled={busy} onClick={event => openAction("remove", event)}>Remove from book</button>
            : <button type="button" className="quiet" disabled={busy} onClick={event => openAction("trash", event)}>Remove from library</button>}
          {!project && <button type="button" className="quiet" disabled={busy} onClick={event => openAction("place", event)}>Set place</button>}
          <button type="button" className="quiet" disabled={busy} onClick={event => openAction("date", event)}>Set date</button>
          {!snapshot && <button type="button" className="quiet" disabled={busy} onClick={event => openAction("share", event)}>Share selected photos</button>}
          <button type="button" className="quiet" disabled={busy} onClick={event => openAction("reassess", event)}>Reassess photos</button>
        </div></details></>}
        {(selectionCount>0||project)&&<button type="button" className="quiet" aria-label={selectionCount>0?"Clear selection":"Cancel selection"} disabled={busy} onClick={() => clear(true)}>{project ? "Done" : <X size={17} />}</button>}
      </div>
    </div> : <div ref={selectionBar} className="gallery-selection-bar" role="toolbar" aria-label="Selected photo actions">
      <strong aria-live="polite">{selectionCount} selected{hidden > 0 && ` · ${hidden} hidden or outside the loaded photos`}</strong>
      {hidden > 0 && filter !== "selected" && <button type="button" className="quiet" onClick={() => { previousFilter.current = filter; setFilter("selected"); }}>Show selected</button>}
      {filter === "selected" && <button type="button" className="quiet" onClick={() => setFilter(previousFilter.current)}>Back to results</button>}
      {hidden > 0 && <button type="button" className="quiet" disabled={busy} onClick={() => void clearHiddenSelection()}>Clear hidden</button>}
      <button className="icon-button" type="button" aria-label="Clear selection" title="Clear selection" disabled={busy} onClick={() => clear(true)}><X size={18} /></button>
      {assign ? <button className="icon-button" type="button" aria-label="Add to memory" title="Add to memory" onClick={() => void assignSelected()}><BookPlus size={20} /></button>
        : (!project || reuse) && <button className="icon-button" type="button" aria-label="Add to book" title="Add to book" disabled={busy} onClick={(event) => openAction("attach", event)}><BookPlus size={20} /></button>}
      {project && !reuse && <button className="icon-button" type="button" aria-label="Remove from book" title="Remove from book" disabled={busy} onClick={(event) => openAction("remove", event)}><Trash2 size={19} /></button>}
      {!project && <button className="icon-button" type="button" aria-label="Remove from library" title="Remove from library" disabled={busy} onClick={(event) => openAction("trash", event)}><Trash2 size={19} /></button>}
      {!reuse && !snapshot && <button className="icon-button" type="button" aria-label="Share selected photos" title="Share selected photos" disabled={busy}
        onClick={(event) => openAction("share", event)}><Share2 size={18} /></button>}
      <button className="icon-button" type="button" aria-label="Set date" title="Set date" disabled={busy} onClick={(event) => openAction("date", event)}><CalendarDays size={20} /></button>
      <button className="icon-button" type="button" aria-label="Set place" title="Set place" disabled={busy} onClick={(event) => openAction("place", event)}><MapPin size={20} /></button>
      {!reuse && <button className="quiet" type="button" disabled={busy} onClick={(event) => openAction("reassess", event)}>Reassess photos</button>}
      {assign && hidden > 0 && <small>Dragging includes visible selected photos.</small>}
    </div>);
  return <section className={`workspace-section wave-gallery${selecting ? " is-selecting" : ""}${" photo-gallery"}${browseCards ? ` ${browse.cards}${filterDetails ? ` ${browse.advanced}` : ""}${accountBrowse ? ` ${browse.account}` : ""}${batchScope || placePresentation ? ` ${browse.scoped}` : ""}` : ""}`} aria-label={reuse ? "Choose reusable photos" : "Photos"}
    style={{ "--gallery-selection-height": `${selectionBarHeight}px`, "--gallery-selection-top": `${selectionTop}px` } as CSSProperties}
    onPointerDownCapture={captureGridInput} onKeyDownCapture={captureGridInput}
    onKeyDown={(event) => {
      if (inspecting || event.defaultPrevented || event.key !== "Escape" || busy) return;
      if (action) { event.stopPropagation(); closeAction(); }
      else if (selecting && !["INPUT", "TEXTAREA", "SELECT"].includes((event.target as HTMLElement).tagName)) {
        event.stopPropagation(); clear(Boolean((event.target as HTMLElement).closest(".gallery-selection-bar")));
      }
    }}>
    <div className={`section-heading${!browseCards&&!project&&!reuse?" gallery-minimal-heading":""}`}>{browseCards && <Link className={browse.back} href={batchScope?.returnPath ?? placePresentation?.returnPath ?? proofReturn}><ArrowLeft size={18} />Back</Link>}{accountBrowse ? <h1 className={browse.accountTitle}>All photos</h1> : <h2 className={!project&&!reuse?"gallery-context-heading":undefined}>{browseCards ? `${photoCount.toLocaleString("en-AU")} ${photoCount === 1 ? "photo" : "photos"}` : reuse ? "Choose from your photos" : project ? "Photos in this book" : "Photo library"}</h2>}
      {accountBrowse && headerAction && !selecting && <div className={browse.libraryActions}>{headerAction}</div>}
      <div className="photo-actions">

        {(browseCards||project||reuse)&&<>{!(browseCards && project && selecting) && selectControl}{filterControl}</>}
        {!accountBrowse && headerAction}
      </div>
    </div>
    {gallery.total > 0 && <PhotoSearch project={project} reuse={reuse} batch={batchScope?.id} place={placeScope} details={gallery.truncated} version={gallery.revision} restore={restoreSearch} placeholder={browseCards && project ? "Find a photo or place" : "Find a photo, date or place"}
      visibleCount={matches ? visible.length : undefined} onChange={setMatches} initialDay={initialDay} onBrowse={reuse ? undefined : setMapTarget} />}
    {(showFilters||gallery.total>0) && <div className="photo-actions gallery-filters">
      <label><span className="gallery-filter-label">Show</span><select aria-label="Filter by photo details" value={filter} disabled={!controlsReady} onChange={(event) => setFilter(event.target.value)}>
        <option value="all">All photos</option><option value="processing">Processing</option>
        <option value="missing-date">{"No date"}</option><option value="missing-place">{"No place"}</option>
        {<option value="unplaced">Unplaced</option>}{occurrences && <><option value="on-page">On a page</option><option value="not-on-page">Not on a page</option></>}
        <option value="missing-coordinates">Missing map coordinates</option>
        <option value="assessed">Has an assessment</option><option value="unassessed">No assessment</option><option value="picked">{project ? "Picked" : "Picked in any book"}</option>
        {!project && <><option value="in-book">In a photo book</option><option value="outside-books">Outside every photo book</option></>}
        <option value="selected">My current selection</option><option value="unpicked">Alternatives</option><option value="standouts">Standouts</option><option value="unpicked-standouts">Unpicked standouts</option>
      </select></label>
      <label><span className="gallery-filter-label">Sort</span><select aria-label="Sort photos" value={sort} disabled={!controlsReady} onChange={(event) => {
        setSort(event.target.value);

      }}>
        <option value="default">{browseCards && project ? "Oldest first" : "Newest first"}</option>
        {<><option value="earliest">Earliest capture</option><option value="latest">Latest capture</option><option value="recent">Recently added</option></>}
        <option value="fewest-people">Fewest people</option><option value="most-people">Most people</option>
        <option value="highest-score">Highest assessment score</option><option value="lowest-score">Lowest assessment score</option>
      </select></label>
      {(showFilters || browseCards && day)&&<label>Date <input aria-label="Filter by date" type="date" value={day} onChange={(event) => setDay(event.target.value)} /></label>}
      {!project && books.length > 0 && <label className="gallery-book-filter"><span className="gallery-filter-label">Book</span><select aria-label="Filter by book" value={membership} disabled={!controlsReady} onChange={(event) => setMembership(event.target.value)}>
        <option value="">{"Every book"}</option>{books.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}
      </select></label>}
      {groupSelect}
    </div>}
    {gallery.total===0&&scopeLabel}
    {gallery.total>0&&(!browseCards || accountBrowse || filterDetails || activeFilters)&&<div className="gallery-current-count">{scopeLabel}{(!browseCards || accountBrowse)&&!batchScope&&!placePresentation&&!findingResults&&<strong>{photoCount.toLocaleString("en-AU")} photos</strong>}
      {!project&&!batchScope&&!placePresentation&&filter!=="outside-books"&&!membership&&<button type="button" className="quiet" onClick={()=>setFilter("outside-books")}>{outside === undefined ? "Outside books" : `${outside.toLocaleString("en-AU")} outside books`}</button>}
      {activeFilters && !batchScope && !placePresentation && browseCards && <button type="button" className="quiet" onClick={clearFilters}>Clear filters</button>}
      {canSelectResults&&(!browseCards || accountBrowse&&!selecting)&&<div className="gallery-result-action">
        {!project&&!reuse&&gallery.batchBooks&&!selecting&&!findingResults&&visible.length>0?<button type="button" className="quiet" disabled={busy} onClick={()=>void selectResults(true)}>{accountBrowse ? `Make book from ${photoCount.toLocaleString("en-AU")}` : "Make a book from results"}</button>
          :<button type="button" className="quiet" disabled={busy||Boolean(snapshot)} onClick={()=>void selectResults()}>{snapshot?"All results selected":selectResultsLabel}</button>}
      </div>}
      {filterDetails && <details className="gallery-extra-tools" open={mapTarget||visibleOnMap||similarPhotos?true:undefined}><summary>Map &amp; similar photos</summary>{viewTools}</details>}
      {!browseCards&&!project&&!reuse&&<div className="gallery-count-actions">{selectControl}{filterControl}</div>}</div>}
    {findingResults && <p role="status">Finding all matching photos…</p>}
    {!findingResults && (complete ? complete.truncated : matches ? matches.gallery?.truncated : gallery.truncated) && <p>Showing {searchPhotos.length.toLocaleString("en-AU")} of {(complete?.total ?? matches?.gallery?.total ?? gallery.total).toLocaleString("en-AU")} photos.
      {(complete ? complete.next : matches?.gallery?.next || !matches && gallery.next) && <button type="button" className="quiet" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Opening photos…" : "Load more photos"}</button>}</p>}

    {notice && <div className={browseCards ? `${browse.feedback}${undo && !selecting ? ` ${browse.feedbackSticky}` : ""}` : "photo-actions"}><span role="status">{notice}</span> {undo?.op === "undoAttachment" && <Link onNavigate={()=>{saveReturn();}} href={`/projects/${undo.project}?view=book${reusePhoto ? `&photo=${reusePhoto}&role=interior#book-pages` : ""}`}>View book</Link>} {undo && <button className="quiet" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        await libraryMutation(undo);
        setNotice(undo.op === "undoAttachment" ? "Added photos removed from the book." : undo.op === "undoTrash" ? "Photos restored to your library." : undo.op === "undoBookRemoval" ? "Photos restored to this book." : undo.op === "undoPhotoOmission" ? "Change undone."
          : "Previous photo details restored.");
        setUndo(null);
        await Promise.all([refresh(), undo.op === "undoTrash" && removed ? loadRemoved() : null]);
        if (undo.op === "undoPhotoOmission") router.refresh();
      }
      catch (error) { setError(error instanceof Error ? error.message : "The book changed."); }
      finally { setBusy(false); }
    }}>{undo.op === "undoTrash" ? "Restore to library" : "Undo"}</button>}</div>}
    {error && <p role="alert">{error}</p>}

    {visibleOnMap && <p role="status">{visible.length} {visible.length === 1 ? "photo" : "photos"} in this map area</p>}
    {!placeScope && !receiptSurface && uploadReviews.filter((entry) => entry.pending || entry.preparing || entry.failed || entry.progress?.processing?.active
      || (grouping === "upload" && !gallery.photos.some((photo) => photo.upload?.id === entry.id))).map((entry) =>
      <div key={entry.id} className="gallery-review-upload">
        <div><strong>{entry.name}</strong><time dateTime={new Date(entry.created_at).toISOString()}>{formatUpload.format(new Date(entry.created_at))}</time></div>
        <Link href={"/reports?batch=" + entry.id}>{entry.pending ? "Review processing" : entry.preparing ? "View progress" : entry.progress?.processing?.active ? "View processing" : entry.failed ? "View upload issue" : "Upload details"}</Link>
        {batchActions(entry.id, entry.name, Boolean(entry.pending))}
        <UploadBatchProgress progress={entry.progress} pending={entry.pending} />
      </div>)}
    {browseCards && currentSelectionToolbar}
    {visible.length ? <div ref={scroll} className="gallery-photos" aria-label="Photo grid">
      {groups.map((group) => {
        const upload = grouping === "upload" ? group.upload : null;
        const uploadReview = upload && uploadReviews.find((entry) => entry.id === upload.id);
        const uploadedAt = upload ? formatUpload.format(new Date(upload.at)) : null;
        const label = grouping === "all" ? "All matching photos" : grouping === "matches" ? "Visual matches" : grouping === "date" ? dayLabel(group.day) : upload
          ? upload.archiveNames.join(", ") || "Upload"
          : group.label || (grouping === "book" ? "Outside every photo book" : grouping === "memory" ? "No memory"
            : grouping === "place" ? "No place name" : "No recorded upload batch");
        const groupLabel = upload ? `${label} · ${uploadedAt}` : label;
        const ids = group.photos.map((photo) => photo.id);
        const count = ids.filter((id) => allSelected.has(id)).length;
        const checked = count === ids.length;
        const mixed = count > 0 && !checked;
        const completeDate = grouping === "date" && !assign && !visibleOnMap && !similarPhotos && !matches?.visual &&
          Boolean(snapshot || gallery.truncated || matches?.gallery?.truncated || complete?.truncated);
        const groupAction = completeDate ? `Toggle all ${groupLabel} photos in these results` : (checked ? "Deselect " : "Select ") + groupLabel + " photos";
        const reservedHeight = (browseCards && grouping === "all" ? 0 : upload ? 58 : 44) + group.rows.reduce((sum, row) => sum + row.height + (browseCards ? 68 : 10), 0);
        return <section key={group.key} className={grouping === "upload" ? "gallery-group gallery-upload-group" : "gallery-group"} data-gallery-group={group.key}
          style={{ width: browseCards ? "100%" : group.width, contentVisibility: visible.length <= 200 ? "visible" : undefined, containIntrinsicBlockSize: 'auto ' + reservedHeight + 'px' }} aria-label={groupLabel}>
          {(!browseCards || grouping !== "all") && <div className="gallery-day" {...(browseCards ? mouseHover : {})}>
            <button className="check-circle group-check" type="button" role="checkbox" aria-checked={mixed ? "mixed" : checked}
              aria-label={groupAction} title={groupAction}
              onClick={(event) => {
                if (busy || action) return;
                const end = group.key + ":" + ids.at(-1);
                const range = event.shiftKey ? rangeKeys(group.key + ":" + ids[0], end) : null;
                if (completeDate) {
                  const days = range ? groups.filter((item) => item.photos.some(({ id }) => range.has(id))).map((item) => item.day) : [group.day];
                  rangeOrigin.current = end;
                  void toggleDates([...new Set(days)], Boolean(range));
                  return;
                }
                if (snapshot) { setSnapshotChoices(range ? [...range] : ids, !checked); rangeOrigin.current = end; return; }
                if (range) setSelection((current) => ({ ...current, range }));
                else {
                  rangeOrigin.current = end;
                  setSelection((current) => toggleGroup(current, ids));
                }
              }}>
              {mixed ? <Minus size={16} /> : <Check size={16} />}{browseCards && selecting && <span aria-hidden="true">{completeDate ? "Select date" : `${checked ? "Deselect" : "Select"} ${ids.length}`}</span>}
            </button>
            {grouping !== "upload" ? <GroupHeading>{browseCards && grouping === "date" && group.day ? fullCardDate.format(new Date(group.day + "T12:00:00Z")) : label}</GroupHeading> : <div className="gallery-upload-heading">
              <GroupHeading title={groupLabel}>{label}</GroupHeading>
              {upload && <time dateTime={upload.at}>{uploadedAt}</time>}
              {upload?.approved &&
                <Link href={"/reports?batch=" + upload.id}>Upload details</Link>}
              {upload && (receiptSurface || !uploadReview || !(uploadReview.pending || uploadReview.preparing || uploadReview.failed || uploadReview.progress?.processing?.active)) &&
                batchActions(upload.id, label, Boolean(uploadReview?.pending || uploadReview?.preparing))}
            </div>}
          </div>}
          {group.rows.map(({ height, tiles }) => <div key={tiles[0].photo.id} className="gallery-row" style={browseCards ? undefined : { height }}>
            {tiles.map(({ photo, width }) => {
              const tile = group.key + ":" + photo.id;
              const thumbnailDescription=`${thumbnailStatusId}-${encodeURIComponent(tile)}-thumbnail-status`;
              const selected = allSelected.has(photo.id);
              const status = photo.steps.find((step) => ["failed", "blocked", "running", "retrying", "pending"].includes(step.state));
              const locations = occurrences?.[photo.id] ?? [];
              const openTile = (review = false) => {
                lightboxOpener.current = photoButtons.current.get(tile) ?? null;
                openPhoto(photo.id, review);
              };
              const saveTileReturn = () => {
                lightboxOpener.current = photoButtons.current.get(tile) ?? null;
                saveReturn();
              };
              return <div className={selected ? "wave-tile chosen" : "wave-tile"} key={photo.id} style={{ width }} data-gallery-photo={photo.id} {...(browseCards ? mouseHover : {})}>
                <div className={browseCards ? browse.media : browse.legacyMedia}>
                <button type="button" className="tile-image" ref={(button) => { if (button) photoButtons.current.set(tile, button); else photoButtons.current.delete(tile); }}
                  draggable={false} aria-label={"Photo · " + dayLabel(photo.day)}
                  aria-describedby={photo.thumbnail?thumbnailDescription:undefined}
                  aria-pressed={selecting ? selected : undefined} onClick={(event) => choose(photo, tile, event)}
                  onPointerDown={(event) => {
                    cancelPress();
                    longPressed.current = false;
                    if (event.pointerType !== "touch") return;
                    press.current = { x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
                      longPressed.current = true;
                      toggle(photo.id, tile);
                    }, 420) };
                  }} onPointerUp={cancelPress} onPointerCancel={cancelPress}
                  onPointerMove={(event) => { if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 8) cancelPress(); }}
                  onContextMenu={(event) => { if (press.current || longPressed.current) event.preventDefault(); }}
                  onKeyDown={(event) => {
                    if (event.key === " ") { event.preventDefault(); toggle(photo.id, tile, event.shiftKey); return; }
                    const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[event.key];
                    if (!direction) return;
                    event.preventDefault();
                    let target = visibleTiles[visibleTiles.findIndex(({ key }) => key === tile) + direction]?.key;
                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                      const origin = event.currentTarget.getBoundingClientRect();
                      let best = Infinity;
                      for (const [id, button] of photoButtons.current) {
                        const rect = button.getBoundingClientRect();
                        const distance = (rect.top - origin.top) * direction;
                        if (distance < 8) continue;
                        const rank = distance + Math.abs(rect.left + rect.width / 2 - origin.left - origin.width / 2) * .35;
                        if (rank < best) { best = rank; target = id; }
                      }
                    }
                    if (!target) return;
                    if (event.shiftKey) {
                      if (busy || action) return;
                      if (!rangeOrigin.current || !visibleTiles.some(({ key }) => key === rangeOrigin.current)) rangeOrigin.current = tile;
                      const range = rangeKeys(target);
                      if (range && snapshot) setSnapshotChoices([...range], true);
                      else if (range) setSelection((current) => ({ ...current, range, anchor: current.anchor ?? photo.id }));
                    }
                    photoButtons.current.get(target)?.focus();
                    if(event.shiftKey){captureGridPosition();tileSelectionAnchor.current=true;}
                  }}>
                  {photo.thumbnail ? <GalleryThumbnail key={photo.state} asset={photo.id} eager={browseCards && firstViewPhotos.has(photo.id)} descriptionId={thumbnailDescription} /> : <ImageOff aria-hidden="true" />}
                  {photo.keeper && <span className="tile-keeper tile-badge" role="img" aria-label="Picked for the book" title="Picked for the book"><Star size={15} /></span>}
                  {photo.stackSize > 1 && <span className="tile-stack tile-badge" role="img" aria-label={photo.stackSize + " similar shots"}><Layers size={15} />{photo.stackSize}</span>}
                  {status && <span className="tile-progress tile-badge" role="img" aria-label={status.label + " · " + stageText[status.state]}
                    title={status.label + " · " + stageText[status.state]}><CircleDashed size={16} /></span>}
                </button>
                <PhotoScore score={photo.score} />
                {!browseCards && !selecting && project && occurrences?.[photo.id]?.length === 1 && <Link className="tile-page-link" href={occurrenceLink(project, occurrences[photo.id][0])}
                  onNavigate={()=>{saveReturn();}} aria-label={`Locate photo on ${occurrenceLabel(occurrences[photo.id][0])}`}>{occurrenceLabel(occurrences[photo.id][0])}</Link>}
                <button className="check-circle tile-select" type="button" aria-label={selected ? "Deselect photo" : "Select photo"} aria-pressed={selected}
                  title={selected ? "Deselect photo" : "Select photo"} onClick={(event) => toggle(photo.id, tile, event.shiftKey)}><Check size={16} /></button>
                {!browseCards && (photo.needsDate || photo.needsPlace || photo.conflict) && <button className="tile-review" type="button"
                  aria-label="Review this photo’s date or place" title="Review date or place" onClick={(event) => {
                    lightboxOpener.current = event.currentTarget; openPhoto(photo.id, true);
                  }} />}
                </div>
                {browseCards && <div className={browse.caption}>
                  {accountBrowse ? <button type="button" className={browse.previewAction} onClick={() => openTile()}>{selecting ? "Preview" : photo.projects.length ? `${photo.projects.length} ${photo.projects.length === 1 ? "book" : "books"}` : "View photo"}</button> : <small>{cardDay(photo.day)}</small>}
                  {accountBrowse ? !selecting && photo.state === "ready" && <button type="button" className={browse.previewAction} disabled={busy} onClick={event => {
                    actionOpener.current = event.currentTarget; lightboxOpener.current = photoButtons.current.get(tile) ?? null;
                    setSingleReuse(photo.id); setActionError(""); setAction("attach");
                  }}><Plus size={18} />Add</button> : selecting ? <button type="button" className={browse.previewAction} onClick={() => openTile()}>Preview</button>
                    : photo.excluded ? <button type="button" className={browse.captionAction} disabled={busy} onClick={() => void applyOmission(false, photo.id)}>Restore</button>
                    : locations.length === 1 && project ? <Link className={browse.captionAction} href={occurrenceLink(project, locations[0])} onNavigate={saveTileReturn}
                      aria-label={`Locate photo on ${occurrenceLabel(locations[0])}`}><BookOpen size={17} />{occurrenceLabel(locations[0])}</Link>
                    : locations.length > 1 ? <button type="button" className={browse.captionAction} onClick={() => openTile()} aria-label={`Locate photo on ${new Set(locations.map(item => item.page)).size} pages`}><BookOpen size={17} />{new Set(locations.map(item => item.page)).size} pages</button>
                    : photo.needsDate || photo.needsPlace || photo.conflict ? <button type="button" className={browse.captionAction} onClick={() => openTile(true)}>{photo.needsDate ? "Set date" : "Set place"}</button>
                    : photo.member ? <Link className={browse.captionAction} href={`/projects/${project}?view=memories&memory=${photo.member}&photo=${photo.id}`} onNavigate={saveTileReturn}>Use in book</Link>
                    : <button type="button" className={browse.captionAction} onClick={() => openTile()}>Preview</button>}
                </div>}
              </div>;
            })}
          </div>)}
        </section>;
      })}
    </div> : <p>{gallery.photos.length ? "No photos match these filters." : reuse ? "There are no other photos to add." : "Photos appear here after you add them."}</p>}
    {!browseCards && currentSelectionToolbar}
    {usePhotos && <dialog ref={reuseDialog} className={`reuse-dialog ${browse.reuse}`} aria-labelledby="reuse-heading" onCancel={event=>{event.preventDefault();closeAction();}}>
      <div className="reuse-dialog-heading"><h2 id="reuse-heading">Use {reuseCount} {reuseCount === 1 ? "photo" : "photos"}</h2><button type="button" className="icon-button" disabled={busy} aria-label="Cancel" onClick={closeAction}><X size={20}/></button></div>
      <p>Reusing photos needs no extra credits.</p>
      {hidden > 0 && <p>This includes {hidden} selected photos outside the current view.</p>}
      {gallery.batchBooks && <button type="button" className="coral" disabled={busy || !destinations} onClick={()=>void makeSelectedBook()}><BookPlus size={19}/>Make a new book</button>}
      {books.length > 0 && <div className="reuse-destinations"><h3>Add to a book</h3>
        {destinations === undefined ? <p role="status">Checking selected photos…</p> : destinations === null ? <p role="alert">Could not check these books. <button type="button" className="quiet" onClick={()=>setDestinationAttempt(value=>value+1)}>Retry</button></p> : books.map(book=>{
          const count = destinations.find(destination => destination.project === book.id)?.add;
          if (count === undefined) return null;
          return <button type="button" className="quiet reuse-destination" key={book.id} disabled={busy || count === 0} onClick={()=>void apply("attach",{project:book.id})}><strong>{book.title}</strong><span>{count === 0 ? "Already added" : `Add ${count}`}</span></button>;
        })}</div>}
      {!gallery.batchBooks && books.length === 0 && <p><Link href="/">Make a book</Link> to add these photos.</p>}
      {actionError && <p role="alert">{actionError}</p>}
    </dialog>}
    {action && selecting && !usePhotos && <div ref={actionPanel} tabIndex={-1} className="panel gallery-action" role="dialog" aria-label="Change selected photos">
      {hidden > 0 && <p>This applies to all {selectionCount} selected photos, including {hidden} hidden or outside the loaded photos.</p>}
      {action === "share" && <PhotoAccessControls selection={[...allSelected]} />}
      {action === "attach" && <>
        {!project && <div className="photo-actions">{books.map((book) => <button className="quiet" key={book.id} aria-pressed={targetBook === book.id}
          onClick={() => setTargetBook(book.id)}>{book.title}</button>)}</div>}
        {!project && gallery.batchBooks && <button disabled={busy} onClick={() => void makeSelectedBook()}>Make a book with {selectionCount} {selectionCount === 1 ? "photo" : "photos"}</button>}
        {!project && !gallery.batchBooks && books.length === 0 && <p><Link href="/">Make a book</Link> to add these photos.</p>}
        {(project || books.length > 0) && <button disabled={busy || !targetBook} onClick={() => void apply("attach", { project: targetBook })}>Add {selectionCount} {selectionCount === 1 ? "photo" : "photos"}</button>}
      </>}
      {action === "remove" && <>
        <p>These photos will leave this book, including any spreads and the cover that use them. Empty memories will be {"hidden"}. The photos stay in All photos.</p>
      </>}
      {action === "trash" && <>
        <p>These photos will be removed from your library and books. Empty memories will leave the affected books. For 30 days you can restore the photos to your library from Recently removed.</p>
      </>}
      {(action === "remove" || action === "trash") && <>
        {removal === undefined && <small role="status">Checking affected books…</small>}
        {removal === null && <div className="photo-actions"><small>Couldn’t check affected books.</small><button type="button" className="quiet" onClick={() => setImpactAttempt((value) => value + 1)}>Retry</button></div>}
        {!!removal?.books.length && <ul className="removal-impact">{removal.books.map((book, index) => <li key={index}>
          <strong>{book.book}</strong>
          {book.cover && <small>Cover photo will be reset</small>}
          {!!book.memories.length && <small>Memories affected · {book.memories.join(", ")}</small>}
          {!!book.empty.length && <small>Memories {"hidden"} · {book.empty.join(", ")}</small>}
        </li>)}</ul>}
        <button disabled={busy || !removal} onClick={() => void apply(action, { ...(action === "remove" ? { project } : {}), impactKey: removal?.key })}>
          {action === "trash" ? "Remove selected photos" : `Remove ${selectionCount} ${selectionCount === 1 ? "photo" : "photos"} from this book`}
        </button>
      </>}
      {action === "reassess" && <>
        <p>7book will assess these photos again. Previous assessments stay visible until the new ones are ready. This uses no photo credits.</p>
        <button disabled={busy} onClick={() => void apply("reassess", { project })}>Reassess {selectionCount} {selectionCount === 1 ? "photo" : "photos"}</button>
      </>}
      {(action === "date" || action === "place") && <p>{selectionCount} {selectionCount === 1 ? "photo" : "photos"} {project && !reuse ? "in this book" : "in your library"}</p>}
      {action === "date" && <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const day = String(values.get("day") ?? "");
        void apply("correct", { fields: { day } });
      }}><label>Capture day<input name="day" type="date" required /></label>

        <button disabled={busy}>Save date</button></form>}
      {action === "place" && <PlacePicker focusSearch save={(value) => void apply("correct", { fields: {
        placeLabel: value.placeLabel, latitude: value.latitude ?? null, longitude: value.longitude ?? null,
        googlePlaceId: value.googlePlaceId ?? null, canonicalPlaceId: value.canonicalPlaceId, placeDetails: value.placeDetails,
      } })} />}
      {actionError && <p role="alert">{actionError}</p>}
      <button className="quiet" disabled={busy} onClick={closeAction}>Cancel</button>
    </div>}
    {!project && <details onToggle={(event) => { if (event.currentTarget.open) void loadRemoved(); }}>
      <summary>Recently removed</summary>
      {!removed ? <p>Loading removed photos…</p> : removed.length ? <ul className="activity-list">
        {removed.map((item) => <li className="photo-actions" key={item.id}>
          <span>{item.count} {item.count === 1 ? "photo" : "photos"} · {formatDate.format(new Date(item.removed_at))}</span>
          <button type="button" className="quiet" disabled={busy} onClick={() => void restoreRemoved(item.id)}>Restore photos</button>
        </li>)}
      </ul> : <p>No recently removed photos.</p>}
    </details>}
    {selectedPhoto && <PhotoLightbox asset={selectedPhoto.id} available={selectedPhoto.thumbnail} returnFocus={lightboxOpener.current}
      onLocate={(url) => { saveReturn(); router.push(url); }}
      occurrences={occurrences ? occurrences[selectedPhoto.id] ?? [] : undefined}
      score={selectedPhoto.score} date={selectedPhoto.day} place={selectedPhoto.place} project={reuse ? undefined : project} initialPanel={reviewing ? "info" : undefined}
      label="Photo" close={closeInspector}
      onCorrection={(change) => { setUndo({ op: "undoCorrection", change }); setNotice("Photo details saved."); }}
      onRemoved={(change, book) => {
        setUndo(change ? book ? { op: "undoBookRemoval", project: book, change } : { op: "undoTrash", change } : null);
        setNotice(book ? "Photo removed from the book." : "Photo moved out of your library.");
        void refresh();
      }}
      previous={inspectedIndex > 0 ? () => openPhoto(visibleIds[inspectedIndex - 1]) : undefined}
      next={inspectedIndex >= 0 && inspectedIndex < visibleIds.length - 1 ? () => openPhoto(visibleIds[inspectedIndex + 1]) : undefined}
      progress={<ul className="activity-list">{selectedPhoto.steps.map((step) => <li key={step.label}>{step.label} · {stageText[step.state]}</li>)}</ul>}
      actions={selectedPhoto.stackSize > 1 && <button className="icon-button" type="button" aria-label="Similar shots" title="Similar shots"
        aria-expanded={stackOpen} onClick={() => setStackOpen(!stackOpen)}><Layers size={20} /></button>}>
      {stackOpen && <div className="lightbox-info" aria-label="Similar shots">
        <PhotoStrip>{searchPhotos.filter((photo) => photo.stack === selectedPhoto.stack && photo.member === selectedPhoto.member).map((photo) =>
          <button key={photo.id} className="suggestion-photo" aria-label={"View photo · " + dayLabel(photo.day)} aria-pressed={photo.id === selectedPhoto.id}
            onClick={() => setInspecting(photo.id)}>
            <img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" />
          </button>)}</PhotoStrip>
      </div>}
    </PhotoLightbox>}
    {inspecting && !selectedPhoto && <PhotoLightbox asset={inspecting} label="Photo" project={reuse ? undefined : project}
      occurrences={occurrences ? occurrences[inspecting] ?? [] : undefined} onLocate={(url) => { saveReturn(); router.push(url); }} close={closeInspector} />}
  </section>;
}
