"use client";

import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { PhotoNote } from "./PhotoNote";

export function PhotoLightbox({ asset, available = true, label, close, previous, next, children, returnFocus, score }: {
  asset: string; available?: boolean; label: string; close: () => void;
  previous?: () => void; next?: () => void; children?: ReactNode; returnFocus?: HTMLElement | null; score?: number | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const flushNote = useRef<(() => Promise<boolean>) | null>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  function navigate(action: () => void) {
    void flushNote.current?.();
    action();
  }
  useEffect(() => {
    const overlay = dialog.current;
    const focused = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    overlay?.showModal();
    return () => {
      overlay?.close();
      requestAnimationFrame(() => { if (focused?.isConnected) focused.focus({ preventScroll: true }); });
    };
  }, []);

  return <dialog ref={dialog} className="lightbox" aria-label="Photo viewer" onCancel={(event) => { event.preventDefault(); navigate(close); }}
    onClick={(event) => { if (event.target === event.currentTarget) navigate(close); }} onKeyDown={(event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "ArrowLeft" && previous) { event.preventDefault(); navigate(previous); }
      if (event.key === "ArrowRight" && next) { event.preventDefault(); navigate(next); }
    }}>
    <div className="lightbox-content">
      <button className="icon-button lightbox-close" aria-label="Close photo" title="Close photo" onClick={() => navigate(close)}
        onPointerUp={(event) => {
          if (event.pointerType === "touch") { event.preventDefault(); requestAnimationFrame(() => navigate(close)); }
        }} autoFocus><X size={21} /></button>
      <div className="lightbox-frame" onTouchStart={(event) => {
        const point = event.touches[0]; swipe.current = { x: point.clientX, y: point.clientY };
      }} onTouchEnd={(event) => {
        const start = swipe.current; swipe.current = null;
        const point = event.changedTouches[0];
        if (!start || Math.abs(point.clientY - start.y) > 45) return;
        if (point.clientX - start.x > 55 && previous) navigate(previous);
        if (point.clientX - start.x < -55 && next) navigate(next);
      }}>
        {available ? <img key={asset} src={`/api/photos/${asset}/thumbnail`} alt={label} /> : <ImageOff aria-label="Preview unavailable" size={42} />}
        {previous && <button className="icon-button lightbox-prev" aria-label="Previous photo" title="Previous photo" onClick={() => navigate(previous)}><ChevronLeft /></button>}
        {next && <button className="icon-button lightbox-next" aria-label="Next photo" title="Next photo" onClick={() => navigate(next)}><ChevronRight /></button>}
      </div>
      <div className="lightbox-tools photo-rating-tools">
        {score != null && <div key={asset} className="photo-rating" aria-label={`7book assessment ${score} out of 100`}>
          <span className="rating-burst" aria-hidden="true"><span>{score >= 85 ? "POW!" : score >= 70 ? "BAM!" : score >= 50 ? "SNAP!" : "CLICK!"}</span></span>
          <span>7book assessment <strong>{score}/100</strong></span>
        </div>}
        <PhotoNote key={asset} asset={asset} flushRef={flushNote} />
      </div>
      {children}
    </div>
  </dialog>;
}
