"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Check, X } from "lucide-react";
import { useRef, useState } from "react";
import { emptySelection, extendSelection, selectedIds, toggleSelection } from "@7book/selection/ranges";
import type { listProjects } from "@7book/domain/projects";
import { PrintPage } from "../../../packages/book/PrintPage";
import type { Page } from "../../../packages/book/types";
import type { BookDimensions } from "../../../packages/book/formats";
import { changeSelectedBooks } from "./actions";

type Card = { project: Awaited<ReturnType<typeof listProjects>>[number]; cover?: { page: Page; dimensions: BookDimensions } };
type ArchiveChange = { id: string; revision: number }[];

export function BookCollection({ cards }: { cards: Card[] }) {
  const router = useRouter();
  const [selection, setSelection] = useState(emptySelection);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<ArchiveChange>();
  const checks = useRef(new Map<string, HTMLButtonElement>());
  const order = cards.map(({ project }) => project.id);
  const chosen = [...selectedIds(selection)].filter((id) => order.includes(id));
  const visible = undo ? cards.filter(({ project }) => !undo.some((record) => record.id === project.id)) : cards;

  function toggle(id: string, range: boolean) {
    if (!busy) setSelection((current) => range ? extendSelection(current, order, id) : toggleSelection(current, id));
  }

  async function archive(restore = false) {
    if (busy || (restore ? !undo?.length : !chosen.length)) return;
    setBusy(true);
    setError("");
    try {
      const result = await changeSelectedBooks(restore && undo ? { restore: undo } : { archive: chosen });
      if (!result.books) throw new Error(result.error);
      setUndo(restore ? undefined : result.books);
      setSelection(emptySelection());
      setNotice(`${result.books.length} ${result.books.length === 1 ? "book" : "books"} ${restore ? "restored" : "archived"}.`);
      router.refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not change your books."); }
    finally { setBusy(false); }
  }

  return <section className={chosen.length ? "book-collection is-selecting" : "book-collection"} aria-label="Your books"
    onKeyDown={(event) => {
      if (event.key === "Escape" && chosen.length) {
        checks.current.get(chosen[0])?.focus();
        setSelection(emptySelection());
      }
    }}>
    {error && <p role="alert">{error}</p>}
    {notice && <div className="photo-actions"><span role="status">{notice}</span>
      {undo && <button type="button" className="quiet" disabled={busy} onClick={() => void archive(true)}>Undo</button>}
    </div>}
    {visible.length === 0 && <div className="empty-block"><h2>{undo ? "All books archived" : "Make your first book"}</h2>
      {!undo && <p>Start with a title, then add the photos you want to remember.</p>}
    </div>}
    <ul className="books">{visible.map(({ project, cover }) => {
      const selected = chosen.includes(project.id);
      return <li key={project.id} className={selected ? "book-card chosen" : "book-card"}>
        <Link href={"/projects/" + project.id} onClick={(event) => {
          if (!chosen.length && !event.shiftKey) return;
          event.preventDefault();
          toggle(project.id, event.shiftKey);
        }} onKeyDown={(event) => {
          if (event.key === " ") { event.preventDefault(); toggle(project.id, event.shiftKey); }
        }}>
          {cover ? <span className="cover"><PrintPage page={cover.page} dimensions={cover.dimensions} source={(asset) => `/api/photos/${asset}/thumbnail`} /></span>
            : <span className="cover empty-book-cover" aria-hidden="true">{project.title}</span>}
          <strong>{project.title}</strong>
          <span className="counts">{project.memories} {project.memories === 1 ? "memory" : "memories"} · {project.photos} {project.photos === 1 ? "photo" : "photos"}</span>
          <span className="pill">{project.processing ? `${project.processing} processing` : !project.photos ? "Add photos" : "Open workspace"}</span>
        </Link>
        <button type="button" className="check-circle tile-select" aria-pressed={selected}
          ref={(button) => { if (button) checks.current.set(project.id, button); else checks.current.delete(project.id); }}
          aria-label={(selected ? "Deselect " : "Select ") + project.title}
          title={(selected ? "Deselect " : "Select ") + project.title} disabled={busy}
          onClick={(event) => toggle(project.id, event.shiftKey)}><Check size={16} /></button>
      </li>;
    })}</ul>
    {chosen.length > 0 && <div className="gallery-selection-bar" role="toolbar" aria-label="Selected book actions">
      <strong aria-live="polite">{chosen.length} selected</strong>
      <button type="button" className="quiet" disabled={busy} onClick={() => void archive()}><Archive size={18} /> Archive</button>
      <button className="icon-button" type="button" aria-label="Clear book selection" title="Clear book selection" disabled={busy}
        onClick={() => { checks.current.get(chosen[0])?.focus(); setSelection(emptySelection()); }}><X size={18} /></button>
    </div>}
  </section>;
}
