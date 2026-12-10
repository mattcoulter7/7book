"use client";

import { CalendarDays, Cloud, MapPin, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { readMemory } from "@7book/domain/memories";
import { PlacePicker } from "../../PlacePicker";
import { workspaceRequest } from "./workspace-client";

type Detail = NonNullable<Awaited<ReturnType<typeof readMemory>>>;
type Save = (text: string, expected: number) => Promise<number>;

export function InlineField({ value, revision, storageKey, save, kind }: {
  value: string; revision: number; storageKey: string; save: Save; kind: "title" | "description" | "note";
}) {
  const [editing, setEditing] = useState(kind === "note");
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const base = useRef(revision);
  const saving = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const last = useRef(value);
  const change = useRef<string | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    const saved = sessionStorage.getItem(storageKey);
    if (saved) {
      try {
        const item = JSON.parse(saved);
        if (typeof item.text === "string" && Number.isInteger(item.revision) && item.text !== value) {
          base.current = item.revision;
          setDraft(item.text);
          change.current = item.text;
          setStatus("Draft kept in this tab.");
          setEditing(true);
        }
      } catch {}
    }
    return () => window.clearTimeout(timer.current);
  }, [storageKey]);
  useEffect(() => {
    if (change.current === null && !saving.current && revision >= base.current) {
      base.current = revision;
      last.current = value;
      setDraft(null);
    }
  }, [value, revision]);

  async function flush(close = false) {
    window.clearTimeout(timer.current);
    const text = change.current;
    if (text === null || text === last.current || saving.current) { if (close && text === last.current) setEditing(kind === "note"); return; }
    if (kind === "title" && !text.trim()) { setStatus("Enter a title."); return; }
    saving.current = true;
    setStatus("Saving…");
    try {
      base.current = await save(text, base.current);
      last.current = text;
      if (change.current === text) {
        change.current = null;
        sessionStorage.removeItem(storageKey);
        setStatus("Saved");
        if (close && !cancelled.current) setEditing(kind === "note");
      } else if (change.current !== null) {
        sessionStorage.setItem(storageKey, JSON.stringify({ revision: base.current, text: change.current }));
        timer.current = window.setTimeout(() => void flush(), 350);
      }
    } catch (error) { setStatus(error instanceof Error ? error.message : "Could not save."); }
    finally { saving.current = false; }
  }

  function enter() {
    if (change.current === null) { base.current = revision; last.current = value; setDraft(null); }
    cancelled.current = false;
    setEditing(true);
  }
  function input(text: string) {
    cancelled.current = false;
    change.current = text;
    setDraft(text);
    sessionStorage.setItem(storageKey, JSON.stringify({ revision: base.current, text }));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), kind === "title" ? 850 : 700);
  }
  function cancel() {
    cancelled.current = true;
    window.clearTimeout(timer.current);
    change.current = null;
    sessionStorage.removeItem(storageKey);
    setDraft(last.current);
    setEditing(kind === "note");
    setStatus("");
  }

  const label = kind === "title" ? "Memory title" : kind === "description" ? "Memory description" : "What do you remember?";
  const text = draft ?? value;
  const editable = kind === "title" ? <input autoFocus aria-label={label} className="inline-title" maxLength={70} value={text}
    onChange={(event) => input(event.target.value)} onBlur={() => { if (!cancelled.current) void flush(true); }}
    onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void flush(true); }
      if (event.key === "Escape") { event.preventDefault(); cancel(); } }} />
    : <textarea autoFocus={kind !== "note"} aria-label={label} className="inline-description" rows={kind === "note" ? 3 : 5}
      maxLength={kind === "note" ? 2600 : 600} value={text}
      placeholder={kind === "note" ? "What happened? Who was there? What made it special?" : "How do you remember it?"}
      onChange={(event) => input(event.target.value)} onBlur={() => { if (!cancelled.current) void flush(false); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); cancel(); } }} />;
  return <div className={"inline-field inline-" + kind}>
    {editing ? editable : kind === "title"
      ? <h2 id="memory-edit-title"><button type="button" className="edit-in-place" onClick={enter}>{text || "Untitled memory"} <Pencil size={17} /></button></h2>
      : <button type="button" className="edit-in-place description-button" onClick={enter}>{text || "Add a few words about this memory"} <Pencil size={15} /></button>}
    {editing && kind !== "title" && <button className="quiet" type="button" onClick={() => void flush(true)}>{kind === "note" ? "Save note" : "Done"}</button>}
    {status && <small role="status">{status}{status !== "Saving…" && status !== "Saved" && change.current !== null &&
      <button className="quiet" type="button" onClick={() => void flush()}>Save again</button>}</small>}
  </div>;
}

export function memorySave(project: string, memory: string, field: "title" | "description"): Save {
  return async (text, expected) => {
    const result = await workspaceRequest(project, { type: "memory", memory, input: { op: "story", fields: { revision: expected, [field]: text } } });
    return result.revision;
  };
}

export function MemoryChips({ project, detail }: { project: string; detail: Detail }) {
  const memory = detail.memory;
  const router = useRouter();
  const [panel, setPanel] = useState<"date" | "place" | null>(null);
  const [message, setMessage] = useState("");
  async function save(fields: object) {
    try {
      await workspaceRequest(project, { type: "memory", memory: memory.id, input: { op: "story", fields: { revision: memory.revision, ...fields } } });
      setMessage("");
      setPanel(null);
      router.refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save."); }
  }
  return <div className="memory-chips">
    <div className="photo-actions">
      <button type="button" className="quiet chip" aria-expanded={panel === "date"} onClick={() => setPanel(panel === "date" ? null : "date")}>
        <CalendarDays size={16} /> {memory.start_date || "Pick a day"}</button>
      <button type="button" className="quiet chip" aria-expanded={panel === "place"} onClick={() => setPanel(panel === "place" ? null : "place")}>
        <MapPin size={16} /> {memory.location || (memory.location_confirmed ? "Place unknown" : "Pick a place")}</button>
    </div>
    {panel === "date" && <form className="chip-panel" onSubmit={(event) => {
      event.preventDefault(); const values = new FormData(event.currentTarget);
      void save({ startDate: values.get("day") || null, endDate: values.get("end") || values.get("day") || null });
    }}>
      <label>Day<input name="day" type="date" defaultValue={memory.start_date ?? ""} /></label>
      <label>Last day, if this lasted longer<input name="end" type="date" defaultValue={memory.end_date !== memory.start_date ? memory.end_date ?? "" : ""} /></label>
      <button>Save date</button>
    </form>}
    {panel === "place" && <div className="chip-panel"><PlacePicker initial={memory.latitude === null || memory.longitude === null ? undefined :
      { latitude: memory.latitude, longitude: memory.longitude, placeLabel: memory.location }} save={(value) => void save({
        location: value.placeLabel, locationConfirmed: true,
        coordinates: value.latitude === undefined || value.longitude === undefined ? null : { latitude: value.latitude, longitude: value.longitude },
      })} /></div>}
    {message && <p role="alert">{message}</p>}
  </div>;
}

export function MemoryStory({ project, detail }: { project: string; detail: Detail }) {
  const memory = detail.memory;
  const draft = detail.draft;
  const router = useRouter();
  const [noteOpen, setNoteOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [fit, setFit] = useState("");
  const prefix = `7book-draft-${memory.id}-`;
  const refresh = () => router.refresh();

  async function story(input: unknown) {
    setBusy(true); setError("");
    try { await workspaceRequest(project, { type: "story", memory: memory.id, input }); refresh(); }
    catch (error) { setError(error instanceof Error ? error.message : "Could not save."); }
    finally { setBusy(false); }
  }

  return <section className="workspace-section story-section">
    <h2>Memory story</h2>
    <InlineField kind="description" value={memory.description} revision={memory.revision} storageKey={prefix + "description"}
      save={async (text, expected) => { const result = await memorySave(project, memory.id, "description")(text, expected); refresh(); return result; }} />
    <div className="photo-actions">
      <button type="button" className="quiet thought-cloud" aria-expanded={noteOpen} onClick={() => setNoteOpen(!noteOpen)}><Cloud size={18} /> What do you remember?</button>
      <button type="button" disabled={busy || draft?.state === "pending"} onClick={() => void story({ op: "request", revision: memory.revision })}>Regenerate story</button>
      <button type="button" className="quiet" onClick={async () => {
        try {
          await workspaceRequest(project, { type: "textFit", memory: memory.id, input: { title: memory.title, description: memory.description,
            location: memory.location, start: memory.start_date, end: memory.end_date, picks: detail.picks.length || detail.suggestion.picks.length } });
          setFit("The saved story fits the spread.");
        } catch (error) { setFit(error instanceof Error ? error.message : "Could not check the text."); }
      }}>Check text fit</button>
    </div>
    {noteOpen && <div className="private-note">
      <InlineField kind="note" value={memory.context_note} revision={memory.context_revision} storageKey={prefix + "note"}
        save={async (text, expected) => {
          const result = await workspaceRequest(project, { type: "story", memory: memory.id, input: { op: "note", text, noteRevision: expected } });
          refresh(); return result.noteRevision;
        }} />
      <small>Your private note helps 7book draft a story.</small>
    </div>}
    {fit && <p role="status">{fit}</p>}
    {error && <p role="alert">{error}</p>}
    {draft?.state === "pending" && <p role="status">Writing your draft… <button className="quiet" onClick={() => void story({ op: "discard", draft: draft.id })}>Cancel</button></p>}
    {draft?.state === "failed" && <p role="status">The draft couldn’t finish. You can edit your story directly or ask for another draft.</p>}
    {draft?.state === "ready" && draft.output && <aside className="draft-fields private-note">
      <h3>{draft.output.title}</h3><p>{draft.output.description}</p>
      {draft.revision !== memory.revision && <p>The memory has changed since this draft started. Review your current story before applying it.</p>}
      <div className="photo-actions">
        <button disabled={busy} onClick={() => void story({ op: "apply", revision: memory.revision, draft: draft.id,
          title: draft.output?.title, description: draft.output?.description })}>Apply draft</button>
        <button className="quiet" disabled={busy} onClick={() => void story({ op: "discard", draft: draft.id })}>Keep mine</button>
      </div>
    </aside>}
    {draft?.state === "applied" && draft.applied_revision === memory.revision &&
      <button className="quiet" disabled={busy} onClick={() => void story({ op: "undo", revision: memory.revision, draft: draft.id })}>Undo draft</button>}
    <button className="quiet" type="button" disabled={busy} onClick={async () => {
      try { await workspaceRequest(project, { type: "memory", memory: memory.id, input: { op: "story", fields: {
        revision: memory.revision, included: !memory.included,
      } } }); refresh(); } catch (error) { setError(error instanceof Error ? error.message : "Could not save."); }
    }}>{memory.included ? "Leave this memory out of the book" : "Include this memory in the book"}</button>
  </section>;
}
