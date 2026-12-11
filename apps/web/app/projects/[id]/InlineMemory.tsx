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

export function InlineField({ value, revision, storageKey, save, kind, onDraft, flushRef }: {
  value: string; revision: number; storageKey: string; save: Save; kind: "title" | "description" | "note";
  onDraft?: (text: string | null) => void; flushRef?: RefObject<(() => Promise<boolean>) | null>;
}) {
  const [editing, setEditing] = useState(kind === "note");
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState<DraftConflict | null>(null);
  const conflicting = useRef<DraftConflict | null>(null);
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
            timer.current = window.setTimeout(() => void flush(), 700);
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
    if (conflicting.current) return false;
    if (text === null || text === last.current) {
      change.current = null;
      removeStored();
      setStatus("");
      if (close) setEditing(kind === "note");
      return true;
    }
    if (kind === "title" && !text.trim()) { setStatus("Enter a title."); return false; }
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
    change.current = text;
    setDraft(text);
    onDraft?.(text);
    store(text, true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 700);
  }

  function cancel() {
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

  const label = kind === "title" ? "Memory title" : kind === "description" ? "Memory description" : "What do you remember?";
  const text = draft ?? value;
  const handleKey = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && kind !== "note" && !conflicting.current) { event.preventDefault(); event.stopPropagation(); cancel(); }
    if (event.key === "Enter" && kind === "title") {
      event.preventDefault();
      void flush(true).then((ok) => { if (ok) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true })); });
    }
  };
  const editable = kind === "title" ? <input autoFocus aria-label={label} className="inline-title" maxLength={70} value={text}
    onChange={(event) => input(event.target.value)} onBlur={() => void flush(true)} onKeyDown={handleKey} />
    : <textarea autoFocus={kind !== "note"} aria-label={label} className="inline-description" rows={kind === "note" ? 3 : 4}
      maxLength={kind === "note" ? 2600 : 600} value={text} placeholder={kind === "note" ? "What made it special?" : "How do you remember it?"}
      onChange={(event) => input(event.target.value)} onBlur={() => void flush(kind !== "note")} onKeyDown={handleKey} />;
  const enter = () => setEditing(true);
  return <div className={"inline-field inline-" + kind}>
    {editing ? editable : kind === "title"
      ? <h2 id="memory-edit-title"><button ref={trigger} type="button" className="edit-in-place" aria-label={"Edit memory title, " + text}
        onClick={enter}>{text || "Untitled memory"} <Pencil size={16} /></button></h2>
      : <button ref={trigger} type="button" className="edit-in-place description-button" aria-label="Edit memory description"
        onClick={enter}>{text || "Add a few words about this memory"} <Pencil size={15} /></button>}
    {status && <small role="status">{status}{!conflict && status.startsWith("Could not save") && change.current !== null &&
      <button className="quiet" type="button" onClick={() => void flush(kind !== "note")}>Try again</button>}</small>}
    {conflict && <div className="form-stack">
      <details><summary>Read the saved version</summary><p>{conflict.savedText || "The saved version is empty."}</p></details>
      <div className="photo-actions">
        <button className="quiet" type="button" onClick={() => resolveConflict(true)}>Use my draft</button>
        <button className="quiet" type="button" onClick={() => resolveConflict(false)}>Keep saved version</button>
      </div>
    </div>}
  </div>;
}

export function memorySave(project: string, memory: string, field: "title" | "description"): Save {
  return async (text, expected, previous) => {
    const persist = (revision: number) => workspaceRequest(project, { type: "memory", memory,
      input: { op: "story", fields: { revision, [field]: text } } });
    try { return (await persist(expected)).revision; }
    catch (error) {
      if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
      const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory);
      if (latest.memory[field].trim() === text.trim()) return latest.memory.revision;
      if (latest.memory[field].trim() !== previous.trim()) throw new DraftConflict(latest.memory[field], latest.memory.revision);
      return (await persist(latest.memory.revision)).revision;
    }
  };
}

export function MemoryChips({ project, detail }: { project: string; detail: Detail }) {
  const { memory, context } = detail;
  const router = useRouter();
  const [panel, setPanel] = useState<"date" | "place" | null>(null);
  const [message, setMessage] = useState("");
  async function save(fields: object) {
    const persist = (expected: number) => workspaceRequest(project, { type: "memory", memory: memory.id,
      input: { op: "story", fields: { revision: expected, ...fields } } });
    try {
      try { await persist(memory.revision); }
      catch (error) {
        if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
        const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
        const keys = "location" in fields ? ["location", "location_confirmed", "latitude", "longitude"] as const : ["start_date", "end_date", "date_confirmed"] as const;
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
        <MapPin size={16} /> {context.location || (context.inferred ? "Place from photos" : memory.location_confirmed ? "Place unknown" : "Pick a place")}</button>
    </div>
    {panel === "date" && <form className="chip-panel" onSubmit={(event) => {
      event.preventDefault(); const values = new FormData(event.currentTarget);
      void save({ startDate: values.get("day") || null, endDate: values.get("end") || values.get("day") || null });
    }}>
      <label>Day<input name="day" type="date" defaultValue={context.day ?? ""} /></label>
      <label>Last day, if this lasted longer<input name="end" type="date" defaultValue={memory.end_date !== memory.start_date ? memory.end_date ?? "" : ""} /></label>
      <button>Save date</button>
    </form>}
    {panel === "place" && <div className="chip-panel">
      {context.inferred && <p>Location estimated from the photos in this memory.</p>}
      <PlacePicker initial={{ ...context.place, placeLabel: context.location }} save={(value) => void save({
        location: value.placeLabel, locationConfirmed: true,
        coordinates: value.latitude === undefined || value.longitude === undefined ? null : { latitude: value.latitude, longitude: value.longitude },
      })} /></div>}
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function MemoryStory({ project, detail, picks, include, extra }: {
  project: string; detail: Detail; picks: number; include: () => void; extra?: React.ReactNode;
}) {
  const { memory, draft } = detail;
  const router = useRouter();
  const [noteOpen, setNoteOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fit, setFit] = useState("");
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);
  const cloud = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleFlush = useRef<(() => Promise<boolean>) | null>(null);
  const descriptionFlush = useRef<(() => Promise<boolean>) | null>(null);
  const noteFlush = useRef<(() => Promise<boolean>) | null>(null);
  const revision = useRef(memory.revision);
  revision.current = Math.max(revision.current, memory.revision);
  const prefix = "7book-draft-" + memory.id + "-";
  const title = titleDraft ?? memory.title;
  const description = descriptionDraft ?? memory.description;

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
          title, description, location: memory.location, start: memory.start_date, end: memory.end_date, picks,
        } });
        if (!cancelled) setFit("");
      } catch (error) {
        if (!cancelled) setFit(error instanceof WorkspaceError && error.code === "TEXT_OVERFLOW" ? error.message : "");
      }
    }, 320);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [project, memory.id, title, description, memory.location, memory.start_date, memory.end_date, picks]);

  function save(field: "title" | "description"): Save {
    return async (text, expected, previous) => {
      const next = await memorySave(project, memory.id, field)(text, expected, previous);
      revision.current = Math.max(revision.current, next);
      router.refresh();
      return next;
    };
  }

  async function story(op: "request" | "discard" | "apply" | "undo") {
    setBusy(true); setError("");
    try {
      if (op === "request" || op === "apply") {
        for (const field of [titleFlush, descriptionFlush, noteFlush]) {
          if (await field.current?.() === false) { setError("Resolve the unsaved edit before continuing."); return; }
        }
      }
      const input = op === "request" ? { op, revision: revision.current }
        : op === "discard" ? { op, draft: draft?.id }
        : op === "undo" ? { op, draft: draft?.id, revision: revision.current }
        : { op, draft: draft?.id, revision: revision.current, title: draft?.output?.title, description: draft?.output?.description };
      const result = await workspaceRequest(project, { type: "story", memory: memory.id, input });
      if (result.revision) revision.current = result.revision;
      router.refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not save."); }
    finally { setBusy(false); }
  }

  return <div className="memory-heading-content">
    <div className="memory-heading-tools">
      <div className="cloud-anchor" ref={cloud} onKeyDown={(event) => {
        if (event.key === "Escape" && noteOpen) { event.stopPropagation(); setNoteOpen(false); trigger.current?.focus(); }
      }}>
        <button ref={trigger} type="button" className="icon-button thought-cloud" aria-expanded={noteOpen} aria-controls="private-memory-note"
          aria-label="What do you remember?" title="What do you remember?" onClick={() => setNoteOpen(!noteOpen)}><Cloud size={22} /></button>
        <div className="private-note cloud-panel" id="private-memory-note" hidden={!noteOpen}>
          <h3>What do you remember?</h3>
          <InlineField kind="note" value={memory.context_note} revision={memory.context_revision} storageKey={prefix + "note"} flushRef={noteFlush}
            save={async (text, expected) => {
              try {
                const result = await workspaceRequest(project, { type: "story", memory: memory.id, input: { op: "note", text, noteRevision: expected } });
                revision.current = Math.max(revision.current, result.revision);
                router.refresh(); return result.noteRevision;
              } catch (error) {
                if (!(error instanceof WorkspaceError) || error.code !== "NOTE_CHANGED") throw error;
                const latest: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
                revision.current = Math.max(revision.current, latest.memory.revision);
                if (latest.memory.context_note === text) { router.refresh(); return latest.memory.context_revision; }
                throw new DraftConflict(latest.memory.context_note, latest.memory.context_revision);
              }
            }} />
          <small>Your private note helps 7book draft a story.</small>
          {draft?.state === "pending" ? <div className="photo-actions"><span role="status">Writing your draft…</span><button className="quiet" onClick={() => void story("discard")}>Cancel</button></div>
            : <button type="button" className="quiet" disabled={busy} onClick={() => void story("request")}><Sparkles size={17} /> Regenerate story</button>}
          {draft?.state === "failed" && <p role="status">The draft couldn’t finish. You can ask for another draft.</p>}
        </div>
      </div>
      <details className="memory-more">
        <summary className="icon-button" aria-label="Memory options" title="Memory options"><MoreHorizontal size={23} /></summary>
        <div className="private-note memory-menu">
          <button className="quiet" type="button" onClick={include}>{memory.included ? "Leave memory out of book" : "Include memory in book"}</button>
          {extra}
        </div>
      </details>
    </div>
    <InlineField kind="title" value={memory.title} revision={memory.revision} storageKey={prefix + "title"}
      save={save("title")} onDraft={setTitleDraft} flushRef={titleFlush} />
    <MemoryChips project={project} detail={detail} />
    <InlineField kind="description" value={memory.description} revision={memory.revision} storageKey={prefix + "description"}
      save={save("description")} onDraft={setDescriptionDraft} flushRef={descriptionFlush} />
    {fit && <p className="fit-warning" role="status">{fit}</p>}
    {error && <p role="alert">{error}</p>}
    {!noteOpen && draft?.state === "pending" && <p role="status"><Cloud size={16} /> Writing your draft…</p>}
    {draft?.state === "ready" && draft.output && <aside className="draft-fields private-note">
      <h3>{draft.output.title}</h3><p>{draft.output.description}</p>
      {(draft.revision !== memory.revision || titleDraft !== null || descriptionDraft !== null) && <p>Review both versions before applying the draft.</p>}
      <div className="photo-actions">
        <button disabled={busy} onClick={() => void story("apply")}>Apply draft</button>
        <button className="quiet" disabled={busy} onClick={() => void story("discard")}>Keep mine</button>
      </div>
    </aside>}
    {draft?.state === "applied" && draft.applied_revision === memory.revision &&
      <button className="quiet" disabled={busy} onClick={() => void story("undo")}>Undo draft</button>}
  </div>;
}
