"use client";

import { ArrowLeft, ChevronDown, FolderOpen, Image, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { hasPhotoExtension, isPhotoArchive, maxArchiveBytes, maxPhotoBytes, photoAccept, type BookPhotos as PhotoPage } from "@7book/contracts/photos";
import { classifyTakeoutEntry, isTakeoutPath } from "@7book/contracts/takeout";
import { useBookUploads, useUploadStatus } from "../../UploadManager";
import { libraryMutation, PhotoGallery } from "../../PhotoGallery";
import { GoogleDriveImport } from "../../GoogleDriveImport";
import type { googleDriveConfig } from "@7book/domain/google-drive";
import { useWorkspace } from "./workspace-client";
import Link from "next/link";
import {usePathname,useRouter,useSearchParams} from "next/navigation";
import { UploadBatchProgress } from "../../UploadBatchProgress";
import type { IntakePreview, readProjectUploadReceipts } from "@7book/domain/upload-review";
import browse from "../../BrowseGallery.module.css";
import task from "./UploadTask.module.css";

type Transfer = { id: string; batch?: string; name: string; bytes: number; size: number; error: boolean };
type LocalPreview = { key: string; name: string; order: number | null; batch: string; url?: string; unavailable?: boolean; source?: string };
type PreviewFile = { key: string; file: File; order: number | null; batch: string };
const previewOrder = (a: LocalPreview, b: LocalPreview) => (a.order ?? Infinity) - (b.order ?? Infinity) || 0;
type Gallery = Awaited<ReturnType<typeof import("@7book/domain/account-gallery").readAccountGallery>>;
const isSidecar = (file: File) => /\.(?:xmp|json)$/iu.test(file.name) && file.size <= 200_000 && file.size > 0;
const units = (bytes: number) => bytes < 1024 ? bytes + " B" : bytes < 1024 * 1024 ? Math.round(bytes / 1024) + " KB" : (bytes / 1024 ** 2).toFixed(1) + " MB";

async function smallPreview(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 192 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Preview unavailable");
    context.fillStyle = "#fffcf6";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Preview unavailable")), "image/jpeg", 0.86));
  } finally { bitmap.close(); }
}

type PhotoPageWithReceipts = PhotoPage & { receipts?: Awaited<ReturnType<typeof readProjectUploadReceipts>>; credits?: number; readyDraft?: string };
export function BookPhotos({ project, initial, uploadOnly = false, allowReuse = false, credits, allowGoogle = false, drive, heading, children, bookIntent, external }: {
  project: string; initial: PhotoPageWithReceipts; uploadOnly?: boolean; allowReuse?: boolean; credits?: number; allowGoogle?: boolean; drive?: ReturnType<typeof googleDriveConfig>; heading?: string; children?: ReactNode; bookIntent?: string; external?: boolean;
}) {
  const forBook = useBookUploads();
  const router = useRouter();
  const path=usePathname(),query=useSearchParams();
  const returnPath=path+(query.size?`?${query.toString()}`:"");
  const accountUpload = uploadOnly || Boolean(heading);
  const detailsLink=(mixed=false)=>`/place-details?${new URLSearchParams({...(accountUpload?{}:{book:project}),return:returnPath,...(mixed?{mixed:"1"}:{}),...(bookIntent?{intent:bookIntent}:{})})}`;
  const uploads = useUploadStatus();
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [canUseFolder, setCanUseFolder] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [localThumbs, setLocalThumbs] = useState<LocalPreview[]>([]);
  const [stagedThumbs, setStagedThumbs] = useState<LocalPreview[]>([]);
  const [receivedThumbs, setReceivedThumbs] = useState<string[]>([]);
  const localPreviews = useRef<LocalPreview[]>([]);
  const stagedPreviews = useRef<LocalPreview[]>([]);
  const stagedBatch = useRef<string | undefined>(undefined);
  const previewQueue = useRef(Promise.resolve());
  const previewMounted = useRef(true);
  const [localExpected, setLocalExpected] = useState<Record<string, number>>({});
  const [page, setPage] = useState(initial);
  const [waitingForBook,setWaitingForBook]=useState(false);
  const passiveWaiting=useRef(false);
  const photoPageUrl = `/api/projects/${project}/photos${bookIntent ? `?intent=${bookIntent}${waitingForBook?"&waiting=1":""}` : ""}`;
  const [notice, setNotice] = useState("");
  const [approving, setApproving] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [googleOpen, setGoogleOpen] = useState(false);
  const sources = useRef<HTMLDivElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const openedFromHeader = useRef(false);
  const [library, setLibrary] = useState<Gallery | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const libraryRequest = useRef<AbortController | null>(null);
  const libraryClose = useRef<HTMLButtonElement>(null);
  const { busy, error, mutate } = useWorkspace(project);
  const transferring = transfers.filter((file) => !file.error).length;
  const context = page.context;
  const receipts = page.receipts?.filter((entry) => bookIntent ? entry.intent === bookIntent : entry.pending || entry.preparing || entry.progress?.processing?.active || entry.failed) ?? [];
  const needsApproval = receipts.some((entry) => entry.key && entry.quote && (entry.quote.credits !== null || entry.quote.cost !== null || !entry.quote.toProcess));
  const bookTask = Boolean(bookIntent);
  const taskChooser = bookTask && (!receipts.length && !transfers.length && !page.transferring || sourcesOpen && !transfers.length);
  const showUploadChoices = bookTask ? taskChooser : accountUpload ? Boolean(heading || sourcesOpen || library)
    : Boolean(page.total === 0 || receipts.length || transfers.length || page.transferring || sourcesOpen || library);
  const showUploadPanel = Boolean(bookTask || showUploadChoices || receipts.length || transfers.length || page.transferring || context?.checking || notice || error);
  const receiptId = receipts[0]?.id;
  const previewReceipt = transfers.length ? receipts.find(entry => entry.clientKey === transfers[0].batch) : receipts[0];
  const previewReceiptId = previewReceipt?.id;
  const receiptCanceled = Boolean(previewReceipt?.canceled);
  const previewBatch = previewReceipt?.clientKey ?? transfers[0]?.batch;
  const stagedUploads = JSON.stringify(previewReceipt?.intakePreviews ?? []);
  const hasStagedUploads = Boolean(previewReceipt?.intakePreviews?.length);
  const activeLocalBatches = new Set(transfers.map(file=>file.batch));
  const expected = receipts.reduce((total, entry) => total + (entry.expectedFiles ?? localExpected[entry.clientKey] ?? entry.registeredFiles), 0)
    + Object.entries(localExpected).filter(([batch]) => activeLocalBatches.has(batch)&&!receipts.some(entry => entry.clientKey === batch)).reduce((total, [, count]) => total + count, 0);
  const received = receipts.reduce((total, entry) => total + entry.receivedFiles, 0);
  const previewMap = new Map(stagedThumbs.filter(preview => preview.batch === previewBatch).map(preview => [preview.key,preview]));
  const completeReceipt = previewReceipt && (previewReceipt.approved || previewReceipt.draft
    || previewReceipt.expectedFiles !== null && previewReceipt.receivedFiles >= previewReceipt.expectedFiles);
  const visibleLocalThumbs = localThumbs.filter(preview => preview.batch === previewBatch
    && (!completeReceipt || previewReceipt.intakePreviews?.some(upload => upload.id === preview.key)));
  for (const preview of visibleLocalThumbs) if (preview.url || !previewMap.has(preview.key)) previewMap.set(preview.key,preview);
  const thumbnailPreviews = receiptCanceled ? [] : [...previewMap.values()].sort(previewOrder).slice(0,6);
  const fallbackThumbs = !hasStagedUploads && stagedBatch.current === previewReceiptId ? receivedThumbs : [];
  const previewStrip = !receiptCanceled && (thumbnailPreviews.length || fallbackThumbs.length) > 0 && <div className={task.previews} role="group" aria-label="Selected photos">
    {thumbnailPreviews.length ? thumbnailPreviews.map(preview => preview.url ? <img key={preview.key} data-upload-preview={preview.key} src={preview.url} alt="" /> :
      <span key={preview.key} className={task.previewPending} role="img" aria-label={`${preview.unavailable ? "Preview unavailable for" : "Preparing preview for"} ${preview.name}`}><Image size={20} aria-hidden="true" /></span>) :
      fallbackThumbs.map(url => <img key={url} src={url} alt="" />)}
  </div>;
  function queueLocalPreviews(files: PreviewFile[]) {
    const queued: { preview: LocalPreview; file: File }[] = [];
    for (const { file,key,batch,order } of files) {
      if (!hasPhotoExtension(file.name) || localPreviews.current.some(preview => preview.key === key)
        || localPreviews.current.filter(preview => preview.batch === batch).length >= 6) continue;
      const preview = { key, batch, order, name: file.name };
      localPreviews.current.push(preview); queued.push({ preview, file });
    }
    if (!queued.length) return;
    setLocalThumbs([...localPreviews.current]);
    previewQueue.current = previewQueue.current.then(async () => {
      for (const { preview, file } of queued) {
        if (!previewMounted.current) return;
        try {
          const blob = await smallPreview(file);
          if (!previewMounted.current) return;
          preview.url = URL.createObjectURL(blob);
        } catch {
          preview.unavailable = true;
        }
        if (previewMounted.current) setLocalThumbs([...localPreviews.current]);
      }
    });
  }
  useEffect(() => {
    previewMounted.current = true;
    return () => {
      previewMounted.current = false;
      [...localPreviews.current, ...stagedPreviews.current].forEach(preview => { if (preview.url) URL.revokeObjectURL(preview.url); });
    };
  }, []);
  useEffect(() => {
    if (stagedBatch.current !== previewReceiptId || receiptCanceled) {
      stagedPreviews.current.forEach(preview => { if (preview.url) URL.revokeObjectURL(preview.url); });
      stagedPreviews.current = [];
      stagedBatch.current = previewReceiptId;
      setStagedThumbs([]); setReceivedThumbs([]);
    }
    if (!bookTask || !previewReceiptId || !previewBatch || receiptCanceled) return;
    const stop = new AbortController();
    const uploads = JSON.parse(stagedUploads) as IntakePreview[];
    const pending: LocalPreview[] = [];
    const prior=stagedPreviews.current;
    stagedPreviews.current=uploads.map(upload=>{
      const source=upload.state==="staged" ? `/api/projects/${project}/photos/previews?${new URLSearchParams({batch:previewReceiptId,upload:upload.id})}`
        : upload.state==="ready" && upload.asset ? `/api/photos/${upload.asset}/thumbnail` : undefined;
      const preview=prior.find(item=>item.key===upload.id) ?? {key:upload.id,name:upload.name,order:upload.order,batch:previewBatch};
      if(preview.source!==source){preview.source=source;preview.unavailable=false;}
      if(source&&!preview.url&&!preview.unavailable&&!localPreviews.current.some(item=>item.key===upload.id&&item.url))pending.push(preview);
      return preview;
    });
    for(const preview of prior)if(preview.url&&!uploads.some(upload=>upload.id===preview.key))URL.revokeObjectURL(preview.url);
    setStagedThumbs([...stagedPreviews.current]);
    // Staged files are private, and may not yet be approved or published assets.
    // Request only the server-authorised receipt's small local previews in order.
    void (async () => {
      for (const preview of pending) {
        if (stop.signal.aborted) return;
        try {
          const source = preview.source!;
          let response = await fetch(source, { signal: stop.signal, cache: "no-store" });
          if (response.status >= 500) response = await fetch(source, { signal: stop.signal, cache: "no-store" });
          if (!response.ok) throw new Error("Preview unavailable");
          const image = await response.blob();
          if (image.type !== "image/jpeg" || image.size === 0) throw new Error("Preview unavailable");
          if (stop.signal.aborted) return;
          preview.url = URL.createObjectURL(image);
        } catch {
          if (stop.signal.aborted) return;
          preview.unavailable = true;
        }
        if (!stop.signal.aborted) setStagedThumbs([...stagedPreviews.current]);
      }
    })();
    return () => stop.abort();
  }, [project, bookTask, previewReceiptId, previewBatch, receiptCanceled, stagedUploads]);
  useEffect(() => {
    if (!bookTask || visibleLocalThumbs.length || !previewReceiptId || hasStagedUploads || receiptCanceled) return;
    const stop = new AbortController();
    void fetch(`/api/library?batch=${previewReceiptId}`, { signal: stop.signal, cache: "no-store" })
      .then(async response => { if (!response.ok) return; const gallery = await response.json() as Gallery;
        if (!stop.signal.aborted) setReceivedThumbs(gallery.photos.filter(photo => photo.thumbnail).slice(0,6).map(photo=>`/api/photos/${photo.id}/thumbnail`)); })
      .catch(() => {});
    return () => stop.abort();
  }, [bookTask, previewReceiptId, visibleLocalThumbs.length, received, hasStagedUploads, receiptCanceled]);

  useEffect(() => {
    const openFromLink = (event?: Event) => {
      if (bookTask && !event && receipts.length && !receipts.some(entry=>entry.missingFiles || entry.failed)) return;
      const target = event?.target;
      if ((!event || event.type === "hashchange") && location.hash === "#add-photos"
        || target instanceof Element && target.closest('a[href$="#add-photos"]')) {
        openedFromHeader.current = Boolean(document.querySelector('summary[aria-label="Book actions"]'));
        setSourcesOpen(true);
      }
    };
    openFromLink();
    window.addEventListener("hashchange", openFromLink);
    document.addEventListener("click", openFromLink);
    return () => { window.removeEventListener("hashchange", openFromLink); document.removeEventListener("click", openFromLink); };
  }, [project]);

  function closeSources(restoreFocus = false) {
    libraryRequest.current?.abort();
    libraryRequest.current = null;
    setLibraryLoading(false);
    setSourcesOpen(false);
    setGoogleOpen(false);
    if(location.hash==="#add-photos"){
      const url=new URL(location.href);url.hash="";window.history.replaceState(null,"",url);
    }
    if (restoreFocus) restoreSourceFocus();
  }

  function restoreSourceFocus() {
    const opener = openedFromHeader.current ? document.querySelector<HTMLElement>('summary[aria-label="Book actions"]') :
      accountUpload && !bookTask ? document.querySelector<HTMLElement>('a[href="/photos?add=1#add-photos"]') : sourceTrigger.current;
    requestAnimationFrame(() => (opener?.isConnected ? opener : sourceTrigger.current ?? sources.current?.querySelector<HTMLElement>("#photo-sources button"))?.focus({ preventScroll: true }));
  }

  useEffect(() => {
    if (!sourcesOpen && !taskChooser) return;
    const outside = (event: PointerEvent) => {
      if (!bookTask && event.target instanceof Node && !sources.current?.contains(event.target)) closeSources();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('dialog, [role="dialog"]')) return;
      event.preventDefault();
      if (bookTask && !receipts.length && !transfers.length && !page.transferring) router.push("/");
      else closeSources(true);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [sourcesOpen, taskChooser, bookTask, receipts.length, transfers.length, page.transferring, router]);

  useEffect(() => { if (library) libraryClose.current?.focus(); }, [library]);
  useEffect(() => () => libraryRequest.current?.abort(), []);

  function closeLibrary() {
    setLibrary(null);
    restoreSourceFocus();
  }

  async function openLibrary() {
    if (libraryRequest.current) return;
    const controller = new AbortController();
    libraryRequest.current = controller;
    setLibraryLoading(true);
    setNotice("");
    try {
      const response = await fetch(`/api/library?project=${project}&reuse=1`, { signal: controller.signal });
      if (!response.ok) throw new Error();
      const photos = await response.json();
      if (controller.signal.aborted) return;
      setLibrary(photos);
      closeSources();
    } catch {
      if (controller.signal.aborted) return;
      closeSources(true);
      setNotice("Could not open your photos. Try again.");
    }
  }

  useEffect(() => {
    setCanUseFolder("webkitdirectory" in document.createElement("input"));
    const uploader = forBook(project);
    const update = () => {
      const active = uploader.getFiles().filter((file) => !file.progress.uploadComplete && (!bookIntent || file.meta.bookIntent === bookIntent));
      setTransfers(active.map(file => ({ id: file.id, batch: file.meta.batch, name: file.name, bytes: Number(file.progress.bytesUploaded || 0),
        size: file.progress.bytesTotal ?? file.size ?? 0, error: Boolean(file.error) })));
      if (bookIntent) queueLocalPreviews(active.flatMap(file => file.data instanceof File && file.meta.transfer && file.meta.batch ? [
        {file:file.data,key:file.meta.transfer,batch:file.meta.batch,order:file.meta.selectionOrder===undefined?null:Number(file.meta.selectionOrder)}
      ] : []));
    };
    update();
    uploader.on("state-update", update);
    return () => { uploader.off("state-update", update); };
  }, [forBook, project, bookIntent]);

  useEffect(() => {
    const stop = new AbortController();
    let generation=0;
    const refresh = async () => {
      const request=++generation;
      try {
        const response = await fetch(photoPageUrl, { signal: stop.signal });
        if(response.ok){
          const next=await response.json() as PhotoPageWithReceipts;
          if(!stop.signal.aborted&&request===generation)setPage(next);
        }
      } catch {}
    };
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    window.addEventListener("7book-transfer-finished", refresh);
    return () => { stop.abort(); window.clearInterval(timer); window.removeEventListener("7book-transfer-finished", refresh); };
  }, [photoPageUrl]);

  useEffect(()=>{
    if(!waitingForBook)return;
    // Continuing to wait is implicit only while the owner remains on this
    // visible approval screen. Any new interaction takes control again.
    const stopWaiting=()=>{passiveWaiting.current=false;setWaitingForBook(false);};
    const interrupt=(event:Event)=>{if(event.isTrusted)stopWaiting();};
    document.addEventListener("pointerdown",interrupt,true);
    document.addEventListener("keydown",interrupt,true);
    document.addEventListener("wheel",interrupt,true);
    document.addEventListener("visibilitychange",stopWaiting);
    window.addEventListener("blur",stopWaiting);
    window.addEventListener("pagehide",stopWaiting);
    window.addEventListener("popstate",stopWaiting);
    return()=>{
      document.removeEventListener("pointerdown",interrupt,true);
      document.removeEventListener("keydown",interrupt,true);
      document.removeEventListener("wheel",interrupt,true);
      document.removeEventListener("visibilitychange",stopWaiting);
      window.removeEventListener("blur",stopWaiting);
      window.removeEventListener("pagehide",stopWaiting);
      window.removeEventListener("popstate",stopWaiting);
    };
  },[waitingForBook]);

  useEffect(()=>{
    if(!waitingForBook||!passiveWaiting.current||!page.readyDraft||approving)return;
    passiveWaiting.current=false;setWaitingForBook(false);
    const current=new URL(location.href);
    if(document.visibilityState!=="visible"||!document.hasFocus()||sourcesOpen||googleOpen||library
      ||document.querySelector("dialog[open],#activity-overlay")||current.pathname!==path||current.searchParams.get("make")!=="1"||current.searchParams.get("intent")!==bookIntent)return;
    router.replace(`/projects/${page.readyDraft}`);
  },[waitingForBook,page.readyDraft,approving,sourcesOpen,googleOpen,library,bookIntent,path,router]);

  async function add(files: FileList) {
    const all = Array.from(files);
    const takeoutFolder = all.some((file) => file.webkitRelativePath && isTakeoutPath(file.webkitRelativePath));
    const chosen = takeoutFolder ? all.filter((file) => {
      const kind = classifyTakeoutEntry(file.webkitRelativePath || file.name,true).kind;
      return kind === "photo" || kind === "sidecar";
    }) : all;
    const photos = chosen.filter((file) => file.size > 0 && (hasPhotoExtension(file.name) && file.size <= maxPhotoBytes
      || isPhotoArchive(file.name) && file.size <= maxArchiveBytes));
    const sidecars = chosen.filter((file) => !photos.includes(file) && isSidecar(file));
    const rejected = chosen.filter((file) => !photos.includes(file) && !sidecars.includes(file));
    const storageKey = "7book-import-" + project + (bookIntent ? ":" + bookIntent : "");
    const previous = sessionStorage.getItem(storageKey);
    const batch = photos.length ? crypto.randomUUID() : previous ?? crypto.randomUUID();
    if (photos.length) sessionStorage.setItem(storageKey, batch);
    const messages: string[] = [];
    if (rejected.length) messages.push(`${rejected.length} files could not be added.`);
    const separateArchive = (file: File) => isPhotoArchive(file.name);
    const expectedFiles = photos.filter((file) => !separateArchive(file)).length;
    try {
      const prepared = photos.map((file, order) => ({ data: file, name: file.name, type: file.type,
        meta: { batch: separateArchive(file) ? crypto.randomUUID() : batch, transfer: crypto.randomUUID(), ...(file.webkitRelativePath ? { relativePath: file.webkitRelativePath } : {}),
          ...(bookIntent ? { selectionOrder: String(order) } : {}),
          ...({ expectedFiles: String(separateArchive(file) ? 1 : expectedFiles) }),
          ...(bookIntent ? { bookIntent } : {}) } }));
      forBook(project).addFiles(prepared);
      if (bookTask) {
        setLocalExpected(prior=>({ ...prior, ...Object.fromEntries(prepared.map(file=>[file.meta.batch,Number(file.meta.expectedFiles)])) }));
        queueLocalPreviews(prepared.map(file=>({file:file.data,key:file.meta.transfer,batch:file.meta.batch,order:Number(file.meta.selectionOrder)})));
        if (photos.length) closeSources();
      }
    } catch { messages.push("Some files were already added. Check the transfer list."); }
    let linked = 0;
    let waiting = 0;
    for (const file of sidecars) {
      try {
        const result = await libraryMutation({ op: "sidecar", project, batch, relative: file.webkitRelativePath || "",
          filename: file.name, text: await file.text() });
        if (result.matched) linked++; else waiting++;
      } catch { messages.push(`Could not read ${file.name}.`); }
    }
    if (linked) messages.push(`${linked} metadata files matched.`);
    if (waiting) messages.push("Photo dates are applied when their matching photos finish uploading in the same import.");
    setNotice(messages.join(" "));
  }

  function picked(event: ChangeEvent<HTMLInputElement>) {
    if (event.currentTarget.files) void add(event.currentTarget.files);
    event.currentTarget.value = "";
  }

  async function approve(batch: string, key: string) {
    if (approving) return;
    setApproving(batch); setNotice("");
    if(bookTask&&document.visibilityState==="visible"&&document.hasFocus()&&!document.querySelector("dialog[open],#activity-overlay")){
      passiveWaiting.current=true;setPage(previous=>({...previous,readyDraft:undefined}));setWaitingForBook(true);
    }
    try {
      await libraryMutation({ op: "approveUpload", project, batch, key });
      if(!bookTask)setNotice("Upload approved. You can return while 7book prepares your photos.");
    }
    catch (error) { passiveWaiting.current=false;setWaitingForBook(false);setNotice(error instanceof Error ? error.message : "Could not approve this upload. Check the current estimate and try again."); }
    finally {
      const response = await fetch(photoPageUrl, { cache: "no-store" }).catch(() => null);
      if (response?.ok) setPage(await response.json());
      setApproving(undefined);
    }
  }

  return <><input ref={picker} type="file" aria-label="Choose photos or ZIP" hidden multiple accept={photoAccept + ",.zip,.json,.xmp"} onChange={picked} />
    <input ref={(input) => { folder.current = input; input?.setAttribute("webkitdirectory", ""); }}
      type="file" aria-label="Choose a folder of photos" hidden multiple onChange={picked} />
    {showUploadPanel && <section className={`photo-panel${bookTask ? ` ${task.intake}` : showUploadChoices ? "" : ` ${browse.uploadStatus}`}`} aria-label="Photo uploads">
    {showUploadChoices && <div className={`section-heading photo-import-heading${bookTask ? ` ${task.sheet} ${task.chooser}` : ""}`}>
      {bookTask ? <><Link className={task.back} href="/"><ArrowLeft size={18} />Back</Link><h1>Choose your photos</h1></> : heading && <h1>{heading}</h1>}
      <div className="photo-actions">
        {heading && !bookTask && <Link className="quiet button add-place-details" aria-label="Add place details" href={detailsLink()}>Place details</Link>}
        <div id="add-photos" ref={sources} className={dragging ? "photo-sources is-dragging" : "photo-sources"}
          onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); closeSources(); void add(event.dataTransfer.files); }}>
          {!bookTask && <button ref={sourceTrigger} className={`button ${needsApproval ? "quiet" : "coral"} source-toggle`} type="button" aria-expanded={sourcesOpen}
            aria-controls={sourcesOpen ? "photo-sources" : undefined}
            onClick={() => { if (sourcesOpen) closeSources(true); else { openedFromHeader.current = false; setSourcesOpen(true); } }}>
            <ImagePlus size={18} /> Add photos <ChevronDown size={16} />
          </button>}
          {(sourcesOpen || bookTask) && <div id="photo-sources" className={"source-options" + (bookTask ? ` ${task.choices}` : heading ? " align-end" : "")}>
            <button type="button" className={bookTask ? "coral" : "quiet"} onClick={() => { if (!bookTask) closeSources(true); picker.current?.click(); }}><Image size={17} /> Photos</button>
            <button type="button" className="quiet" disabled={!canUseFolder}
              onClick={() => { if (!bookTask) closeSources(true); folder.current?.click(); }}><FolderOpen size={17} /> Folder</button>
            {allowReuse && <button type="button" className="quiet" aria-disabled={libraryLoading} onClick={() => {
              if (library) { closeSources(); libraryClose.current?.focus(); }
              else void openLibrary();
            }}><Image size={17} /> {libraryLoading ? "Opening library…" : "From library"}</button>}
            {bookTask && <Link className="quiet button" href="/photos"><Image size={17} /> Choose from All photos</Link>}
            <button type="button" className="quiet" aria-expanded={googleOpen} onClick={() => setGoogleOpen(!googleOpen)}>
              <ImagePlus size={17} /> Google Photos
            </button>
            {googleOpen && <>
              <p>To keep dates from Google Takeout, choose the ZIP under Photos or add the extracted folder with its JSON files.</p>
              {allowGoogle ? <form method="post" action="/api/imports/google/start" className="service-option form-stack">
                <input type="hidden" name="project" value={project} />
                {bookIntent && <input type="hidden" name="bookIntent" value={bookIntent} />}
                <label><input type="checkbox" name="consent" value="selected-photos" required />
                  Allow 7book to download the photos I select. I’ll review the estimate before processing starts.</label>
                <button type="submit">Open Google Photos</button>
                <a href="/legal/privacy">Privacy policy</a>
              </form> : <p role="status">Direct import isn’t available here yet.</p>}
            </>}
            {drive && <GoogleDriveImport project={project} config={drive} close={() => closeSources()} bookIntent={bookIntent} library={accountUpload} />}
            {<><Link className="quiet button" href={detailsLink()} onClick={()=>closeSources()}>Add place details</Link>
              <Link className="quiet button" href={detailsLink(true)} onClick={()=>closeSources()}>Google Takeout</Link></>}

            <small>Review the processing estimate after your files upload.</small>
            {credits !== undefined && <small>New photos use 1 credit each. <a href="/billing">{credits} available</a></small>}
          </div>}
        </div>
      </div>
    </div>}
    {library && <div onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target as HTMLElement).closest("dialog")) {
        closeLibrary();
      }
    }}>
      <PhotoGallery initial={library} project={project} reuse  headerAction={
        <button ref={libraryClose} className="icon-button" type="button" aria-label="Close library" title="Close library" onClick={closeLibrary}><X size={18} /></button>
      } />
    </div>}
    {(notice || error) && <p role={error ? "alert" : "status"}>{error || notice}</p>}
    {(!bookTask || !transfers.length) && receipts.map((entry) => {
      const ReceiptHeading = bookTask && entry.id === receiptId && !showUploadChoices ? "h1" : "h2";
      const processing=entry.pending||entry.preparing||entry.progress?.scan?.active||entry.progress?.processing?.active;
      const taskTitle=entry.quote&&entry.key ? "Ready to make your book?" : entry.draft&&!processing
        ? page.readyDraft===entry.draft ? "Your book is ready to explore" : "Explore your book" : entry.approved ? "Making your book" : "Checking your photos";
      return <section className={`workspace-section form-stack upload-receipt-card${bookTask ? ` ${task.sheet}` : ""}`} key={entry.id} aria-label="Upload receipt">
      {bookTask ? <><small className={task.eyebrow}>{entry.expectedFiles!==null&&entry.expectedFiles>1&&entry.intakePreviews?.length ? "Device photos" : entry.name}</small><ReceiptHeading>{taskTitle}</ReceiptHeading>{entry.id===receiptId&&previewStrip}</>
        : <div className="section-heading"><h2>Photo upload</h2><Link href={`/reports?batch=${entry.id}`}>Upload details</Link></div>}
      {!bookTask && entry.name !== "Photo upload" && <small>{entry.name}</small>}
      {(!bookTask || !entry.key || entry.preparing > 0) && <UploadBatchProgress progress={entry.progress} pending={entry.preparing ? 0 : entry.pending} approval={Boolean(entry.key && entry.quote)} />}
      {entry.expectedFiles !== null && (!bookTask || entry.preparing > 0 || entry.missingFiles > 0) && <p>{Math.min(entry.receivedFiles, entry.expectedFiles)} of {entry.expectedFiles} selected files received.</p>}
      {entry.missingFiles > 0 && !transferring && !entry.activeFiles && <p role="status">{entry.missingFiles} {entry.missingFiles === 1 ? "file hasn't" : "files haven't"} arrived. You can add files again.</p>}
      {entry.missingFiles > 0 && entry.receivedFiles > 0 && !transferring && !entry.activeFiles && <button type="button" className="quiet" onClick={async () => {
        try { await libraryMutation({ op: "finishPartialUpload", batch: entry.id }); const response = await fetch(photoPageUrl); if (response.ok) setPage(await response.json()); }
        catch (error) { setNotice(error instanceof Error ? error.message : "Could not finish the partial upload."); }
      }}>Continue with received files</button>}
      {entry.preparing > entry.missingFiles && <p role="status">Checking your files…</p>}
      {entry.failed > 0 && <p>{entry.failed} {entry.failed === 1 ? "file" : "files"} couldn’t open. Choose other files or see upload details.</p>}
      {bookTask && (entry.missingFiles > 0 || entry.failed > 0) && <button className="quiet" type="button" onClick={()=>setSourcesOpen(true)}>Choose files again</button>}
      {entry.quote && <>
        <div className={bookTask ? task.quote : undefined}><p>{entry.quote.toProcess} to process{entry.quote.duplicates>0&&` · ${entry.quote.duplicates} reused or duplicate photos`}{entry.quote.paused > 0 && ` · ${entry.quote.paused} paused`}</p>
        {entry.quote.credits !== null ? <p><strong>Up to {entry.quote.credits} credits</strong> · {page.credits ?? credits ?? 0} available. Credits are used for successful assessments, including photos left out of the book.</p>
          : entry.quote.cost !== null && entry.quote.rate ? <p><strong>{new Intl.NumberFormat("en-AU", { style: "currency", currency: entry.quote.rate.currency, maximumFractionDigits: 4 }).format(entry.quote.cost)}</strong> estimated processing cost.</p>
            : entry.quote.toProcess > 0 ? <p>The processing estimate is unavailable. See upload details.</p> : <p>No processing cost.</p>}</div>
        {external && entry.quote.toProcess > 0 && <p>Photo assessment may send photos to an external service.</p>}
        <small>Later files may require their own approval. Exact duplicates reuse your existing photos.</small>
        {entry.quote.credits !== null && (page.credits ?? credits ?? 0) < entry.quote.credits && <p>There aren’t enough credits for this estimate. <Link href="/billing">Get credits</Link> and return to this upload.</p>}
        {entry.key && (entry.quote.credits !== null || entry.quote.cost !== null || !entry.quote.toProcess) && <button type="button" className="coral" disabled={Boolean(approving) || entry.quote.credits !== null && (page.credits ?? credits ?? 0) < entry.quote.credits} onClick={() => void approve(entry.id, entry.key!)}>
          {approving === entry.id ? "Approving…" : entry.quote.credits !== null ? `Approve up to ${entry.quote.credits} credits` : "Approve processing"}</button>}
      </>}
      {entry.intentIssue && <p role="status">{entry.intentIssue}</p>}
      {entry.draft && <Link className={`button ${needsApproval ? "quiet" : "coral"}`} href={`/projects/${entry.draft}`}>View book</Link>}
      {bookTask && entry.approved && !entry.pending && !entry.preparing && !entry.missingFiles && !entry.activeFiles && !entry.draft && <p>You can leave this tab. Your book will appear in My books when it is ready.</p>}
      {bookTask && <div className={task.secondary}><Link href={`/reports?batch=${entry.id}`}>Upload details</Link><Link href="/">My books</Link></div>}
    </section>})}
    {!bookTask&&context?.checking&&<p role="status">Updating places. <Link href={detailsLink()}>Place details</Link></p>}

    {transfers.length > 0 && <div className={`photo-transfers${bookTask ? ` ${task.sheet}` : ""}`}>
      {bookTask && <><h1>Adding your photos</h1>{previewStrip}<div className={task.progressHeading}><strong>Photo upload</strong><span>{expected > 0 ? `${Math.min(received,expected)} of ${expected} files` : `${transferring} files`}</span></div><progress aria-label="Upload progress" max={expected || 1} value={expected ? Math.min(received,expected) : undefined} /></>}
      <p role="status">{transferring > 0 && `Transferring ${transferring} ${transferring === 1 ? "file" : "files"}. Keep this tab open. `}
        {transferring < transfers.length && "Some transfers need attention."}</p>
      {bookTask ? <details open={transferring < transfers.length || undefined}><summary>Transfer details</summary><p>Stopping a transfer keeps the files that have already arrived. Resume unfinished files here.</p>
        {transferRows()}</details> : transferRows()}
    </div>}
    {page.transferring > 0 && !transfers.length && <details className={bookTask ? task.sheet : undefined}>
      <summary>{page.transferring} saved transfers</summary>
      <p>Choose the same files again to resume incomplete transfers.</p>
      {bookTask && <button className="quiet" type="button" onClick={()=>setSourcesOpen(true)}>Choose files again</button>}
      <ul className="transfer-list">{page.transfers.map((item) => <li key={item.id}>{item.name}
        <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "library",
          input: { op: "cancel", upload: item.id } })}>Cancel saved transfer</button>
      </li>)}</ul>
    </details>}
  </section>}{children && <div hidden={Boolean(library)}>{children}</div>}</>;

  function transferRows() {
    return <ul className="transfer-list">{transfers.slice(0, 12).map((file) => <li key={file.id}>
        <span>{file.name}</span>
        {file.error ? <button className="quiet" type="button" onClick={() => {
          void forBook(project).retryUpload(file.id).catch(() => setNotice("Could not resume this transfer."));
        }}>Resume transfer</button> : <>
          <progress aria-label={`Transfer for ${file.name}`} max={file.size || 1} value={file.bytes} />
          <span>{units(file.bytes)} of {units(file.size)}</span>
        </>}
        <button type="button" className="quiet" onClick={() => {
          void uploads.files.find((item) => item.project === project && item.id === file.id)?.cancel()
            .catch(() => setNotice("Could not cancel the saved transfer. Try again from Activity."));
        }}>Stop transfer</button>
      </li>)}</ul>;
  }
}
