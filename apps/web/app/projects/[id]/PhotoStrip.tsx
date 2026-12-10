"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

export function PhotoStrip({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  useEffect(() => {
    const strip = scroller.current!;
    const read = () => {
      const next = { previous: strip.scrollLeft > 2, next: strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 2 };
      setEdges((current) => current.previous === next.previous && current.next === next.next ? current : next);
    };
    const resize = new ResizeObserver(read);
    resize.observe(strip);
    resize.observe(content.current!);
    strip.addEventListener("scroll", read, { passive: true });
    read();
    return () => { resize.disconnect(); strip.removeEventListener("scroll", read); };
  }, []);
  function scroll(direction: number) {
    const strip = scroller.current!;
    strip.scrollBy({ left: direction * Math.round(strip.clientWidth * .76),
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  return <div className={compact ? "strip-wrap strip-compact" : "strip-wrap"}>
    <div className="board-strip" data-photo-strip ref={scroller} tabIndex={edges.previous || edges.next ? 0 : undefined}
      aria-label={edges.previous || edges.next ? "Scrollable photos" : undefined} onKeyDown={(event) => {
        if (event.target !== event.currentTarget || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault(); scroll(event.key === "ArrowRight" ? 1 : -1);
      }}>
      <div className="board-strip-inner" ref={content}>{children}</div>
    </div>
    {edges.previous && <button className="icon-button strip-arrow strip-previous" type="button" aria-label="Scroll to previous photos"
      title="Previous photos" onClick={() => scroll(-1)}><ChevronLeft size={20} /></button>}
    {edges.next && <button className="icon-button strip-arrow strip-next" type="button" aria-label="Scroll to more photos"
      title="More photos" onClick={() => scroll(1)}><ChevronRight size={20} /></button>}
  </div>;
}
