"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Archive, Check, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { emptySelection, extendSelection, selectedIds, toggleSelection } from "@7book/selection/ranges";
import type { listProjects } from "@7book/domain/projects";
import { PrintPage } from "../../../packages/book/PrintPage";
import type { Page } from "../../../packages/book/types";
import type { BookDimensions } from "../../../packages/book/formats";
import { bookFormats, type BookSize } from "../../../packages/book/formats";
import { changeSelectedBooks } from "./actions";
import { mouseHover } from "./mouse-hover";
import styles from "./Bookshelf.module.css";

type Card = { project: Awaited<ReturnType<typeof listProjects>>[number]; cover?: { page: Page; dimensions: BookDimensions }; pages?: number; size?: BookSize; places?: string[]; hasDownloads?: boolean };
type ArchiveChange = { id: string; revision: number }[];

export function BookCollection({ cards }: { cards: Card[] }) {
  const router = useRouter();
  const [selection, setSelection] = useState(emptySelection);
  const [selectionMode, setSelectionMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<ArchiveChange>();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("created");
  const [resume, setResume] = useState<Record<string, string>>({});
  useEffect(() => {
    try {
      setResume(Object.fromEntries(cards.flatMap(({ project }) => {
        const saved = localStorage.getItem(`7book-resume:${project.id}`);
        return saved?.startsWith(`/projects/${project.id}?`) ? [[project.id, saved]] : [];
      })));
    } catch {}
  }, [cards]);
  const checks = useRef(new Map<string, HTMLButtonElement>());
  const words = query.trim().normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
  const visible = cards.filter(({ project, places }) => (!undo || !undo.some((record) => record.id === project.id)) &&
    [project.title, ...places ?? []].some(value => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase().includes(words))).sort((left, right) => sort === "title" ? left.project.title.localeCompare(right.project.title)
      : sort === "created" ? new Date(right.project.created_at).getTime() - new Date(left.project.created_at).getTime() : 0);
  const order = visible.map(({ project }) => project.id);
  const chosen = [...selectedIds(selection)].filter((id) => cards.some(({ project }) => project.id === id));
  const hidden = chosen.filter((id) => !order.includes(id));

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
      setSelectionMode(false);
      setNotice(`${result.books.length} ${result.books.length === 1 ? "book" : "books"} ${restore ? "restored" : "archived"}.`);
      router.refresh();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not change your books."); }
    finally { setBusy(false); }
  }

  return <section className={`book-collection ${styles.collection}${chosen.length || selectionMode ? " is-selecting" : ""}`} aria-label="Your books"
    onKeyDown={(event) => {
      if (event.key === "Escape" && (chosen.length || selectionMode)) {
        checks.current.get(chosen[0])?.focus();
        setSelection(emptySelection());
        setSelectionMode(false);
      }
    }}>
    {error && <p role="alert">{error}</p>}
    {notice && <div className="photo-actions"><span role="status">{notice}</span>
      {undo && <button type="button" className="quiet" disabled={busy} onClick={() => void archive(true)}>Undo</button>}
    </div>}
    {cards.length > 0 && <div className={`photo-actions ${styles.filters}`}><input type="search" aria-label="Find books" placeholder="Find a book or place" value={query} onChange={(event) => setQuery(event.target.value)} />
      <select aria-label="Sort books" value={sort} onChange={(event) => setSort(event.target.value)}><option value="recent">Recently opened</option><option value="created">Newest first</option><option value="title">Title A–Z</option></select>
      <button type="button" className="quiet" aria-pressed={selectionMode || chosen.length > 0} onClick={() => { if (selectionMode || chosen.length) { setSelection(emptySelection()); setSelectionMode(false); } else setSelectionMode(true); }}>{selectionMode || chosen.length ? "Done" : "Select books"}</button></div>}
    {visible.length === 0 && <div className="empty-block"><h2>{query ? "No matching books" : undo ? "All books archived" : "Make your first book"}</h2>
      {!undo && !query && <p>Add the photos you want to remember. 7book prepares the pages for you.</p>}
    </div>}
    <ul className={`books ${styles.shelf}`}>{visible.map(({ project, cover, pages, size, hasDownloads }) => {
      const selected = chosen.includes(project.id);
      return <li key={project.id} className={selected ? "book-card chosen" : "book-card"} {...mouseHover}>
        <Link href={"/projects/" + project.id} onClick={(event) => {
          if (!chosen.length && !selectionMode && !event.shiftKey) return;
          event.preventDefault();
          toggle(project.id, event.shiftKey);
        }} onKeyDown={(event) => {
          if (event.key === " ") { event.preventDefault(); toggle(project.id, event.shiftKey); }
        }}>
          {cover ? <span className="cover"><PrintPage page={cover.page} dimensions={cover.dimensions} source={(asset) => `/api/photos/${asset}/thumbnail`} /></span>
            : <span className="cover empty-book-cover" aria-hidden="true">{project.title}</span>}
          <strong>{project.title}</strong>
          <span className="counts">{project.photos} {project.photos === 1 ? "photo" : "photos"}{project.memories > 0 && pages !== undefined && ` · ${pages} ${pages === 1 ? "page" : "pages"}`}{size && ` · ${bookFormats[size].label.split(" · ").at(-1)}`}</span>
          <span className="pill">{project.memories ? "View book" : project.processing ? "Making your book" : !project.photos ? "Add photos" : "Find places"}</span>
        </Link>
        {!chosen.length && resume[project.id] && <Link href={resume[project.id]} className="quiet book-resume" aria-label={`Resume ${project.title}`}>Resume</Link>}
        {!chosen.length && !selectionMode && hasDownloads && <Link href={`/projects/${project.id}?view=book&download=1`} className={styles.download}>Downloads</Link>}
        <button type="button" className="check-circle tile-select" aria-pressed={selected}
          ref={(button) => { if (button) checks.current.set(project.id, button); else checks.current.delete(project.id); }}
          aria-label={(selected ? "Deselect " : "Select ") + project.title}
          title={(selected ? "Deselect " : "Select ") + project.title} disabled={busy}
          onClick={(event) => toggle(project.id, event.shiftKey)}><Check size={16} /></button>
      </li>;
    })}</ul>
    {chosen.length > 0 && <div className={`gallery-selection-bar ${styles.shelfSelection}`} role="toolbar" aria-label="Selected book actions">
      <strong aria-live="polite">{chosen.length} selected{hidden.length > 0 && ` · ${hidden.length} hidden`}</strong>
      {hidden.length > 0 && <button type="button" className="quiet" onClick={() => setSelection({ ...emptySelection(), base: new Set(chosen.filter((id) => order.includes(id))) })}>Clear hidden selection</button>}
      <button type="button" className="quiet" disabled={busy} onClick={() => void archive()}><Archive size={18} /> Archive</button>
      <button className="icon-button" type="button" aria-label="Clear book selection" title="Clear book selection" disabled={busy}
        onClick={() => { checks.current.get(chosen[0])?.focus(); setSelection(emptySelection()); setSelectionMode(false); }}><X size={18} /></button>
    </div>}
  </section>;
}
