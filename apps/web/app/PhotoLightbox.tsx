"use client";

import { ChevronLeft, ChevronRight, ImageOff, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

export function PhotoLightbox({ asset, available = true, label, close, previous, next, children, returnFocus }: {
  asset: string; available?: boolean; label: string; close: () => void;
  previous?: () => void; next?: () => void; children?: ReactNode; returnFocus?: HTMLElement | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const overlay = dialog.current;
    const focused = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    overlay?.showModal();
    return () => {
      overlay?.close();
      requestAnimationFrame(() => { if (focused?.isConnected) focused.focus({ preventScroll: true }); });
    };
  }, []);

  return <dialog ref={dialog} className="lightbox" aria-label="Photo viewer" onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }} onKeyDown={(event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === "ArrowLeft" && previous) { event.preventDefault(); previous(); }
      if (event.key === "ArrowRight" && next) { event.preventDefault(); next(); }
    }}>
    <div className="lightbox-content">
      <button className="icon-button lightbox-close" aria-label="Close photo" title="Close photo" onClick={close}
        onPointerUp={(event) => {
          if (event.pointerType === "touch") { event.preventDefault(); requestAnimationFrame(close); }
        }} autoFocus><X size={21} /></button>
      <div className="lightbox-frame" onTouchStart={(event) => {
        const point = event.touches[0]; swipe.current = { x: point.clientX, y: point.clientY };
      }} onTouchEnd={(event) => {
        const start = swipe.current; swipe.current = null;
        const point = event.changedTouches[0];
        if (!start || Math.abs(point.clientY - start.y) > 45) return;
        if (point.clientX - start.x > 55) previous?.();
        if (point.clientX - start.x < -55) next?.();
      }}>
        {available ? <img key={asset} src={`/api/photos/${asset}/preview`} alt={label} /> : <ImageOff aria-label="Preview unavailable" size={42} />}
        {previous && <button className="icon-button lightbox-prev" aria-label="Previous photo" title="Previous photo" onClick={previous}><ChevronLeft /></button>}
        {next && <button className="icon-button lightbox-next" aria-label="Next photo" title="Next photo" onClick={next}><ChevronRight /></button>}
      </div>
      {children}
    </div>
  </dialog>;
}
