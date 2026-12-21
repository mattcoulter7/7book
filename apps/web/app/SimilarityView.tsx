"use client";

import { Check, Circle, Home, Minus, Plus, ScatterChart } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { GalleryPhoto } from "@7book/domain/account-gallery";
import type { readPhotoSimilarity } from "@7book/domain/photo-similarity";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";
import { arrangePhotos, drawConnections, zoomCamera, type Camera, type Position } from "./similarity-layout";

type Plot = Awaited<ReturnType<typeof readPhotoSimilarity>>;
type PhotoAttributes = Pick<GalleryPhoto, "id" | "score" | "member" | "keeper">;
type OpenPhoto = (id: string, opener: HTMLButtonElement) => void;
type FilterPhotos = (assetIds: string[] | null) => void;
const viewportCenter = { x: .5, y: .5 };
const initialCamera = { x: 0, y: 0, scale: 1 };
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
  const [camera, setCamera] = useState<Camera>(initialCamera);
  const chart = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const markers = useRef(new Map<string, HTMLButtonElement>());
  const pointers = useRef(new Map<number, Position>());
  const dragged = useRef(false);
  const filter = useRef(onFilter);
  const diagramHint = useId();
  const radiusLabel = useId();
  const { points } = plot;
  const metadata = useMemo(() => new Map(photos?.map((photo) => [photo.id, photo])), [photos]);
  const placed = useMemo(() => arrangePhotos(points, size), [points, size]);
  const defaultAnchor = useMemo(() => points.reduce((nearest, point) =>
    Math.hypot(point.x - .5, point.y - .5) < Math.hypot(nearest.x - .5, nearest.y - .5) ? point : nearest).id, [points]);
  const active = anchor && placed.positions.has(anchor) ? anchor : center ? undefined : defaultAnchor;
  const positions = useMemo(() => new Map([...placed.positions].map(([id, position]) => [id, {
    x: position.x * camera.scale + camera.x, y: position.y * camera.scale + camera.y,
  }])), [placed, camera]);
  const circleCenter = center ?? viewportCenter;
  const origin = placed.positions.get(active ?? "") ?? { x: circleCenter.x * size.width, y: circleCenter.y * size.height };
  const distances = points.map((point) => {
    const position = placed.positions.get(point.id);
    const distance = position ? Math.hypot(position.x - origin.x, position.y - origin.y) : Infinity;
    return { point, distance };
  });
  const extent = distances.reduce((maximum, { distance }) => Number.isFinite(distance) ? Math.max(maximum, distance) : maximum, 0);
  const range = extent * radius / 100;
  const nearby = distances.filter(({ distance }) => distance <= range).sort((a, b) => a.distance - b.distance).map(({ point }) => point);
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
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const bounds = node.getBoundingClientRect();
      const amount = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      setCamera((current) => zoomCamera(current, Math.exp(-amount * .002), {
        x: event.clientX - bounds.left, y: event.clientY - bounds.top,
      }));
    }
    node.addEventListener("wheel", wheel, { passive: false });
    return () => { observer.disconnect(); node.removeEventListener("wheel", wheel); };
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
    const width = Math.round(size.width * ratio);
    const height = Math.round(size.height * ratio);
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    const context = element.getContext("2d");
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawConnections(context, points, positions, size);
  }, [positions, points, size]);

  function zoom(factor: number) {
    setCamera((current) => zoomCamera(current, factor, { x: size.width / 2, y: size.height / 2 }));
  }

  function moveFocus(id: string, direction: Position) {
    const from = positions.get(id);
    if (!from) return;
    let nearest: { id: string; distance: number } | undefined;
    for (const [candidate, position] of positions) {
      const x = position.x - from.x;
      const y = position.y - from.y;
      if (x * direction.x + y * direction.y <= 0) continue;
      const distance = Math.hypot(x * (direction.x ? 1 : 2), y * (direction.y ? 1 : 2));
      if (!nearest || distance < nearest.distance) nearest = { id: candidate, distance };
    }
    const next = points[(points.findIndex((point) => point.id === id) + 1) % points.length];
    markers.current.get(nearest?.id ?? next.id)?.focus({ preventScroll: true });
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
      ? ` · Sample of ${plot.comparable} comparable photos` : ""}. Drag or use arrow keys to pan. Scroll or pinch to zoom. Select a spot to explore nearby photos.</p>
    <div className="similarity-map-shell"><div className="similarity-plot" ref={chart} tabIndex={0} aria-describedby={diagramHint} role="group" aria-label="Photos on the map"
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        const direction = directions[event.key];
        if (direction) setCamera((current) => ({ ...current, x: current.x - direction.x * 48, y: current.y - direction.y * 48 }));
        else if (["+", "="].includes(event.key)) zoom(1.4);
        else if (event.key === "-") zoom(1 / 1.4);
        else if (event.key === "Home") setCamera(initialCamera);
        else return;
        event.preventDefault();
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        if (!pointers.current.size) dragged.current = false;
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      }}
      onPointerMove={(event) => {
        const previous = pointers.current.get(event.pointerId);
        if (!previous) return;
        const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
        const x = event.clientX - previous.x, y = event.clientY - previous.y;
        if (!dragged.current && !other && Math.hypot(x, y) < 5) return;
        dragged.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (!other) setCamera((current) => ({ ...current, x: current.x + x, y: current.y + y }));
        else {
          const bounds = event.currentTarget.getBoundingClientRect();
          const before = Math.hypot(other.x - previous.x, other.y - previous.y);
          const after = Math.hypot(other.x - event.clientX, other.y - event.clientY);
          const origin = { x: (other.x + previous.x) / 2 - bounds.left, y: (other.y + previous.y) / 2 - bounds.top };
          setCamera((current) => {
            const next = zoomCamera(current, before > 0 ? after / before : 1, origin);
            return { ...next, x: next.x + x / 2, y: next.y + y / 2 };
          });
        }
      }}
      onPointerUp={(event) => { pointers.current.delete(event.pointerId); }}
      onPointerCancel={(event) => { pointers.current.delete(event.pointerId); }}
      onPointerLeave={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) pointers.current.delete(event.pointerId);
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || dragged.current) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        setCenter({ x: (event.clientX - bounds.left - camera.x) / (bounds.width * camera.scale),
          y: (event.clientY - bounds.top - camera.y) / (bounds.height * camera.scale) });
        setAnchor(undefined);
      }}>
      <canvas ref={canvas} className="similarity-connections" aria-hidden="true" />
      <div className="similarity-radius" aria-hidden="true" style={{ left: origin.x * camera.scale + camera.x, top: origin.y * camera.scale + camera.y,
        width: range * camera.scale * 2, height: range * camera.scale * 2 }} />
      {points.map(({ id, name }) => {
        const { pick, colour, details } = attributes(id);
        const { x, y } = positions.get(id)!;
        return <button type="button" key={id} className="similarity-bin" tabIndex={id === focused ? 0 : -1}
          ref={(node) => { if (node) markers.current.set(id, node); else markers.current.delete(id); }}
          data-nearby={nearbyIds.has(id)} data-anchor={id === active} data-rated={Boolean(colour)}
          aria-label={`View ${name} · ${details}`} title={`${name} · ${details}`}
          style={{ "--map-marker-size": `${placed.markerSize}px`, "--map-score": colour,
            transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)` } as CSSProperties}
          onFocus={() => {
            setAnchor(id);
            const padding = placed.markerSize / 2 + 6;
            if (x < padding || x > size.width - padding || y < padding || y > size.height - padding) {
              setCamera((current) => ({ ...current, x: current.x + size.width / 2 - x, y: current.y + size.height / 2 - y }));
            }
          }} onClick={(event) => { setAnchor(id); openPhoto(id, event.currentTarget); }}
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
    <div className="similarity-map-zoom photo-actions" role="group" aria-label="Map zoom">
      <button type="button" className="icon-button" aria-label="Zoom in" title="Zoom in" disabled={camera.scale >= 8} onClick={() => zoom(1.4)}><Plus size={18} /></button>
      <button type="button" className="icon-button" aria-label="Zoom out" title="Zoom out" disabled={camera.scale <= 1} onClick={() => zoom(1 / 1.4)}><Minus size={18} /></button>
      <button type="button" className="icon-button" aria-label="Reset map view" title="Reset map view" onClick={() => setCamera(initialCamera)}><Home size={18} /></button>
    </div></div>
    <div className="similarity-legend" aria-label="Map legend">
      <span>Lower score <span className="similarity-heat" aria-hidden="true" /> Higher score</span>
      <span><span className="similarity-unrated" aria-hidden="true" /> Unrated</span>
      {inBook && <><span><Check size={14} aria-hidden="true" /> Picked</span><span><Circle size={12} aria-hidden="true" /> Not picked</span></>}
    </div>
    <div className="similarity-controls">
      <div className="similarity-range">
        <label htmlFor={radiusLabel}>Selection radius</label>
        <input id={radiusLabel} type="range" min="1" max="100" value={radius} onChange={(event) => setRadius(event.currentTarget.valueAsNumber)} />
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

export function SimilarityView({ assets, photos, inBook = false, openPhoto, onFilter, areaFiltered = false, project, scopeQuery }: {
  assets: string[]; photos?: PhotoAttributes[]; inBook?: boolean; areaFiltered?: boolean; openPhoto: OpenPhoto; onFilter?: FilterPhotos;
  project?: string; scopeQuery?: Record<string, unknown>;
}) {
  const key = scopeQuery ? JSON.stringify(scopeQuery) : [...assets].sort().join(",");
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
            body: JSON.stringify(scopeQuery ? { scope: scopeQuery } : { assets: key.split(","), project }), signal: stop.signal });
          if (!response.ok) throw new Error();
          const signature = await response.text();
          const data = JSON.parse(signature) as Plot;
          if (!stop.signal.aborted) {
            setPlot((current) => current?.key === key && current.signature === signature ? current : { key, signature, data });
            setFailed(false);
            if (data.points.length) return;
          }
        } catch { if (!stop.signal.aborted) setFailed(true); }
      }
      if (!stop.signal.aborted) timer = window.setTimeout(() => void update(), 15_000);
    }
    setFailed(false);
    void update();
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [key, open, project]);

  if (!assets.length && !areaFiltered) return null;
  return <div className="similarity-view">
    <button type="button" ref={trigger} className="quiet" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => {
      if (!open) { setPlot(undefined); setFailed(false); }
      setOpen(!open);
    }}>
      <ScatterChart size={18} /> Similar photos
    </button>
    {open && <section id={id} className="similarity-panel" aria-label="Photo similarity map" onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
      {result?.points.length ? <PhotoMap key={key} plot={result} photos={photos} inBook={inBook} openPhoto={openPhoto} onFilter={onFilter} />
        : <p role="status">{!key ? "There are no photos to compare in this map area." : failed ? "Could not open the similarity map. We’ll try again."
          : result ? "Photos will appear here as 7book finds similarities." : "Opening the similarity map…"}</p>}
    </section>}
  </div>;
}
