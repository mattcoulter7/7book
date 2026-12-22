"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowDown,ArrowLeft,ArrowRight,ArrowUp, ArrowLeftRight, BookOpen, CalendarDays, ChevronLeft, ChevronRight, Crop, Image, MapPin, Maximize2, Minimize2, MoreHorizontal, X } from "lucide-react";
import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { PrintPage } from "../../../../../packages/book/PrintPage";
import type { Page, Scene } from "../../../../../packages/book/types";
import type { BookDimensions } from "../../../../../packages/book/formats";
import { curlStrips, type Curl } from "./page-curl";
import { PhotoMap } from "../../PhotoMap";
import { PhotoLightbox } from "../../PhotoLightbox";
import { BookCrop, cropPoint, type CropPoint } from "./BookCrop";
import { workspaceRequest } from "./workspace-client";
import { clearSettingsReceipt } from "./BookUndoNotice";
import { revealProofReceipt,safeProofReturn,withProofReturn } from "./book-navigation";
import { bookOccurrences, cropRegion, occurrenceLabel, occurrenceLink, projectCropTransform, resolveOccurrence, type Occurrence } from "@7book/book/occurrences";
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
const shortVisitDate = new Intl.DateTimeFormat("en-AU", { weekday:"short",day:"numeric",month:"short",timeZone:"UTC" });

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

type CropTransform = CropPoint & { zoom: number };
type CropEdit = { memory: string; asset: string; before: CropTransform; point: CropTransform; expectedRevision?: number; bookRevision?: number; page?: number };

export type BookVisit = { id: string; placeId: string | null; title: string; day: string | null; included: boolean; photoCount?:number };

export function BookPages({ actor,scene, requested, memory, project, zoom, shared, memoryRevisions, onCropPending, visits, collaborator, onChangeCover, keptAssets = [], settings, photoSequence, settingsUndo, onPrintOptions, settingsPending=false }: {
  actor?:string; scene: Scene; requested?: string; memory?: string; project: string; zoom: boolean; shared?: boolean;
  memoryRevisions?: Record<string, number>; onCropPending?: (pending: boolean) => void; visits: BookVisit[]; collaborator?: boolean;
  onChangeCover?: () => void;
  keptAssets?: string[];
  settings?: ReactNode; photoSequence?:{asset:string;memory:string}[]; settingsUndo?:ReactNode;onPrintOptions?:()=>void;settingsPending?:boolean;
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
  const accountReturn=!shared&&!collaborator?safeProofReturn(search.get("return")):undefined;
  const restoresGallery=accountReturn?.startsWith("/photos?") && new URL(accountReturn,"https://7book.invalid").searchParams.has("galleryReturn");
  const indexByAsset = useMemo(() => bookOccurrences(scene), [scene]);
  const asset = search.get("photo");
  const role = search.get("role");
  const side = search.get("side");
  const requestedOccurrence = asset ? resolveOccurrence(indexByAsset, { asset, page: Number(search.get("page") ?? requested),
    role: role === "cover" || role === "interior" ? role : undefined, side: side === "left" || side === "right" ? side : undefined,
    frame: search.has("frame")?Number(search.get("frame")):undefined, revision:search.has("revision")?Number(search.get("revision")):undefined }) : undefined;
  const requestedMemory=search.get("memory")??memory;
  const linkedMemory=asset?photoSequence?.find(entry=>entry.asset===asset)?.memory:undefined;
  const memoryPage = requestedMemory ? pages.find((page) => page.memory === requestedMemory)?.number : undefined;
  const linkedPage=linkedMemory?pages.find(page=>page.memory===linkedMemory)?.number:undefined;
  const targetPage = requestedOccurrence?.page ?? (asset?linkedPage:memoryPage) ?? memoryPage ?? (Number(search.get("page") ?? requested) || 1);
  const requestedPage = pages.some((page) => page.number === targetPage) ? targetPage : pages[0]?.number ?? 1;
  const [number, setNumber] = useState(requestedPage);
  // An explicit photo that no longer occurs must stay unselected. The page
  // can still show its visit, but a frame inheriting its page is not the photo.
  const selected = requestedOccurrence ?? (asset?undefined:Object.values(indexByAsset.byAsset).flat()
    .filter((entry) => entry.page === requestedPage).sort((a, b) => a.frame - b.frame)[0]);
  const [phone, setPhone] = useState(false);
  const [wholeSpread, setWholeSpread] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 760px)");
    const update = () => setPhone(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const singlePage = phone && !wholeSpread;
  const [exploreMap, setExploreMap] = useState(false);
  const [mapPhoto, setMapPhoto] = useState<{ asset: string; opener: HTMLElement }>();
  const router = useRouter();
  const [cropMode, setCropMode] = useState(false);
  const cropDialog = useRef<HTMLDialogElement>(null);
  const cropOpener = useRef<HTMLElement | null>(null);
  const cropIntent = useRef<CropEdit | undefined>(undefined);
  const [frameTool, setFrameTool] = useState<"swap" | "switch">();
  const [alternatives, setAlternatives] = useState<NonNullable<Awaited<ReturnType<typeof readMemory>>>>();
  const frameDialog = useRef<HTMLDialogElement>(null);
  const frameOpener = useRef<HTMLElement | null>(null);
  const [alternativesIssue, setAlternativesIssue] = useState("");
  const [alternativesLoading, setAlternativesLoading] = useState(false);
  const [alternativesRetry, setAlternativesRetry] = useState(0);
  const [showMoreAlternatives, setShowMoreAlternatives] = useState(false);
  const [frameRequesting, setFrameBusy] = useState(false);
  const frameMutation = useRef(false);
  const [awaitingScene, setAwaitingScene] = useState(0);
  const frameBusy = frameRequesting || awaitingScene > scene.revision || settingsPending;
  const [frameIssue, setFrameIssue] = useState("");
  const [staleNotice,setStaleNotice]=useState("");
  const [frameUndo, setFrameUndo] = useState<{ change: string; occurrence: Occurrence; label: string }>();
  const frameNotice=useRef<HTMLDivElement>(null);
  const [nextAsset, setNextAsset] = useState<string>();
  const placeDialog = useRef<HTMLDialogElement>(null);
  const frameButtons = useRef(new Map<string, HTMLButtonElement>());
  const missingPhotoOpener=useRef<HTMLButtonElement>(null);
  const visit = visits.find((item) => item.id === (selected?.memory??linkedMemory))
    ?? visits.find((item) => item.id === indexByAsset.byAsset[asset ?? ""]?.find(({ memory }) => memory)?.memory);
  const placeId = search.get("place");
  const placeVisits = placeId ? visits.filter((item) => item.placeId === placeId) : [];
  const singleVisitYear=new Set(visits.map(item=>item.day?.slice(0,4))).size===1;
  const visitDay=(day:string|null)=>day&&singleVisitYear?shortVisitDate.format(new Date(day+"T12:00:00Z")):dayLabel(day);
  const requestedPhotoAllowed=Boolean(requestedOccurrence||asset&&photoSequence?.some(entry=>entry.asset===asset));
  const inspecting = Boolean(search.get("inspect") === "1" && (selected||requestedPhotoAllowed) && !placeId && (!asset||requestedPhotoAllowed));
  const selectionKey = selected && `${selected.page}:${selected.frame}`;
  const [hasProofParent, setHasProofParent] = useState(false);
  const visitedLayers = useRef(new Map<string, number>());
  const returningLayer = useRef(false);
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
    setFrameTool(undefined); setShowMoreAlternatives(false);
  }, [selectionKey]);
  useEffect(() => {
    const memoryId = selected?.memory;
    if (!memoryId || memoryRevisions?.[memoryId] === undefined || shared) { setAlternatives(undefined); return; }
    let current = true;
    setAlternatives(undefined); setAlternativesIssue(""); setAlternativesLoading(true);
    workspaceRequest(project, undefined, `?memory=${memoryId}`).then((result) => { if (current) setAlternatives(result); })
      .catch((error) => { if (current) setAlternativesIssue(error instanceof Error ? error.message : "Could not open photos."); })
      .finally(() => { if (current) setAlternativesLoading(false); });
    return () => { current = false; };
  }, [selected?.memory, selected?.memory && memoryRevisions?.[selected.memory], project, shared, alternativesRetry]);
  useEffect(() => {
    const element = frameDialog.current;
    if (!frameTool || !element) return;
    element.showModal();
    return () => {
      element.close();
      requestAnimationFrame(() => { if (frameOpener.current?.isConnected) frameOpener.current.focus({ preventScroll: true }); });
    };
  }, [frameTool]);
  useEffect(() => {
    setHasProofParent(window.history.state?.proofProject === project);
  }, [search, project]);
  useEffect(() => {
    if (!nextAsset || awaitingScene > scene.revision) return;
    const occurrence = resolveOccurrence(indexByAsset, { asset: nextAsset, role: "interior", page: selected?.page });
    if (occurrence) {editedFrame.current=`${occurrence.page}:${occurrence.frame}`;selectFrame(occurrence);}
    else setFrameIssue("The changed photo no longer appears in the current proof.");
    setNextAsset(undefined);
  }, [indexByAsset, nextAsset, awaitingScene, scene.revision]);
  useEffect(()=>{
    if(zoom||inspecting||placeId||!selectionKey||editedFrame.current!==selectionKey||number!==selected?.page)return;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const frame=frameButtons.current.get(selectionKey);if(!frame)return;
      const rect=frame.getBoundingClientRect(),header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
      if(frameNotice.current)revealProofReceipt(frameNotice.current,frame);
      else if(rect.top<header||rect.bottom>innerHeight)frame.scrollIntoView({block:"center",behavior:"instant"});
      frame.focus({preventScroll:true});proofSelectionScroll.current={key:selectionKey,top:scrollY};editedFrame.current=undefined;
    }));
  },[selectionKey, number, indexByAsset, zoom, inspecting, placeId, nextAsset]);
  useEffect(() => {
    const returningHistory=returningLayer.current;
    if (placeId && !placeDialog.current?.open) {
      if (!zoom) {
        placeDialog.current?.show();
      } else placeDialog.current?.showModal();
    }
    if(!zoom&&(inspecting||placeId)){
      const top=returningHistory?visitedLayers.current.get(window.location.pathname+window.location.search)??0:0;
      returningLayer.current=false;
      requestAnimationFrame(()=>window.scrollTo({top,behavior:"instant"}));
    }
    const returning=layerWasOpen.current&&!inspecting&&!placeId;
    layerWasOpen.current=Boolean(inspecting||placeId);
    if (!inspecting && !placeId && selectionKey && (returningLayer.current || returning)) {
      returningLayer.current = false;
      requestAnimationFrame(() => requestAnimationFrame(()=>{
        const frame=frameButtons.current.get(selectionKey);
        if(!frame)return;
        if(!zoom&&returning){
          const saved=proofReturnScroll.current;
          const scroll = visitedLayers.current.get(window.location.pathname + window.location.search);
          if(saved?.key===selectionKey)window.scrollTo({top:saved.top,behavior:"instant"});
          else if(scroll!==undefined)window.scrollTo({top:scroll,behavior:"instant"});
          const rect=frame.getBoundingClientRect(),header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
          if(rect.top<header||rect.bottom>innerHeight)frame.scrollIntoView({block:"center",behavior:"instant"});
        }
        frame.focus({preventScroll:true});
      }));
    }
    if(returning&&!selectionKey&&!inspecting&&!placeId&&missingPhotoOpener.current){
      returningLayer.current=false;
      requestAnimationFrame(()=>{
        const opener=missingPhotoOpener.current;
        if(!opener)return;
        const saved=visitedLayers.current.get(window.location.pathname+window.location.search);
        if(!zoom&&saved!==undefined)window.scrollTo({top:saved,behavior:"instant"});
        const rect=opener.getBoundingClientRect(),header=document.querySelector(".horizontal-header")?.getBoundingClientRect().bottom??0;
        if(!zoom&&(rect.top<header||rect.bottom>innerHeight))opener.scrollIntoView({block:"center",behavior:"instant"});
        opener.focus({preventScroll:true});
      });
    }
  }, [placeId, inspecting, selectionKey, zoom]);
  useEffect(() => {
    const back = () => { returningLayer.current = true; };
    const previousRestoration=window.history.scrollRestoration;
    window.history.scrollRestoration="manual";
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      window.history.scrollRestoration=previousRestoration;
    };
  }, []);
  const [draft, setDraft] = useState<{ memory: string; asset: string; point: CropTransform }>();
  const [cropEdit, setCropEdit] = useState<(CropEdit & { revision?: number })>();
  const [undoCrop, setUndoCrop] = useState<{ change: string; occurrence: Occurrence; revision: number }>();
  const cropNotice=useRef<HTMLDivElement>(null);
  const revealedCrop=useRef<string|undefined>(undefined);
  const [cropIssue, setCropIssue] = useState("");
  const savingCrop = useRef(false);
  const cropStorage = "7book-crop:" + (actor??"shared") + ":" + project;
  useEffect(() => {
    if (!memoryRevisions) return;
    try {
      const saved: CropEdit | null = JSON.parse(sessionStorage.getItem(cropStorage) ?? "null");
      if (saved && memoryRevisions[saved.memory] !== undefined) {
        setCropEdit({ ...saved, before: { ...saved.before, zoom: saved.before.zoom ?? 1 }, point: { ...saved.point, zoom: saved.point.zoom ?? 1 } });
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
    if (turn || search.get("download")==="1") return;
    if(asset&&!requestedOccurrence){
      if(search.get("inspect")==="1"&&!requestedPhotoAllowed){
        setStaleNotice("This photo is no longer available in this book.");
        const url=new URL(window.location.href);url.searchParams.delete("inspect");url.searchParams.delete("inspectAsset");
        replaceProofUrl(url.pathname+url.search+url.hash);
      }
      return;
    }
    if(!selected)return;
    if(asset===selected.asset&&search.get("page")===String(selected.page)&&search.get("frame")===String(selected.frame)&&
      search.get("revision")===String(selected.revision)&&search.get("role")===selected.role&&search.get("side")===selected.side)return;
    const link=new URL(occurrenceLink(project,selected,zoom),window.location.origin);
    for(const name of ["inspect","inspectAsset","place"]){
      const value=search.get(name);
      if(value!==null)link.searchParams.set(name,value);
    }
    if(window.location.hash==="#book-update-review")link.hash="book-update-review";
    replaceProofUrl(link.pathname+link.search+link.hash);
  }, [asset, requestedOccurrence, requestedPhotoAllowed, selected, turn, zoom, project, search]);
  const memoryPages = [...new Map((spread ?? []).filter(({ memory }) => memory).map((item) => [item.memory, item])).values()];
  const projected = cropEdit && (cropEdit.revision === undefined ||
    (memoryRevisions?.[cropEdit.memory] ?? 0) < cropEdit.revision) ? cropEdit : undefined;
  const waitingForCrop = Boolean(projected);
  useEffect(()=>{
    if(zoom||!undoCrop||waitingForCrop||revealedCrop.current===undoCrop.change)return;
    revealedCrop.current=undoCrop.change;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(cropNotice.current)revealProofReceipt(cropNotice.current,frameButtons.current.get(selectionKey??""));
    }));
  },[undoCrop,waitingForCrop,zoom,selectionKey]);
  // Accepted changes waiting for their new scene must allow a refresh to
  // complete. Hold it back only for live edits and unsaved drafts.
  const protectProofEdit = cropMode || Boolean(frameTool) || frameRequesting || Boolean(draft || waitingForCrop && cropEdit?.revision === undefined);
  useEffect(()=>{
    const superseded=(event:Event)=>{
      const detail=(event as CustomEvent<{project:string;actor:string;receipt?:unknown}>).detail;
      if(detail?.project===project&&detail.actor===actor&&detail.receipt){setFrameUndo(undefined);setUndoCrop(undefined);}
    };
    window.addEventListener("7book-book-settings-receipt",superseded);
    return()=>window.removeEventListener("7book-book-settings-receipt",superseded);
  },[project,actor]);
  useEffect(() => { onCropPending?.(waitingForCrop || cropMode || frameBusy || Boolean(nextAsset)); }, [waitingForCrop, cropMode, frameBusy, nextAsset, onCropPending]);

  const availableAlternatives = useMemo(() => {
    if (!alternatives || !selected) return [];
    const used = new Set(alternatives.picks.map(({ asset }) => asset));
    const stacks = new Set(alternatives.photos.filter((photo) => photo.id !== selected.asset && used.has(photo.id)).map(({ stack }) => stack));
    return alternatives.photos.filter((photo) => !used.has(photo.id) && !photo.excluded && !stacks.has(photo.stack));
  }, [alternatives, selected]);
  function openFrameTool(tool: "swap" | "switch", opener: HTMLElement) {
    if (!selected?.memory || frameBusy) return;
    frameOpener.current = opener;
    setFrameIssue(""); setShowMoreAlternatives(false); setFrameTool(tool);
  }
  const sequence = useMemo(() => {
    const rendered = Object.values(indexByAsset.byAsset).flat().sort((a,b)=>a.page-b.page||a.frame-b.frame);
    return [...new Set([...(photoSequence??rendered).map(entry=>entry.asset), ...(selected?[selected.asset]:[])])];
  },[photoSequence,indexByAsset,selected]);
  const inspectionAsset = search.get("inspectAsset");
  const detailAsset = inspectionAsset && sequence.includes(inspectionAsset) ? inspectionAsset : inspecting&&asset&&sequence.includes(asset)?asset:selected?.asset;
  const detailIndex = detailAsset ? sequence.indexOf(detailAsset) : -1;
  const detailMemory = photoSequence?.find(entry=>entry.asset===detailAsset)?.memory ??
    indexByAsset.byAsset[detailAsset??""]?.find(entry=>entry.memory)?.memory ?? selected?.memory;
  const detailVisit = visits.find(entry=>entry.id===detailMemory) ?? visit;
  const visitSequence = photoSequence ? photoSequence.filter(entry=>entry.memory===detailMemory).map(entry=>entry.asset) :
    [...new Set((indexByAsset.byMemory[detailMemory??""]??[]).map(entry=>entry.asset))];
  function inspectVisitPhoto(photo: string) {
    if (!sequence.includes(photo)) return;
    const url = selected?new URL(occurrenceLink(project, selected, zoom), window.location.origin):new URL(window.location.href);
    url.searchParams.set("inspect","1");
    if (photo !== (selected?.asset??asset)) url.searchParams.set("inspectAsset", photo);
    else url.searchParams.delete("inspectAsset");
    replaceProofUrl(url.pathname + url.search + url.hash);
  }
  function replaceProofUrl(url: string) {
    const state = window.history.state?.proofProject === project ? { proofProject: project } : null;
    window.history.replaceState(state, "", withProofReturn(url,accountReturn));
  }
  async function editFrame(op: "frameSwap" | "frameSwitch" | "pinPick", target?: string) {
    if (!selected?.memory || frameBusy || frameMutation.current || memoryRevisions?.[selected.memory] === undefined) return;
    frameMutation.current = true;
    const previous = selected.asset;
    setFrameBusy(true); setFrameIssue("");
    try {
      const input = op === "frameSwap" ? { op, asset: target, replace: previous } : op === "frameSwitch" ? { op, asset: previous, other: target }
        : { op, asset: previous, pinned: !keptAssets.includes(previous) };
      const result = await workspaceRequest(project, { type: "memory", memory: selected.memory, input: { ...input,
        revision: memoryRevisions[selected.memory], page: selected.page, bookRevision: scene.revision } });
      setAwaitingScene(scene.revision + 1);
      if(actor)clearSettingsReceipt(project,actor);setUndoCrop(undefined);
      setFrameUndo({ change: result.change, occurrence: selected, label: op === "frameSwap" ? "Photo replaced" : op === "frameSwitch" ? "Positions switched" : "Photo choice saved" });
      setFrameTool(undefined);
      if (op === "frameSwap" && target) {
        replaceProofUrl(occurrenceLink(project, { ...selected, asset: target }, zoom));
        setNextAsset(target);
        requestAnimationFrame(() => router.refresh());
      } else {setNextAsset(previous);router.refresh();}
    } catch (error) { setFrameIssue(error instanceof Error ? error.message : "Could not save this photo change."); }
    finally { frameMutation.current = false; setFrameBusy(false); }
  }

  async function undoFrame() {
    if (!frameUndo || frameBusy || frameMutation.current) return;
    frameMutation.current = true;
    setFrameBusy(true); setFrameIssue("");
    try {
      const result = await workspaceRequest(project, { type: "board", input: { op: "undo", change: frameUndo.change } });
      setAwaitingScene(Number(result.revision ?? scene.revision + 1));
      const original = frameUndo.occurrence;
      setNextAsset(original.asset); setFrameUndo(undefined);
      if (selected?.asset !== original.asset) {
        replaceProofUrl(occurrenceLink(project, original, zoom));
        requestAnimationFrame(() => router.refresh());
      } else router.refresh();
    } catch (error) { setFrameIssue(error instanceof Error ? error.message : "Could not undo this change."); }
    finally { frameMutation.current = false; setFrameBusy(false); }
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
        input: { op: "focal", asset: edit.asset, revision, point: {x:edit.point.x,y:edit.point.y}, zoom:edit.point.zoom, bookRevision: edit.bookRevision ?? scene.revision,
          page: edit.page ?? indexByAsset.byAsset[edit.asset]?.find((item) => item.memory === edit.memory)?.page } });
      if(actor)clearSettingsReceipt(project,actor);setFrameUndo(undefined);
      const savedRevision = Number(result.revision);
      setCropEdit({ ...edit, revision: savedRevision });
      const occurrence = resolveOccurrence(indexByAsset, {asset:edit.asset,page:edit.page,role:"interior"});
      if (occurrence && !undo) setUndoCrop({ change:result.change, occurrence, revision:savedRevision });
      try { sessionStorage.removeItem(cropStorage); } catch {}
    } catch (error) {
      setCropIssue(error instanceof Error ? error.message : "Could not save the crop.");
    } finally {
      savingCrop.current = false;
      router.refresh();
    }
  }

  async function undoSavedCrop() {
    if (!undoCrop || frameMutation.current || waitingForCrop) return;
    frameMutation.current = true; setFrameBusy(true); setCropIssue("");
    try {
      const result = await workspaceRequest(project,{type:"board",input:{op:"undo",change:undoCrop.change}});
      setAwaitingScene(Number(result.revision ?? scene.revision+1));
      setNextAsset(undoCrop.occurrence.asset); setUndoCrop(undefined); setCropEdit(undefined); router.refresh();
    } catch(error) { setCropIssue(error instanceof Error ? error.message : "Could not undo the crop."); }
    finally { frameMutation.current=false; setFrameBusy(false); }
  }
  function changeCrop(transform: CropTransform) {
    const intent = cropIntent.current;
    if (!intent) return;
    const next={...intent,point:transform};
    cropIntent.current=next;
    setDraft({asset:intent.asset,memory:intent.memory,point:transform});
    try { sessionStorage.setItem(cropStorage,JSON.stringify(next)); } catch {}
  }
  function cancelCrop() {
    setDraft(undefined); setCropMode(false); cropIntent.current=undefined;
    try { sessionStorage.removeItem(cropStorage); } catch {}
  }
  useEffect(() => {
    const element=cropDialog.current;
    if (!cropMode || !element) return;
    element.showModal();
    return () => {
      element.close();
      requestAnimationFrame(() => { if (cropOpener.current?.isConnected) cropOpener.current.focus({preventScroll:true}); });
    };
  }, [cropMode]);
  function leaf(item?: Page) {
    const memoryId = item?.memory;
    const visible = item && projected && projected.memory === memoryId ? {
      ...item, frames: item.frames.map((frame) => frame.asset === projected.asset && frame.cropIntent
        ? { ...frame, ...projectCropTransform(frame, cropRegion(pages, item, frame), projected.point) } : frame),
    } : item;
    return <div className="print-sheet book-leaf">
      {sheet(dimensions, source, Boolean(shared || collaborator), visible)}
      {!turn && item && (item.memory || item.label === "Title") && item.frames.map((frame, frameIndex) => {
        const occurrence = indexByAsset.byAsset[frame.asset]?.find((entry) => entry.page === item.number && entry.frame === frameIndex);
        if (!occurrence) return null;
        const key = `${item.number}:${frameIndex}`;
        return <button type="button" key={key} ref={(element) => { if (element) frameButtons.current.set(key, element); else frameButtons.current.delete(key); }}
          className="book-frame-select" aria-label={`Select photo ${frameIndex + 1} on ${occurrenceLabel(occurrence)}`} aria-pressed={selectionKey === key}
          data-frame-asset={frame.asset} data-frame-page={item.number}
          disabled={cropMode || waitingForCrop || frameBusy} style={{ left: frame.x / width * 100 + "%", top: frame.y / height * 100 + "%",
            width: frame.w / width * 100 + "%", height: frame.h / height * 100 + "%" }}
          onClick={() => selectFrame(occurrence)} />;
      })}
    </div>;
  }
  const pageUrl = (value: number, enlarged = zoom) =>
    `/projects/${project}?view=book&page=${value}${enlarged ? "&zoom=1" : ""}#book-pages`;
  function previewUrl(enlarged:boolean){
    if(selected)return occurrenceLink(project,selected,enlarged);
    if(asset&&!requestedOccurrence){
      const target=new URLSearchParams(search.toString());
      if(enlarged)target.set("zoom","1");else target.delete("zoom");
      return `/projects/${project}?${target}#book-pages`;
    }
    return pageUrl(focusedPage?.number??1,enlarged);
  }
  function selectFrame(occurrence: Occurrence) {
    if(!zoom)proofSelectionScroll.current={key:`${occurrence.page}:${occurrence.frame}`,top:window.scrollY};
    setStaleNotice("");setNumber(occurrence.page);
    replaceProofUrl(occurrenceLink(project, occurrence, zoom));
  }
  function closeLayer() {
    // A direct URL also has a safe parent if there was no in-app opener.
    if (window.history.state?.proofProject === project) router.back();
    else if(asset&&!requestedOccurrence){const url=new URL(window.location.href);url.searchParams.delete("inspect");url.searchParams.delete("inspectAsset");url.searchParams.delete("place");router.replace(url.pathname+url.search+url.hash,{scroll:false});}
    else router.replace(withProofReturn(selected ? occurrenceLink(project, selected, zoom) : pageUrl(focusedPage?.number ?? 1),accountReturn), { scroll: false });
  }
  function openLayer(url: string) {
    let top=window.scrollY;
    if(!zoom&&!inspecting&&!placeId&&selectionKey){
      const prior=proofSelectionScroll.current;
      proofReturnScroll.current={key:selectionKey,top:prior?.key===selectionKey?prior.top:window.scrollY};
      top=proofReturnScroll.current.top;
    }
    visitedLayers.current.set(window.location.pathname + window.location.search, top);
    const target = new URL(url, window.location.origin);
    if (selected && target.searchParams.has("place")) {
      target.searchParams.set("page", String(selected.page));
      target.searchParams.set("photo", selected.asset);
      target.searchParams.set("side", selected.side);
      target.searchParams.set("role", selected.role);
      if (zoom) target.searchParams.set("zoom", "1");
    }
    if (target.pathname === `/projects/${project}` && target.searchParams.get("view") === "book")
      window.history.pushState({ proofProject: project }, "", withProofReturn(target.pathname + target.search + target.hash,accountReturn));
    else router.push(target.pathname + target.search + target.hash, { scroll: false });
  }
  function closeZoom() {
    router.replace(withProofReturn(previewUrl(false),accountReturn), { scroll: false });
  }
  function go(target: number) {
    const next = spreads[target]?.[0].number;
    if (next === undefined || cropMode || waitingForCrop || frameBusy) return;
    setExploreMap(false);
    setNumber(next);
    replaceProofUrl(pageUrl(next));
  }
  function goSingle(direction: -1 | 1) {
    if (cropMode || waitingForCrop || frameBusy) return;
    const next = pages[pages.findIndex((item) => item.number === number) + direction];
    if (!next) return;
    setExploreMap(false); setNumber(next.number);
    replaceProofUrl(pageUrl(next.number));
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
    <button type="button" className="quiet page-arrow" aria-label={"Previous page"} aria-disabled={singlePage ? number === pages[0].number : index === 0 || !!turn} onClick={() => turnPage(-1)}>{<ChevronLeft size={22} />}</button>
    <span aria-live="polite">{focusedPage?.label === "Title" ? "Cover" : `${focusedPage?.number} / ${pages.length}`}</span>
    <button type="button" className="quiet page-arrow" aria-label={"Next page"} aria-disabled={singlePage ? number === pages.at(-1)?.number : index === spreads.length - 1 || !!turn} onClick={() => turnPage(1)}>{<ChevronRight size={22} />}</button>
  </div>;
  const contents = <details className="book-contents"><summary>{<BookOpen size={16}/>}Contents</summary><div className="book-contents-grid">
    {pages.map((item) => {
      const lead = item.frames.find(({ asset }) => !asset.startsWith("map-"));
      const occurrence = lead && indexByAsset.byAsset[lead.asset]?.find((entry) => entry.page === item.number);
      const day = visits.find((visit) => visit.id === item.memory)?.day;
      return <Link key={item.number} href={withProofReturn(occurrence ? occurrenceLink(project, occurrence, zoom) : pageUrl(item.number),accountReturn)} scroll={false}
        onClick={(event) => {
          (event.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
          requestAnimationFrame(() => stage.current?.scrollIntoView({ block: "nearest" }));
        }}>
        {lead ? <img src={shared || collaborator ? source(lead.asset) : thumbnail(lead.asset)} loading="lazy" alt="" /> : <span style={{ background: item.background }} aria-hidden="true" />}
        <strong>{item.label === "Title" ? "Cover" : `Page ${item.number} · ${item.label}`}</strong>{day && <small>{dayLabel(day)}</small>}
      </Link>;
    })}
  </div></details>;
  const content = <>
    {settingsUndo}
    {frameUndo && <div ref={frameNotice} className="proof-undo" role="status"><strong>{frameUndo.label}</strong>
      <button type="button" className="quiet" aria-label="Undo photo change" disabled={frameBusy} onClick={() => void undoFrame()}>Undo</button></div>}
    {undoCrop && !waitingForCrop && <div ref={cropNotice} className="proof-undo" role="status"><strong>Crop saved</strong><button type="button" className="quiet" aria-label="Undo crop" disabled={frameBusy} onClick={()=>void undoSavedCrop()}>Undo</button></div>}
    {page && <div className="print-nav proof-pager">
      <div className="proof-navigation">{hasProofParent ? <button className="quiet proof-back" type="button" onClick={closeLayer}><ArrowLeft size={16}/> Back</button> :
        <Link className="back-link proof-back" href={accountReturn??"/"} scroll={restoresGallery?false:undefined} aria-label={accountReturn?.startsWith("/places")?"Back to Your places":accountReturn?.startsWith("/reports")?"Back to Reports":accountReturn?"Back to All photos":"Back to My books"}><ArrowLeft size={16}/> Back</Link>}{contents}</div>
      {pageControls}
      <div className="proof-navigation proof-settings">{settings}
        {focusedPage && <Link ref={zoom ? undefined : enlarge} href={withProofReturn(previewUrl(!zoom),accountReturn)} className="icon-button" scroll={false}
          aria-label={zoom ? "Minimise preview" : "Enlarge preview"} title={zoom ? "Minimise preview" : "Enlarge preview"}>{zoom ? <Minimize2 size={19} /> : <Maximize2 size={19} />}</Link>}
      </div>
    </div>}

    {page ? <>
      {isMap && !shared && <div className="photo-actions"><button type="button" className="quiet" aria-pressed={exploreMap}
        onClick={() => setExploreMap(!exploreMap)}>{exploreMap ? "Show print map" : "Explore on Google Maps"}</button></div>}
      {isMap && !shared && exploreMap ? <PhotoMap project={project} initialOpen searchable
        openPhoto={(asset, opener) => setMapPhoto({ asset, opener })} /> : <div ref={stage} className={"book-spread" + (singlePage ? " book-single-page" : !turn && spread?.length===1 ? " book-solitary" : "")} role="group" aria-label="Book pages" onPointerDown={start}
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
      {staleNotice&&<p role="status">{staleNotice}</p>}
      {asset && !requestedOccurrence && <div role="status" className="photo-actions"><span>This photo is no longer on a page in this book.</span>
        {requestedPhotoAllowed&&<button ref={missingPhotoOpener} type="button" className="quiet" onClick={()=>{const url=new URL(window.location.href);url.searchParams.set("inspect","1");url.searchParams.set("inspectAsset",asset);openLayer(url.pathname+url.search+url.hash);}}>View photo</button>}</div>}
      {asset && requestedOccurrence && Number(search.get("page")) !== requestedOccurrence.page && <p role="status">This photo moved to page {requestedOccurrence.page}.</p>}
      {focusedPage && focusedPage.frames.length > 1 && <div className="collage-choices" role="group" aria-label="Collage photos"><strong>Collage</strong>
        {focusedPage.frames.map((frame, index) => {
          const occurrence = indexByAsset.byAsset[frame.asset]?.find((item) => item.page === focusedPage.number && item.frame === index);
          return occurrence && <button key={index} type="button" className="collage-choice" aria-label={`Select collage photo ${index + 1}`} aria-pressed={selected?.frame === index && selected.page === focusedPage.number}
            disabled={cropMode || waitingForCrop || frameBusy} onClick={() => selectFrame(occurrence)}><img src={shared || collaborator ? source(frame.asset) : thumbnail(frame.asset)} alt="" /></button>;
        })}
      </div>}
      {selected && <div className="book-frame-tray" role="group" aria-label="Selected photo">
        <div className="frame-context">
          {visit?.placeId ? <button type="button" className="quiet frame-place" onClick={() => openLayer(occurrenceLink(project, selected, zoom).replace("#book-pages", `&place=${visit.placeId}#book-pages`))}><MapPin size={18}/>{visit.title}</button>
            : <strong>{visit?.title ?? occurrenceLabel(selected)}</strong>}
          {visit && (visit.day && !shared && !collaborator ? <Link className="frame-date" href={`/projects/${project}?view=photos&day=${visit.day}`} scroll={false}><CalendarDays size={16}/>{visitDay(visit.day)}</Link> :
            <small className="frame-date"><CalendarDays size={16}/>{visitDay(visit.day)}</small>)}
        </div>
        <div className="photo-actions">
          <button type="button" className="quiet frame-action" onClick={() => openLayer(occurrenceLink(project, selected, zoom).replace("#book-pages", "&inspect=1#book-pages"))}><Image size={18}/> View photo</button>
          {!shared && selected.memory && memoryRevisions?.[selected.memory] !== undefined && (() => {
            const item = pages.find((item) => item.number === selected.page);
            const frame = item?.frames[selected.frame];
            if (!item || !frame) return null;
            if (!frame.cropIntent) return null;
            return <button type="button" className="quiet frame-action" disabled={waitingForCrop || frameBusy} onClick={(event) => {
              const point = frame.cropIntent!;
              cropOpener.current=event.currentTarget;
              cropIntent.current = { memory: selected.memory!, asset: selected.asset, before: point, point,
                expectedRevision: memoryRevisions[selected.memory!], bookRevision: scene.revision, page: selected.page };
              setDraft({memory:selected.memory!,asset:selected.asset,point});
              setCropMode(true);
            }}><Crop size={18}/> Crop</button>;
          })()}
          {!shared && selected.memory && memoryRevisions?.[selected.memory] !== undefined && <>
            {pages.find((item) => item.number === selected.page)!.frames.length > 1 && <button type="button" className="quiet frame-action" disabled={frameBusy || waitingForCrop}
              onClick={(event) => openFrameTool("switch", event.currentTarget)}>Switch positions</button>}
            <details className="frame-more"><summary aria-label="More photo actions" title="More photo actions"><MoreHorizontal size={20}/></summary><div>
              {visit && <Link href={`/projects/${project}?view=memories&memory=${visit.id}&photo=${selected.asset}&page=${selected.page}`}>View memory</Link>}
              <button type="button" className="quiet" aria-pressed={keptAssets.includes(selected.asset)} disabled={frameBusy || waitingForCrop}
                onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); void editFrame("pinPick"); }}>{keptAssets.includes(selected.asset) ? "Unpin photo" : "Keep this photo"}</button>
            </div></details>
            {availableAlternatives.length > 0 || alternativesLoading || alternativesIssue ? <button type="button" className="quiet frame-swap" disabled={frameBusy || waitingForCrop}
              onClick={(event) => openFrameTool("swap", event.currentTarget)}><ArrowLeftRight size={18}/> Swap</button> :
              visit && <Link className="quiet button frame-swap" href={`/projects/${project}?view=memories&memory=${visit.id}&photo=${selected.asset}&page=${selected.page}`}>View memory</Link>}
          </>}
        </div>
      </div>}
      {frameIssue && !frameTool && <p role="alert">{frameIssue}</p>}
      {awaitingScene > scene.revision && <p role="status">Updating the pages… <button type="button" className="quiet" onClick={() => router.refresh()}>Refresh preview</button></p>}
      {selected && frameTool && <dialog ref={frameDialog} className="book-task-dialog frame-alternatives" aria-label={frameTool === "swap" ? `Swap on page ${selected.page}` : "Switch positions"}
        onCancel={(event) => { event.preventDefault(); if (!frameBusy) setFrameTool(undefined); }}
        onClick={(event) => { if (event.target === event.currentTarget && !frameBusy) setFrameTool(undefined); }}>
        <div className="task-dialog-header"><h2>{frameTool === "swap" ? `Swap on page ${selected.page}` : "Switch positions"}</h2>
          <button type="button" className="quiet icon-button" aria-label="Cancel" disabled={frameBusy} onClick={() => setFrameTool(undefined)} autoFocus><X size={20}/></button></div>
        {visit && <p className="muted">{visit.title} · {dayLabel(visit.day)}</p>}
        {frameIssue && <p role="alert">{frameIssue}</p>}
        {frameBusy && <p role="status">Saving photo change…</p>}
        {frameTool === "switch" ? <div className="frame-options">{pages.find((item) => item.number === selected.page)?.frames.filter((frame) => frame.asset !== selected.asset).map((frame, index) =>
          <button key={frame.asset} type="button" disabled={frameBusy} className="quiet" onClick={() => void editFrame("frameSwitch", frame.asset)}><img src={collaborator ? source(frame.asset) : thumbnail(frame.asset)} alt="" />Switch with photo {index + 1}</button>)}</div>
          : alternativesLoading ? <p role="status">Opening photos…</p> : alternativesIssue ? <><p role="alert">{alternativesIssue}</p><button type="button" onClick={() => setAlternativesRetry((n) => n + 1)}>Retry</button></> :
          availableAlternatives.length ? <><div className="frame-options">{(showMoreAlternatives ? availableAlternatives : availableAlternatives.slice(0,6)).map((photo, index) =>
            <button key={photo.id} type="button" disabled={frameBusy} className="quiet" aria-label={`Use this photo ${index + 1}`} onClick={() => void editFrame("frameSwap", photo.id)}>
              <img src={collaborator ? source(photo.id) : thumbnail(photo.id)} alt={`Photo ${index + 1} from this visit`}/><span>Use this photo</span></button>)}</div>
            {availableAlternatives.length > 6 && !showMoreAlternatives && <button type="button" className="quiet" onClick={() => setShowMoreAlternatives(true)}>See all {availableAlternatives.length} alternatives</button>}
            <p className="frame-swap-note">The new photo will be kept in the visit. The replaced photo will be left out. You can Undo.</p></>
          : <p>No other distinct photos are available from this visit.</p>}
      </dialog>}
      {cropMode && draft && selected && (() => {
        const item=pages.find(page=>page.number===selected.page);
        const frame=item?.frames[selected.frame];
        if(!item||!frame)return null;
        const transform=draft.point;
        const projectedFrame={...frame,...projectCropTransform(frame,cropRegion(pages,item,frame),transform)};
        const region=cropRegion(pages,item,frame);
        const zoomedRegion={...region,w:region.w*(frame.cropIntent?.zoom??1)/transform.zoom,h:region.h*(frame.cropIntent?.zoom??1)/transform.zoom};
        const previewPage={...item,frames:item.frames.map((candidate,index)=>index===selected.frame?projectedFrame:candidate)};
        const actualCenter=cropPoint(projectedFrame,{...zoomedRegion,x:projectedFrame.crop.x-(frame.crop.x-region.x)*(frame.cropIntent?.zoom??1)/transform.zoom,y:projectedFrame.crop.y-(frame.crop.y-region.y)*(frame.cropIntent?.zoom??1)/transform.zoom});
        return <dialog ref={cropDialog} className="book-task-dialog crop-task" aria-label={`Crop on page ${item.number}`} onCancel={event=>{event.preventDefault();cancelCrop();}}>
          <div className="task-dialog-header"><h2>Crop · Page {item.number}</h2><button className="quiet icon-button" type="button" aria-label="Cancel crop" onClick={cancelCrop}><X size={20}/></button></div>
          <div className="crop-task-proof" style={{aspectRatio:width/height}}>
            {sheet(dimensions,source,Boolean(shared||collaborator),previewPage)}
            <BookCrop frame={projectedFrame} region={zoomedRegion} dimensions={dimensions} point={actualCenter} busy={false}
              preview={point=>{if(point)changeCrop({...point,zoom:transform.zoom});}} save={point=>changeCrop({...point,zoom:transform.zoom})}/>
          </div>
          <div className="crop-drag-hint"><small>Drag to reposition</small><button type="button" className="quiet" onClick={()=>changeCrop({x:.5,y:.5,zoom:1})}>Reset crop</button></div>
          <label className="crop-zoom">Zoom <input type="range" min="1" max="2.4" step=".05" value={transform.zoom} onChange={event=>changeCrop({...transform,zoom:Number(event.target.value)})}/><output>{transform.zoom.toFixed(2)}×</output></label>
          <div className="crop-nudge" role="group" aria-label="Move photo">{[
            {label:"Left",icon:ArrowLeft,x:.03,y:0},{label:"Up",icon:ArrowUp,x:0,y:.03},{label:"Down",icon:ArrowDown,x:0,y:-.03},{label:"Right",icon:ArrowRight,x:-.03,y:0}
          ].map(({label,icon:Icon,x,y})=><button aria-label={label} className="quiet" key={label} type="button" onClick={()=>changeCrop({x:clamp(actualCenter.x+x,0,1),y:clamp(actualCenter.y+y,0,1),zoom:transform.zoom})}><Icon size={19} aria-hidden="true"/></button>)}</div>
          <div className="photo-actions crop-task-actions">
            <button type="button" className="quiet" onClick={cancelCrop}>Cancel</button><button type="button" className="coral" disabled={!cropIntent.current||(["x","y","zoom"] as const).every(key=>Math.abs(cropIntent.current!.before[key]-transform[key])<.00001)} onClick={()=>{
              if(cropIntent.current)void saveCrop(cropIntent.current);
              setDraft(undefined);setCropMode(false);cropIntent.current=undefined;
            }}>Done</button></div>
        </dialog>;
      })()}
      {inspecting && detailAsset && <PhotoLightbox asset={detailAsset} project={project} bookRevision={scene.revision} label="Photo in book" embedded={!zoom}
        collaborator={Boolean(shared || collaborator)} frameContent={shared || collaborator ? <img src={source(detailAsset)} alt="Photo in book" /> : undefined}
        date={detailVisit?.day} place={detailVisit?.title} close={closeLayer} occurrences={indexByAsset.byAsset[detailAsset] ?? []}
        scopedPlace={detailVisit?.placeId ? { id: detailVisit.placeId, title: detailVisit.title } : undefined} scopedMemory={detailVisit?.id}
        sequencePosition={detailIndex >= 0 ? { current: detailIndex + 1, total: sequence.length } : undefined}
        previous={detailIndex > 0 ? () => inspectVisitPhoto(sequence[detailIndex-1]) : undefined}
        next={detailIndex >= 0 && detailIndex+1 < sequence.length ? () => inspectVisitPhoto(sequence[detailIndex+1]) : undefined}
        onLocate={(url) => openLayer(url)} returnFocus={frameButtons.current.get(selectionKey ?? "")}
        visitPhotos={visit ? visitSequence.map(photo => ({id:photo,src:shared||collaborator?source(photo):thumbnail(photo),open:()=>inspectVisitPhoto(photo)})) : undefined}/>}
      {placeId && <dialog ref={placeDialog} className={`lightbox book-place-detail${!zoom?" inline-visits":""}`} aria-label="Visits to this place" onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();closeLayer();}}} onCancel={(event) => { event.preventDefault(); closeLayer(); }}>
        <div className="panel form-stack"><div className="section-heading"><button type="button" className="quiet" onClick={closeLayer}>{"← Back"}</button><h2>{placeVisits[0]?.title ?? "Place unavailable"}</h2>
          {!shared&&!collaborator&&<Link className="back-link" href={`/places?place=${placeId}`}>View in Your places</Link>}</div>
          {placeVisits.map((item) => {
            const occurrences = indexByAsset.byMemory[item.id] ?? [];
            const first = occurrences[0];
            return <div className="book-visit" key={item.id}>{first && <img src={shared || collaborator ? source(first.asset) : thumbnail(first.asset)} alt="" />}
              <div><strong><time dateTime={item.day ?? undefined}>{visitDay(item.day)}</time></strong>{item.photoCount!==undefined&&<small>{item.photoCount} {item.photoCount===1?"photo":"photos"}</small>}<div className="photo-actions">
                {!shared && <Link href={`/projects/${project}?view=memories&memory=${item.id}`}>View memory</Link>}
                {occurrences.filter((entry, index) => occurrences.findIndex((candidate) => candidate.page === entry.page) === index).map((entry) => <Link className="quiet button" key={entry.page}
                  href={occurrenceLink(project, entry, zoom)} scroll={false} onClick={(event) => {
                    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); openLayer(occurrenceLink(project, entry, zoom)); }
                  }}><BookOpen size={18} aria-hidden="true"/>{occurrenceLabel(entry)}</Link>)}
                {!first && <small>{item.included ? "Updating pages" : "Left out of book"}</small>}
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
      </div> : cropEdit && waitingForCrop && !draft ? <small role="status">Saving crop…</small> : cropIssue ? <p role="alert">{cropIssue}</p> : null}
      <div className={"section-heading proof-secondary-nav"}>

        {!shared && !selected && memoryPages.length > 0 && <div className="photo-actions" role="group" aria-label="Edit the displayed memories">
          {memoryPages.map((item) => <Link key={item.memory} className="quiet button"
            href={`/projects/${project}?view=memories&memory=${item.memory}&page=${item.number}`}>
            {memoryPages.length === 1 ? "Edit memory" : "Edit " + item.label}{memoryPages.length > 1 && (() => {
              const day = visits.find(({ id }) => id === item.memory)?.day;
              return day ? ` · ${dayLabel(day)}` : ` · Page ${item.number}`;
            })()}
          </Link>)}
        </div>}
        {phone && spread.length === 2 && <button className="quiet" type="button" aria-pressed={wholeSpread} onClick={() => setWholeSpread(!wholeSpread)}>{wholeSpread ? "One page" : "Whole spread"}</button>}
        {phone&&focusedPage&&<Link href={withProofReturn(previewUrl(!zoom),accountReturn)} className="quiet button" scroll={false}>{zoom?"Minimise preview":"Enlarge preview"}</Link>}
        {focusedPage?.label === "Title" && onChangeCover && !zoom && <button type="button" className="quiet" disabled={frameBusy} onClick={onChangeCover}>Change cover</button>}

      </div>
      {<nav className="book-page-strip" aria-label="Jump to a page">
        {pages.filter((item) => pages.length <= 24 || Math.abs(item.number - number) <= 10).map((item) => <button key={item.number} type="button" className="quiet" aria-current={item.number === number ? "page" : undefined} aria-label={item.label === "Title" ? "Show cover" : `Show page ${item.number}`} disabled={cropMode || waitingForCrop || frameBusy || !!turn}
          onClick={() => { setNumber(item.number); replaceProofUrl(pageUrl(item.number)); }}>
          <span className="book-page-thumb" style={{ aspectRatio: width / height }}>{sheet(dimensions, (asset) => shared || collaborator || asset.startsWith("map-") ? source(asset) : thumbnail(asset), Boolean(shared || collaborator), item)}</span>{item.label === "Title" ? "Cover" : item.number}
        </button>)}
      </nav>}
      {onPrintOptions&&!zoom&&<div className="section-heading proof-secondary-nav"><button type="button" className="quiet print-options-link" disabled={cropMode||waitingForCrop||frameBusy} onClick={onPrintOptions}>Print options</button></div>}
    </> : <><Link className="back-link proof-back" href="/">← My books</Link><p>{shared ? "Pages are unavailable right now." : "Include a page to see your book here."}</p></> }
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
