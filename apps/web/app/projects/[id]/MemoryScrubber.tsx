"use client";

import { useEffect, useRef, useState } from "react";

type Stop = { anchor: string; label: string; trip?: string; year?: string };

export function MemoryScrubber({ stops, jump, placeDays = false }: { stops: Stop[]; jump: (stop: Stop) => void; placeDays?: boolean }) {
  const [active, setActive] = useState(0);
  const landing = useRef<number | "moving">(undefined);
  const settle = useRef(0);
  useEffect(() => {
    let frame = 0;
    function update() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (landing.current === "moving" || landing.current === window.scrollY) return;
        landing.current = undefined;
        let next = 0;
        const header = document.querySelector<HTMLElement>(".project-head");
        const top = header && getComputedStyle(header).position === "sticky" ? header.offsetHeight + 17 : 20;
        for (const [index, stop] of stops.entries()) {
          const node = document.getElementById(stop.anchor);
          if (node?.getClientRects().length && node.getBoundingClientRect().top <= top) next = index;
        }
        setActive(next);
      });
    }
    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settle.current);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [stops]);

  const current = stops[Math.min(active, stops.length - 1)];
  if (stops.length < 2 || !current) return null;
  const year = stops.find(({ year }) => year)?.year;
  const last = stops.findLast(({ year }) => year)?.year;
  function select(index: number) {
    setActive(index);
    landing.current = "moving";
    jump(stops[index]);
    cancelAnimationFrame(settle.current);
    settle.current = requestAnimationFrame(() => { landing.current = window.scrollY; });
  }
  return <div className="memory-scrubber">
    <span aria-hidden="true">{year}</span>
    <div className="memory-scrubber-track">
    <input type="range" min={0} max={stops.length - 1} value={Math.min(active, stops.length - 1)}
      aria-label={placeDays ? "Jump to a memory" : "Jump to a trip or memory"} aria-orientation="vertical" aria-valuetext={current.label}
      onChange={(event) => select(event.currentTarget.valueAsNumber)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        select(Math.max(0, Math.min(stops.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
      }} />
    </div>
    <span aria-hidden="true">{last && last !== year ? last : ""}</span>
    <output aria-hidden="true">{current.label}</output>
  </div>;
}
