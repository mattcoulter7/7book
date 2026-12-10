"use client";

import Link from "next/link";
import { CalendarDays, Check, ImageOff, MapPin, ScanEye } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { emptySelection, extendSelection, selectedIds, toggleGroup, toggleSelection } from "@7book/selection/ranges";
import type { GalleryPhoto, inspectAsset, readAccountGallery } from "@7book/domain/account-gallery";
import { PlacePicker } from "./PlacePicker";

type Book = { id: string; title: string };
type Gallery = Awaited<ReturnType<typeof readAccountGallery>>;
type Inspector = Awaited<ReturnType<typeof inspectAsset>>;
const stageText = { done: "Ready", running: "In progress", pending: "Waiting", failed: "Needs attention",
  retrying: "Will try again", waiting: "Awaiting preparation", previous: "Earlier rating", blocked: "Temporarily unavailable" };
export const photoDragType = "application/x-7book-photos";
const formatDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const dayLabel = (day: string | null) => day ? formatDate.format(new Date(day + "T12:00:00Z")) : "Date unknown";

export async function libraryMutation(data: unknown) {
  const response = await fetch("/api/library", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? "Could not save your photo changes.");
  return result;
}

export function PhotoGallery({ initial, project, reuse = false, books = [] }: {
  initial: Gallery; project?: string; reuse?: boolean; books?: Book[];
}) {
  const [gallery, setGallery] = useState(initial);
  const [selection, setSelection] = useState(emptySelection);
  const [selecting, setSelecting] = useState(false);
  const [filter, setFilter] = useState("all");
  const [day, setDay] = useState("");
  const [membership, setMembership] = useState("");
  const [targetBook, setTargetBook] = useState(project ?? "");
  const [action, setAction] = useState<"attach" | "date" | "place" | "remove" | null>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [detail, setDetail] = useState<Inspector | null>(null);
  const [focus, setFocus] = useState("");
  const [width, setWidth] = useState(680);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<{ project: string; assets: string[]; revision: number } | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const photoButtons = useRef(new Map<string, HTMLButtonElement>());
  const query = useMemo(() => new URLSearchParams({ ...(project ? { project } : {}), ...(reuse ? { reuse: "1" } : {}) }), [project, reuse]);

  async function refresh(signal?: AbortSignal) {
    try {
      const response = await fetch("/api/library?" + query, { signal, cache: "no-store" });
      if (response.ok && !signal?.aborted) setGallery(await response.json());
    } catch {}
  }
  useEffect(() => {
    const cancel = new AbortController();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(cancel.signal); }, 6000);
    return () => { cancel.abort(); window.clearInterval(timer); };
  }, [query]);
  useEffect(() => { setGallery(initial); }, [initial]);
  useEffect(() => {
    if (!scroll.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(scroll.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!inspecting) return;
    const abort = new AbortController();
    setDetail(null);
    fetch("/api/library?asset=" + inspecting, { signal: abort.signal }).then(async (response) => {
      if (response.ok) setDetail(await response.json());
      else setError("Could not open this photo.");
    }).catch(() => {});
    return () => abort.abort();
  }, [inspecting]);

  const allSelected = useMemo(() => selectedIds(selection), [selection]);
  const visible = useMemo(() => gallery.photos.filter((photo) => (!day || photo.day === day)
    && (!membership || photo.projects.includes(membership))
    && (filter === "all" || filter === "selected" && allSelected.has(photo.id) || filter === "unpicked" && !photo.keeper
      || filter === "review" && (photo.needsDate || photo.needsPlace || photo.conflict)
      || filter === "processing" && photo.steps.some((step) => ["running", "pending", "retrying"].includes(step.state))
      || filter === "standouts" && (photo.score ?? 0) >= 80)), [gallery.photos, day, membership, filter, allSelected]);
  const visibleIds = useMemo(() => visible.map((photo) => photo.id), [visible]);
  const visibleSet = useMemo(() => new Set(visibleIds), [visibleIds]);
  const hidden = [...allSelected].filter((id) => !visibleSet.has(id)).length;
  const columns = Math.max(2, Math.floor(width / 150));
  const rows = useMemo(() => Array.from(Map.groupBy(visible, (photo) => photo.day)).flatMap(([group, photos]) => [
    { kind: "header" as const, day: group, ids: photos.map((photo) => photo.id) },
    ...Array.from({ length: Math.ceil(photos.length / columns) }, (_, index) => ({
      kind: "tiles" as const, day: group, photos: photos.slice(index * columns, (index + 1) * columns),
    })),
  ]), [visible, columns]);
  const height = Math.round(width / columns * .82);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroll.current,
    estimateSize: (index) => rows[index].kind === "header" ? 46 : height + 8, overscan: 4 });
  const virtualRows = virtual.getVirtualItems();
  const activeDay = rows[virtualRows.find((row) => row.end > (virtual.scrollOffset ?? 0))?.index ?? 0]?.day;
  const selectedPhoto = gallery.photos.find((photo) => photo.id === inspecting);

  function choose(photo: GalleryPhoto, event: MouseEvent<HTMLButtonElement>) {
    if (event.shiftKey) {
      setSelecting(true);
      setSelection((current) => extendSelection(current, visibleIds, photo.id));
    } else if (selecting || event.metaKey || event.ctrlKey) {
      setSelecting(true);
      setSelection((current) => toggleSelection(current, photo.id));
    } else {
      setFocus(photo.id);
      setInspecting(photo.id);
    }
  }

  function clear() { setSelection(emptySelection()); setSelecting(false); setAction(null); }
  function closeInspector() {
    const button = inspecting && photoButtons.current.get(inspecting);
    setInspecting(null);
    requestAnimationFrame(() => button && button.focus());
  }

  async function apply(op: string, extras: Record<string, unknown>, ids = [...allSelected]) {
    if (!ids.length) return;
    if (ids.length > 500) { setError("Choose up to 500 photos for one change."); return; }
    setBusy(true);
    setError("");
    try {
      const response = await libraryMutation({ op, assets: ids, ...extras });
      if (op === "attach" && Array.isArray(response.assets) && response.assets.length && typeof response.revision === "number") {
        setUndo({ project: String(extras.project), assets: response.assets, revision: response.revision });
      }
      setNotice(op === "attach" ? "Photos added to the book." : op === "remove" ? "Photos removed from this book." : "Photo details saved.");
      clear();
      setInspecting(null);
      await refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not save the change."); }
    finally { setBusy(false); }
  }

  return <section className="workspace-section wave-gallery" aria-label={reuse ? "Choose reusable photos" : "Photos"}
    onKeyDown={(event) => { if (event.key === "Escape" && !["INPUT", "TEXTAREA", "SELECT"].includes((event.target as HTMLElement).tagName)) {
      if (inspecting) closeInspector(); else clear();
    } }}>
    <div className="section-heading"><h2>{reuse ? "Choose from your photos" : project ? "Photos in this book" : "Photo library"}</h2>
      <button className="quiet" type="button" aria-pressed={selecting} onClick={() => selecting ? clear() : setSelecting(true)}>{selecting ? "Done selecting" : "Select"}</button>
    </div>
    <div className="photo-actions gallery-filters">
      <label>Show <select value={filter} onChange={(event) => setFilter(event.target.value)}>
        <option value="all">All photos</option><option value="review">Needs a date or place</option><option value="processing">Processing</option>
        <option value="selected">My current selection</option><option value="unpicked">Not in a spread</option><option value="standouts">Standouts</option>
      </select></label>
      <label>Date <input aria-label="Filter by date" type="date" value={day} onChange={(event) => setDay(event.target.value)} /></label>
      {!project && books.length > 0 && <label>Book <select value={membership} onChange={(event) => setMembership(event.target.value)}>
        <option value="">All books</option>{books.map((book) => <option key={book.id} value={book.id}>{book.title}</option>)}
      </select></label>}
      {selecting && visible.length > 0 && <button className="quiet" type="button" onClick={() => setSelection((current) => toggleGroup(current, visibleIds))}>
        {visibleIds.every((id) => allSelected.has(id)) ? "Clear displayed selection" : `Select ${visibleIds.length} matching photos`}</button>}
    </div>
    {gallery.truncated && <p>Showing up to 20,000 photos.</p>}
    {notice && <p role="status">{notice} {undo && <button className="quiet" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await libraryMutation({ op: "undoAttach", ...undo }); setUndo(null); setNotice("Added photos removed from the book."); await refresh(); }
      catch (error) { setError(error instanceof Error ? error.message : "The book changed."); }
      finally { setBusy(false); }
    }}>Undo</button>}</p>}
    {error && <p role="alert">{error}</p>}
    {visible.length > 0 ? <>
      <div className="gallery-scroll-label">{dayLabel(activeDay ?? null)}</div>
      <div ref={scroll} className="gallery-scroll" aria-label="Photo grid">
        <div style={{ height: virtual.getTotalSize(), position: "relative" }}>
          {virtualRows.map((item) => {
            const row = rows[item.index];
            const position = { transform: `translateY(${item.start}px)`, height: item.size };
            if (row.kind === "header") {
              const count = row.ids.filter((id) => allSelected.has(id)).length;
              return <div key={item.key} className="virtual-row gallery-day" style={position}>
                <h3>{dayLabel(row.day)}</h3>
                <button className="quiet" type="button" role="checkbox" aria-checked={count === 0 ? false : count === row.ids.length ? true : "mixed"}
                  onClick={() => { setSelecting(true); setSelection((current) => toggleGroup(current, row.ids)); }}>
                  {count ? `${count} of ${row.ids.length} selected` : `Select ${row.ids.length} photos`}
                </button>
              </div>;
            }
            return <div key={item.key} className="virtual-row gallery-tiles" style={{ ...position, gridTemplateColumns: `repeat(${columns}, minmax(0,1fr))` }}>
              {row.photos.map((photo) => {
                const checked = allSelected.has(photo.id);
                const done = photo.steps.filter((step) => step.state === "done" || step.state === "previous").length;
                const current = photo.steps.find((step) => step.state === "running");
                return <div className={checked ? "wave-tile chosen" : "wave-tile"} key={photo.id}>
                  <button type="button" className="tile-image" ref={(button) => { if (button) photoButtons.current.set(photo.id, button); else photoButtons.current.delete(photo.id); }}
                    draggable aria-label={`Photo · ${dayLabel(photo.day)}${checked ? " · selected" : ""}`}
                    aria-pressed={selecting ? checked : undefined} onClick={(event) => choose(photo, event)}
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = "copyMove";
                      event.dataTransfer.setData(photoDragType, JSON.stringify(checked ? [...allSelected] : [photo.id]));
                    }}
                    onKeyDown={(event) => {
                      if (event.key === " ") {
                        event.preventDefault(); setSelecting(true);
                        setSelection((current) => event.shiftKey ? extendSelection(current, visibleIds, photo.id) : toggleSelection(current, photo.id));
                      }
                      const spacing: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
                      if (!(event.key in spacing)) return;
                      event.preventDefault();
                      const index = visibleIds.indexOf(photo.id) + spacing[event.key];
                      const target = visibleIds[index];
                      if (!target) return;
                      if (event.shiftKey) { setSelecting(true); setSelection((current) => extendSelection(current.anchor ? current : toggleSelection(current, photo.id), visibleIds, target)); }
                      const next = rows.findIndex((row) => row.kind === "tiles" && row.photos.some((item) => item.id === target));
                      virtual.scrollToIndex(next);
                      requestAnimationFrame(() => requestAnimationFrame(() => photoButtons.current.get(target)?.focus()));
                    }}>
                    {photo.thumbnail ? <img src={`/api/photos/${photo.id}/thumbnail`} alt="" draggable={false} loading="lazy" /> : <ImageOff aria-hidden="true" />}
                    {photo.keeper && <span className="tile-keeper" title="Picked for the book"><Check size={16} /></span>}
                    {photo.score !== null && <span className="tile-score" title="Photo rating">{photo.score}/100</span>}
                    {done < photo.steps.length && <span className="tile-progress" aria-label={current ? current.label : `${done} of ${photo.steps.length} photo steps ready`}>
                      {current ? <ScanEye size={16} /> : `${done}/${photo.steps.length}`}</span>}
                  </button>
                  <button className="tile-select" type="button" aria-label={checked ? "Remove photo from selection" : "Select photo"} aria-pressed={checked}
                    onClick={() => { setSelecting(true); setSelection((current) => toggleSelection(current, photo.id)); }}>{checked ? <Check size={16} /> : "＋"}</button>
                  {(photo.needsDate || photo.needsPlace || photo.conflict) && <button className="tile-review" type="button"
                    aria-label="Review this photo’s date or place" onClick={() => { setFocus(photo.id); setInspecting(photo.id); }}>
                    {photo.needsDate ? <CalendarDays size={16} /> : <MapPin size={16} />}</button>}
                </div>;
              })}
            </div>;
          })}
        </div>
      </div>
    </> : <p>{gallery.photos.length ? "No photos match these filters." : reuse ? "There are no other photos to add." : "Photos appear here after you add them."}</p>}
    {allSelected.size > 0 && <div className="gallery-selection-bar" aria-label="Selected photo actions">
      <strong aria-live="polite">{allSelected.size} selected{hidden > 0 && ` · ${hidden} hidden by filters`}</strong>
      <button className="quiet" type="button" onClick={clear}>Clear</button>
      {(!project || reuse) && <button type="button" onClick={() => setAction("attach")}>Add to book</button>}
      {project && !reuse && <button className="quiet" type="button" onClick={() => setAction("remove")}>Remove from book</button>}
      <button className="quiet" type="button" onClick={() => setAction("date")}>Set date</button>
      <button className="quiet" type="button" onClick={() => setAction("place")}>Set place</button>
    </div>}
    {action && <div className="panel gallery-action" role="dialog" aria-label="Change selected photos">
      {hidden > 0 && <p>This applies to all {allSelected.size} selected photos, including {hidden} hidden by filters.</p>}
      {action === "attach" && <>
        {!project && <div className="photo-actions">{books.map((book) => <button className="quiet" key={book.id} aria-pressed={targetBook === book.id}
          onClick={() => setTargetBook(book.id)}>{book.title}</button>)}</div>}
        {!project && books.length === 0 && <p><Link href="/">Make a book</Link> to add these photos.</p>}
        <button disabled={busy || !targetBook} onClick={() => void apply("attach", { project: targetBook })}>Add {allSelected.size} photos</button>
      </>}
      {action === "remove" && <button disabled={busy} onClick={() => void apply("remove", { project })}>Remove {allSelected.size} photos from this book</button>}
      {action === "date" && <form onSubmit={(event) => {
        event.preventDefault(); const day = new FormData(event.currentTarget).get("day");
        void apply("correct", { fields: { day } });
      }}><label>Capture day<input name="day" type="date" required /></label><button disabled={busy}>Save day</button></form>}
      {action === "place" && <PlacePicker save={(value) => void apply("correct", { fields: {
        placeLabel: value.placeLabel, latitude: value.latitude ?? null, longitude: value.longitude ?? null,
      } })} />}
      <button className="quiet" onClick={() => setAction(null)}>Cancel</button>
    </div>}
    {inspecting && <aside className="panel photo-inspector" role="dialog" aria-label="Photo details">
      <div className="section-heading"><h2>Photo</h2><button type="button" className="quiet" onClick={closeInspector}>Close</button></div>
      {selectedPhoto?.thumbnail && <img className="inspected-image" src={`/api/photos/${inspecting}/preview`} alt="" />}
      {detail ? <>
        <p>{dayLabel(detail.metadata.localDate)} · {detail.metadata.label || (detail.metadata.place ? "Camera location available" : "Place unknown")}</p>
        {typeof detail.rating?.score === "number" && <p><strong>{detail.rating.score}/100</strong> · {String(detail.rating.positive ?? "Editorial rating")}</p>}
        {selectedPhoto && <ul className="activity-list">{selectedPhoto.steps.map((step) => <li key={step.label}>{step.label} · {stageText[step.state]}</li>)}</ul>}
        <div className="photo-actions"><button className="quiet" onClick={() => { setSelection(toggleSelection(emptySelection(), focus)); setInspecting(null); setAction("date"); }}>Set date</button>
          <button className="quiet" onClick={() => { setSelection(toggleSelection(emptySelection(), focus)); setInspecting(null); setAction("place"); }}>Set place</button></div>
        <details><summary>Details</summary>
          <p>{detail.name}{detail.width && ` · ${detail.width} × ${detail.height}`}</p>
          {detail.metadata.times.map((time, index) => <p key={index}>{time.source} · {time.day}{time.offset && ` · ${time.offset}`}</p>)}
          {detail.metadata.places.map((place, index) => <p key={index}>{place.source} · {place.latitude.toFixed(4)}, {place.longitude.toFixed(4)}</p>)}
          {detail.projects.map((book) => <p key={book.id}><Link href={"/projects/" + book.id}>{book.title}</Link></p>)}
        </details>
      </> : <p>Opening photo…</p>}
    </aside>}
  </section>;
}
