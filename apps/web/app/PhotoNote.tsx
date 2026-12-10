"use client";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import type { inspectAsset } from "@7book/domain/account-gallery";
import { DraftConflict, InlineField } from "./projects/[id]/InlineMemory";
import { WorkspaceError } from "./projects/[id]/workspace-client";
import { ThoughtIcon } from "./ThoughtIcon";

export function PhotoNote({ asset, flushRef }: { asset: string; flushRef: RefObject<(() => Promise<boolean>) | null> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<Pick<Awaited<ReturnType<typeof inspectAsset>>, "context_note" | "context_revision">>();
  const [failed, setFailed] = useState(false);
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
      {note ? <InlineField kind="note" value={note.context_note} revision={note.context_revision} storageKey={"7book-photo-note-" + asset} flushRef={flushRef}
        save={async (text, revision) => {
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
              if (saved.context_note === text) return saved.context_revision;
              throw new DraftConflict(saved.context_note, saved.context_revision);
            }
          }
          if (!response.ok || !result) throw new WorkspaceError(result?.message ?? "Could not save your photo note.");
          setNote({ context_note: text, context_revision: result.revision });
          return result.revision;
        }} /> : <p role="status">{failed ? "Could not open your note. Close it and try again." : "Opening your note…"}</p>}
    </div>}
  </>;
}
