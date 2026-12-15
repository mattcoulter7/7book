"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Maximize2, Minimize2 } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { PrintPage } from "../../../../../packages/book/PrintPage";
import type { Page, Scene } from "../../../../../packages/book/types";
import type { BookDimensions } from "../../../../../packages/book/formats";
import { curlStrips, type Curl } from "./page-curl";
import { PhotoMap } from "../../PhotoMap";
import { PhotoLightbox } from "../../PhotoLightbox";
import { BookCrop, cropPoint, type CropPoint } from "./BookCrop";
import { workspaceRequest } from "./workspace-client";

const thumbnail = (asset: string) => "/api/photos/" + asset + "/thumbnail";
const full = (asset: string) => "/api/photos/" + asset + "/full";
const PageArtwork = memo(PrintPage);
const sheet = (dimensions: BookDimensions, page?: Page, id?: string, sharedSource?: (asset: string) => string) => page &&
  <PageArtwork id={id} page={page} dimensions={dimensions} source={sharedSource ?? full} fallback={sharedSource ? undefined : thumbnail} />;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const stripCount = 24;
const spreadLabel = (pages: Page[], names: Record<string, string>) => [...new Set(pages.map((page) =>
  page.googlePlaceId && names[page.googlePlaceId] || (page.label === "Title" ? "Cover" : page.label)))].join(" · ");

function TurningLeaf({ turn, dimensions, front, back, sharedSource }: {
  turn: Curl; dimensions: BookDimensions; front?: Page; back?: Page; sharedSource?: (asset: string) => string;
}) {
  const id = useId();
  const width = turn.width / stripCount;
  const overlap = 1.5;
  return <div className="book-turn" aria-hidden="true" data-page-turn={turn.progress.toFixed(3)}>
    <svg className="book-turn-defs" width="0" height="0"><defs>
      {sheet(dimensions, front, id + "-front", sharedSource)}
      {sheet(dimensions, back, id + "-back", sharedSource)}
    </defs></svg>
    {curlStrips(turn, stripCount).map((strip) => {
      const page = strip.back ? back : front;
      if (!page || !strip.transform) return null;
      const index = strip.back ? stripCount - 1 - strip.index : strip.index;
      const edge = strip.back ? overlap : 0;
      return <div className="book-turn-strip" key={strip.index} style={{ width: width + overlap, height: turn.height,
        background: page.background, transform: strip.transform, zIndex: Math.round(strip.depth * 1000) }}>
        <div className={strip.back ? "reversed" : ""} style={{ width: width + overlap, left: -edge, transformOrigin: width / 2 + edge + "px center" }}>
          <svg viewBox={`0 0 ${dimensions.width} ${dimensions.height}`} style={{ width: turn.width, left: -index * width + edge }}>
            <use href={"#" + id + (strip.back ? "-back" : "-front")} />
          </svg>
          <span style={{ opacity: Math.max(.025, strip.shade) }} />
        </div>
      </div>;
    })}
  </div>;
}

type CropEdit = { memory: string; asset: string; before: CropPoint; point: CropPoint };

export function BookPages({ scene, requested, memory, project, zoom, shared, memoryRevisions, onCropPending }: {
  scene: Scene; requested?: string; memory?: string; project: string; zoom: boolean; shared?: boolean;
  memoryRevisions?: Record<string, number>; onCropPending?: (pending: boolean) => void;
}) {
  const { pages, width, height } = scene;
  const dimensions = useMemo(() => ({ width, height }), [width, height]);
  const sharedSource = useMemo(() => shared ? (asset: string) => `/api/projects/${project}/shared-photo/${asset}` : undefined, [project, shared]);
  const spreads = useMemo(() => {
    const result: Page[][] = [];
    for (const page of pages) {
      if (page.side === "right" && result.at(-1)?.[0].side === "left") result.at(-1)!.push(page);
      else result.push([page]);
    }
    return result;
  }, [pages]);
  const memoryPage = memory ? pages.find((page) => page.memory === memory)?.number : undefined;
  const requestedPage = memoryPage ?? (Number(requested) || 1);
  const [number, setNumber] = useState(requestedPage);
  const [exploreMap, setExploreMap] = useState(false);
  const [mapPhoto, setMapPhoto] = useState<{ asset: string; opener: HTMLElement }>();
  const router = useRouter();
  const [draft, setDraft] = useState<{ memory: string; asset: string; point: CropPoint }>();
  const [cropEdit, setCropEdit] = useState<(CropEdit & { revision?: number })>();
  const [undoCrop, setUndoCrop] = useState<CropEdit & { revision: number }>();
  const [cropIssue, setCropIssue] = useState("");
  const savingCrop = useRef(false);
  const cropStorage = "7book-crop:" + project;
  useEffect(() => {
    if (!memoryRevisions) return;
    try {
      const saved: CropEdit | null = JSON.parse(sessionStorage.getItem(cropStorage) ?? "null");
      if (saved && memoryRevisions[saved.memory] !== undefined) {
        setCropEdit(saved);
        setCropIssue("There’s an unsaved crop change.");
      }
    } catch {}
  }, [cropStorage]);
  useEffect(() => { setNumber(requestedPage); }, [requestedPage]);
  const index = Math.max(0, spreads.findIndex((items) => items.some((page) => page.number === number)));
  const spread = spreads[index];
  const [turn, setTurn] = useState<Curl | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; curl: Curl } | null>(null);
  const animation = useRef(0);
  const stage = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const enlarge = useRef<HTMLAnchorElement>(null);
  const wasZoomed = useRef(zoom);
  useEffect(() => {
    if (zoom && !dialog.current?.open) dialog.current?.showModal();
    else if (!zoom && wasZoomed.current) enlarge.current?.focus({ preventScroll: true });
    wasZoomed.current = zoom;
    return () => {
      cancelAnimationFrame(animation.current);
      animation.current = 0;
      gesture.current = null;
    };
  }, [zoom, dimensions]);
  useEffect(() => { setTurn(null); }, [zoom, dimensions]);

  const page = spread?.[0];
  const [placeNames, setPlaceNames] = useState<Record<string, string>>({});
  const visiblePlaces = [...new Set((spread ?? []).flatMap((page) => page.googlePlaceId ? [page.googlePlaceId] : []))].join("\n");
  useEffect(() => {
    if (!visiblePlaces) return;
    let active = true;
    void import("../../google-place-map").then(async ({ googleMapsKey, googlePlaceLabel }) => {
      const key = await googleMapsKey();
      if (!key || !active) return;
      for (const place of visiblePlaces.split("\n")) {
        if (placeNames[place]) continue;
        const name = await googlePlaceLabel(key, undefined, place).catch(() => "");
        if (name && active) setPlaceNames((current) => ({ ...current, [place]: name }));
      }
    }).catch(() => {});
    return () => { active = false; };
  }, [visiblePlaces]);
  const isMap = spread?.some(({ label }) => label === "Memory map");
  const focusedPage = spread?.find((item) => item.number === number) ?? page;
  const memoryPages = [...new Map((spread ?? []).filter(({ memory }) => memory).map((item) => [item.memory, item])).values()];
  const projected = draft ?? (cropEdit && (cropEdit.revision === undefined ||
    (memoryRevisions?.[cropEdit.memory] ?? 0) < cropEdit.revision) ? cropEdit : undefined);
  const waitingForCrop = Boolean(projected);
  useEffect(() => { onCropPending?.(waitingForCrop); }, [waitingForCrop, onCropPending]);

  async function saveCrop(edit: CropEdit, undo = false) {
    const revision = memoryRevisions?.[edit.memory];
    if (savingCrop.current || revision === undefined) return;
    savingCrop.current = true;
    setCropEdit(edit);
    setCropIssue("");
    try { sessionStorage.setItem(cropStorage, JSON.stringify(edit)); } catch {}
    try {
      const result = await workspaceRequest(project, { type: "memory", memory: edit.memory,
        input: { op: "focal", asset: edit.asset, revision, point: edit.point } });
      const savedRevision = Number(result.revision);
      setCropEdit({ ...edit, revision: savedRevision });
      setUndoCrop(undo ? undefined : { ...edit, revision: savedRevision });
      try { sessionStorage.removeItem(cropStorage); } catch {}
    } catch (error) {
      setCropIssue(error instanceof Error ? error.message : "Could not save the crop.");
    } finally {
      savingCrop.current = false;
      router.refresh();
    }
  }

  function leaf(item?: Page) {
    const memoryId = item?.memory;
    const editable = item && memoryId && memoryRevisions?.[memoryId] !== undefined && !turn;
    const visible = item && projected && projected.memory === memoryId ? {
      ...item, frames: item.frames.map((frame) => frame.asset === projected.asset ? { ...frame, crop: {
        ...frame.crop, x: clamp(projected.point.x * frame.width - frame.crop.w / 2, 0, frame.width - frame.crop.w),
        y: clamp(projected.point.y * frame.height - frame.crop.h / 2, 0, frame.height - frame.crop.h),
      } } : frame),
    } : item;
    return <div className="print-sheet book-leaf">
      {sheet(dimensions, visible, undefined, sharedSource)}
      {editable && visible?.frames.map((frame) => {
        if (frame.crop.w >= frame.width * .999 && frame.crop.h >= frame.height * .999) return null;
        // The two halves of a panorama share one crop across the binding.
        if (spread.some((other) => other !== item && other.memory === memoryId && other.frames.some(({ asset }) => asset === frame.asset))) return null;
        return <BookCrop key={frame.asset} frame={frame} dimensions={dimensions} point={cropPoint(frame)}
          busy={Boolean(!draft && waitingForCrop && !cropIssue)}
          preview={(point) => setDraft(point ? { asset: frame.asset, memory: memoryId, point } : undefined)}
          save={(point, before) => void saveCrop({ asset: frame.asset, memory: memoryId, point, before })} />;
      })}
    </div>;
  }
  const pageUrl = (value: number, enlarged = zoom) =>
    `/projects/${project}?view=book&page=${value}${enlarged ? "&zoom=1" : ""}#book-pages`;
  function closeZoom() {
    router.replace(pageUrl(page?.number ?? 1, false), { scroll: false });
  }
  function go(target: number) {
    const next = spreads[target]?.[0].number;
    if (next === undefined) return;
    setExploreMap(false);
    setNumber(next);
    window.history.replaceState(window.history.state, "", pageUrl(next));
  }
  function settle(curl: Curl, commit: boolean) {
    const start = performance.now();
    const end = commit ? 1 : 0;
    function frame(now: number) {
      const time = clamp((now - start) / 320, 0, 1);
      const eased = 1 - (1 - time) ** 3;
      setTurn({ ...curl, progress: curl.progress + (end - curl.progress) * eased, pull: curl.pull * (1 - eased) });
      if (time < 1) animation.current = requestAnimationFrame(frame);
      else {
        animation.current = 0;
        if (commit) go(index + curl.direction);
        setTurn(null);
      }
    }
    setTurn(curl);
    animation.current = requestAnimationFrame(frame);
  }
  function turnPage(direction: -1 | 1) {
    const box = stage.current?.getBoundingClientRect();
    if (turn || animation.current || !spreads[index + direction]) return;
    if (!box || reducedMotion()) { go(index + direction); return; }
    settle({ direction, progress: 0, pull: 0, width: box.width / 2, height: box.height }, true);
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || turn || gesture.current || reducedMotion()) return;
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - box.left) / box.width;
    const direction = fraction >= .65 ? 1 : fraction <= .35 ? -1 : 0;
    if (!direction || !spreads[index + direction]) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const curl: Curl = { direction, progress: 0, pull: 0, width: box.width / 2, height: box.height };
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, curl };
    setTurn(curl);
  }
  function dragCurl(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    return { ...drag.curl, progress: clamp((drag.x - event.clientX) * drag.curl.direction / (drag.curl.width * 1.4), 0, 1),
      pull: clamp(event.clientY - drag.y, -drag.curl.height * .18, drag.curl.height * .18) };
  }
  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const curl = dragCurl(event);
    if (!curl) return;
    gesture.current = null;
    const current = event.type === "pointerup" ? curl : turn ?? curl;
    settle(current, commit && current.progress >= .22);
  }

  const forward = turn?.direction === 1;
  const target = turn ? spreads[index + turn.direction] : undefined;
  const left = (items?: Page[]) => items?.find((item) => item.side === "left");
  const right = (items?: Page[]) => items?.find((item) => item.side === "right");
  const center = (items?: Page[]) => items?.length === 1 ? (items[0].side === "right" ? -25 : 25) : 0;
  const offset = center(spread) + (turn?.progress ?? 0) * (center(target) - center(spread));
  const shadow = turn ? Math.sin(turn.progress * Math.PI) : 0;
  const content = <>
    <div className="section-heading"><h2>{spread ? spreadLabel(spread, placeNames) : "Book preview"}</h2>
      {focusedPage && <Link ref={zoom ? undefined : enlarge} href={pageUrl(focusedPage.number, !zoom)} className="icon-button" scroll={false}
        aria-label={zoom ? "Minimise preview" : "Enlarge preview"} title={zoom ? "Minimise preview" : "Enlarge preview"}>
        {zoom ? <Minimize2 size={22} /> : <Maximize2 size={22} />}
      </Link>}
    </div>
    {page ? <>
      {isMap && !shared && <div className="photo-actions"><button type="button" className="quiet" aria-pressed={exploreMap}
        onClick={() => setExploreMap(!exploreMap)}>{exploreMap ? "Show print map" : "Explore on Google Maps"}</button></div>}
      {isMap && !shared && exploreMap ? <PhotoMap project={project} initialOpen searchable
        openPhoto={(asset, opener) => setMapPhoto({ asset, opener })} /> : <div ref={stage} className="book-spread" aria-label="Book pages" onPointerDown={start}
        style={{ "--book-page-ratio": width / height } as CSSProperties}
        onPointerMove={(event) => { const curl = dragCurl(event); if (curl) setTurn(curl); }}
        onPointerUp={(event) => finish(event, true)} onPointerCancel={(event) => finish(event, false)}
        onLostPointerCapture={(event) => finish(event, false)}>
        <div className="book-open" style={{ transform: `translateX(${offset}%)` }}>
          {leaf(target && !forward ? left(target) : left(spread))}
          {leaf(target && forward ? right(target) : right(spread))}
          {turn && <>
            <div aria-hidden="true" className="book-curl-shadow" style={{ opacity: shadow * .76,
              transform: `translate(${turn.direction * Math.cos(turn.progress * Math.PI) * 34}%, ${turn.pull * .4}px)` }} />
            <TurningLeaf turn={turn} dimensions={dimensions} front={forward ? right(spread) : left(spread)} back={forward ? left(target) : right(target)} sharedSource={sharedSource} />
          </>}
        </div>
      </div>}
      {mapPhoto && <PhotoLightbox asset={mapPhoto.asset} project={project} label="Photo on the map" returnFocus={mapPhoto.opener}
        close={() => setMapPhoto(undefined)} />}
      {cropIssue && cropEdit ? <div className="photo-actions"><small role="alert">{cropIssue}</small>
        <button type="button" className="quiet" onClick={() => void saveCrop(cropEdit)}>Retry crop</button>
        <button type="button" className="quiet" onClick={() => {
          setCropEdit(undefined); setCropIssue("");
          try { sessionStorage.removeItem(cropStorage); } catch {}
        }}>Discard crop change</button>
      </div> : cropEdit && waitingForCrop && !draft ? <small role="status">Saving crop…</small>
        : undoCrop && <div className="photo-actions"><small role="status">Crop saved.</small>
          <button type="button" className="quiet" disabled={waitingForCrop || memoryRevisions?.[undoCrop.memory] !== undoCrop.revision}
            onClick={() => void saveCrop({ memory: undoCrop.memory, asset: undoCrop.asset,
              point: undoCrop.before, before: undoCrop.point }, true)}>Undo crop</button></div>}
      <div className="section-heading print-nav">
        <div className="photo-actions">
          <button type="button" className="quiet" aria-disabled={index === 0 || !!turn} onClick={() => turnPage(-1)}>← Previous</button>
          <span aria-live="polite">{spread.length === 2 ? `Pages ${page.number}–${spread[1].number}` : `Page ${page.number}`} of {pages.length}</span>
          <button type="button" className="quiet" aria-disabled={index === spreads.length - 1 || !!turn} onClick={() => turnPage(1)}>Next →</button>
        </div>
        {!shared && memoryPages.length > 0 && <div className="photo-actions" aria-label="Edit the displayed memories">
          {memoryPages.map((item) => <Link key={item.memory} className="quiet button"
            href={`/projects/${project}?view=memories&memory=${item.memory}&page=${item.number}`}>
            {memoryPages.length === 1 ? "Edit memory" : "Edit " + item.label}
          </Link>)}
        </div>}
      </div>
      <nav className="spread-index" aria-label="Jump to a spread">
        {spreads.map((items, position) => <button type="button" className="quiet" key={items[0].number} aria-disabled={!!turn}
          onClick={() => { if (!turn) go(position); }} aria-current={index === position ? "page" : undefined}>{spreadLabel(items, placeNames)}</button>)}
      </nav>
    </> : <p>Include a page to see your book here.</p>}
  </>;

  return zoom
    ? <dialog ref={dialog} id="book-pages" className="workspace-section preview-section preview-dialog" aria-label="Enlarged book preview"
        onCancel={(event) => { event.preventDefault(); closeZoom(); }}
        onClick={(event) => {
          if (event.currentTarget !== event.target) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeZoom();
        }}>{content}</dialog>
    : <section id="book-pages" className="workspace-section preview-section">{content}</section>;
}
