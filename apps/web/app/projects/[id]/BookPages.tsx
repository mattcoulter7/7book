"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { PrintPage } from "../../../../../packages/book/PrintPage";
import type { Page } from "../../../../../packages/book/types";

const thumbnail = (asset: string) => "/api/photos/" + asset + "/thumbnail";
type Turn = { direction: -1 | 1; progress: number; settling?: boolean };

export function BookPages({ pages, requested, project, zoom }: {
  pages: Page[]; requested?: string; project: string; zoom: boolean;
}) {
  const spreads: Page[][] = [];
  for (const page of pages) {
    if (page.side === "right" && spreads.at(-1)?.[0].side === "left") spreads.at(-1)!.push(page);
    else spreads.push([page]);
  }
  const [number, setNumber] = useState(Number(requested) || 1);
  const router = useRouter();
  useEffect(() => { setNumber(Number(requested) || 1); }, [requested]);
  const index = Math.max(0, spreads.findIndex((items) => items.some((page) => page.number === number)));
  const spread = spreads[index];
  const [turn, setTurn] = useState<Turn | null>(null);
  const gesture = useRef<{ id: number; x: number; width: number; direction: -1 | 1 } | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const enlarge = useRef<HTMLAnchorElement>(null);
  const wasZoomed = useRef(zoom);
  useEffect(() => {
    if (zoom) dialog.current?.showModal();
    else if (wasZoomed.current) enlarge.current?.focus({ preventScroll: true });
    wasZoomed.current = zoom;
    return () => clearTimeout(timeout.current);
  }, [zoom]);

  const page = spread?.[0];
  const pageUrl = (value: number, enlarged = zoom) =>
    `/projects/${project}?view=book&page=${value}${enlarged ? "&zoom=1" : ""}#book-pages`;
  function go(target: number) {
    const next = spreads[target]?.[0].number;
    if (next === undefined) return;
    setNumber(next);
    window.history.replaceState(window.history.state, "", pageUrl(next));
  }
  function settle(direction: -1 | 1, commit: boolean) {
    if (!spreads[index + direction] || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setTurn(null);
      if (commit) go(index + direction);
      return;
    }
    setTurn({ direction, progress: commit ? 1 : 0, settling: true });
    timeout.current = setTimeout(() => {
      if (commit) go(index + direction);
      setTurn(null);
    }, 260);
  }
  function turnPage(direction: -1 | 1) {
    if (turn || !spreads[index + direction]) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { go(index + direction); return; }
    setTurn({ direction, progress: 0 });
    timeout.current = setTimeout(() => settle(direction, true), 30);
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || turn || gesture.current ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - box.left) / box.width;
    const direction = fraction >= .65 ? 1 : fraction <= .35 ? -1 : 0;
    if (!direction || !spreads[index + direction]) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, x: event.clientX, width: box.width, direction };
    setTurn({ direction, progress: 0 });
  }
  function progress(x: number) {
    const drag = gesture.current!;
    return Math.max(0, Math.min(1, (drag.x - x) * drag.direction / (drag.width * .65)));
  }
  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const complete = commit && progress(event.clientX) >= .25;
    gesture.current = null;
    settle(drag.direction, complete);
  }

  const forward = turn?.direction === 1;
  const target = turn ? spreads[index + turn.direction] : undefined;
  const left = (items?: Page[]) => items?.find((item) => item.side === "left");
  const right = (items?: Page[]) => items?.find((item) => item.side === "right");
  const surface = (item?: Page) => item && <PrintPage page={item} source={thumbnail} />;
  const center = (items?: Page[]) => items?.length === 1 ? (items[0].side === "right" ? -25 : 25) : 0;
  const offset = center(spread) + (turn?.progress ?? 0) * (center(target) - center(spread));
  const content = <>
    <div className="section-heading"><h2>{page?.label === "Title" ? "Cover" : page?.label ?? "Book preview"}</h2>
      <Link ref={enlarge} href={pageUrl(page?.number ?? 1, !zoom)} className="quiet">{zoom ? "Fit to screen" : "Enlarge preview"}</Link>
    </div>
    {page ? <>
      <div className="book-spread" aria-label="Book pages" onPointerDown={start}
        onPointerMove={(event) => {
          const drag = gesture.current;
          if (drag?.id === event.pointerId) setTurn({ direction: drag.direction, progress: progress(event.clientX) });
        }} onPointerUp={(event) => finish(event, true)} onPointerCancel={(event) => finish(event, false)}
        onLostPointerCapture={(event) => finish(event, false)}>
        <div className={turn?.settling ? "book-open settling" : "book-open"} style={{ transform: `translateX(${offset}%)` }}>
          <div className="print-sheet book-leaf">{surface(target && !forward ? left(target) : left(spread))}</div>
          <div className="print-sheet book-leaf">{surface(target && forward ? right(target) : right(spread))}</div>
          {turn && <div aria-hidden="true" data-page-turn={turn.progress.toFixed(3)}
            className={`book-turn ${forward ? "forward" : "backward"}${turn.settling ? " settling" : ""}`}
            style={{ transform: `rotateY(${-turn.direction * turn.progress * 180}deg)` }}>
            <div className="print-sheet turn-front">{surface(forward ? right(spread) : left(spread))}</div>
            <div className="print-sheet turn-back">{surface(forward ? left(target) : right(target))}</div>
          </div>}
        </div>
      </div>
      <div className="section-heading print-nav">
        <div className="photo-actions">
          <button type="button" className="quiet" aria-disabled={index === 0 || !!turn} onClick={() => turnPage(-1)}>← Previous</button>
          <span aria-live="polite">{spread.length === 2 ? `Pages ${page.number}–${spread[1].number}` : `Page ${page.number}`} of {pages.length}</span>
          <button type="button" className="quiet" aria-disabled={index === spreads.length - 1 || !!turn} onClick={() => turnPage(1)}>Next →</button>
        </div>
        {page.memory && <Link className="button coral" href={`/projects/${project}?view=memories&memory=${page.memory}&page=${page.number}`}>Edit memory</Link>}
      </div>
      <nav className="spread-index" aria-label="Jump to a spread">
        {spreads.map(([item], position) => <button type="button" className="quiet" key={item.number} aria-disabled={!!turn}
          onClick={() => { if (!turn) go(position); }} aria-current={index === position ? "page" : undefined}>{item.label === "Title" ? "Cover" : item.label}</button>)}
      </nav>
    </> : <p>Add a memory to see pages here.</p>}
  </>;

  return zoom
    ? <dialog ref={dialog} id="book-pages" className="workspace-section preview-section preview-dialog" aria-label="Enlarged book preview"
        onCancel={(event) => { event.preventDefault(); router.replace(pageUrl(page?.number ?? 1, false), { scroll: false }); }}>{content}</dialog>
    : <section id="book-pages" className="workspace-section preview-section">{content}</section>;
}
