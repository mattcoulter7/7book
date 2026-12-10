"use client";

import { ScatterChart } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { readPhotoSimilarity } from "@7book/domain/photo-similarity";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";

type Plot = Awaited<ReturnType<typeof readPhotoSimilarity>>;

export function SimilarityView({ assets, openPhoto }: { assets: string[]; openPhoto: (id: string, opener: HTMLButtonElement) => void }) {
  const key = assets.join(",");
  const id = useId();
  const [open, setOpen] = useState(false);
  const [plot, setPlot] = useState<{ key: string; data: Plot }>();
  const [failed, setFailed] = useState(false);
  const [columns, setColumns] = useState(6);
  const [rows, setRows] = useState(6);
  const [active, setActive] = useState<string>();
  const chart = useRef<HTMLDivElement>(null);
  const marker = useRef(new Map<string, HTMLButtonElement>());
  const result = plot?.key === key ? plot.data : undefined;
  const points = result?.points ?? [];
  const groups = Map.groupBy(points, ({ x, y }) => `${Math.floor(x * columns)}:${Math.floor(y * rows)}`);
  const bins = [...groups.keys()].sort((a, b) => {
    const [ax, ay] = a.split(":").map(Number), [bx, by] = b.split(":").map(Number);
    return ay - by || ax - bx;
  });
  const focused = active && groups.has(active) ? active : bins[0];

  useEffect(() => {
    if (!open || !key) return;
    const stop = new AbortController();
    async function update() {
      setFailed(false);
      try {
        const response = await fetch("/api/photos/similarity", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ assets: key.split(",") }), signal: stop.signal });
        if (!response.ok) throw new Error();
        const data = await response.json() as Plot;
        if (!stop.signal.aborted) setPlot({ key, data });
      } catch { if (!stop.signal.aborted) setFailed(true); }
    }
    void update();
    const timer = window.setInterval(() => { if (!document.hidden) void update(); }, 15_000);
    return () => { stop.abort(); window.clearInterval(timer); };
  }, [key, open]);
  useEffect(() => {
    if (!chart.current) return;
    const observer = new ResizeObserver(([entry]) => {
      setColumns(Math.max(1, Math.floor(entry.contentRect.width / 44)));
      setRows(Math.max(1, Math.floor(entry.contentRect.height / 44)));
    });
    observer.observe(chart.current);
    return () => observer.disconnect();
  }, [open, points.length > 0]);

  if (!assets.length) return null;
  return <div className="similarity-view">
    <button type="button" className="quiet" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <ScatterChart size={18} /> Similar photos
    </button>
    {open && <section id={id} className="similarity-panel" aria-label="Photo similarity map">
      {!points.length ? <p role="status">{failed ? "Could not open the similarity map. We’ll try again."
        : result ? "Photos will appear here as 7book finds similarities." : "Opening the similarity map…"}</p> : <>
        <p>{points.length} {points.length === 1 ? "photo" : "photos"} on the map{result && result.comparable > points.length
          ? ` · Sample of ${result.comparable} analysed photos` : ""}. Similar photos appear closer together.</p>
        <div className="similarity-plot" ref={chart}>
          {points.map((point) => <span className="similarity-dot" aria-hidden="true" key={point.id}
            style={{ left: point.x * 100 + "%", top: point.y * 100 + "%" }} />)}
          {bins.map((bin) => {
            const [x, y] = bin.split(":").map(Number);
            const count = groups.get(bin)!.length;
            return <button type="button" className="similarity-bin" key={bin} ref={(node) => {
              if (node) marker.current.set(bin, node); else marker.current.delete(bin);
            }} tabIndex={bin === focused ? 0 : -1} aria-pressed={bin === focused}
              aria-label={count === 1 ? groups.get(bin)![0].name : `${count} nearby photos`}
              style={{ left: x / columns * 100 + "%", top: y / rows * 100 + "%", width: 100 / columns + "%", height: 100 / rows + "%" }}
              onClick={() => setActive(bin)} onFocus={() => setActive(bin)} onKeyDown={(event) => {
                const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
                if (!direction) return;
                event.preventDefault();
                const next = bins.at((bins.indexOf(bin) + direction + bins.length) % bins.length);
                if (next) marker.current.get(next)?.focus();
              }} />;
          })}
        </div>
        <PhotoStrip>{groups.get(focused)?.map(({ id, name }) => <button key={id} type="button" className="suggestion-photo"
          aria-label={"View " + name} title={name} onClick={(event) => openPhoto(id, event.currentTarget)}>
          <img src={`/api/photos/${id}/thumbnail`} alt="" loading="lazy" />
        </button>)}</PhotoStrip>
      </>}
    </section>}
  </div>;
}
