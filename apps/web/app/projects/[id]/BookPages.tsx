"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BookOpen,ChevronLeft, ChevronRight, Maximize2, Minimize2 } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { PrintPage } from "../../../../../packages/book/PrintPage";
import type { Page, Scene } from "../../../../../packages/book/types";
import type { BookDimensions } from "../../../../../packages/book/formats";
import { curlStrips, type Curl } from "./page-curl";
import { PhotoMap } from "../../PhotoMap";
import { PhotoLightbox } from "../../PhotoLightbox";
import { BookCrop, cropPoint, type CropPoint } from "./BookCrop";
import { workspaceRequest } from "./workspace-client";
import { bookOccurrences, cropRegion, occurrenceLabel, occurrenceLink, projectCrop, resolveOccurrence, type Occurrence } from "@7book/book/occurrences";
import type { readMemory } from "@7book/domain/memories";

const thumbnail = (asset: string) => "/api/photos/" + asset + "/thumbnail";
const full = (asset: string) => "/api/photos/" + asset + "/full";
const PageArtwork = memo(PrintPage);
const sheet = (dimensions: BookDimensions, source: (asset: string) => string, shared: boolean, page?: Page, id?: string) => page &&
  <PageArtwork id={id} page={page} dimensions={dimensions} source={source} fallback={shared ? undefined : thumbnail} />;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const stripCount = 24;
const spreadLabel = (pages: Page[]) => [...new Set(pages.map(({ label }) => label === "Title" ? "Cover" : label))].join(" · ");
const visitDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeZone: "UTC" });
const dayLabel = (day: string | null) => day ? visitDate.format(new Date(day + "T12:00:00Z")) : "Date unknown";

function TurningLeaf({ turn, dimensions, front, back, source, shared }: {
  turn: Curl; dimensions: BookDimensions; front?: Page; back?: Page; source: (asset: string) => string; shared: boolean;
}) {
  const id = useId();
  const width = turn.width / stripCount;
  const overlap = 1.5;
  return <div className="book-turn" aria-hidden="true" data-page-turn={turn.progress.toFixed(3)}>
    <svg className="book-turn-defs" width="0" height="0"><defs>
      {sheet(dimensions, source, shared, front, id + "-front")}
      {sheet(dimensions, source, shared, back, id + "-back")}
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

type CropEdit = { memory: string; asset: string; before: CropPoint; point: CropPoint; expectedRevision?: number; bookRevision?: number; page?: number };

export type BookVisit = { id: string; placeId: string | null; title: string; day: string | null; included: boolean; photoCount?:number };

export function BookPages({ scene, requested, memory, project, zoom, shared, memoryRevisions, onCropPending, visits, collaborator, onChangeCover, keptAssets = [], prototype, settings }: {
  scene: Scene; requested?: string; memory?: string; project: string; zoom: boolean; shared?: boolean;
  memoryRevisions?: Record<string, number>; onCropPending?: (pending: boolean) => void; visits?: BookVisit[]; collaborator?: boolean;
  onChangeCover?: () => void;
  keptAssets?: string[];
  prototype?: boolean; settings?: ReactNode;
}) {
  const { pages, width, height } = scene;
  const dimensions = useMemo(() => ({ width, height }), [width, height]);
  const source = useMemo(() => (asset: string) => asset.startsWith("map-")
    ? `/api/projects/${project}/map-artwork/${asset.slice(4)}`
    : shared || collaborator ? `/api/projects/${project}/shared-photo/${asset}` : full(asset), [project, shared, collaborator]);
  const spreads = useMemo(() => {
    const result: Page[][] = [];
    for (const page of pages) {
      if (page.side === "right" && result.at(-1)?.[0].side === "left") result.at(-1)!.push(page);
      else result.push([page]);
    }
    return result;
  }, [pages]);
  const search = useSearchParams();
  const indexByAsset = useMemo(() => bookOccurrences(scene), [scene]);
  const asset = visits ? search.get("photo") : null;
  const role = search.get("role");
  const side = search.get("side");
  const selected = asset ? resolveOccurrence(indexByAsset, { asset, page: Number(search.get("page") ?? requested),
    role: role === "cover" || role === "interior" ? role : undefined, side: side === "left" || side === "right" ? side : undefined }) : undefined;
  const memoryPage = memory ? pages.find((page) => page.memory === memory)?.number : undefined;
  const requestedPage = selected?.page ?? memoryPage ?? (Number(visits ? search.get("page") ?? requested : requested) || 1);
  const [number, setNumber] = useState(requestedPage);
  const [phone, setPhone] = useState(false);
  const [wholeSpread, setWholeSpread] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(prototype ? "(max-width: 760px)" : "(max-width: 560px)");
    const update = () => setPhone(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [prototype]);
  const singlePage = Boolean(visits && phone && !wholeSpread);
  const [exploreMap, setExploreMap] = useState(false);
  const [mapPhoto, setMapPhoto] = useState<{ asset: string; opener: HTMLElement }>();
  const router = useRouter();
  const [cropMode, setCropMode] = useState(false);
  const cropIntent = useRef<CropEdit | undefined>(undefined);
  const [frameTool, setFrameTool] = useState<"swap" | "switch">();
  const [alternatives, setAlternatives] = useState<NonNullable<Awaited<ReturnType<typeof readMemory>>>>();
  const [replacement, setReplacement] = useState<string>();
  const [showMoreAlternatives, setShowMoreAlternatives] = useState(false);
  const [frameRequesting, setFrameBusy] = useState(false);
  const [awaitingScene, setAwaitingScene] = useState(0);
  const frameBusy = frameRequesting || awaitingScene > scene.revision;
  const [frameIssue, setFrameIssue] = useState("");
  const [frameUndo, setFrameUndo] = useState<{ change: string; occurrence: Occurrence }>();
  const [nextAsset, setNextAsset] = useState<string>();
  const placeDialog = useRef<HTMLDialogElement>(null);
  const frameButtons = useRef(new Map<string, HTMLButtonElement>());
  const visit = visits?.find((item) => item.id === selected?.memory)
    ?? visits?.find((item) => item.id === indexByAsset.byAsset[asset ?? ""]?.find(({ memory }) => memory)?.memory);
  const placeId = visits && search.get("place");
  const placeVisits = placeId ? visits?.filter((item) => item.placeId === placeId) ?? [] : [];
  const inspecting = Boolean(visits && search.get("inspect") === "1" && selected && !placeId);
  const selectionKey = selected && `${selected.page}:${selected.frame}`;
  const [returnFocus, setReturnFocus] = useState(false);
  const proofSelectionScroll=useRef<{key:string;top:number}|undefined>(undefined);
  const proofReturnScroll=useRef<{key:string;top:number}|undefined>(undefined);
  const editedFrame=useRef<string|undefined>(undefined);
  const layerWasOpen=useRef(Boolean(inspecting||placeId));
  useEffect(() => {
    // Ordinary background refresh is paused while cropping. If a direct link or
    // access change replaces the selected frame, retain the unsaved edit.
    if (cropMode && cropIntent.current && cropIntent.current.asset !== selected?.asset) {
      if (draft) { setCropEdit({ ...cropIntent.current, point: draft.point }); setCropIssue("The page changed while you were cropping."); setDraft(undefined); }
      setCropMode(false);
    }
    setFrameTool(undefined); setAlternatives(undefined); setReplacement(undefined); setShowMoreAlternatives(false);
  }, [selectionKey]);
  useEffect(() => {
    if (!nextAsset || awaitingScene > scene.revision) return;
    const occurrence = resolveOccurrence(indexByAsset, { asset: nextAsset, role: "interior", page: selected?.page });
    if (occurrence) {if(prototype)editedFrame.current=`${occurrence.page}:${occurrence.frame}`;selectFrame(occurrence);}
    else setFrameIssue("The changed photo no longer appears in the current proof.");
    setNextAsset(undefined);
  }, [indexByAsset, nextAsset, awaitingScene, scene.revision]);
  useEffect(()=>{
    if(!prototype||zoom||inspecting||placeId||!selectionKey||editedFrame.current!==selectionKey||number!==selected?.page)return;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const frame=frameButtons.current.get(selectionKey);if(!frame)return;
      const rect=frame.getBoundingClientRect(),header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
      if(rect.top<header||rect.bottom>innerHeight)frame.scrollIntoView({block:"center",behavior:"instant"});
      frame.focus({preventScroll:true});proofSelectionScroll.current={key:selectionKey,top:scrollY};editedFrame.current=undefined;
    }));
  },[selectionKey,number,indexByAsset,prototype,zoom,inspecting,placeId,nextAsset]);
  useEffect(() => {
    if (placeId && !placeDialog.current?.open) {
      if(prototype&&!zoom)placeDialog.current?.show();else placeDialog.current?.showModal();
    }
    const returning=layerWasOpen.current&&!inspecting&&!placeId;
    layerWasOpen.current=Boolean(inspecting||placeId);
    if (!inspecting && !placeId && selectionKey && (returnFocus||returning)) {
      requestAnimationFrame(() => requestAnimationFrame(()=>{
        const frame=frameButtons.current.get(selectionKey);
        if(!frame)return;
        if(prototype&&!zoom&&returning){
          const saved=proofReturnScroll.current;
          if(saved?.key===selectionKey)window.scrollTo({top:saved.top,behavior:"instant"});
          const rect=frame.getBoundingClientRect(),header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
          if(rect.top<header||rect.bottom>innerHeight)frame.scrollIntoView({block:"center",behavior:"instant"});
        }
        frame.focus({preventScroll:true});
      }));
    }
  }, [placeId, inspecting, selectionKey, returnFocus,prototype,zoom]);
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
  const gesture = useRef<{ id: number; x: number; y: number; curl: Curl; activated: boolean } | null>(null);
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
  const isMap = spread?.some(({ label }) => label === "Memory map");
  const focusedPage = spread?.find((item) => item.number === number) ?? page;
  useEffect(() => {
    if (!prototype || !visits || asset || !focusedPage || turn || zoom || search.get("download")==="1") return;
    const lead = focusedPage.frames[0];
    const occurrence = lead && indexByAsset.byAsset[lead.asset]?.find((entry) => entry.page === focusedPage.number);
    if (occurrence) window.history.replaceState(null, "", occurrenceLink(project, occurrence, zoom));
  }, [prototype, visits, asset, focusedPage, turn, zoom, indexByAsset, project,search]);
  const memoryPages = [...new Map((spread ?? []).filter(({ memory }) => memory).map((item) => [item.memory, item])).values()];
  const projected = draft ?? (cropEdit && (cropEdit.revision === undefined ||
    (memoryRevisions?.[cropEdit.memory] ?? 0) < cropEdit.revision) ? cropEdit : undefined);
  const waitingForCrop = Boolean(projected);
  // Accepted changes waiting for their new scene must allow a refresh to
  // complete. Hold it back only for live edits and unsaved drafts.
  const protectProofEdit = cropMode || Boolean(frameTool) || frameRequesting || Boolean(draft || waitingForCrop && cropEdit?.revision === undefined);
  useEffect(() => { onCropPending?.(waitingForCrop || cropMode || frameBusy || Boolean(nextAsset)); }, [waitingForCrop, cropMode, frameBusy, nextAsset, onCropPending]);

  async function openSwap() {
    if (!selected?.memory || frameBusy) return;
    setFrameTool("swap"); setReplacement(undefined); setShowMoreAlternatives(false); setFrameIssue(""); setFrameBusy(true);
    try { setAlternatives(await workspaceRequest(project, undefined, `?memory=${selected.memory}`)); }
    catch (error) { setFrameIssue(error instanceof Error ? error.message : "Could not open alternatives."); }
    finally { setFrameBusy(false); }
  }

  async function editFrame(op: "frameSwap" | "frameSwitch" | "pinPick", target?: string) {
    if (!selected?.memory || frameBusy || memoryRevisions?.[selected.memory] === undefined) return;
    const previous = selected.asset;
    setFrameBusy(true); setFrameIssue("");
    try {
      const input = op === "frameSwap" ? { op, asset: target, replace: previous } : op === "frameSwitch" ? { op, asset: previous, other: target }
        : { op, asset: previous, pinned: !keptAssets.includes(previous) };
      const result = await workspaceRequest(project, { type: "memory", memory: selected.memory, input: { ...input,
        revision: memoryRevisions[selected.memory], page: selected.page, bookRevision: scene.revision } });
      setAwaitingScene(scene.revision + 1);
      setFrameUndo({ change: result.change, occurrence: selected });
      setFrameTool(undefined);
      setReplacement(undefined);
      if (op === "frameSwap" && target) {
        window.history.replaceState(null, "", occurrenceLink(project, { ...selected, asset: target }, zoom));
        setNextAsset(target);
        requestAnimationFrame(() => router.refresh());
      } else {if(op==="frameSwitch")setNextAsset(previous);router.refresh();}
    } catch (error) { setFrameIssue(error instanceof Error ? error.message : "Could not save this photo change."); }
    finally { setFrameBusy(false); }
  }

  async function undoFrame() {
    if (!frameUndo || frameBusy) return;
    setFrameBusy(true); setFrameIssue("");
    try {
      const result = await workspaceRequest(project, { type: "board", input: { op: "undo", change: frameUndo.change } });
      setAwaitingScene(Number(result.revision ?? scene.revision + 1));
      const original = frameUndo.occurrence;
      setNextAsset(original.asset); setFrameUndo(undefined);
      if (selected?.asset !== original.asset) {
        window.history.replaceState(null, "", occurrenceLink(project, original, zoom));
        requestAnimationFrame(() => router.refresh());
      } else router.refresh();
    } catch (error) { setFrameIssue(error instanceof Error ? error.message : "Could not undo this change."); }
    finally { setFrameBusy(false); }
  }

  async function saveCrop(edit: CropEdit, undo = false) {
    const revision = edit.expectedRevision ?? memoryRevisions?.[edit.memory];
    if (savingCrop.current || revision === undefined) return;
    savingCrop.current = true;
    setCropEdit(edit);
    setCropIssue("");
    try { sessionStorage.setItem(cropStorage, JSON.stringify(edit)); } catch {}
    try {
      const result = await workspaceRequest(project, { type: "memory", memory: edit.memory,
        input: { op: "focal", asset: edit.asset, revision, point: edit.point, bookRevision: edit.bookRevision ?? scene.revision,
          page: edit.page ?? indexByAsset.byAsset[edit.asset]?.find((item) => item.memory === edit.memory)?.page } });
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
      ...item, frames: item.frames.map((frame) => frame.asset === projected.asset
        ? { ...frame, crop: projectCrop(frame, cropRegion(spread, item, frame), projected.point) } : frame),
    } : item;
    return <div className="print-sheet book-leaf">
      {sheet(dimensions, source, Boolean(shared || collaborator), visible)}
      {visits && !turn && item && (item.memory || item.label === "Title") && item.frames.map((frame, frameIndex) => {
        const occurrence = indexByAsset.byAsset[frame.asset]?.find((entry) => entry.page === item.number && entry.frame === frameIndex);
        if (!occurrence || cropMode && selectionKey === `${item.number}:${frameIndex}`) return null;
        const key = `${item.number}:${frameIndex}`;
        return <button type="button" key={key} ref={(element) => { if (element) frameButtons.current.set(key, element); else frameButtons.current.delete(key); }}
          className="book-frame-select" aria-label={`Select photo ${frameIndex + 1} on ${occurrenceLabel(occurrence)}`} aria-pressed={selectionKey === key}
          data-frame-asset={frame.asset} data-frame-page={item.number}
          disabled={cropMode || waitingForCrop || frameBusy} style={{ left: frame.x / width * 100 + "%", top: frame.y / height * 100 + "%",
            width: frame.w / width * 100 + "%", height: frame.h / height * 100 + "%" }}
          onClick={() => selectFrame(occurrence)} />;
      })}
      {editable && visible?.frames.map((frame) => {
        if (visits && (!cropMode || selected?.asset !== frame.asset || selected.page !== item?.number)) return null;
        const originalFrame = item.frames.find(({ asset }) => asset === frame.asset)!;
        const region = cropRegion(spread, item, originalFrame);
        const spanning = region.w > originalFrame.crop.w;
        if (!visits && spanning || region.w >= frame.width * .999 && region.h >= frame.height * .999) return null;
        return <BookCrop key={frame.asset} frame={frame} region={region} dimensions={dimensions} point={projected?.asset === frame.asset ? projected.point : cropPoint(originalFrame, region)}
          busy={Boolean(!draft && waitingForCrop && !cropIssue)}
          preview={(point) => { if (point || !visits) setDraft(point ? { asset: frame.asset, memory: memoryId, point } : undefined); }}
          save={(point, before) => {
            if (!visits) { void saveCrop({ asset: frame.asset, memory: memoryId, point, before }); return; }
            setDraft({ asset: frame.asset, memory: memoryId, point });
            if (cropIntent.current) {
              cropIntent.current = { ...cropIntent.current, point };
              try { sessionStorage.setItem(cropStorage, JSON.stringify(cropIntent.current)); } catch {}
            }
          }} />;
      })}
    </div>;
  }
  const pageUrl = (value: number, enlarged = zoom) =>
    `/projects/${project}?view=book&page=${value}${enlarged ? "&zoom=1" : ""}#book-pages`;
  function selectFrame(occurrence: Occurrence) {
    if(prototype&&!zoom)proofSelectionScroll.current={key:`${occurrence.page}:${occurrence.frame}`,top:window.scrollY};
    setNumber(occurrence.page);
    window.history.replaceState(null, "", occurrenceLink(project, occurrence, zoom));
  }
  function closeLayer() {
    // A direct URL also has a safe parent if there was no in-app opener.
    if (returnFocus) router.back();
    else router.replace(selected ? occurrenceLink(project, selected, zoom) : pageUrl(focusedPage?.number ?? 1), { scroll: false });
  }
  function openLayer(url: string) {
    if(prototype&&!zoom&&!inspecting&&!placeId&&selectionKey){
      const prior=proofSelectionScroll.current;
      proofReturnScroll.current={key:selectionKey,top:prior?.key===selectionKey?prior.top:window.scrollY};
    }
    setReturnFocus(true);
    const target = new URL(url, window.location.origin);
    if (selected && target.searchParams.has("place")) {
      target.searchParams.set("page", String(selected.page));
      target.searchParams.set("side", selected.side);
      target.searchParams.set("role", selected.role);
      if (zoom) target.searchParams.set("zoom", "1");
    }
    if (target.pathname === `/projects/${project}` && target.searchParams.get("view") === "book")
      window.history.pushState(null, "", target.pathname + target.search + target.hash);
    else router.push(target.pathname + target.search + target.hash, { scroll: false });
  }
  function closeZoom() {
    router.replace(selected ? occurrenceLink(project, selected) : pageUrl(page?.number ?? 1, false), { scroll: false });
  }
  function go(target: number) {
    const next = spreads[target]?.[0].number;
    if (next === undefined || cropMode || waitingForCrop || frameBusy) return;
    setExploreMap(false);
    setNumber(next);
    window.history.replaceState(visits ? null : window.history.state, "", pageUrl(next));
  }
  function goSingle(direction: -1 | 1) {
    if (cropMode || waitingForCrop || frameBusy) return;
    const next = pages[pages.findIndex((item) => item.number === number) + direction];
    if (!next) return;
    setExploreMap(false); setNumber(next.number);
    window.history.replaceState(null, "", pageUrl(next.number));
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
    if (singlePage) { goSingle(direction); return; }
    const box = stage.current?.getBoundingClientRect();
    if (turn || animation.current || !spreads[index + direction]) return;
    if (!box || reducedMotion()) { go(index + direction); return; }
    settle({ direction, progress: 0, pull: 0, width: box.width / 2, height: box.height }, true);
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || turn || gesture.current || cropMode || waitingForCrop || frameBusy) return;
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientX - box.left) / box.width;
    const direction = singlePage ? 1 : fraction >= .65 ? 1 : fraction <= .35 ? -1 : 0;
    if (!direction || !singlePage && !spreads[index + direction]) return;
    const frameTarget = event.target instanceof Element && event.target.closest(".book-frame-select");
    const delayed = Boolean(frameTarget || singlePage || reducedMotion());
    const curl: Curl = { direction, progress: 0, pull: 0, width: singlePage ? box.width : box.width / 2, height: box.height };
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, curl, activated: !delayed };
    if (!delayed) { event.currentTarget.setPointerCapture(event.pointerId); setTurn(curl); }
  }
  function dragCurl(event: PointerEvent<HTMLDivElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const direction = singlePage ? drag.x - event.clientX >= 0 ? 1 : -1 : drag.curl.direction;
    if (!drag.activated) {
      if (Math.abs(drag.x - event.clientX) < 10 || Math.abs(drag.y - event.clientY) > Math.abs(drag.x - event.clientX)) return;
      drag.activated = true;
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
    }
    return { ...drag.curl, direction, progress: clamp((drag.x - event.clientX) * direction / (drag.curl.width * 1.4), 0, 1),
      pull: clamp(event.clientY - drag.y, -drag.curl.height * .18, drag.curl.height * .18) };
  }
  function finish(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    if (gesture.current && !gesture.current.activated) { gesture.current = null; return; }
    const curl = dragCurl(event);
    if (!curl) return;
    gesture.current = null;
    const current = event.type === "pointerup" ? curl : turn ?? curl;
    if (singlePage || reducedMotion()) {
      if (commit && current.progress >= .15) singlePage ? goSingle(current.direction) : go(index + current.direction);
      setTurn(null);
    } else settle(current, commit && current.progress >= .22);
  }

  const forward = turn?.direction === 1;
  const target = turn ? spreads[index + turn.direction] : undefined;
  const left = (items?: Page[]) => items?.find((item) => item.side === "left");
  const right = (items?: Page[]) => items?.find((item) => item.side === "right");
  const center = (items?: Page[]) => items?.length === 1 ? (items[0].side === "right" ? -25 : 25) : 0;
  const offset = center(spread) + (turn?.progress ?? 0) * (center(target) - center(spread));
  const shadow = turn ? Math.sin(turn.progress * Math.PI) : 0;
  const pageControls = page && <div className="photo-actions page-controls">
    <button type="button" className="quiet page-arrow" aria-label={prototype ? "Previous page" : undefined} aria-disabled={singlePage ? number === pages[0].number : index === 0 || !!turn} onClick={() => turnPage(-1)}>{prototype ? <ChevronLeft size={22} /> : "← Previous"}</button>
    <span aria-live="polite">{prototype ? focusedPage?.label === "Title" ? "Cover" : `${focusedPage?.number} / ${pages.length}` : `${singlePage ? `Page ${focusedPage?.number}` : spread.length === 2 ? `Pages ${page.number}–${spread[1].number}` : `Page ${page.number}`} of ${pages.length}`}</span>
    <button type="button" className="quiet page-arrow" aria-label={prototype ? "Next page" : undefined} aria-disabled={singlePage ? number === pages.at(-1)?.number : index === spreads.length - 1 || !!turn} onClick={() => turnPage(1)}>{prototype ? <ChevronRight size={22} /> : "Next →"}</button>
  </div>;
  const contents = visits && <details className="book-contents"><summary>{prototype&&<BookOpen size={16}/>}Contents</summary><div className="book-contents-grid">
    {pages.map((item) => {
      const lead = item.frames.find(({ asset }) => !asset.startsWith("map-"));
      const occurrence = lead && indexByAsset.byAsset[lead.asset]?.find((entry) => entry.page === item.number);
      const day = visits.find((visit) => visit.id === item.memory)?.day;
      return <Link key={item.number} href={occurrence ? occurrenceLink(project, occurrence, zoom) : pageUrl(item.number)} scroll={false}
        onClick={(event) => {
          if (prototype) (event.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
          requestAnimationFrame(() => stage.current?.scrollIntoView({ block: "nearest" }));
        }}>
        {lead ? <img src={shared || collaborator ? source(lead.asset) : thumbnail(lead.asset)} loading="lazy" alt="" /> : <span style={{ background: item.background }} aria-hidden="true" />}
        <strong>{item.label === "Title" ? "Cover" : `Page ${item.number} · ${item.label}`}</strong>{day && <small>{dayLabel(day)}</small>}
      </Link>;
    })}
  </div></details>;
  const content = <>
    {prototype && page && <div className="print-nav prototype-pager">
      <div className="proof-navigation"><Link className="back-link prototype-proof-back" href="/">← <span className="proof-back-long">My books</span><span className="proof-back-short">Back</span></Link>{contents}</div>
      {pageControls}
      <div className="proof-navigation proof-settings">{settings}
        {focusedPage && <Link ref={zoom ? undefined : enlarge} href={selected ? occurrenceLink(project, selected, !zoom) : pageUrl(focusedPage.number, !zoom)} className="icon-button" scroll={false}
          aria-label={zoom ? "Minimise preview" : "Enlarge preview"} title={zoom ? "Minimise preview" : "Enlarge preview"}>{zoom ? <Minimize2 size={19} /> : <Maximize2 size={19} />}</Link>}
      </div>
    </div>}
    {!prototype && <div className="section-heading"><h2>{spread ? spreadLabel(spread) : "Book preview"}</h2>
      {visits && phone && <button className="quiet" type="button" aria-pressed={wholeSpread} onClick={() => setWholeSpread(!wholeSpread)}>{wholeSpread ? "One page" : "Whole spread"}</button>}
      {visits && focusedPage?.label === "Title" && onChangeCover && !zoom && <button type="button" className="quiet" onClick={onChangeCover}>Change cover</button>}
      {focusedPage && <Link ref={zoom ? undefined : enlarge} href={selected ? occurrenceLink(project, selected, !zoom) : pageUrl(focusedPage.number, !zoom)} className="icon-button" scroll={false}
        aria-label={zoom ? "Minimise preview" : "Enlarge preview"} title={zoom ? "Minimise preview" : "Enlarge preview"}>
        {zoom ? <Minimize2 size={22} /> : <Maximize2 size={22} />}
      </Link>}
    </div>}
    {page ? <>
      {isMap && !shared && <div className="photo-actions"><button type="button" className="quiet" aria-pressed={exploreMap}
        onClick={() => setExploreMap(!exploreMap)}>{exploreMap ? "Show print map" : "Explore on Google Maps"}</button></div>}
      {isMap && !shared && exploreMap ? <PhotoMap project={project} initialOpen searchable
        openPhoto={(asset, opener) => setMapPhoto({ asset, opener })} /> : <div ref={stage} className={"book-spread" + (singlePage ? " book-single-page" : "")} role="group" aria-label="Book pages" onPointerDown={start}
        style={{ "--book-page-ratio": width / height } as CSSProperties}
        onPointerMove={(event) => { const curl = dragCurl(event); if (curl && !singlePage && !reducedMotion()) setTurn(curl); }}
        onPointerUp={(event) => finish(event, true)} onPointerCancel={(event) => finish(event, false)}
        onLostPointerCapture={(event) => finish(event, false)}>
        <div className="book-open" style={{ transform: `translateX(${singlePage ? 0 : offset}%)` }}>
          {singlePage ? leaf(focusedPage) : <>
          {leaf(target && !forward ? left(target) : left(spread))}
          {leaf(target && forward ? right(target) : right(spread))}
          {turn && <>
            <div aria-hidden="true" className="book-curl-shadow" style={{ opacity: shadow * .76,
              transform: `translate(${turn.direction * Math.cos(turn.progress * Math.PI) * 34}%, ${turn.pull * .4}px)` }} />
            <TurningLeaf turn={turn} dimensions={dimensions} front={forward ? right(spread) : left(spread)} back={forward ? left(target) : right(target)} source={source} shared={Boolean(shared || collaborator)} />
          </>}
          </>}
        </div>
      </div>}
      {asset && !selected && <p role="status">This photo is no longer on a page in this book.</p>}
      {selected && Number(search.get("page")) !== selected.page && <p role="status">This photo moved to page {selected.page}.</p>}
      {prototype && focusedPage && focusedPage.frames.length > 1 && visits && <div className="collage-choices" role="group" aria-label="Collage photos"><strong>Collage</strong>
        {focusedPage.frames.map((frame, index) => {
          const occurrence = indexByAsset.byAsset[frame.asset]?.find((item) => item.page === focusedPage.number && item.frame === index);
          return occurrence && <button key={index} type="button" className="collage-choice" aria-label={`Select collage photo ${index + 1}`} aria-pressed={selected?.asset === frame.asset && selected.page === focusedPage.number}
            disabled={cropMode || waitingForCrop || frameBusy} onClick={() => selectFrame(occurrence)}><img src={shared || collaborator ? source(frame.asset) : thumbnail(frame.asset)} alt="" /></button>;
        })}
      </div>}
      {selected && <div className="book-frame-tray" role="group" aria-label="Selected photo">
        <img src={shared || collaborator ? source(selected.asset) : thumbnail(selected.asset)} alt="" />
        <div><strong>{prototype&&visit?visit.title:occurrenceLabel(selected)}</strong>{visit && <small>{prototype?dayLabel(visit.day)+" · "+occurrenceLabel(selected):visit.title+" · "+dayLabel(visit.day)}</small>}</div>
        {cropMode ? <div className="photo-actions"><button type="button" className="quiet" onClick={() => { setDraft(undefined); setCropMode(false); cropIntent.current = undefined;
          try { sessionStorage.removeItem(cropStorage); } catch {} }}>Cancel</button>
          <button type="button" className="quiet" onClick={() => {
            if (!selected.memory || !cropIntent.current) return;
            const point = { x: .5, y: .5 };
            setDraft({ memory: selected.memory, asset: selected.asset, point });
            cropIntent.current = { ...cropIntent.current, point };
            try { sessionStorage.setItem(cropStorage, JSON.stringify(cropIntent.current)); } catch {}
          }}>Reset crop</button>
          <button type="button" disabled={!draft} onClick={() => {
            const frame = pages.find((item) => item.number === selected.page)?.frames[selected.frame];
            if (draft && frame && cropIntent.current) void saveCrop({ ...cropIntent.current, point: draft.point });
            setDraft(undefined); setCropMode(false); cropIntent.current = undefined;
          }}>Done</button></div> : <div className="photo-actions">
          <button type="button" className="quiet" onClick={() => openLayer(occurrenceLink(project, selected, zoom).replace("#book-pages", "&inspect=1#book-pages"))}>View photo</button>
          {visit?.placeId && <button type="button" className="quiet" onClick={() => openLayer(occurrenceLink(project, selected, zoom).replace("#book-pages", `&place=${visit.placeId}#book-pages`))}>{visit.title}</button>}
          {!shared && visit && <Link className="quiet button" href={`/projects/${project}?view=memories&memory=${visit.id}&photo=${selected.asset}&page=${selected.page}`}>View memory</Link>}
          {!shared && selected.memory && memoryRevisions?.[selected.memory] !== undefined && <>
            <button type="button" className={prototype?"quiet frame-swap":"quiet"} disabled={frameBusy || waitingForCrop} onClick={() => frameTool === "swap" ? setFrameTool(undefined) : void openSwap()}>Swap</button>
            {pages.find((item) => item.number === selected.page)!.frames.length > 1 && <button type="button" className="quiet" disabled={frameBusy || waitingForCrop}
              onClick={() => setFrameTool(frameTool === "switch" ? undefined : "switch")}>Switch positions</button>}
            <button type="button" className="quiet" aria-pressed={keptAssets.includes(selected.asset)} disabled={frameBusy || waitingForCrop} onClick={() => void editFrame("pinPick")}>{keptAssets.includes(selected.asset) ? "Unpin photo" : "Keep this photo"}</button>
          </>}
          {!shared && selected.memory && memoryRevisions?.[selected.memory] !== undefined && (() => {
            const item = pages.find((item) => item.number === selected.page);
            const frame = item?.frames[selected.frame];
            if (!item || !frame) return null;
            const region = cropRegion(spread, item, frame);
            return (region.w < frame.width * .999 || region.h < frame.height * .999)
              ? <button type="button" className="quiet" disabled={waitingForCrop || frameBusy} onClick={() => {
                const point = cropPoint(frame, region);
                cropIntent.current = { memory: selected.memory!, asset: selected.asset, before: point, point,
                  expectedRevision: memoryRevisions[selected.memory!], bookRevision: scene.revision, page: selected.page };
                setCropMode(true);
              }}>Crop</button> : null;
          })()}
        </div>}
      </div>}
      {frameIssue && <p role="alert">{frameIssue}</p>}
      {awaitingScene > scene.revision && <p role="status">Updating the pages… <button type="button" className="quiet" onClick={() => router.refresh()}>Refresh preview</button></p>}
      {frameUndo && <div className="photo-actions"><small role="status">Photo choice saved.</small><button type="button" className="quiet" disabled={frameBusy} onClick={() => void undoFrame()}>Undo photo change</button></div>}
      {selected && frameTool && <div className="frame-alternatives" aria-label={frameTool === "swap" ? "More from this visit" : "Switch positions with"} role="group">
        <div className="section-heading"><strong>{frameTool === "swap" ? "More from this visit" : "Switch positions with"}</strong><button type="button" className="quiet" onClick={() => setFrameTool(undefined)}>Cancel</button></div>
        {frameBusy && <p role="status">Opening photos…</p>}
        {frameTool === "switch" ? <div className="frame-options">{pages.find((item) => item.number === selected.page)?.frames.filter((frame) => frame.asset !== selected.asset).map((frame, index) =>
          <button key={frame.asset} type="button" disabled={frameBusy} className="quiet" onClick={() => void editFrame("frameSwitch", frame.asset)}><img src={collaborator ? source(frame.asset) : thumbnail(frame.asset)} alt="" />Switch with photo {index + 1}</button>)}</div>
          : alternatives && (() => {
            const used = new Set(alternatives.picks.map(({ asset }) => asset));
            const stacks = new Set(alternatives.photos.filter((photo) => photo.id !== selected.asset && used.has(photo.id)).map(({ stack }) => stack));
            const available = alternatives.photos.filter((photo) => !used.has(photo.id) && !photo.excluded && !stacks.has(photo.stack));
            return available.length ? <><div className="frame-options">{(showMoreAlternatives ? available : available.slice(0,6)).map((photo, index) => <button key={photo.id} type="button" disabled={frameBusy}
              className="quiet" aria-pressed={replacement === photo.id} onClick={() => setReplacement(photo.id)}><img src={collaborator ? source(photo.id) : thumbnail(photo.id)} alt="" />Choose photo {index + 1}</button>)}</div>
              {available.length > 6 && !showMoreAlternatives && <button type="button" className="quiet" onClick={() => setShowMoreAlternatives(true)}>See all {available.length} alternatives</button>}
              {replacement && <div className="photo-actions"><p>Replace the selected photo and leave it out of this visit. The new photo will be kept and pages may adjust to fit it.</p>
                <button type="button" disabled={frameBusy} onClick={() => void editFrame("frameSwap", replacement)}>Replace photo</button></div>}</>
              : <p>No other distinct photos are available from this visit.</p>;
          })()}
      </div>}
      {inspecting && selected && <PhotoLightbox key={selected.asset} asset={selected.asset} project={project} label="Photo in book" prototype={prototype&&!zoom}
        collaborator={Boolean(shared || collaborator)} frameContent={shared || collaborator ? <img src={source(selected.asset)} alt="Photo in book" /> : undefined}
        date={visit?.day} place={visit?.title} close={closeLayer} occurrences={indexByAsset.byAsset[selected.asset]}
        scopedPlace={visit?.placeId ? { id: visit.placeId, title: visit.title } : undefined} scopedMemory={visit?.id}
        onLocate={(url) => openLayer(url)} returnFocus={frameButtons.current.get(selectionKey ?? "")}>
        {prototype&&visit&&<div className="photo-visit-thumbs"><strong>On these pages</strong><div className="collage-choices" role="group" aria-label="Photos on this visit's pages">
          {[...new Map((indexByAsset.byMemory[visit.id]??[]).map(entry=>[entry.asset,entry])).values()].map(entry=><button key={entry.asset} type="button" className="collage-choice quiet"
            aria-label={`View photo on ${occurrenceLabel(entry)}`} aria-pressed={entry.asset===selected.asset} onClick={()=>openLayer(occurrenceLink(project,entry,zoom).replace("#book-pages","&inspect=1#book-pages"))}>
            <img src={shared||collaborator?source(entry.asset):thumbnail(entry.asset)} alt=""/></button>)}
        </div></div>}
      </PhotoLightbox>}
      {placeId && <dialog ref={placeDialog} className={`lightbox book-place-detail${prototype&&!zoom?" prototype-visits":""}`} aria-label="Visits to this place" onKeyDown={event=>{if(prototype&&event.key==="Escape"){event.preventDefault();closeLayer();}}} onCancel={(event) => { event.preventDefault(); closeLayer(); }}>
        <div className="panel form-stack"><div className="section-heading"><button type="button" className="quiet" onClick={closeLayer}>{prototype?"← Back":"Back"}</button><h2>{placeVisits[0]?.title ?? "Place unavailable"}</h2>
          {!shared&&!collaborator&&prototype&&<Link className="back-link" href={`/places?place=${placeId}`}>View in Your places</Link>}</div>
          {placeVisits.map((item) => {
            const occurrences = indexByAsset.byMemory[item.id] ?? [];
            const first = occurrences[0];
            return <div className="book-visit" key={item.id}>{first && <img src={shared || collaborator ? source(first.asset) : thumbnail(first.asset)} alt="" />}
              <div><strong><time dateTime={item.day ?? undefined}>{dayLabel(item.day)}</time></strong>{prototype&&item.photoCount!==undefined&&<small>{item.photoCount} {item.photoCount===1?"photo":"photos"}</small>}<div className="photo-actions">
                {occurrences.filter((entry, index) => occurrences.findIndex((candidate) => candidate.page === entry.page) === index).map((entry) => <Link className="quiet button" key={entry.page}
                  href={occurrenceLink(project, entry, zoom)} scroll={false} onClick={(event) => {
                    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); openLayer(occurrenceLink(project, entry, zoom)); }
                  }}>{occurrenceLabel(entry)}</Link>)}
                {!first && <small>{item.included ? "Updating pages" : "Left out of book"}</small>}
                {!shared && <Link href={`/projects/${project}?view=memories&memory=${item.id}`}>View memory</Link>}
              </div></div></div>;
          })}
          {!placeVisits.length && <p>This place is no longer in this book.</p>}
        </div>
      </dialog>}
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
              point: undoCrop.before, before: undoCrop.point, expectedRevision: undoCrop.revision, bookRevision: visits ? scene.revision : undefined,
              page: resolveOccurrence(indexByAsset, { asset: undoCrop.asset, role: "interior" })?.page }, true)}>Undo crop</button></div>}
      <div className={prototype ? "section-heading proof-secondary-nav" : "section-heading print-nav"}>
        {!prototype && pageControls}
        {!shared && (!visits || !selected) && memoryPages.length > 0 && <div className="photo-actions" aria-label="Edit the displayed memories">
          {memoryPages.map((item) => <Link key={item.memory} className="quiet button"
            href={`/projects/${project}?view=memories&memory=${item.memory}&page=${item.number}`}>
            {memoryPages.length === 1 ? "Edit memory" : "Edit " + item.label}{visits && memoryPages.length > 1 && (() => {
              const day = visits.find(({ id }) => id === item.memory)?.day;
              return day ? ` · ${dayLabel(day)}` : ` · Page ${item.number}`;
            })()}
          </Link>)}
        </div>}
        {prototype && visits && phone && spread.length === 2 && <button className="quiet" type="button" aria-pressed={wholeSpread} onClick={() => setWholeSpread(!wholeSpread)}>{wholeSpread ? "One page" : "Whole spread"}</button>}
        {prototype&&phone&&focusedPage&&<Link href={selected?occurrenceLink(project,selected,!zoom):pageUrl(focusedPage.number,!zoom)} className="quiet button" scroll={false}>{zoom?"Minimise preview":"Enlarge preview"}</Link>}
        {prototype && visits && focusedPage?.label === "Title" && onChangeCover && !zoom && <button type="button" className="quiet" onClick={onChangeCover}>Change cover</button>}
      </div>
      {prototype ? <nav className="book-page-strip" aria-label="Jump to a page">
        {pages.filter((item) => pages.length <= 24 || Math.abs(item.number - number) <= 10).map((item) => <button key={item.number} type="button" className="quiet" aria-current={item.number === number ? "page" : undefined} aria-label={item.label === "Title" ? "Show cover" : `Show page ${item.number}`} disabled={cropMode || waitingForCrop || frameBusy || !!turn}
          onClick={() => { setNumber(item.number); window.history.replaceState(null, "", pageUrl(item.number)); }}>
          <span className="book-page-thumb" style={{ aspectRatio: width / height }}>{sheet(dimensions, (asset) => shared || collaborator || asset.startsWith("map-") ? source(asset) : thumbnail(asset), Boolean(shared || collaborator), item)}</span>{item.label === "Title" ? "Cover" : item.number}
        </button>)}
      </nav> : <nav className="spread-index" aria-label="Jump to a spread">
        {spreads.map((items, position) => <button type="button" className="quiet" key={items[0].number} aria-disabled={!!turn}
          onClick={() => { if (!turn) go(position); }} aria-current={index === position ? "page" : undefined}>{spreadLabel(items)}</button>)}
      </nav>}
      {!prototype && contents}
    </> : <p>Include a page to see your book here.</p>}
  </>;

  return zoom
    ? <dialog ref={dialog} id="book-pages" data-proof-editing={protectProofEdit ? "true" : undefined} className="workspace-section preview-section preview-dialog" aria-label="Enlarged book preview"
        onCancel={(event) => { event.preventDefault(); closeZoom(); }}
        onClick={(event) => {
          if (event.currentTarget !== event.target) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) closeZoom();
        }}>{content}</dialog>
    : <section id="book-pages" data-proof-editing={protectProofEdit ? "true" : undefined} className="workspace-section preview-section">{content}</section>;
}
