"use client";

import { CalendarDays, Cloud, MapPin, MoreHorizontal, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { readMemory } from "@7book/domain/memories";
import { rememberedName } from "@7book/contracts/memory-name";
import { bookTitle } from "@7book/contracts";
import { MapsAttribution, useMemoryPlaces } from "./MemoryPlaces";
import { PlacePicker } from "../../PlacePicker";
import { libraryMutation } from "../../PhotoGallery";
import { WorkspaceError, workspaceRequest } from "./workspace-client";

type Detail = NonNullable<Awaited<ReturnType<typeof readMemory>>>;
type Save = (text: string, expected: number, previous: string) => Promise<number>;

export class DraftConflict extends Error {
  constructor(public savedText: string, public revision: number) {
    super("A newer version is saved. Your draft is still here.");
  }
}

export function InlineField({ value, revision, storageKey, save, kind, headingId, blankDraft, onDraft, flushRef, reviewRecoveredNote = false }: {
  value: string; revision: number; storageKey: string; save: Save; kind: "book-title" | "trip-title" | "memory-title" | "note";
  headingId?: string;
  blankDraft?: boolean;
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
    if (kind === "book-title") {
      const valid = bookTitle.safeParse(text);
      if (!valid.success) { setStatus(valid.error.issues[0].message); return false; }
    }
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

  const label = kind === "book-title" ? "Book title" : kind === "trip-title" ? "Trip name"
    : kind === "memory-title" ? "Memory name in the book" : "What do you remember?";
  const text = draft ?? value;
  const handleKey = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && kind !== "note" && !conflicting.current) { event.preventDefault(); event.stopPropagation(); cancel(); }
    if (event.key === "Enter" && kind !== "note") {
      event.preventDefault();
      void flush(true).then((ok) => { if (ok) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); });
    }
  };
  const editable = kind !== "note" ? <input autoFocus id={headingId} aria-label={label}
    maxLength={kind === "book-title" ? 400 : kind === "memory-title" ? 70 : 100} value={text} placeholder={blankDraft ? "Enter a name for the book" : undefined}
    onChange={(event) => input(event.target.value)} onBlur={() => void flush(true)} onKeyDown={handleKey} />
    : <textarea aria-label={label} className="inline-description" rows={3} maxLength={2600} value={text}
      placeholder="What made it special?" onChange={(event) => input(event.target.value)} onBlur={() => void flush()} onKeyDown={handleKey} />;
  const editTitle = <button ref={trigger} type="button" className="edit-in-place" aria-label={"Edit " + label.toLowerCase() + ", " + text}
    onClick={() => {
      if (blankDraft) { last.current = ""; setDraft(""); }
      setEditing(true);
    }}>{text || "Untitled memory"} <Pencil size={16} /></button>;
  return <div className={"inline-field inline-" + kind}>
    {editing ? editable : kind === "trip-title" ? <h3 aria-label={text}>{editTitle}</h3>
      : kind === "memory-title" ? <h2 id={headingId} aria-label={text}>{editTitle}</h2> : <h1>{editTitle}</h1>}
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

export function MemoryChips({ project, detail, collaborator }: { project: string; detail: Detail; collaborator?: boolean }) {
  const { memory, context } = detail;
  const v2 = Boolean(memory.place_id);
  const router = useRouter();
  const [panel, setPanel] = useState<"date" | "place" | null>(null);
  const [message, setMessage] = useState("");
  const [pendingPlace, setPendingPlace] = useState<Record<string, unknown>>();
  const scopeChoice = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [placeUndo, setPlaceUndo] = useState<string>();
  const locations = useMemoryPlaces(context.destinations, true);
  const storedName = rememberedName(memory.title);
  const title = (memory.title_manual ? memory.title : locations.text || context.location || storedName) ||
    (locations.hasUnnamed ? "Saved place" : context.day || "Undated memory");
  useEffect(() => {
    if (!pendingPlace || !scopeChoice.current) return;
    scopeChoice.current.focus({ preventScroll: true });
    scopeChoice.current.closest('[role="group"]')?.scrollIntoView({ block: "center", behavior: "instant" });
  }, [pendingPlace]);
  async function save(fields: object) {
    if (saving) return;
    setSaving(true);
    const persist = (expected: number) => workspaceRequest(project, { type: "memory", memory: memory.id,
      input: { op: "story", fields: { revision: expected, ...fields } } });
    try {
      let saved;
      try { saved = await persist(memory.revision); }
      catch (error) {
        if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
        if (pendingPlace && "applyPlaceToPhotos" in fields && fields.applyPlaceToPhotos) throw error;
        const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
        const keys = "location" in fields ? ["location", "location_confirmed", "latitude", "longitude", "google_place_id"] as const
          : ["start_date", "end_date", "date_confirmed"] as const;
        if (keys.some((key) => latest.memory[key] !== memory[key])) throw error;
        saved = await persist(latest.memory.revision);
      }
      setPlaceUndo(typeof saved?.change === "string" ? saved.change : undefined);
      setMessage("");
      setPanel(null);
      setPendingPlace(undefined);
      if (v2 && typeof saved?.change === "string" && "location" in fields) {
        sessionStorage.setItem("7book-placement-undo-" + project, saved.change);
        router.push("/projects/" + project + "?view=memories");
        return;
      }
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save."); }
    finally { setSaving(false); }
  }
  return <div className="memory-chips">
    <InlineField kind="memory-title" headingId="memory-edit-title" value={title} revision={memory.revision}
      blankDraft={!memory.title_manual && !context.location && !storedName}
      storageKey={`7book-memory-title-${project}-${memory.id}`} save={async (text, expected) => {
        const persist = (revision: number) => workspaceRequest(project, { type: "memory", memory: memory.id,
          input: { op: "story", fields: { revision, title: text } } });
        let result;
        try { result = await persist(expected); }
        catch (error) {
          if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
          const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
          if (latest.memory.title !== memory.title) throw new DraftConflict(latest.memory.title, latest.memory.revision);
          result = await persist(latest.memory.revision);
        }
        router.refresh();
        return result.revision;
      }} />
    {locations.fromGoogle && <MapsAttribution />}
    <div className="photo-actions">
      {v2 ? <span className="chip"><CalendarDays size={16} /> {context.day}</span>
        : <button type="button" className="quiet chip" aria-expanded={panel === "date"} onClick={() => setPanel(panel === "date" ? null : "date")}>
          <CalendarDays size={16} /> {context.day || "Pick a day"}</button>}
      <button type="button" className="quiet chip" disabled={saving} aria-expanded={panel === "place"} onClick={() => {
        setPendingPlace(undefined);
        setPanel(panel === "place" ? null : "place");
      }}>
        <MapPin size={16} /> {title === context.day || title === "Undated memory" ? "Pick a place" : "Edit place"}</button>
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
      {!pendingPlace && <PlacePicker canonical={v2} focusSearch initial={{ ...context.venuePoint, canonicalPlaceId: memory.place_id ?? undefined, placeLabel: memory.location_confirmed ? memory.location : context.destinations[0]?.name ?? "",
        googlePlaceId: context.googlePlaceId, placeDetails: context.venuePoint && memory.place_regions?.length
          ? { ...context.venuePoint, regions: memory.place_regions } : undefined }}
        save={(value) => {
          const fields = { location: value.placeLabel, locationConfirmed: true, googlePlaceId: value.googlePlaceId ?? null, canonicalPlaceId: value.canonicalPlaceId, placeDetails: value.placeDetails,
            coordinates: value.latitude === undefined || value.longitude === undefined ? null : { latitude: value.latitude, longitude: value.longitude } };
          if (!v2 && !collaborator && detail.photos.length && (fields.location || fields.googlePlaceId || fields.coordinates)) setPendingPlace(fields);
          else void save(fields);
        }} />}
      {!v2 && pendingPlace && <div className="activity-confirm" role="group" aria-label="Apply place to photos">
        <p>Update this place on {detail.photos.length === 1 ? "the photo" : `all ${detail.photos.length} photos`} in this memory?</p>
        <div className="photo-actions">
          <button type="button" disabled={saving} onClick={() => void save({ ...pendingPlace, applyPlaceToPhotos: true })}>Update photos too</button>
          <button ref={scopeChoice} type="button" className="quiet" disabled={saving} onClick={() => void save(pendingPlace)}>Memory only</button>
          <button type="button" className="quiet" disabled={saving} onClick={() => setPendingPlace(undefined)}>Choose another place</button>
        </div>
      </div>}</div>}
    {placeUndo && <div className="photo-actions" role="status">Photo places updated in this book.
      <button type="button" className="quiet" disabled={saving} onClick={async () => {
        setSaving(true);
        try { await libraryMutation({ op: "undoCorrection", project, change: placeUndo }); setPlaceUndo(undefined); router.refresh(); }
        catch (error) { setMessage(error instanceof Error ? error.message : "Could not undo the photo place change."); }
        finally { setSaving(false); }
      }}>Undo photo places</button>
    </div>}
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function MemoryStory({ project, detail, include, extra, collaborator }: {
  project: string; detail: Detail; include: () => void; extra?: React.ReactNode; collaborator?: boolean;
}) {
  const { memory } = detail;
  const router = useRouter();
  const [noteOpen, setNoteOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [noteIncluded, setNoteIncluded] = useState(false);
  const cloud = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const prefix = "7book-draft-" + memory.id + "-";
  const legacyNote = !!memory.context_note.trim() && !memory.note_printable && !noteIncluded;

  useEffect(() => {
    if (!noteOpen) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !cloud.current?.contains(event.target)) setNoteOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [noteOpen]);

  async function saveNote(text: string, expected: number) {
    try {
      const result = await workspaceRequest(project, { type: "story", memory: memory.id, input: { op: "note", text, noteRevision: expected } });
      setNoteIncluded(Boolean(result.notePrintable));
      router.refresh();
      return result.noteRevision;
    } catch (error) {
      if (!(error instanceof WorkspaceError) || error.code !== "NOTE_CHANGED") throw error;
      const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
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
          <InlineField kind="note" value={memory.context_note} revision={memory.context_revision} storageKey={prefix + "note"}
            onDraft={setNoteDraft} save={saveNote} reviewRecoveredNote={!memory.note_printable} />
          {legacyNote && <button className="quiet" type="button" disabled={busy || noteDraft !== null} onClick={() => void includeNote()}>
            Include this note in the book
          </button>}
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
    <MemoryChips project={project} detail={detail} collaborator={collaborator} />
    {error && <p role="alert">{error}</p>}
  </div>;
}
