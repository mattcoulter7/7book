"use client";

import { useEffect, useState, type RefObject } from "react";
import type { inspectAsset } from "@7book/domain/account-gallery";
import { InlineField } from "./projects/[id]/InlineMemory";
import { ThoughtIcon } from "./ThoughtIcon";

export function PhotoNote({ asset, flushRef }: { asset: string; flushRef: RefObject<(() => Promise<boolean>) | null> }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<Pick<Awaited<ReturnType<typeof inspectAsset>>, "context_note" | "context_revision">>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailed(false);
    void fetch("/api/library?asset=" + asset, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => { if (!response.ok) throw new Error(); setNote(await response.json()); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [asset, open]);
  return <>
    <button type="button" className="icon-button thought-cloud" aria-label="What do you remember about this photo?"
      title="What do you remember about this photo?" aria-expanded={open} onClick={() => {
        if (open) void flushRef.current?.();
        setOpen(!open);
      }}><ThoughtIcon /></button>
    {open && <div className="lightbox-info photo-note">
      {note ? <InlineField kind="note" value={note.context_note} revision={note.context_revision} storageKey={"7book-photo-note-" + asset} flushRef={flushRef}
        save={async (text, revision) => {
          const response = await fetch("/api/library", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ op: "note", asset, text, revision }),
          });
          const result = await response.json();
          if (response.status === 409) {
            const current = await fetch("/api/library?asset=" + asset, { cache: "no-store" });
            if (current.ok) setNote(await current.json());
          }
          if (!response.ok) throw new Error(result.message ?? "Could not save your photo note.");
          setNote({ context_note: text, context_revision: result.revision });
          return result.revision;
        }} /> : <p role="status">{failed ? "Could not open your note. Close it and try again." : "Opening your note…"}</p>}
    </div>}
  </>;
}
