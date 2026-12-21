"use client";

import Link from "next/link";
import { BookPlus, CalendarDays, Check, CircleDashed, ImageOff, Layers, ListFilter, MapPin, Minus, Share2, Star, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { emptySelection, selectedIds, toggleGroup, toggleSelection } from "@7book/selection/ranges";
import type { GalleryPhoto, readAccountGallery } from "@7book/domain/account-gallery";
import type { photoRemovalImpact } from "@7book/domain/photo-removal";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { PlacePicker } from "./PlacePicker";
import { savePhotoPlacement } from "./place-command-client";
import { UploadBatchProgress } from "./UploadBatchProgress";
import { PhotoLightbox } from "./PhotoLightbox";
import { PhotoScore } from "./PhotoScore";
import { PhotoAccessControls } from "./PhotoAccessControls";
import { PhotoMap, type PhotoMapTarget } from "./PhotoMap";
import { PhotoSearch, type PhotoMatches } from "./PhotoSearch";
import { SimilarityView } from "./SimilarityView";
import { layoutGallery, type GalleryGrouping } from "./gallery-layout";
import { useProjectPhotoCount } from "./ProjectPhotoCount";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";
import "./gallery-groups.css";

type Book = { id: string; title: string; pipeline_version?: number };
type Gallery = Awaited<ReturnType<typeof readAccountGallery>>;
const stageText = { done: "Ready", running: "In progress", pending: "Waiting", failed: "Could not finish",
  retrying: "Will try again", waiting: "Awaiting preparation", previous: "Earlier rating", blocked: "Will try again", canceled: "Canceled" };
export const photoDragType = "application/x-7book-photos";
const formatDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const dayLabel = (day: string | null) => day ? formatDate.format(new Date(day + "T12:00:00Z")) : "Date unknown";

export async function libraryMutation(data: unknown) {
  const response = await fetch("/api/library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.message ?? "Could not save your photo changes.");
  return result;
}

export function PhotoGallery({ initial, project, reuse = false, conversionDraft = false, books = [], assign, onPhotoDrag, consumed, headerAction, initialPhoto, initialDay, initialMap, uploadTimezone, placeScope }: {
  initial: Gallery; project?: string; reuse?: boolean; books?: Book[]; initialPhoto?: string;
  initialDay?: string; initialMap?: PhotoMapTarget; placeScope?: string;
  assign?: (assets: string[]) => Promise<boolean>;
  onPhotoDrag?: (dragging: { ids: string[]; lead: string } | null) => void;
  consumed?: string[];
  headerAction?: ReactNode;
  uploadTimezone?: string;
  conversionDraft?: boolean;
}) {
  const formatUpload = useMemo(() => new Intl.DateTimeFormat("en-AU", {
    dateStyle: "medium", timeStyle: "short", timeZone: uploadTimezone ?? "UTC",
  }), [uploadTimezone]);
  const [gallery, setGallery] = useState(initial);
  const v2 = gallery.pipelineVersion === 2;
  const batchRequests = useRef(new Map<string, string>());
  const [attachBatch, setAttachBatch] = useState<string | null>(null);
  const batchOpener = useRef<HTMLButtonElement | null>(null);
  const [selection, setSelection] = useState(emptySelection);
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("default");
  const [groupBy, setGroupBy] = useState<GalleryGrouping | null>(null);
  const [similarPhotos, setSimilarPhotos] = useState<string[] | null>(null);
  const [mapTarget, setMapTarget] = useState(initialMap);
  const [visibleOnMap, setVisibleOnMap] = useState<string[] | null>(null);
  const [day, setDay] = useState("");
  const [membership, setMembership] = useState("");
  const [matches, setMatches] = useState<PhotoMatches | null>(null);
  const [targetBook, setTargetBook] = useState(project ?? "");
  const [action, setAction] = useState<"attach" | "date" | "place" | "remove" | "trash" | "reassess" | "share" | null>(null);
  const [removal, setRemoval] = useState<Awaited<ReturnType<typeof photoRemovalImpact>> | null>();
  const [inspecting, setInspecting] = useState<string | null>(initialPhoto ?? null);
  useEffect(() => { setInspecting(initialPhoto ?? null); }, [initialPhoto]);
  const [reviewing, setReviewing] = useState(false);
  const [stackOpen, setStackOpen] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [width, setWidth] = useState(280);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<{ id: string; count: number; removed_at: string }[] | null>(null);
  const [undo, setUndo] = useState<{ op: "undoAttach"; project: string; assets: string[]; revision: number }
    | { op: "undoCorrection" | "undoTrash"; change: string } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const photoButtons = useRef(new Map<string, HTMLButtonElement>());
  const rangeOrigin = useRef<string>(null);
  const lightboxOpener = useRef<HTMLButtonElement | null>(null);
  const actionOpener = useRef<HTMLButtonElement | null>(null);
  const actionPanel = useRef<HTMLDivElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const longPressed = useRef(false);
  const countUpdate = useProjectPhotoCount()?.update;
  const fetchSeq = useRef(0);
  const previousPhotos = useRef(new Set(initial.photos.map(({ id }) => id)));
  const query = useMemo(() => new URLSearchParams({ ...(project ? { project } : {}), ...(reuse ? { reuse: "1" } : {}), ...(placeScope ? { place: placeScope } : {}) }), [project, reuse, placeScope]);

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
    const sync = () => { if (!document.hidden) void refresh(cancel.signal); };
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
  }, [query]);
  useEffect(() => { setGallery((current) => (initial.revision ?? 0) >= (current.revision ?? 0) ? initial : current); }, [initial]);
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
      body: JSON.stringify({ op: "removalImpact", project: action === "remove" ? project : undefined, assets: [...allSelected] }) })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const impact = await response.json();
        if (!controller.signal.aborted) setRemoval(impact);
      }).catch(() => { if (!controller.signal.aborted) setRemoval(null); });
    return () => controller.abort();
  }, [action, allSelected, project]);
  const selecting = allSelected.size > 0;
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
    if (selecting) actionPanel.current?.focus({ preventScroll: true });
    else setAction(null);
  }, [action, selecting]);
  const searchPhotos = matches?.gallery?.photos ?? gallery.photos;
  const filtered = useMemo(() => {
    const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
    const found = searchPhotos.filter((photo) => (!ranks || ranks.has(photo.id)) && (!day || photo.day === day)
    && (!membership || photo.projects.includes(membership))
    && (filter === "all" || filter === "selected" && allSelected.has(photo.id) || filter === "unpicked" && !photo.keeper
      || filter === "review" && (photo.needsDate || photo.needsPlace || photo.conflict)
      || filter === "missing-date" && photo.needsDate
      || filter === "missing-place" && (v2 ? photo.state === "ready" && (photo.needsPlace || photo.needsDate) : photo.missingPlaceName ?? photo.needsPlace)
      || filter === "missing-coordinates" && (photo.missingCoordinates ?? photo.needsPlace)
      || filter === "assessed" && photo.score != null || filter === "unassessed" && photo.score == null
      || filter === "picked" && photo.keeper
      || filter === "in-book" && photo.projects.length > 0
      || filter === "outside-books" && photo.projects.length === 0
      || filter === "processing" && photo.steps.some((step) => ["running", "pending", "retrying", "blocked"].includes(step.state))
      || filter === "standouts" && (photo.score ?? 0) >= 80));
    return found.sort((a, b) => {
      if (sort === "fewest-people") return (a.peopleCount ?? 501) - (b.peopleCount ?? 501);
      if (sort === "most-people") return (b.peopleCount ?? -1) - (a.peopleCount ?? -1);
      if (sort === "highest-score") return (b.score ?? -1) - (a.score ?? -1);
      if (sort === "lowest-score") return (a.score ?? 101) - (b.score ?? 101);
      return matches?.visual && ranks ? ranks.get(a.id)! - ranks.get(b.id)! : 0;
    });
  }, [searchPhotos, matches, day, membership, filter, allSelected, sort, v2]);
  const uploadReviews = gallery.uploadReviews ?? [];
  const hasUploads = (!project || reuse) && (uploadReviews.length > 0 || gallery.photos.some((photo) => photo.upload));
  const grouping = matches?.visual ? "matches" : groupBy === "upload" && !hasUploads ? "date"
    : groupBy ?? (hasUploads && !project ? "upload" : "date");
  const geographic = useMemo(() => {
    if (!visibleOnMap) return filtered;
    const mapped = new Set(visibleOnMap);
    return filtered.filter(({ id }) => mapped.has(id));
  }, [filtered, visibleOnMap]);
  const similarityAssets = useMemo(() => geographic.map((photo) => photo.id), [geographic]);
  const visible = useMemo(() => {
    if (!similarPhotos) return geographic;
    const nearby = new Set(similarPhotos);
    return geographic.filter(({ id }) => nearby.has(id));
  }, [geographic, similarPhotos]);
  const groups = useMemo(() => layoutGallery(visible, width, grouping, books, membership || project),
    [visible, width, grouping, books, membership, project]);
  async function makeBatchBook(batch: string, title: string) {
    if (busy) return;
    const requestKey = batchRequests.current.get(batch) ?? crypto.randomUUID();
    batchRequests.current.set(batch, requestKey);
    setBusy(true);
    setError("");
    try {
      const result = await libraryMutation({ op: "makeBookFromBatch", batches: [batch], title: title.slice(0, 100), requestKey });
      window.location.assign("/projects/" + result.project + "?view=memories");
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
    const available = books.filter((book) => book.pipeline_version === 2);
    if (project || placeScope || !gallery.batchBooks && !available.length) return null;
    return <div className="photo-actions batch-book-actions">
      {gallery.batchBooks && <button type="button" className="quiet" disabled={busy || pending} onClick={() => void makeBatchBook(batch, title)}>Make book from batch</button>}
      {!!available.length && <button type="button" className="quiet" disabled={busy || pending} aria-expanded={attachBatch === batch}
        onClick={(event) => { batchOpener.current = event.currentTarget; setAttachBatch(attachBatch === batch ? null : batch); }}>Add batch to book</button>}
      {attachBatch === batch && <div className="photo-actions" aria-label="Choose a book for this batch">
        {available.map((book) => <button key={book.id} type="button" className="quiet" disabled={busy} onClick={() => void addBatch(batch, book)}>{book.title}</button>)}
      </div>}
    </div>;
  }
  const visibleTiles = useMemo(() => groups.flatMap((group) => group.photos.map(({ id }) => ({ id, key: group.key + ":" + id }))), [groups]);
  const visibleIds = useMemo(() => [...new Set(visibleTiles.map(({ id }) => id))], [visibleTiles]);
  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const hidden = [...allSelected].filter((id) => !visibleSet.has(id)).length;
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

  function openPhoto(id: string, review = false) { setInspecting(id); setStackOpen(false); setReviewing(review); }
  function rangeKeys(first: string, last = first) {
    const origin = visibleTiles.findIndex(({ key }) => key === rangeOrigin.current);
    if (origin < 0) return null;
    const start = visibleTiles.findIndex(({ key }) => key === first);
    const end = visibleTiles.findIndex(({ key }) => key === last);
    return new Set(visibleTiles.slice(Math.min(origin, start), Math.max(origin, end) + 1).map(({ id }) => id));
  }
  function toggle(id: string, tile: string, extend = false) {
    if (busy || action) return;
    const range = extend ? rangeKeys(tile) : null;
    if (range) setSelection((current) => ({ ...current, range }));
    else {
      rangeOrigin.current = tile;
      setSelection((current) => toggleSelection(current, id));
    }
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
    setActionError("");
    setAction(next);
  }
  function closeAction() {
    if (busy) return;
    setAction(null);
    actionOpener.current?.focus({ preventScroll: true });
  }
  function clear(restoreFocus = false) {
    if (restoreFocus) {
      const anchor = rangeOrigin.current && photoButtons.current.get(rangeOrigin.current);
      (anchor || filterButton.current)?.focus({ preventScroll: true });
    }
    setSelection(emptySelection());
    rangeOrigin.current = null;
    setAction(null);
  }
  function closeInspector() {
    setInspecting(null);
    const url = new URL(window.location.href);
    if (!url.searchParams.has("photo")) return;
    url.searchParams.delete("photo");
    window.history.replaceState(window.history.state, "", url);
  }

  async function apply(op: string, extras: Record<string, unknown>, ids = [...allSelected]) {
    if (!ids.length || busy) return;
    if (op !== "attach" && op !== "reassess" && ids.length > 500) { setActionError("Choose up to 500 photos for one change."); return; }
    setBusy(true);
    setError("");
    setActionError("");
    try {
      const response = op === "correct" && v2 ? await savePhotoPlacement(reuse ? undefined : project, ids, extras.fields as Record<string, unknown>,
        Object.fromEntries(searchPhotos.filter((photo) => ids.includes(photo.id)).map((photo) => [photo.id, photo.placementRevision ?? null])),
        project && !reuse ? gallery.revision : undefined)
        : await libraryMutation({ op, assets: ids, ...(op === "correct" && project && !reuse ? { project } : {}), ...extras });
      if (op === "attach" && Array.isArray(response.assets) && response.assets.length && typeof response.revision === "number") {
        setUndo({ op: "undoAttach", project: String(extras.project), assets: response.assets, revision: response.revision });
      } else if (op === "correct" && typeof response.change === "string") {
        setUndo({ op: "undoCorrection", change: response.change });
      } else if (op === "trash" && typeof response.change === "string") {
        setUndo({ op: "undoTrash", change: response.change });
      } else setUndo(null);
      setNotice(op === "attach" ? response.assets?.length ? "Photos added to the book." : "These photos are already in this book."
        : op === "remove" ? "Photos removed from this book."
        : op === "reassess" ? `${Number(response.queued)} queued for a new assessment.${Number(response.skipped) ? ` ${Number(response.skipped)} unavailable or already waiting.` : ""}`
        : op === "trash" ? "Photos moved out of your library." : "Photo details saved.");
      if (op === "remove" || op === "trash" || reuse) {
        filterButton.current?.focus({ preventScroll: true });
        clear();
      } else clear(true);
      setInspecting(null);
      if (op === "reassess") window.dispatchEvent(new Event("7book-photo-activity"));
      await refresh();
      if (op === "trash" && removed) await loadRemoved();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Could not save the change.");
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

  return <section className={`workspace-section wave-gallery${selecting ? " is-selecting" : ""}`} aria-label={reuse ? "Choose reusable photos" : "Photos"}
    onKeyDown={(event) => {
      if (inspecting || event.defaultPrevented || event.key !== "Escape" || busy) return;
      if (action) { event.stopPropagation(); closeAction(); }
      else if (selecting && !["INPUT", "TEXTAREA", "SELECT"].includes((event.target as HTMLElement).tagName)) {
        event.stopPropagation(); clear(Boolean((event.target as HTMLElement).closest(".gallery-selection-bar")));
      }
    }}>
    <div className="section-heading"><h2>{reuse ? "Choose from your photos" : project ? "Photos in this book" : "Photo library"}</h2>
      <div className="photo-actions">
        {(gallery.total > 0 || hasUploads) && !matches?.visual && (!reuse || hasUploads) && <select className="gallery-grouping" aria-label="Group photos by" value={grouping}
          onChange={(event) => setGroupBy(event.target.value as GalleryGrouping)}>
          {hasUploads && <option value="upload">Upload batch</option>}<option value="date">Capture date</option>
          {!reuse && <>{!project && <option value="book">Photo book</option>}
            <option value="place">Place</option><option value="memory">Memory</option><option value="all">All together</option></>}
        </select>}
        <button ref={filterButton} className="icon-button" type="button" aria-label="Filter photos" title="Filter photos" aria-expanded={showFilters} onClick={() => setShowFilters(!showFilters)}><ListFilter size={18} /></button>
        {headerAction}
      </div>
    </div>
    {gallery.total > 0 && <PhotoSearch project={project} reuse={reuse} details={gallery.truncated} version={gallery.revision}
      visibleCount={matches ? visible.length : undefined} onChange={setMatches} initialDay={initialDay} onBrowse={reuse ? undefined : setMapTarget} />}
    {showFilters && <div className="photo-actions gallery-filters">
      <label>Show <select aria-label="Filter by photo details" value={filter} onChange={(event) => setFilter(event.target.value)}>
        <option value="all">All photos</option>{!v2 && <option value="review">Needs a date or place</option>}<option value="processing">Processing</option>
        <option value="missing-date">Missing capture date</option><option value="missing-place">{v2 ? "Unplaced" : "Missing place name"}</option>
        <option value="missing-coordinates">Missing map coordinates</option>
        <option value="assessed">Has an assessment</option><option value="unassessed">No assessment</option><option value="picked">Top picks</option>
        {!project && <><option value="in-book">In a photo book</option><option value="outside-books">Outside every photo book</option></>}
        <option value="selected">My current selection</option><option value="unpicked">Not in a spread</option><option value="standouts">Standouts</option>
      </select></label>
      <label>Sort <select aria-label="Sort photos" value={sort} onChange={(event) => {
        setSort(event.target.value);
        if (!reuse) setGroupBy(event.target.value === "default" ? null : "all");
      }}>
        <option value="default">Default order</option>
        <option value="fewest-people">Fewest people</option><option value="most-people">Most people</option>
        <option value="highest-score">Highest assessment score</option><option value="lowest-score">Lowest assessment score</option>
      </select></label>
      <label>Date <input aria-label="Filter by date" type="date" value={day} onChange={(event) => setDay(event.target.value)} /></label>
      {!project && books.length > 0 && <label>Book <select value={membership} onChange={(event) => setMembership(event.target.value)}>
        <option value="">All books</option>{books.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}
      </select></label>}
    </div>}
    {(matches ? matches.gallery?.truncated : gallery.truncated) && <p>Showing up to {galleryPhotoLimit.toLocaleString("en-AU")} photos.</p>}
    {notice && <p role="status">{notice} {undo && <button className="quiet" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        await libraryMutation(undo);
        setNotice(undo.op === "undoAttach" ? "Added photos removed from the book." : undo.op === "undoTrash" ? "Photos restored to your library."
          : "Previous photo details restored.");
        setUndo(null);
        await Promise.all([refresh(), undo.op === "undoTrash" && removed ? loadRemoved() : null]);
      }
      catch (error) { setError(error instanceof Error ? error.message : "The book changed."); }
      finally { setBusy(false); }
    }}>{undo.op === "undoTrash" ? "Restore to library" : "Undo"}</button>}</p>}
    {error && <p role="alert">{error}</p>}
    <div className="photo-view-tools">
      {!reuse && <PhotoMap project={project} assets={filtered.map(({ id }) => id)}
        target={mapTarget} onVisible={setVisibleOnMap}
        openPhoto={(id, opener) => { lightboxOpener.current = opener; openPhoto(id); }} />}
      <SimilarityView assets={similarityAssets} photos={geographic} areaFiltered={Boolean(visibleOnMap)} inBook={Boolean(project && !reuse)}
        onFilter={setSimilarPhotos} openPhoto={(id, opener) => { lightboxOpener.current = opener; openPhoto(id); }} />
    </div>
    {visibleOnMap && <p role="status">{visible.length} {visible.length === 1 ? "photo" : "photos"} in this map area</p>}
    {!placeScope && uploadReviews.filter((entry) => entry.pending || entry.preparing || entry.failed || entry.progress?.processing?.active
      || (grouping === "upload" && !gallery.photos.some((photo) => photo.upload?.id === entry.id))).map((entry) =>
      <div key={entry.id} className="gallery-review-upload">
        <div><strong>{entry.name}</strong><time dateTime={new Date(entry.created_at).toISOString()}>{formatUpload.format(new Date(entry.created_at))}</time></div>
        <Link href={"/reports?batch=" + entry.id}>{entry.pending ? "Review processing" : entry.preparing ? "View progress" : entry.progress?.processing?.active ? "View processing" : entry.failed ? "View upload issue" : "Upload details"}</Link>
        {batchActions(entry.id, entry.name, Boolean(entry.pending))}
        <UploadBatchProgress progress={entry.progress} pending={entry.pending} />
      </div>)}
    {visible.length ? <div ref={scroll} className="gallery-photos" aria-label="Photo grid">
      {groups.map((group) => {
        const upload = grouping === "upload" ? group.upload : null;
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
        const reservedHeight = (upload ? 58 : 44) + group.rows.reduce((sum, row) => sum + row.height + 6, 0);
        return <section key={group.key} className={grouping === "upload" ? "gallery-group gallery-upload-group" : "gallery-group"} data-gallery-group={group.key}
          style={{ width: group.width, contentVisibility: visible.length <= 200 ? "visible" : undefined, containIntrinsicBlockSize: 'auto ' + reservedHeight + 'px' }} aria-label={groupLabel}>
          <div className="gallery-day">
            <button className="check-circle group-check" type="button" role="checkbox" aria-checked={mixed ? "mixed" : checked}
              aria-label={(checked ? "Deselect " : "Select ") + groupLabel + " photos"} title={(checked ? "Deselect " : "Select ") + groupLabel + " photos"}
              onClick={(event) => {
                if (busy || action) return;
                const end = group.key + ":" + ids.at(-1);
                const range = event.shiftKey ? rangeKeys(group.key + ":" + ids[0], end) : null;
                if (range) setSelection((current) => ({ ...current, range }));
                else {
                  rangeOrigin.current = end;
                  setSelection((current) => toggleGroup(current, ids));
                }
              }}>
              {mixed ? <Minus size={16} /> : <Check size={16} />}
            </button>
            {grouping !== "upload" ? <h3>{label}</h3> : <div className="gallery-upload-heading">
              <h3 title={groupLabel}>{label}</h3>
              {upload && <time dateTime={upload.at}>{uploadedAt}</time>}
              {upload?.approved &&
                <Link href={"/reports?batch=" + upload.id}>Upload details</Link>}
              {upload && !uploadReviews.some((entry) => entry.id === upload.id && (entry.pending || entry.preparing || entry.failed || entry.progress?.processing?.active)) && batchActions(upload.id, label)}
            </div>}
          </div>
          {group.rows.map(({ height, tiles }) => <div key={tiles[0].photo.id} className="gallery-row" style={{ height }}>
            {tiles.map(({ photo, width }) => {
              const tile = group.key + ":" + photo.id;
              const selected = allSelected.has(photo.id);
              const status = photo.steps.find((step) => ["failed", "blocked", "running", "retrying", "pending"].includes(step.state));
              return <div className={selected ? "wave-tile chosen" : "wave-tile"} key={photo.id} style={{ width }} data-gallery-photo={photo.id}>
                <button type="button" className="tile-image" ref={(button) => { if (button) photoButtons.current.set(tile, button); else photoButtons.current.delete(tile); }}
                  draggable={Boolean(onPhotoDrag && photo.state === "ready")} aria-label={"Photo · " + dayLabel(photo.day)}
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
                  onDragStart={(event) => {
                    if (!onPhotoDrag) return;
                    const ids = selected ? visible.filter((item) => allSelected.has(item.id) && item.state === "ready").map((item) => item.id) : [photo.id];
                    if (ids.length > 500) { event.preventDefault(); setError("Choose up to 500 photos for one drag."); return; }
                    event.dataTransfer.effectAllowed = "copy";
                    event.dataTransfer.setData(photoDragType, JSON.stringify(ids));
                    onPhotoDrag({ ids, lead: photo.id });
                  }} onDragEnd={() => onPhotoDrag?.(null)}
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
                      if (range) setSelection((current) => ({ ...current, range, anchor: current.anchor ?? photo.id }));
                    }
                    photoButtons.current.get(target)?.focus();
                  }}>
                  {photo.thumbnail ? <img src={`/api/photos/${photo.id}/thumbnail`} alt="" draggable={false} loading="lazy" decoding="async" /> : <ImageOff aria-hidden="true" />}
                  {photo.keeper && <span className="tile-keeper tile-badge" role="img" aria-label="Picked for the book" title="Picked for the book"><Star size={15} /></span>}
                  {photo.stackSize > 1 && <span className="tile-stack tile-badge" role="img" aria-label={photo.stackSize + " similar shots"}><Layers size={15} />{photo.stackSize}</span>}
                  {status && <span className="tile-progress tile-badge" role="img" aria-label={status.label + " · " + stageText[status.state]}
                    title={status.label + " · " + stageText[status.state]}><CircleDashed size={16} /></span>}
                </button>
                <PhotoScore score={photo.score} />
                <button className="check-circle tile-select" type="button" aria-label={selected ? "Deselect photo" : "Select photo"} aria-pressed={selected}
                  title={selected ? "Deselect photo" : "Select photo"} onClick={(event) => toggle(photo.id, tile, event.shiftKey)}><Check size={16} /></button>
                {(photo.needsDate || photo.needsPlace || photo.conflict) && <button className="tile-review" type="button"
                  aria-label="Review this photo’s date or place" title="Review date or place" onClick={(event) => {
                    lightboxOpener.current = event.currentTarget; openPhoto(photo.id, true);
                  }} />}
              </div>;
            })}
          </div>)}
        </section>;
      })}
    </div> : <p>{gallery.photos.length ? "No photos match these filters." : reuse ? "There are no other photos to add." : "Photos appear here after you add them."}</p>}
    {allSelected.size > 0 && <div className="gallery-selection-bar" role="toolbar" aria-label="Selected photo actions">
      <strong aria-live="polite">{allSelected.size} selected{hidden > 0 && ` · ${hidden} hidden by filters`}</strong>
      <button className="icon-button" type="button" aria-label="Clear selection" title="Clear selection" disabled={busy} onClick={() => clear(true)}><X size={18} /></button>
      {assign ? <button className="icon-button" type="button" aria-label="Add to memory" title="Add to memory" onClick={() => void assignSelected()}><BookPlus size={20} /></button>
        : (!project || reuse) && <button className="icon-button" type="button" aria-label="Add to book" title="Add to book" disabled={busy} onClick={(event) => openAction("attach", event)}><BookPlus size={20} /></button>}
      {project && !reuse && !conversionDraft && <button className="icon-button" type="button" aria-label="Remove from book" title="Remove from book" disabled={busy} onClick={(event) => openAction("remove", event)}><Trash2 size={19} /></button>}
      {!project && <button className="icon-button" type="button" aria-label="Remove from library" title="Remove from library" disabled={busy} onClick={(event) => openAction("trash", event)}><Trash2 size={19} /></button>}
      {!reuse && <button className="icon-button" type="button" aria-label="Share selected photos" title="Share selected photos" disabled={busy}
        onClick={(event) => openAction("share", event)}><Share2 size={18} /></button>}
      <button className="icon-button" type="button" aria-label="Set date" title="Set date" disabled={busy} onClick={(event) => openAction("date", event)}><CalendarDays size={20} /></button>
      <button className="icon-button" type="button" aria-label="Set place" title="Set place" disabled={busy} onClick={(event) => openAction("place", event)}><MapPin size={20} /></button>
      {!reuse && !conversionDraft && <button className="quiet" type="button" disabled={busy} onClick={(event) => openAction("reassess", event)}>Reassess photos</button>}
      {assign && hidden > 0 && <small>Dragging includes visible selected photos.</small>}
    </div>}
    {action && selecting && <div ref={actionPanel} tabIndex={-1} className="panel gallery-action" role="dialog" aria-label="Change selected photos">
      {hidden > 0 && <p>This applies to all {allSelected.size} selected photos, including {hidden} hidden by filters.</p>}
      {action === "share" && <PhotoAccessControls selection={[...allSelected]} />}
      {action === "attach" && <>
        {!project && <div className="photo-actions">{books.map((book) => <button className="quiet" key={book.id} aria-pressed={targetBook === book.id}
          onClick={() => setTargetBook(book.id)}>{book.title}</button>)}</div>}
        {!project && books.length === 0 && <p><Link href="/">Make a book</Link> to add these photos.</p>}
        <button disabled={busy || !targetBook} onClick={() => void apply("attach", { project: targetBook })}>Add {allSelected.size} {allSelected.size === 1 ? "photo" : "photos"}</button>
      </>}
      {action === "remove" && <>
        <p>These photos will leave this book, including any spreads and the cover that use them. Empty memories will be {v2 ? "hidden" : "deleted"}. The photos stay in All photos.</p>
      </>}
      {action === "trash" && <>
        <p>These photos will be removed from your library and books. Empty memories will leave the affected books. For 30 days you can restore the photos to your library from Recently removed.</p>
      </>}
      {(action === "remove" || action === "trash") && <>
        {removal === undefined && <small role="status">Checking affected books…</small>}
        {removal === null && <small>Book details are temporarily unavailable.</small>}
        {!!removal?.books.length && <ul className="removal-impact">{removal.books.map((book, index) => <li key={index}>
          <strong>{book.book}</strong>
          {book.cover && <small>Cover photo will be reset</small>}
          {!!book.memories.length && <small>Memories affected · {book.memories.join(", ")}</small>}
          {!!book.empty.length && <small>Memories {book.pipelineVersion === 2 ? "hidden" : "deleted"} · {book.empty.join(", ")}</small>}
        </li>)}</ul>}
        <button disabled={busy || removal === undefined} onClick={() => void apply(action, action === "remove" ? { project } : {})}>
          {action === "trash" ? "Remove selected photos" : `Remove ${allSelected.size} ${allSelected.size === 1 ? "photo" : "photos"} from this book`}
        </button>
      </>}
      {action === "reassess" && <>
        <p>7book will assess these photos again. Previous assessments stay visible until the new ones are ready. This uses no photo credits.</p>
        <button disabled={busy} onClick={() => void apply("reassess", { project })}>Reassess {allSelected.size} {allSelected.size === 1 ? "photo" : "photos"}</button>
      </>}
      {(action === "date" || action === "place") && <p>{allSelected.size} {allSelected.size === 1 ? "photo" : "photos"} {project && !reuse ? "in this book" : "in your library"}</p>}
      {action === "date" && <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const start = String(values.get("day") ?? "");
        const end = String(values.get("end") ?? "");
        if (end && end < start) { setActionError("Choose an end day on or after the first day."); return; }
        void apply("correct", { fields: end && end !== start ? { dateRange: { start, end } } : { day: start } });
      }}><label>Capture day<input name="day" type="date" required /></label>
        {!v2 && <label>End day (optional)<input name="end" type="date" /></label>}
        <button disabled={busy}>Save dates</button></form>}
      {action === "place" && <PlacePicker canonical={v2} focusSearch save={(value) => void apply("correct", { fields: {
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
      score={selectedPhoto.score} date={selectedPhoto.day} place={selectedPhoto.place} project={reuse ? undefined : project} initialPanel={reviewing ? "info" : undefined}
      label="Photo" close={closeInspector}
      onCorrection={(change) => { setUndo({ op: "undoCorrection", change }); setNotice("Photo details saved."); }}
      onRemoved={(change) => {
        setUndo(change ? { op: "undoTrash", change } : null);
        setNotice(change ? "Photo deleted from your library." : "Photo removed from the book.");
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
    {inspecting === initialPhoto && initialPhoto && !selectedPhoto && <PhotoLightbox asset={initialPhoto} label="Photo" project={project} close={closeInspector} />}
  </section>;
}
