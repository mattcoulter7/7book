"use client";

import { useEffect, useRef, useState } from "react";

type Stop = { anchor: string; label: string; trip?: string; year?: string };

export function MemoryScrubber({ stops, jump }: { stops: Stop[]; jump: (stop: Stop) => void }) {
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
  return <div className="memory-scrubber">
    <span aria-hidden="true">{year}</span>
    <input type="range" min={0} max={stops.length - 1} value={Math.min(active, stops.length - 1)}
      aria-label="Jump to a trip or memory" aria-valuetext={current.label}
      onChange={(event) => {
        const index = event.currentTarget.valueAsNumber;
        setActive(index);
        landing.current = "moving";
        jump(stops[index]);
        cancelAnimationFrame(settle.current);
        settle.current = requestAnimationFrame(() => { landing.current = window.scrollY; });
      }} />
    <span aria-hidden="true">{last && last !== year ? last : ""}</span>
    <output aria-hidden="true">{current.label}</output>
  </div>;
}
