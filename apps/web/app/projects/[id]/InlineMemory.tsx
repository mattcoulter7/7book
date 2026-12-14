"use client";

import { CalendarDays, Cloud, MapPin, MoreHorizontal, Pencil, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { readMemory } from "@7book/domain/memories";
import { PlacePicker } from "../../PlacePicker";
import { WorkspaceError, workspaceRequest } from "./workspace-client";

type Detail = NonNullable<Awaited<ReturnType<typeof readMemory>>>;
type Save = (text: string, expected: number, previous: string) => Promise<number>;

export class DraftConflict extends Error {
  constructor(public savedText: string, public revision: number) {
    super("A newer version is saved. Your draft is still here.");
  }
}

export function InlineField({ value, revision, storageKey, save, kind, onDraft, flushRef, reviewRecoveredNote = false }: {
  value: string; revision: number; storageKey: string; save: Save; kind: "title" | "trip-title" | "book-title" | "note";
  onDraft?: (text: string | null) => void; flushRef?: RefObject<(() => Promise<boolean>) | null>; reviewRecoveredNote?: boolean;
}) {
  const [editing, setEditing] = useState(kind === "note");
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState<DraftConflict | null>(null);
  const conflicting = useRef<DraftConflict | null>(null);
  const recoveredPrivateNote = useRef(false);
  const base = useRef(revision);
  const saving = useRef<Promise<boolean> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const last = useRef(value);
  const change = useRef<string | null>(null);
  const stored = useRef<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const latest = useRef({ save, value, revision });
  latest.current = { save, value, revision };

  function store(text: string, fromInput = false) {
    try {
      if (!fromInput && sessionStorage.getItem(storageKey) !== stored.current) return;
      const next = JSON.stringify({ revision: base.current, text, previous: last.current });
      sessionStorage.setItem(storageKey, next);
      stored.current = next;
    } catch {}
  }

  function removeStored() {
    try { if (sessionStorage.getItem(storageKey) === stored.current) sessionStorage.removeItem(storageKey); } catch {}
    stored.current = null;
  }

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        stored.current = saved;
        const item = JSON.parse(saved);
        if (typeof item.text === "string" && Number.isInteger(item.revision)) {
          if (item.text === value) removeStored();
          else {
            base.current = item.revision;
            if (typeof item.previous === "string") last.current = item.previous;
            setDraft(item.text);
            onDraft?.(item.text);
            change.current = item.text;
            setStatus("Draft recovered.");
            setEditing(true);
            recoveredPrivateNote.current = reviewRecoveredNote;
            if (!reviewRecoveredNote) timer.current = window.setTimeout(() => void flush(), 700);
          }
        }
      }
    } catch {}
    return () => window.clearTimeout(timer.current);
  }, [storageKey]);

  useEffect(() => {
    if (change.current === null && !saving.current && revision >= base.current) {
      base.current = revision;
      last.current = value;
      setDraft(null);
      onDraft?.(null);
    }
  }, [value, revision, onDraft]);

  async function flush(close = false): Promise<boolean> {
    window.clearTimeout(timer.current);
    while (saving.current) {
      const ok = await saving.current;
      if (!ok) return false;
    }
    const text = change.current;
    if (conflicting.current || recoveredPrivateNote.current) return false;
    if (text === null || text === last.current) {
      change.current = null;
      removeStored();
      setStatus("");
      if (close) setEditing(kind === "note");
      return true;
    }
    if (kind !== "note" && !text.trim()) { setStatus("Enter a title."); return false; }
    const current = latest.current;
    if (current.value === last.current && current.revision > base.current) base.current = current.revision;
    setStatus("Saving…");
    saving.current = (async () => {
      try {
        base.current = await current.save(text, base.current, last.current);
        last.current = text;
        if (change.current === text) {
          change.current = null;
          removeStored();
          setStatus("");
          if (close) setEditing(kind === "note");
        } else if (change.current !== null) store(change.current);
        else { setDraft(text); onDraft?.(text); setStatus(""); }
        return true;
      } catch (error) {
        if (error instanceof DraftConflict) {
          conflicting.current = error;
          setConflict(error);
          setStatus(error.message);
        } else setStatus(error instanceof WorkspaceError ? error.message : "Could not save. Your draft is still here.");
        return false;
      } finally { saving.current = null; }
    })();
    const ok = await saving.current;
    return ok && change.current !== null ? flush(close) : ok;
  }

  useEffect(() => {
    if (flushRef) flushRef.current = () => flush();
    const retry = () => { if (change.current !== null) void flush(); };
    window.addEventListener("online", retry);
    return () => { window.removeEventListener("online", retry); if (flushRef) flushRef.current = null; };
  });

  function input(text: string) {
    recoveredPrivateNote.current = false;
    change.current = text;
    setDraft(text);
    onDraft?.(text);
    store(text, true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 700);
  }

  function cancel() {
    recoveredPrivateNote.current = false;
    window.clearTimeout(timer.current);
    change.current = null;
    removeStored();
    setDraft(last.current);
    onDraft?.(last.current);
    setEditing(kind === "note");
    setStatus("");
    if (kind !== "note") requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  function resolveConflict(keepDraft: boolean) {
    const saved = conflicting.current;
    if (!saved) return;
    base.current = saved.revision;
    last.current = saved.savedText;
    conflicting.current = null;
    setConflict(null);
    setStatus("");
    if (keepDraft) void flush(kind !== "note"); else cancel();
  }

  const label = kind === "title" ? "Memory title" : kind === "trip-title" ? "Trip title"
    : kind === "book-title" ? "Book title" : "What do you remember?";
  const text = draft ?? value;
  const handleKey = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && kind !== "note" && !conflicting.current) { event.preventDefault(); event.stopPropagation(); cancel(); }
    if (event.key === "Enter" && kind !== "note") {
      event.preventDefault();
      void flush(true).then((ok) => { if (ok) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); });
    }
  };
  const editable = kind !== "note" ? <input autoFocus aria-label={label} className={kind === "title" ? "inline-title" : undefined}
    maxLength={kind === "trip-title" || kind === "book-title" ? 100 : 70} value={text}
    onChange={(event) => input(event.target.value)} onBlur={() => void flush(true)} onKeyDown={handleKey} />
    : <textarea aria-label={label} className="inline-description" rows={3} maxLength={2600} value={text}
      placeholder="What made it special?" onChange={(event) => input(event.target.value)} onBlur={() => void flush()} onKeyDown={handleKey} />;
  const editTitle = <button ref={trigger} type="button" className="edit-in-place" aria-label={"Edit " + label.toLowerCase() + ", " + text}
    onClick={() => setEditing(true)}>{text || "Untitled memory"} <Pencil size={16} /></button>;
  return <div className={"inline-field inline-" + kind}>
    {editing ? editable : kind === "book-title" ? <h1>{editTitle}</h1>
      : kind === "title" ? <h2 id="memory-edit-title">{editTitle}</h2> : <h3>{editTitle}</h3>}
    {status && <small role="status">{status}{!conflict && status.startsWith("Could not save") && change.current !== null &&
      <button className="quiet" type="button" onClick={() => void flush(kind !== "note")}>Try again</button>}</small>}
    {recoveredPrivateNote.current && <div className="photo-actions">
      <button className="quiet" type="button" onClick={() => { recoveredPrivateNote.current = false; void flush(); }}>Save recovered note in the book</button>
      <button className="quiet" type="button" onClick={cancel}>Discard draft</button>
    </div>}
    {conflict && <div className="form-stack">
      <details><summary>Read the saved version</summary><p>{conflict.savedText || "The saved version is empty."}</p></details>
      <div className="photo-actions">
        <button className="quiet" type="button" onClick={() => resolveConflict(true)}>Use my draft</button>
        <button className="quiet" type="button" onClick={() => resolveConflict(false)}>Keep saved version</button>
      </div>
    </div>}
  </div>;
}

export function InlineBookTitle({ project, title, revision }: { project: string; title: string; revision: number }) {
  const router = useRouter();
  return <InlineField kind="book-title" value={title} revision={revision} storageKey={`7book-title-${project}`}
    save={async (text, _revision, previous) => {
      const result = await workspaceRequest(project, { type: "renameBook", title: text, previous });
      if (result.conflict) throw new DraftConflict(result.title, result.revision);
      router.refresh();
      return result.revision;
    }} />;
}

function memorySave(project: string, memory: string): Save {
  return async (text, expected, previous) => {
    const persist = (revision: number) => workspaceRequest(project, { type: "memory", memory,
      input: { op: "story", fields: { revision, title: text } } });
    try { return (await persist(expected)).revision; }
    catch (error) {
      if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
      const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory);
      if (latest.memory.title.trim() === text.trim()) return latest.memory.revision;
      if (latest.memory.title.trim() !== previous.trim()) throw new DraftConflict(latest.memory.title, latest.memory.revision);
      return (await persist(latest.memory.revision)).revision;
    }
  };
}

export function MemoryChips({ project, detail }: { project: string; detail: Detail }) {
  const { memory, context } = detail;
  const router = useRouter();
  const [panel, setPanel] = useState<"date" | "place" | null>(null);
  const [message, setMessage] = useState("");
  const [googlePlace, setGooglePlace] = useState("");
  useEffect(() => {
    setGooglePlace("");
    const placeId = memory.google_place_id ?? (context.location ? null : context.googlePlaceId);
    if (!placeId && (context.location || !context.place)) return;
    const abort = new AbortController();
    void (async () => {
      const { googleMapsKey, googlePlaceLabel } = await import("../../google-place-map");
      const key = await googleMapsKey();
      if (!key || abort.signal.aborted) return;
      const label = await googlePlaceLabel(key, context.place ?? undefined, placeId ?? undefined);
      if (!abort.signal.aborted) setGooglePlace(label);
    })().catch(() => {});
    return () => abort.abort();
  }, [memory.google_place_id, context.googlePlaceId, context.location, context.place?.latitude, context.place?.longitude]);
  async function save(fields: object) {
    const persist = (expected: number) => workspaceRequest(project, { type: "memory", memory: memory.id,
      input: { op: "story", fields: { revision: expected, ...fields } } });
    try {
      try { await persist(memory.revision); }
      catch (error) {
        if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
        const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
        const keys = "location" in fields ? ["location", "location_confirmed", "latitude", "longitude", "google_place_id"] as const
          : ["start_date", "end_date", "date_confirmed"] as const;
        if (keys.some((key) => latest.memory[key] !== memory[key])) throw error;
        await persist(latest.memory.revision);
      }
      setMessage("");
      setPanel(null);
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save."); }
  }
  return <div className="memory-chips">
    <div className="photo-actions">
      <button type="button" className="quiet chip" aria-expanded={panel === "date"} onClick={() => setPanel(panel === "date" ? null : "date")}>
        <CalendarDays size={16} /> {context.day || "Pick a day"}</button>
      <button type="button" className="quiet chip" aria-expanded={panel === "place"} onClick={() => setPanel(panel === "place" ? null : "place")}>
        <MapPin size={16} /> {googlePlace || context.location || (context.place ? context.place.latitude.toFixed(4) + ", " + context.place.longitude.toFixed(4) : memory.location_confirmed ? "Place unknown" : "Pick a place")}</button>
      {googlePlace && <small translate="no">Google Maps</small>}
    </div>
    {panel === "date" && <form className="chip-panel" onSubmit={(event) => {
      event.preventDefault(); const values = new FormData(event.currentTarget);
      void save({ startDate: values.get("day") || null, endDate: values.get("end") || values.get("day") || null });
    }}>
      <label>Day<input name="day" type="date" defaultValue={context.day ?? ""} /></label>
      <label>Last day, if this lasted longer<input name="end" type="date" defaultValue={context.end !== context.day ? context.end ?? "" : ""} /></label>
      <button>Save date</button>
    </form>}
    {panel === "place" && <div className="chip-panel">
      {context.inferred && <p>Location estimated from the photos in this memory.</p>}
      {context.places.filter(({ name }) => name).length > 1 && <ul className="memory-places">
        {context.places.flatMap(({ name, latitude, longitude, photos }) => name
          ? [<li key={`${name}-${latitude}-${longitude}`}><button type="button" className="quiet"
              onClick={() => void save({ location: name, locationConfirmed: true, coordinates: { latitude, longitude } })}>
              {name} · {photos} {photos === 1 ? "photo" : "photos"}
            </button></li>] : [])}
      </ul>}
      <PlacePicker initial={{ ...context.place, placeLabel: context.location, googlePlaceId: memory.google_place_id }} save={(value) => void save({
        location: value.placeLabel, locationConfirmed: true, googlePlaceId: value.googlePlaceId ?? null,
        coordinates: value.latitude === undefined || value.longitude === undefined ? null : { latitude: value.latitude, longitude: value.longitude },
      })} /></div>}
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function MemoryStory({ project, detail, picks, include, extra, collaborator }: {
  project: string; detail: Detail; picks: number; include: () => void; extra?: React.ReactNode; collaborator?: boolean;
}) {
  const { memory, draft } = detail;
  const router = useRouter();
  const [noteOpen, setNoteOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fit, setFit] = useState("");
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [noteIncluded, setNoteIncluded] = useState(false);
  const cloud = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleFlush = useRef<(() => Promise<boolean>) | null>(null);
  const noteFlush = useRef<(() => Promise<boolean>) | null>(null);
  const revision = useRef(memory.revision);
  revision.current = Math.max(revision.current, memory.revision);
  const prefix = "7book-draft-" + memory.id + "-";
  const title = titleDraft ?? memory.title;
  const legacyNote = !!memory.context_note.trim() && !memory.note_printable && !noteIncluded;

  useEffect(() => {
    if (!noteOpen) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !cloud.current?.contains(event.target)) setNoteOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [noteOpen]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        await workspaceRequest(project, { type: "textFit", memory: memory.id, input: {
          title, description: "", location: memory.location, start: memory.start_date, end: memory.end_date, picks,
        } });
        if (!cancelled) setFit("");
      } catch (error) {
        if (!cancelled) setFit(error instanceof WorkspaceError && error.code === "TEXT_OVERFLOW" ? error.message : "");
      }
    }, 320);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [project, memory.id, title, memory.location, memory.start_date, memory.end_date, picks]);

  const saveTitle: Save = async (text, expected, previous) => {
    const next = await memorySave(project, memory.id)(text, expected, previous);
    revision.current = Math.max(revision.current, next);
    router.refresh();
    return next;
  };

  async function saveNote(text: string, expected: number) {
    try {
      const result = await workspaceRequest(project, { type: "story", memory: memory.id, input: { op: "note", text, noteRevision: expected } });
      revision.current = Math.max(revision.current, result.revision);
      setNoteIncluded(Boolean(result.notePrintable));
      router.refresh();
      return result.noteRevision;
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error.code !== "NOTE_CHANGED") throw error;
      const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
      revision.current = Math.max(revision.current, latest.memory.revision);
      if (latest.memory.context_note === text && latest.memory.note_printable) { router.refresh(); return latest.memory.context_revision; }
      throw new DraftConflict(latest.memory.context_note, latest.memory.context_revision);
    }
  }

  async function includeNote() {
    setBusy(true); setError("");
    try { await saveNote(memory.context_note, memory.context_revision); }
    catch (error) {
      if (error instanceof DraftConflict) {
        router.refresh();
        setError("This note changed. Review it before including it.");
      } else setError(error instanceof Error ? error.message : "Could not include your note.");
    }
    finally { setBusy(false); }
  }

  async function story(op: "request" | "discard" | "undo") {
    setBusy(true); setError("");
    try {
      if (op === "request") {
        for (const field of [titleFlush, noteFlush]) {
          if (await field.current?.() === false) { setError("Resolve the unsaved edit before continuing."); return; }
        }
      }
      const input = op === "request" ? { op, revision: revision.current }
        : op === "discard" ? { op, draft: draft?.id }
        : { op, draft: draft?.id, revision: revision.current };
      const result = await workspaceRequest(project, { type: "story", memory: memory.id, input });
      if (result.revision) revision.current = result.revision;
      router.refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not save."); }
    finally { setBusy(false); }
  }

  return <div className="memory-heading-content">
    <div className="memory-heading-tools">
      {!collaborator && <div className="cloud-anchor" ref={cloud} onKeyDown={(event) => {
        if (event.key === "Escape" && noteOpen) { event.stopPropagation(); setNoteOpen(false); trigger.current?.focus(); }
      }}>
        <button ref={trigger} type="button" className="icon-button thought-cloud" aria-expanded={noteOpen} aria-controls="private-memory-note"
          aria-label="What do you remember?" title="What do you remember?" onClick={() => setNoteOpen(!noteOpen)}><Cloud size={22} /></button>
        <div className="private-note cloud-panel" id="private-memory-note" hidden={!noteOpen}>
          <h3>What do you remember?</h3>
          <small>{legacyNote ? "This note is private. Saving changes or including it here can show it in shared and exported copies."
            : "This note can appear in your book, including shared and exported copies."}</small>
          <InlineField kind="note" value={memory.context_note} revision={memory.context_revision} storageKey={prefix + "note"} flushRef={noteFlush}
            onDraft={setNoteDraft} save={saveNote} reviewRecoveredNote={!memory.note_printable} />
          {legacyNote && <button className="quiet" type="button" disabled={busy || noteDraft !== null} onClick={() => void includeNote()}>
            Include this note in the book
          </button>}
          {draft?.state === "pending" ? <div className="photo-actions"><span role="status">Naming this memory…</span><button className="quiet" onClick={() => void story("discard")}>Cancel</button></div>
            : !memory.title_manual && memory.grouping !== "theme" && <button type="button" className="quiet" disabled={busy} onClick={() => void story("request")}><Sparkles size={17} /> Regenerate name</button>}
          {draft?.state === "failed" && <p role="status">Couldn’t identify the place. Choose a place or edit the memory name.</p>}
        </div>
      </div>}
      <details className="memory-more">
        <summary className="icon-button" aria-label="Memory options" title="Memory options"><MoreHorizontal size={23} /></summary>
        <div className="private-note memory-menu">
          <button className="quiet" type="button" onClick={include}>{memory.included ? "Leave memory out of book" : "Include memory in book"}</button>
          {extra}
        </div>
      </details>
    </div>
    <InlineField kind="title" value={memory.title} revision={memory.revision} storageKey={prefix + "title"}
      save={saveTitle} onDraft={setTitleDraft} flushRef={titleFlush} />
    <MemoryChips project={project} detail={detail} />
    {fit && <p className="fit-warning" role="status">{fit}</p>}
    {error && <p role="alert">{error}</p>}
    {!noteOpen && draft?.state === "pending" && <p role="status"><Cloud size={16} /> Naming this memory…</p>}
    {draft?.state === "cancelled" && draft.output && draft.applied_revision === null && draft.revision !== memory.revision &&
      <p role="status">Your current name is saved.</p>}
    {draft?.state === "applied" && draft.applied_revision === memory.revision &&
      <button className="quiet" disabled={busy} onClick={() => void story("undo")}>Undo name change</button>}
  </div>;
}
