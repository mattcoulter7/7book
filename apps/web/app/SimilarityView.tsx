"use client";

import { Check, Circle, ScatterChart } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { GalleryPhoto } from "@7book/domain/account-gallery";
import type { readPhotoSimilarity } from "@7book/domain/photo-similarity";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";
import { arrangePhotos, drawConnections, makeRoomForPhoto, type Position } from "./similarity-layout";

type Plot = Awaited<ReturnType<typeof readPhotoSimilarity>>;
type PhotoAttributes = Pick<GalleryPhoto, "id" | "score" | "member" | "keeper">;
type OpenPhoto = (id: string, opener: HTMLButtonElement) => void;
type FilterPhotos = (assetIds: string[] | null) => void;
const viewportCenter = { x: .5, y: .5 };
const directions: Record<string, Position> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};

function PhotoMap({ plot, photos, inBook, openPhoto, onFilter }: {
  plot: Plot; photos?: PhotoAttributes[]; inBook: boolean; openPhoto: OpenPhoto; onFilter?: FilterPhotos;
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [radius, setRadius] = useState(24);
  const [anchor, setAnchor] = useState<string>();
  const [center, setCenter] = useState<Position>();
  const [filtered, setFiltered] = useState(false);
  const chart = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const markers = useRef(new Map<string, HTMLButtonElement>());
  const previous = useRef(new Map<string, Position>());
  const filter = useRef(onFilter);
  const diagramHint = useId();
  const radiusLabel = useId();
  const { points } = plot;
  const metadata = useMemo(() => new Map(photos?.map((photo) => [photo.id, photo])), [photos]);
  const placed = useMemo(() => arrangePhotos(points, size), [points, size]);
  const defaultAnchor = useMemo(() => points.reduce((nearest, point) =>
    Math.hypot(point.x - .5, point.y - .5) < Math.hypot(nearest.x - .5, nearest.y - .5) ? point : nearest).id, [points]);
  const active = anchor && placed.positions.has(anchor) ? anchor : center ? undefined : defaultAnchor;
  const layout = useMemo(() => makeRoomForPhoto(placed, size, active), [placed, size, active]);
  const circleCenter = center ?? viewportCenter;
  const origin = layout.positions.get(active ?? "") ?? { x: circleCenter.x * size.width, y: circleCenter.y * size.height };
  const range = Math.min(size.width, size.height) * radius / 100;
  const nearby = points.map((point) => {
    const position = layout.positions.get(point.id);
    const distance = position ? Math.hypot(position.x - origin.x, position.y - origin.y) : Infinity;
    return { point, distance };
  }).filter(({ distance }) => distance <= range).sort((a, b) => a.distance - b.distance).map(({ point }) => point);
  const nearbyKey = nearby.map(({ id }) => id).join(",");
  const nearbyIds = new Set(nearby.map(({ id }) => id));
  const focused = active ?? nearby[0]?.id ?? defaultAnchor;

  useLayoutEffect(() => {
    const node = chart.current!;
    const resize = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      setSize((current) => current.width === width && current.height === height ? current : { width, height });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    filter.current = onFilter;
  }, [onFilter]);
  useEffect(() => () => filter.current?.(null), []);
  useEffect(() => {
    filter.current?.(filtered ? (nearbyKey ? nearbyKey.split(",") : []) : null);
  }, [filtered, nearbyKey]);

  useLayoutEffect(() => {
    if (!size.width || !size.height) return;
    const element = canvas.current!;
    const ratio = window.devicePixelRatio || 1;
    element.width = size.width * ratio;
    element.height = size.height * ratio;
    const context = element.getContext("2d");
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    const start = new Map(previous.current);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const started = performance.now();
    let frame = 0;
    function render(now: number) {
      const progress = motion.matches ? 1 : Math.min(1, (now - started) / 260);
      const ease = 1 - (1 - progress) ** 3;
      for (const [id, target] of layout.positions) {
        const from = start.get(id) ?? layout.anchors.get(id) ?? target;
        const position = { x: from.x + (target.x - from.x) * ease, y: from.y + (target.y - from.y) * ease };
        previous.current.set(id, position);
        const marker = markers.current.get(id);
        if (marker) marker.style.transform = `translate3d(${position.x}px, ${position.y}px, 0) translate(-50%, -50%)`;
      }
      if (context) drawConnections(context, points, previous.current, size);
      if (progress < 1) frame = requestAnimationFrame(render);
    }
    render(started);
    return () => cancelAnimationFrame(frame);
  }, [layout, points, size]);

  function moveFocus(id: string, direction: Position) {
    const from = layout.positions.get(id);
    if (!from) return;
    let nearest: { id: string; distance: number } | undefined;
    for (const [candidate, position] of layout.positions) {
      const x = position.x - from.x;
      const y = position.y - from.y;
      if (x * direction.x + y * direction.y <= 0) continue;
      const distance = Math.hypot(x * (direction.x ? 1 : 2), y * (direction.y ? 1 : 2));
      if (!nearest || distance < nearest.distance) nearest = { id: candidate, distance };
    }
    const next = points[(points.findIndex((point) => point.id === id) + 1) % points.length];
    markers.current.get(nearest?.id ?? next.id)?.focus();
  }

  function attributes(id: string) {
    const photo = metadata.get(id);
    const score = photo?.score ?? null;
    const pick = !inBook || !photo?.member ? null : photo.keeper ? "Picked" : "Not picked";
    const colour = score === null ? undefined : `hsl(${Math.max(0, Math.min(100, score)) * 1.45 + 12} 54% 40%)`;
    return { score, pick, colour, details: [score === null ? "Unrated" : `Score ${score} out of 100`,
      pick ?? (inBook ? "Outside a memory" : null)].filter(Boolean).join(" · ") };
  }

  return <>
    <p id={diagramHint}>{points.length} {points.length === 1 ? "photo" : "photos"} on the map{plot.comparable > points.length
      ? ` · Sample of ${plot.comparable} comparable photos` : ""}. Lines connect each photo to its closest matches. Move the circle to explore a group.</p>
    <div className="similarity-plot" ref={chart} aria-describedby={diagramHint} role="group" aria-label="Photos on the map"
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        setCenter({ x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height });
        setAnchor(undefined);
      }}>
      <canvas ref={canvas} className="similarity-connections" aria-hidden="true" />
      <div className="similarity-radius" aria-hidden="true" style={{ left: origin.x, top: origin.y, width: range * 2, height: range * 2 }} />
      {points.map(({ id, name, x, y }) => {
        const { pick, colour, details } = attributes(id);
        return <button type="button" key={id} className="similarity-bin" tabIndex={id === focused ? 0 : -1}
          ref={(node) => { if (node) markers.current.set(id, node); else markers.current.delete(id); }}
          data-nearby={nearbyIds.has(id)} data-anchor={id === active} data-rated={Boolean(colour)}
          aria-label={`View ${name} · ${details}`} title={`${name} · ${details}`}
          style={{ "--map-marker-size": `${layout.markerSize}px`, "--map-score": colour,
            transform: `translate3d(${x * size.width}px, ${y * size.height}px, 0) translate(-50%, -50%)` } as CSSProperties}
          onFocus={() => setAnchor(id)} onClick={(event) => { setAnchor(id); openPhoto(id, event.currentTarget); }}
          onKeyDown={(event) => {
            const direction = directions[event.key];
            if (direction) { event.preventDefault(); moveFocus(id, direction); }
          }}>
          <img src={`/api/photos/${id}/thumbnail`} alt="" draggable={false} />
          {pick && <span className="similarity-pick" data-picked={pick === "Picked"} aria-hidden="true">
            {pick === "Picked" ? <Check size={12} /> : <Circle size={10} />}
          </span>}
        </button>;
      })}
    </div>
    <div className="similarity-legend" aria-label="Map legend">
      <span>Lower score <span className="similarity-heat" aria-hidden="true" /> Higher score</span>
      <span><span className="similarity-unrated" aria-hidden="true" /> Unrated</span>
      {inBook && <><span><Check size={14} aria-hidden="true" /> Picked</span><span><Circle size={12} aria-hidden="true" /> Not picked</span></>}
    </div>
    <div className="similarity-controls">
      <div className="similarity-range">
        <label htmlFor={radiusLabel}>Selection radius</label>
        <input id={radiusLabel} type="range" min="5" max="150" value={radius} onChange={(event) => setRadius(event.currentTarget.valueAsNumber)} />
      </div>
      <span role="status">{nearby.length} nearby {nearby.length === 1 ? "photo" : "photos"}</span>
      {onFilter && <button type="button" className="quiet" aria-pressed={filtered} onClick={() => setFiltered(!filtered)}>
        {filtered ? "Clear gallery filter" : "Filter gallery"}
      </button>}
    </div>
    {!!nearby.length && <PhotoStrip compact>{nearby.map(({ id, name }) => {
      const { details, pick, score } = attributes(id);
      return <button key={id} type="button" className="suggestion-photo similarity-nearby" aria-label={`View ${name} · ${details}`}
        title={`${name} · ${details}`} onClick={(event) => openPhoto(id, event.currentTarget)}>
        <img src={`/api/photos/${id}/thumbnail`} alt="" loading="lazy" />
        {(score !== null || pick === "Picked") && <span aria-hidden="true">{pick === "Picked" && <Check size={12} />}{score}</span>}
      </button>;
    })}</PhotoStrip>}
  </>;
}

export function SimilarityView({ assets, photos, inBook = false, openPhoto, onFilter }: {
  assets: string[]; photos?: PhotoAttributes[]; inBook?: boolean; openPhoto: OpenPhoto; onFilter?: FilterPhotos;
}) {
  const key = assets.join(",");
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [plot, setPlot] = useState<{ key: string; signature: string; data: Plot }>();
  const [failed, setFailed] = useState(false);
  const result = plot?.key === key ? plot.data : undefined;

  useEffect(() => {
    if (!open || !key) return;
    const stop = new AbortController();
    let timer = 0;
    async function update() {
      if (!document.hidden) {
        try {
          const response = await fetch("/api/photos/similarity", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ assets: key.split(",") }), signal: stop.signal });
          if (!response.ok) throw new Error();
          const signature = await response.text();
          const data = JSON.parse(signature) as Plot;
          if (!stop.signal.aborted) {
            setPlot((current) => current?.key === key && current.signature === signature ? current : { key, signature, data });
            setFailed(false);
          }
        } catch { if (!stop.signal.aborted) setFailed(true); }
      }
      if (!stop.signal.aborted) timer = window.setTimeout(() => void update(), 15_000);
    }
    setFailed(false);
    void update();
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [key, open]);

  if (!assets.length) return null;
  return <div className="similarity-view">
    <button type="button" ref={trigger} className="quiet" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <ScatterChart size={18} /> Similar photos
    </button>
    {open && <section id={id} className="similarity-panel" aria-label="Photo similarity map" onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
      {result?.points.length ? <PhotoMap plot={result} photos={photos} inBook={inBook} openPhoto={openPhoto} onFilter={onFilter} />
        : <p role="status">{failed ? "Could not open the similarity map. We’ll try again."
          : result ? "Photos will appear here as 7book finds similarities." : "Opening the similarity map…"}</p>}
    </section>}
  </div>;
}
