"use client";

import { CalendarDays, ChevronLeft, ChevronRight, Crop, ImageOff, Info, MapPin, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { inspectAsset } from "@7book/domain/account-gallery";
import { photoTags } from "@7book/ai/photo-tags";
import { rotationSuggestion } from "@7book/contracts/photo-edit";
import { PhotoNote } from "./PhotoNote";
import { PlacePicker } from "./PlacePicker";
import { ImageEdit } from "./ImageEdit";

const formatDay = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const dateLabel = (day: string) => formatDay.format(new Date(day + "T12:00:00Z"));
type Detail = Awaited<ReturnType<typeof inspectAsset>>;
const editNames: Record<string, string> = { crop: "Cropped", rotation: "Rotated", crop_rotation: "Cropped and rotated",
  automatic_rotation: "Rotated automatically", restore: "Restored original framing", undo: "Photo edit undone",
  place: "Capture place corrected", date: "Capture date corrected" };

function editValue(entry: Detail["history"][number]) {
  const value = entry.value;
  if (!value) return "";
  if (entry.kind === "date") {
    const day = typeof value.day === "string" ? value.day : typeof value.capture === "string" ? value.capture.slice(0, 10) : null;
    if (day && Number.isFinite(Date.parse(day))) return dateLabel(day);
  }
  if (entry.kind === "place") {
    if (typeof value.placeLabel === "string" && value.placeLabel) return value.placeLabel;
    if (typeof value.googlePlaceId === "string") return "Saved venue";
    if (typeof value.latitude === "number" && typeof value.longitude === "number") return `${value.latitude.toFixed(4)}, ${value.longitude.toFixed(4)}`;
    return "Place cleared";
  }
  return "";
}

function FullPhoto({ asset, label }: { asset: string; label: string }) {
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  return <>
    {!ready && <img src={`/api/photos/${asset}/thumbnail`} alt={label} />}
    {!failed && <img className={ready ? "full-photo" : "full-photo loading"} src={`/api/photos/${asset}/full`}
      alt={ready ? label : ""} onLoad={() => setReady(true)} onError={() => setFailed(true)} />}
    {failed && <span className="lightbox-resolution" role="status">Full-size photo unavailable</span>}
  </>;
}

export function PhotoLightbox({ asset, available = true, label, close, previous, next, children, returnFocus, score,
  project, date, place, actions, infoActions, onCorrection, progress, initialPanel, frameContent, collaborator, reviewing, manualPlace }: {
  asset: string; available?: boolean; label: string; close: () => void;
  previous?: () => void; next?: () => void; children?: ReactNode; returnFocus?: HTMLElement | null; score?: number | null;
  project?: string; date?: string | null; place?: string; actions?: ReactNode; infoActions?: ReactNode;
  onCorrection?: (change: string) => void; progress?: ReactNode;
  initialPanel?: "info" | "place";
  frameContent?: ReactNode;
  collaborator?: boolean;
  reviewing?: boolean;
  manualPlace?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const router = useRouter();
  const flushNote = useRef<(() => Promise<boolean>) | null>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [loadedDetail, setDetail] = useState<{ asset: string; value: Detail }>();
  const [openPanel, setPanel] = useState<{ asset: string; type: "info" | "date" | "place" } | null>(
    initialPanel ? { asset, type: initialPanel } : null,
  );
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  const [version, setVersion] = useState(0);
  const [activity, setActivity] = useState(0);
  const [suggestions, setSuggestions] = useState<{ asset: string; project: string; count: number }>();
  const [historyStatus, setHistoryStatus] = useState("");
  const [imageEdit, setImageEdit] = useState<{ asset: string; suggested?: 90 | 180 | 270 }>();
  const [googlePlace, setGooglePlace] = useState<{ asset: string; value: Pick<Awaited<ReturnType<typeof import("./google-place-map").googleVenue>>, "label" | "point"> }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const detail = loadedDetail?.asset === asset ? loadedDetail.value : undefined;
  const panel = openPanel?.asset === asset ? openPanel.type : null;
  const metadata = detail?.metadata;
  const rating = detail?.rating;
  const tags = photoTags(rating);
  const rotation = rotationSuggestion.safeParse(rating?.rotation);
  const calendar = detail?.calendar;
  const grade = detail ? typeof rating?.score === "number" ? rating.score : null : score;
  const editingImage = imageEdit?.asset === asset && detail?.width && detail.height;
  const day = metadata?.localDate ?? date;
  const when = day ? dateLabel(day) : metadata?.dateRange
    ? dateLabel(metadata.dateRange.start) + " – " + dateLabel(metadata.dateRange.end) : "Date unknown";
  const venue = googlePlace?.asset === asset ? googlePlace.value : undefined;
  const livePlace = venue?.label;
  const position = venue?.point ?? metadata?.place;
  const where = metadata
    ? livePlace || metadata.label || (metadata.place ? "Camera location available"
      : metadata.googlePlaceId ? "Saved place" : !manualPlace && calendar ? "Place suggested from Calendar"
        : !manualPlace && detail?.nearby ? "Place suggested from nearby photos" : "Place unknown")
    : place || "";
  const reviewBooks = project ?? detail?.projects.map(({ id }) => id).join(",");
  const reviewProject = suggestions?.asset === asset ? suggestions.project : undefined;
  const suggestionCount = suggestions?.asset === asset ? suggestions.count : 0;
  const mapLink = metadata?.place || metadata?.label || metadata?.googlePlaceId
    ? "/photos?" + new URLSearchParams({ location: asset, ...(project ? { book: project } : {}) }) : null;

  function navigate(action: () => void) {
    if (pending.current) return;
    void flushNote.current?.();
    setPanel(null);
    setDetail(undefined);
    setIssue("");
    setHistoryStatus("");
    action();
  }
  function dismissPanel() {
    setPanel(null);
    setIssue("");
    trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      if (timer === undefined && !document.hidden) timer = window.setTimeout(() => {
        timer = undefined;
        setActivity((value) => value + 1);
      }, 1000);
    };
    window.addEventListener("7book-photo-activity", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("7book-photo-activity", refresh); };
  }, []);
  useEffect(() => {
    if (collaborator) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ asset, ...(project ? { project } : {}) });
    void Promise.resolve().then(() => controller.signal.aborted ? null : fetch("/api/library?" + query, { signal: controller.signal, cache: "no-store" }))
      .then(async (response) => {
        if (!response) return;
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) setDetail({ asset, value: result });
      }).catch(() => { if (!controller.signal.aborted) setIssue("Could not load photo information."); });
    return () => controller.abort();
  }, [asset, project, version, activity, collaborator]);
  useEffect(() => {
    if (!reviewBooks || collaborator || reviewing || frameContent) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ review: "1", count: "1", focus: asset });
    void (async () => {
      for (const book of reviewBooks.split(",")) {
        const response = await fetch(`/api/projects/${book}/workspace?${query}`, { cache: "no-store", signal: abort.signal });
        if (!response.ok) continue;
        const { suggestions: count } = await response.json();
        if (abort.signal.aborted) return;
        if (count > 0) { setSuggestions({ asset, project: book, count }); return; }
      }
      if (!abort.signal.aborted) setSuggestions(undefined);
    })().catch(() => {});
    return () => abort.abort();
  }, [asset, reviewBooks, version, detail?.visual_revision, collaborator, frameContent, reviewing]);
  useEffect(() => {
    setGooglePlace(undefined);
    if (collaborator || !metadata || !metadata.googlePlaceId && (!metadata.place || metadata.label || metadata.placeConflict)) return;
    const abort = new AbortController();
    void (async () => {
      const { googleMapsKey, googleVenue, googlePlaceLabel } = await import("./google-place-map");
      const key = await googleMapsKey();
      if (!key || abort.signal.aborted) return;
      const value = metadata.googlePlaceId ? await googleVenue(key, metadata.googlePlaceId)
        : { label: await googlePlaceLabel(key, metadata.place!), point: metadata.place };
      if (!abort.signal.aborted) setGooglePlace({ asset, value });
    })().catch(() => {});
    return () => abort.abort();
  }, [asset, metadata, collaborator]);
  async function correct(fields: Record<string, unknown>, fromReference?: boolean) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setIssue("");
    try {
      const response = await fetch("/api/library", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "correct", project, assets: [asset], fields, fromReference }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setVersion((value) => value + 1);
      if (typeof result.change === "string") onCorrection?.(result.change);
      window.dispatchEvent(new Event("7book-photo-activity"));
      dismissPanel();
    } catch (error) { setIssue(error instanceof Error ? error.message : "Could not save the photo details."); }
    finally { pending.current = false; setSaving(false); }
  }
  async function undoHistory(entry: Detail["history"][number]) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setIssue("");
    setHistoryStatus("");
    try {
      const response = await fetch(entry.scope === "photo" ? `/api/photos/${asset}/edit` : "/api/library", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: entry.scope === "photo" ? "undoEdit" : "undoCorrection", change: entry.id, asset }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message);
      setVersion((value) => value + 1);
      setHistoryStatus("Change undone.");
      window.dispatchEvent(new Event("7book-photo-activity"));
      router.refresh();
    } catch (error) { setIssue(error instanceof Error ? error.message : "Could not undo this change."); }
    finally { pending.current = false; setSaving(false); }
  }
  useEffect(() => {
    const overlay = dialog.current;
    const focused = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    overlay?.showModal();
    return () => {
      overlay?.close();
      requestAnimationFrame(() => { if (focused?.isConnected) focused.focus({ preventScroll: true }); });
    };
  }, []);

  return <dialog ref={dialog} className="lightbox" aria-label="Photo viewer" onCancel={(event) => {
    event.preventDefault();
    if (editingImage) setImageEdit(undefined);
    else if (panel && !saving) dismissPanel(); else navigate(close);
  }}
    onClick={(event) => { if (event.target === event.currentTarget) navigate(close); }} onKeyDown={(event) => {
      if (event.key === "Escape" && panel) {
        event.preventDefault();
        event.stopPropagation();
        if (!saving) dismissPanel();
        return;
      }
      if (editingImage || panel || (event.target instanceof HTMLElement && event.target.closest("input,textarea,select,[contenteditable=true]"))) return;
      if (event.key === "ArrowLeft" && previous) { event.preventDefault(); navigate(previous); }
      if (event.key === "ArrowRight" && next) { event.preventDefault(); navigate(next); }
    }}>
    <div className="lightbox-content">
      <button className="icon-button lightbox-close" aria-label="Close photo" title="Close photo" onClick={() => navigate(close)}
        onPointerUp={(event) => {
          if (event.pointerType === "touch") { event.preventDefault(); requestAnimationFrame(() => navigate(close)); }
        }} autoFocus><X size={21} /></button>
    <div className="lightbox-frame" onTouchStart={(event) => {
        if (frameContent || editingImage) return;
        const point = event.touches[0]; swipe.current = { x: point.clientX, y: point.clientY };
      }} onTouchEnd={(event) => {
        if (frameContent || editingImage) return;
        const start = swipe.current; swipe.current = null;
        const point = event.changedTouches[0];
        if (!start || Math.abs(point.clientY - start.y) > 45) return;
        if (point.clientX - start.x > 55 && previous) navigate(previous);
        if (point.clientX - start.x < -55 && next) navigate(next);
      }}>
        {editingImage && detail ? <ImageEdit key={asset} asset={asset} width={detail.width!} height={detail.height!} revision={detail.visual_revision}
          edited={Boolean(detail.visual_transform)} suggestedTurn={imageEdit.suggested} close={() => setImageEdit(undefined)} saved={() => {
            setImageEdit(undefined); setVersion((value) => value + 1); router.refresh();
          }} /> : frameContent ?? (available ? <FullPhoto key={asset + ":" + (detail?.visual_revision ?? version)} asset={asset} label={label} /> : <ImageOff aria-label="Preview unavailable" size={42} />)}
        {!editingImage && !reviewing && !collaborator && reviewProject && suggestionCount > 0 && <Link className="photo-suggestions button"
          href={`/projects/${reviewProject}?view=review&photo=${asset}`}><Sparkles size={16} /> {suggestionCount} {suggestionCount === 1 ? "suggestion" : "suggestions"}</Link>}
        {!frameContent && !editingImage && previous && <button className="icon-button lightbox-prev" aria-label="Previous photo" title="Previous photo" onClick={() => navigate(previous)}><ChevronLeft /></button>}
        {!frameContent && !editingImage && next && <button className="icon-button lightbox-next" aria-label="Next photo" title="Next photo" onClick={() => navigate(next)}><ChevronRight /></button>}
      </div>
      <div className="lightbox-caption">
        <div className="photo-caption"><strong>{detail?.name ?? label}</strong><span>
          {day && !collaborator ? <Link href={`/photos?day=${day}`}>{when}</Link> : when} · {mapLink && !collaborator ? <Link href={mapLink}>{where}</Link> : where}
          {!!metadata?.people.length && " · " + metadata.people.join(", ")}{tags.length > 0 && " · " + tags.join(", ")}</span>
          {livePlace && <small translate="no">Google Maps</small>}
        </div>
        {grade != null && <div key={asset} className="photo-rating" aria-label={`7book assessment ${grade} out of 100`}>
          <span className="rating-burst" aria-hidden="true"><span>{grade >= 85 ? "POW!" : grade >= 70 ? "BAM!" : grade >= 50 ? "SNAP!" : "CLICK!"}</span></span>
          <strong>{grade}/100</strong>
        </div>}
      </div>
      {!editingImage && <div className="lightbox-tools lightbox-actions" aria-label="Photo actions">
        {!collaborator && available && detail?.width && detail.height && !frameContent && <button className="icon-button" type="button"
          aria-label="Crop and rotate photo" title="Crop and rotate photo" aria-pressed={Boolean(editingImage)} onClick={() => {
            setPanel(null);
            setImageEdit(editingImage ? undefined : { asset });
          }}><Crop size={20} /></button>}
        {!collaborator && ([["date", "Change capture date", CalendarDays], ["place", "Change capture place", MapPin], ["info", "Photo information", Info]] as const)
          .map(([type, name, Icon]) => <button key={type} className="icon-button" type="button" aria-label={name} title={name}
            aria-expanded={panel === type} disabled={saving || (type !== "info" && (!available || !detail))} onClick={(event) => {
              trigger.current = event.currentTarget;
              if (panel === type) dismissPanel(); else setPanel({ asset, type });
            }}><Icon size={20} /></button>)}
        {actions}
        {!collaborator && <PhotoNote key={asset} asset={asset} flushRef={flushNote} />}
      </div>}
      {panel && <aside className="lightbox-info lightbox-popover" aria-label={panel === "info" ? "Photo information" : "Edit photo details"}>
        <button className="icon-button lightbox-popover-close" aria-label="Close photo details" title="Close photo details"
          type="button" disabled={saving} onClick={dismissPanel}><X size={18} /></button>
        {issue && <p role="alert">{issue}</p>}
        {panel === "info" && (detail ? <>
          <h3>{detail.name}</h3>
          {project && detail.memory && <p><Link
            href={`/projects/${project}?view=memories&memory=${detail.memory.id}`}
            onClick={() => navigate(close)}>Open memory</Link></p>}
          {detail.width && detail.height && <p>{detail.width} × {detail.height} pixels</p>}
          {metadata?.dateSource && <p>Capture date · {metadata.dateSource}</p>}
          {position && <p>{position.latitude.toFixed(4)}, {position.longitude.toFixed(4)}</p>}
          {metadata?.people?.length ? <p>People · {metadata.people.join(", ")}</p> : null}
          {tags.length > 0 && <p>Tags · {tags.join(", ")}</p>}
          {metadata?.sourceUrl && <a href={metadata.sourceUrl} target="_blank" rel="noreferrer">Open in Google Photos</a>}
          <details className="photo-edit-history"><summary>Edit history{detail.history.length > 0 && ` · ${detail.history.length}`}</summary>
            {historyStatus && <p role="status">{historyStatus}</p>}
            {detail.history.length ? <ul className="activity-list">{detail.history.map((entry) => <li key={entry.id}>
              <span>{editNames[entry.kind] ?? "Photo edited"}{entry.title && ` · ${entry.title}`}{entry.undone && " · Undone"}</span>
              <small><time dateTime={new Date(entry.created_at).toISOString()}>{formatDay.format(new Date(entry.created_at))}</time>
                {editValue(entry) && ` · ${editValue(entry)}`}</small>
              {entry.can_undo && <button type="button" className="quiet" disabled={saving} onClick={() => void undoHistory(entry)}
                aria-label={"Undo " + (editNames[entry.kind] ?? "photo edit").toLowerCase()}>Undo</button>}
            </li>)}</ul> : <p>No recorded edits yet.</p>}
          </details>
          <h3>7book assessment</h3>
          {rotation.success && rotation.data.confidence >= .85 && <p>
            <button className="quiet" type="button" onClick={() => { setPanel(null); setImageEdit({ asset, suggested: rotation.data.turn }); }}>Preview suggested rotation</button>
          </p>}
          {grade != null ? <>
            <p><strong>{grade}/100</strong>{typeof rating?.positive === "string" && " · " + rating.positive}</p>
            {["observation", "limitation", "summary", "explanation"].map((name) => typeof rating?.[name] === "string"
              && <p key={name}>{String(rating[name])}</p>)}
            {rating?.axes && typeof rating.axes === "object" ? <dl>{Object.entries(rating.axes).map(([name, axis]) =>
              typeof axis?.grade === "number" && <div key={name}><dt>{name === "lightColour" ? "Light and colour" : name}</dt>
                <dd>{axis.grade}/4{typeof axis.evidence === "string" && " · " + axis.evidence}</dd></div>)}</dl> : null}
            {rating?.dimensions && typeof rating.dimensions === "object" ? <dl>{Object.entries(rating.dimensions).map(([name, value]) =>
              typeof value === "number" && <div key={name}><dt>{name === "lightColour" ? "Light and colour" : name}</dt><dd>{value}/10</dd></div>)}</dl> : null}
          </> : <p>No assessment yet.</p>}
          {progress}
          {detail.projects.length > 0 && <ul>{detail.projects.map((book) => <li key={book.id}><a href={"/projects/" + book.id}>{book.title}</a></li>)}</ul>}
          {infoActions}
        </> : !issue && <p role="status">Opening photo information…</p>)}
        {panel === "date" && <form className="form-stack" onSubmit={(event) => {
          event.preventDefault();
          const values = new FormData(event.currentTarget);
          const start = String(values.get("day"));
          const end = String(values.get("end") ?? "");
          const time = String(values.get("time") ?? "");
          if (end && end < start) { setIssue("Choose an end date on or after the first date."); return; }
          void correct(end && end !== start ? { dateRange: { start, end } } : time ? { capture: start + "T" + time + ":00" } : { day: start });
        }}>
          <label>Capture date<input name="day" type="date" defaultValue={day ?? metadata?.dateRange?.start} required /></label>
          <label>Time at the photo’s location (optional)<input name="time" type="time" defaultValue={metadata?.localDateTime?.slice(11, 16)} /></label>
          <label>End date (optional)<input name="end" type="date" defaultValue={metadata?.dateRange?.end} /></label>
          <button disabled={saving}>Save date</button>
        </form>}
        {panel === "place" && metadata && <fieldset disabled={saving}>
          {!manualPlace && calendar && <div className="photo-actions">
            <p>Calendar {calendar.state === "matched" ? "match" : "suggestion"} · {calendar.name}</p>
            <button type="button" className="quiet" onClick={() => void correct({ placeLabel: calendar.name, googlePlaceId: null,
              latitude: metadata?.place?.latitude ?? calendar.latitude, longitude: metadata?.place?.longitude ?? calendar.longitude })}>Accept Calendar place</button>
          </div>}
          {!manualPlace && detail?.nearby && <p>Nearby photos suggest this pin. Save it to confirm the capture place.</p>}
          <PlacePicker savedVenue={venue} focusSearch={manualPlace}
            initial={!manualPlace && detail?.nearby ? { ...detail.nearby, fromReference: true }
              : { placeLabel: metadata?.label ?? "", googlePlaceId: metadata?.googlePlaceId, ...metadata?.place,
                fromReference: metadata.placeEvidence === "reference" }}
          save={(value) => void correct({ placeLabel: value.placeLabel, googlePlaceId: value.googlePlaceId ?? null,
            ...(value.latitude !== undefined ? { latitude: value.latitude, longitude: value.longitude }
              : value.googlePlaceId && (value.googlePlaceId === metadata.googlePlaceId || !metadata.place) ? {}
                : { latitude: null, longitude: null }) }, value.fromReference)} /></fieldset>}
      </aside>}
      {children}
    </div>
  </dialog>;
}
