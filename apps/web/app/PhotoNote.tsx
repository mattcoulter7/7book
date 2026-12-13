"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { inspectAsset } from "@7book/domain/account-gallery";
import { DraftConflict, InlineField } from "./projects/[id]/InlineMemory";
import { WorkspaceError } from "./projects/[id]/workspace-client";
import { ThoughtIcon } from "./ThoughtIcon";

export function PhotoNote({ asset, flushRef }: { asset: string; flushRef: RefObject<(() => Promise<boolean>) | null> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<Pick<Awaited<ReturnType<typeof inspectAsset>>, "context_note" | "context_revision" | "note_printable">>();
  const [failed, setFailed] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [including, setIncluding] = useState(false);
  const [includeError, setIncludeError] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  function close(restoreFocus: boolean) {
    void flushRef.current?.();
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailed(false);
    void fetch("/api/library?asset=" + asset, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!controller.signal.aborted) setNote((current) => !current || result.context_revision > current.context_revision ? result : current);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [asset, open]);
  useEffect(() => {
    if (open && note && document.activeElement === trigger.current) panel.current?.querySelector("textarea")?.focus();
  }, [open, Boolean(note)]);
  async function saveNote(text: string, revision: number) {
    const response = await fetch("/api/library", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "note", asset, text, revision }),
    });
    const result = await response.json().catch(() => null);
    if (response.status === 409) {
      const current = await fetch("/api/library?asset=" + asset, { cache: "no-store" });
      if (current.ok) {
        const saved = await current.json();
        setNote(saved);
        if (saved.context_note === text && saved.note_printable) return saved.context_revision;
        throw new DraftConflict(saved.context_note, saved.context_revision);
      }
    }
    if (!response.ok || !result) throw new WorkspaceError(result?.message ?? "Could not save your photo note.");
    setNote({ context_note: text, context_revision: result.revision, note_printable: result.note_printable });
    return result.revision;
  }
  async function includeNote() {
    if (!note || including) return;
    setIncluding(true); setIncludeError("");
    try { await saveNote(note.context_note, note.context_revision); }
    catch (error) { setIncludeError(error instanceof DraftConflict ? "This note changed. Review it before including it."
      : error instanceof Error ? error.message : "Could not include your note."); }
    finally { setIncluding(false); }
  }
  const legacyNote = note && !!note.context_note.trim() && !note.note_printable;

  return <>
    <button ref={trigger} type="button" className="icon-button thought-cloud" aria-label="What do you remember about this photo?"
      aria-controls={open ? panelId : undefined}
      title="What do you remember about this photo?" aria-expanded={open} onClick={() => {
        if (open) close(false); else setOpen(true);
      }} onKeyDown={(event) => { if (open && event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); close(true);
      } }}><ThoughtIcon /></button>
    {(open || note) && <div ref={panel} id={panelId} hidden={!open} className="lightbox-info photo-note" onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    }}>
      {note ? <>
        <small>{legacyNote ? "This note is private. Saving changes or including it here can show it in shared and exported books."
          : "This note can appear with the photo in books, including shared and exported copies."}</small>
        <InlineField kind="note" value={note.context_note} revision={note.context_revision} storageKey={"7book-photo-note-" + asset} flushRef={flushRef}
          onDraft={setNoteDraft} save={saveNote} reviewRecoveredNote={!note.note_printable} />
        {legacyNote && <button className="quiet" type="button" disabled={including || noteDraft !== null} onClick={() => void includeNote()}>
          Include this note in books
        </button>}
        {includeError && <p role="alert">{includeError}</p>}
      </>
        : <p role="status">{failed ? "Could not open your note. Close it and try again." : "Opening your note…"}</p>}
    </div>}
  </>;
}
