"use client";

import { ChevronDown, FolderOpen, Image, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { hasPhotoExtension, isPhotoArchive, maxArchiveBytes, maxPhotoBytes, photoAccept, type BookPhotos as PhotoPage } from "@7book/contracts/photos";
import { contextAccept, contextLabel, maxContextBytes, maxSmallContextBytes, standaloneContextProduct, classifyTakeoutEntry, isTakeoutPath, type ContextScope } from "@7book/contracts/takeout";
import { useBookUploads, useUploadStatus } from "../../UploadManager";
import { libraryMutation, PhotoGallery } from "../../PhotoGallery";
import { GoogleDriveImport } from "../../GoogleDriveImport";
import type { googleDriveConfig } from "@7book/domain/google-drive";
import { useWorkspace } from "./workspace-client";
import Link from "next/link";
import {usePathname,useSearchParams} from "next/navigation";
import { UploadBatchProgress } from "../../UploadBatchProgress";
import type { readProjectUploadReceipts } from "@7book/domain/upload-review";

type Transfer = { id: string; name: string; bytes: number; size: number; error: boolean };
type Gallery = Awaited<ReturnType<typeof import("@7book/domain/account-gallery").readAccountGallery>>;
const isSidecar = (file: File) => /\.(?:xmp|json)$/iu.test(file.name) && file.size <= 200_000 && file.size > 0;
const units = (bytes: number) => bytes < 1024 ? bytes + " B" : bytes < 1024 * 1024 ? Math.round(bytes / 1024) + " KB" : (bytes / 1024 ** 2).toFixed(1) + " MB";

type PhotoPageWithReceipts = PhotoPage & { receipts?: Awaited<ReturnType<typeof readProjectUploadReceipts>>; credits?: number };
export function BookPhotos({ project, initial, allowReuse = false, credits, allowGoogle = false, drive, heading, children, bookIntent, external, modern, accountContext,prototype }: {
  project: string; initial: PhotoPageWithReceipts; uploadOnly?: boolean; allowReuse?: boolean; credits?: number; allowGoogle?: boolean; drive?: ReturnType<typeof googleDriveConfig>; heading?: string; children?: ReactNode; bookIntent?: string; external?: boolean; modern?: boolean; accountContext?: boolean;prototype?:boolean;
}) {
  const forBook = useBookUploads();
  const path=usePathname(),query=useSearchParams();
  const returnPath=path+(query.size?`?${query.toString()}`:"");
  const detailsLink=(mixed=false)=>`/place-details?${new URLSearchParams({...(heading?{}:{book:project}),return:returnPath,...(mixed?{mixed:"1"}:{}),...(bookIntent?{intent:bookIntent}:{})})}`;
  const uploads = useUploadStatus();
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const contextPicker = useRef<HTMLInputElement>(null);
  const pendingContext = useRef<{ scope: ContextScope; target?: string; activity: boolean } | null>(null);
  const [canUseFolder, setCanUseFolder] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [page, setPage] = useState(initial);
  const photoPageUrl = `/api/projects/${project}/photos${bookIntent ? `?intent=${bookIntent}` : ""}`;
  const [notice, setNotice] = useState("");
  const [approving, setApproving] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [googleOpen, setGoogleOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextChoice, setContextChoice] = useState("");
  const [contextAgreed, setContextAgreed] = useState(false);
  const [mapsActivity, setMapsActivity] = useState(false);
  const [removingSource, setRemovingSource] = useState<string | null>(null);
  const sources = useRef<HTMLDivElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const [library, setLibrary] = useState<Gallery | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const libraryRequest = useRef<AbortController | null>(null);
  const libraryClose = useRef<HTMLButtonElement>(null);
  const { busy, error, mutate } = useWorkspace(project);
  const transferring = transfers.filter((file) => !file.error).length;
  const context = page.context;
  const chosenScope = contextChoice || (accountContext ? "library" : context?.library ? context.batches[0] ? `batch:${context.batches[0].id}` : "batch:" : "book");
  const receipts = modern ? page.receipts?.filter((entry) => bookIntent ? entry.intent === bookIntent : entry.pending || entry.preparing || entry.progress?.processing?.active || entry.failed) ?? [] : [];
  const needsApproval = receipts.some((entry) => entry.key && entry.quote && (entry.quote.credits !== null || entry.quote.cost !== null || !entry.quote.toProcess));

  useEffect(() => {
    const openFromLink = (event?: Event) => {
      const target = event?.target;
      if ((!event || event.type === "hashchange") && location.hash === "#add-photos"
        || target instanceof Element && target.closest('a[href$="#add-photos"]')) setSourcesOpen(true);
    };
    if(!receipts.length)openFromLink();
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
    setContextOpen(false);
    if(location.hash==="#add-photos"){
      const url=new URL(location.href);url.hash="";window.history.replaceState(null,"",url);
    }
    if (restoreFocus) sourceTrigger.current?.focus();
  }

  useEffect(() => {
    if (!sourcesOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !sources.current?.contains(event.target)) closeSources();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('dialog, [role="dialog"]')) return;
      event.preventDefault();
      closeSources(true);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [sourcesOpen]);

  useEffect(() => { if (library) libraryClose.current?.focus(); }, [library]);
  useEffect(() => () => libraryRequest.current?.abort(), []);

  function closeLibrary() {
    setLibrary(null);
    sourceTrigger.current?.focus({ preventScroll: true });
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
    const update = () => setTransfers(uploader.getFiles().filter((file) => !file.progress.uploadComplete).map((file) => ({
      id: file.id, name: file.name, bytes: Number(file.progress.bytesUploaded || 0),
      size: file.progress.bytesTotal ?? file.size ?? 0, error: Boolean(file.error),
    })));
    update();
    uploader.on("state-update", update);
    return () => { uploader.off("state-update", update); };
  }, [forBook, project]);

  useEffect(() => {
    const stop = new AbortController();
    const refresh = async () => {
      try {
        const response = await fetch(photoPageUrl, { signal: stop.signal });
        if (response.ok && !stop.signal.aborted) setPage(await response.json());
      } catch {}
    };
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    window.addEventListener("7book-transfer-finished", refresh);
    return () => { stop.abort(); window.clearInterval(timer); window.removeEventListener("7book-transfer-finished", refresh); };
  }, [photoPageUrl]);

  async function add(files: FileList, consent?: { scope: ContextScope; target?: string; activity: boolean }) {
    const all = Array.from(files);
    const takeoutFolder = all.some((file) => file.webkitRelativePath && isTakeoutPath(file.webkitRelativePath));
    const chosen = takeoutFolder ? all.filter((file) => {
      const kind = classifyTakeoutEntry(file.webkitRelativePath || file.name,true).kind;
      return kind === "photo" || kind === "sidecar";
    }) : all;
    const photos = chosen.filter((file) => {
      const product = consent && standaloneContextProduct(file.name);
      return file.size > 0 && (hasPhotoExtension(file.name) && file.size <= maxPhotoBytes
        || isPhotoArchive(file.name) && file.size <= maxArchiveBytes || product && (product !== "maps-activity" || consent.activity) && file.size <= (product === "timeline" ? maxContextBytes : maxSmallContextBytes));
    });
    const sidecars = chosen.filter((file) => !photos.includes(file) && isSidecar(file) && !(consent && standaloneContextProduct(file.name)));
    const rejected = chosen.filter((file) => !photos.includes(file) && !sidecars.includes(file));
    const storageKey = "7book-import-" + project;
    const previous = sessionStorage.getItem(storageKey);
    const batch = photos.length ? crypto.randomUUID() : previous ?? crypto.randomUUID();
    if (photos.length) sessionStorage.setItem(storageKey, batch);
    const messages: string[] = [];
    if (rejected.length) messages.push(`${rejected.length} files could not be added.`);
    const separateArchive = (file: File) => isPhotoArchive(file.name) && !(consent?.scope === "batch" && !consent.target);
    const expectedFiles = photos.filter((file) => !separateArchive(file)).length;
    try {
      forBook(project).addFiles(photos.map((file) => ({ data: file, name: file.name, type: file.type,
        meta: { batch: separateArchive(file) ? crypto.randomUUID() : batch, transfer: crypto.randomUUID(), ...(file.webkitRelativePath ? { relativePath: file.webkitRelativePath } : {}),
          ...(modern ? { expectedFiles: String(separateArchive(file) ? 1 : expectedFiles) } : {}),
          ...(bookIntent ? { bookIntent } : {}),
          ...(consent ? { contextScope: consent.scope, ...(consent.target ? { contextTarget: consent.target } : {}), contextActivity: consent.activity ? "1" : "0" } : {}) } })));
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

  function chooseContext() {
    if (!contextAgreed) return;
    const [scope, target] = chosenScope.split(":") as [ContextScope, string | undefined];
    pendingContext.current = { scope, target: target || undefined, activity: mapsActivity };
    closeSources(true);
    contextPicker.current?.click();
  }

  async function removeContext(id: string) {
    try {
      await libraryMutation({ op: "removeContext", source: id });
      setRemovingSource(null);
      setNotice("Context removed. 7book will check affected photo places again.");
      const response = await fetch(photoPageUrl, { cache: "no-store" });
      if (response.ok) setPage(await response.json());
    } catch (error) { setNotice(error instanceof Error ? error.message : "Could not remove this context."); }
  }

  async function approve(batch: string, key: string) {
    if (approving) return;
    setApproving(batch); setNotice("");
    try { await libraryMutation({ op: "approveUpload", project, batch, key }); setNotice("Upload approved. You can return while 7book prepares your photos."); }
    catch (error) { setNotice(error instanceof Error ? error.message : "Could not approve this upload. Check the current estimate and try again."); }
    finally {
      const response = await fetch(photoPageUrl, { cache: "no-store" }).catch(() => null);
      if (response?.ok) setPage(await response.json());
      setApproving(undefined);
    }
  }

  return <><section className="photo-panel" aria-label="Photo uploads">
    <div className="section-heading photo-import-heading">
      {heading && <h1>{heading}</h1>}
      <div className="photo-actions">
        {accountContext&&<Link className="quiet button add-place-details" aria-label="Add place details" href={detailsLink()}>Place details</Link>}
        <div id="add-photos" ref={sources} className={dragging ? "photo-sources is-dragging" : "photo-sources"}
          onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); closeSources(); void add(event.dataTransfer.files); }}>
          <button ref={sourceTrigger} className={`button ${needsApproval ? "quiet" : "coral"} source-toggle`} type="button" aria-expanded={sourcesOpen}
            aria-controls={sourcesOpen ? "photo-sources" : undefined}
            onClick={() => { if (sourcesOpen) closeSources(); else setSourcesOpen(true); }}>
            <ImagePlus size={18} /> Add photos <ChevronDown size={16} />
          </button>
          {sourcesOpen && <div id="photo-sources" className={"source-options" + (heading ? " align-end" : "") + (contextOpen ? " context-expanded" : "")}>
            <button type="button" className="quiet" onClick={() => { closeSources(true); picker.current?.click(); }}><Image size={17} /> Photos</button>
            <button type="button" className="quiet" disabled={!canUseFolder}
              onClick={() => { closeSources(true); folder.current?.click(); }}><FolderOpen size={17} /> Folder</button>
            {allowReuse && <button type="button" className="quiet" aria-disabled={libraryLoading} onClick={() => {
              if (library) { closeSources(); libraryClose.current?.focus(); }
              else void openLibrary();
            }}><Image size={17} /> {libraryLoading ? "Opening library…" : "From library"}</button>}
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
            {drive && <GoogleDriveImport project={project} config={drive} close={() => closeSources()} bookIntent={bookIntent} library={Boolean(heading)} />}
            {accountContext && <><Link className="quiet button" href={detailsLink()} onClick={()=>closeSources()}>Add place details</Link>
              <Link className="quiet button" href={detailsLink(true)} onClick={()=>closeSources()}>Google Takeout</Link></>}
            {context && !accountContext && <>
              <button type="button" className="quiet" aria-expanded={contextOpen} onClick={() => setContextOpen(!contextOpen)}>Takeout context</button>
              {contextOpen && <div className="service-option form-stack takeout-context-options">
                <p>Add a Takeout ZIP, Timeline export, Calendar file or saved places to help find where photos were taken.</p>
                <label>Use context for <select value={chosenScope} onChange={(event) => setContextChoice(event.target.value)}>
                  {!context.library && <option value="book">This book</option>}
                  {context.batches.map((batch) => <option value={`batch:${batch.id}`} key={batch.id}>{batch.name} ({batch.photos} photos)</option>)}
                  <option value="batch:">Photos in this new upload</option>
                  {(context.library || accountContext) && <option value="library">Use across my library</option>}
                </select></label>
                <label className="check-line"><input type="checkbox" checked={contextAgreed} onChange={(event) => setContextAgreed(event.target.checked)} /> Allow 7book to use the selected context locally to resolve photo places in this scope.</label>
                <label className="check-line"><input type="checkbox" checked={mapsActivity} onChange={(event) => setMapsActivity(event.target.checked)} /> Include Maps activity (directions and searches). Optional.</label>
                <small>Context files use no photo credits. New photos follow the usual processing approval. Personal context stays out of shared books and print.</small>
                <button type="button" disabled={!contextAgreed} onClick={chooseContext}>Choose Takeout files</button>
              </div>}
            </>}
            <small>Review the processing estimate after your files upload.</small>
            {credits !== undefined && <small>New photos use 1 credit each. <a href="/billing">{credits} available</a></small>}
          </div>}
          <input ref={picker} type="file" aria-label="Choose photos or ZIP" hidden multiple accept={photoAccept + ",.zip,.json,.xmp"} onChange={picked} />
          {context && <input ref={contextPicker} type="file" aria-label="Choose Takeout context files" hidden multiple accept={photoAccept + "," + contextAccept + ",.xmp"} onChange={(event) => {
            const consent = pendingContext.current; pendingContext.current = null;
            if (consent && event.currentTarget.files) void add(event.currentTarget.files, consent);
            event.currentTarget.value = "";
          }} />}
          <input ref={(input) => { folder.current = input; input?.setAttribute("webkitdirectory", ""); }}
            type="file" aria-label="Choose a folder of photos" hidden multiple onChange={picked} />
        </div>
      </div>
    </div>
    {library && <div onKeyDown={(event) => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target as HTMLElement).closest("dialog")) {
        closeLibrary();
      }
    }}>
      <PhotoGallery initial={library} project={project} reuse prototype={prototype} headerAction={
        <button ref={libraryClose} className="icon-button" type="button" aria-label="Close library" title="Close library" onClick={closeLibrary}><X size={18} /></button>
      } />
    </div>}
    {(notice || error) && <p role={error ? "alert" : "status"}>{error || notice}</p>}
    {receipts.map((entry) => <section className={`workspace-section form-stack${prototype?" prototype-upload-receipt":""}`} key={entry.id} aria-label="Upload receipt">
      <div className="section-heading"><h2>Photo upload</h2><Link href={`/reports?batch=${entry.id}`}>Upload details</Link></div>
      {entry.name !== "Photo upload" && <small>{entry.name}</small>}
      <UploadBatchProgress progress={entry.progress} pending={entry.preparing ? 0 : entry.pending} approval={Boolean(entry.key && entry.quote)} />
      {entry.expectedFiles !== null && <p>{Math.min(entry.receivedFiles, entry.expectedFiles)} of {entry.expectedFiles} selected files received.</p>}
      {entry.missingFiles > 0 && !transferring && !entry.activeFiles && <p role="status">{entry.missingFiles} {entry.missingFiles === 1 ? "file hasn't" : "files haven't"} arrived. You can add files again.</p>}
      {entry.missingFiles > 0 && entry.receivedFiles > 0 && !transferring && !entry.activeFiles && <button type="button" className="quiet" onClick={async () => {
        try { await libraryMutation({ op: "finishPartialUpload", batch: entry.id }); const response = await fetch(photoPageUrl); if (response.ok) setPage(await response.json()); }
        catch (error) { setNotice(error instanceof Error ? error.message : "Could not finish the partial upload."); }
      }}>Continue with received files</button>}
      {entry.preparing > entry.missingFiles && <p role="status">Checking your files…</p>}
      {entry.failed > 0 && <p>{entry.failed} {entry.failed === 1 ? "file" : "files"} couldn’t open. Choose other files or see upload details.</p>}
      {entry.quote && <>
        <p>{entry.quote.toProcess} to process · {entry.quote.duplicates} reused or duplicate photos{entry.quote.paused > 0 && ` · ${entry.quote.paused} paused`}</p>
        {entry.quote.credits !== null ? <p><strong>Up to {entry.quote.credits} credits</strong> · {page.credits ?? credits ?? 0} available. Credits are used for successful assessments, including photos left out of the book.</p>
          : entry.quote.cost !== null && entry.quote.rate ? <p><strong>{new Intl.NumberFormat("en-AU", { style: "currency", currency: entry.quote.rate.currency, maximumFractionDigits: 4 }).format(entry.quote.cost)}</strong> estimated processing cost.</p>
            : entry.quote.toProcess > 0 ? <p>The processing estimate is unavailable. See upload details.</p> : <p>No processing cost.</p>}
        {external && entry.quote.toProcess > 0 && <p>Photo assessment may send photos to an external service.</p>}
        <small>Later files may require their own approval. Exact duplicates reuse your existing photos.</small>
        {entry.key && (entry.quote.credits !== null || entry.quote.cost !== null || !entry.quote.toProcess) && <button type="button" className="coral" disabled={Boolean(approving)} onClick={() => void approve(entry.id, entry.key!)}>
          {approving === entry.id ? "Approving…" : entry.quote.credits !== null ? `Approve up to ${entry.quote.credits} credits` : "Approve processing"}</button>}
      </>}
      {entry.intentIssue && <p role="status">{entry.intentIssue}</p>}
      {entry.draft && <Link className={`button ${needsApproval ? "quiet" : "coral"}`} href={`/projects/${entry.draft}`}>View book</Link>}
    </section>)}
    {accountContext&&context?.checking&&<p role="status">Updating places. <Link href={detailsLink()}>Place details</Link></p>}
    {context && !accountContext && (context.sources.length > 0 || context.uploads.length > 0) && <details className="workspace-section imported-context" open>
      <summary>Imported context</summary>
      {context.checking && <p role="status">Checking photo places…</p>}
      {context.uploads.map(({ id, name, result }) => <div key={id}><p><strong>{name}</strong> · {result.products.map((product) => contextLabel[product]).join(", ") || "Context"} · {
        result.status === "waiting" ? "Waiting for photo approval" : result.status === "ready" ? "Context added" : result.status === "removed" ? "Context removed" : result.status === "discarded" ? "The selected scope is unavailable" : result.status === "not-included" ? "Context not included" : result.status === "invalid" ? "Could not open safely" : "No supported context records"}
        {result.sources.reduce((sum,source) => sum+source.skipped,0)>0 && ` · ${result.sources.reduce((sum,source) => sum+source.skipped,0)} unsupported records skipped`}</p>
        {result.status==="ready"&&Boolean(result.excludedProducts?.length)&&<small>{result.excludedProducts!.map((product)=>contextLabel[product]).join(", ")} not included.</small>}
        {result.products.includes("timeline") && result.status === "unsupported" && <small>Timeline has no usable visits in this file. You can add an export from your phone.</small>}</div>)}
      {context.sources.map((source) => <div className="form-stack" key={source.id}>
        <strong>{contextLabel[source.product]} · {source.scope === "book" ? (context.library ? source.book_title || "Book" : "This book") : source.scope === "library" ? "Library" : source.batch_name || "Photo upload"}</strong>
        <small>{source.records} {source.records===1?"record":"records"}{source.coverage_start && ` · First and last records ${source.coverage_start.slice(0, 10)} to ${(source.coverage_end ?? source.coverage_start).slice(0, 10)}`} · {source.placed} additional {source.placed===1?"photo":"photos"} placed · {source.changed} previous {source.changed===1?"match":"matches"} changed</small>
        {source.product==="timeline" && <small>{source.overlap_days.length ? `Visits overlap captures on ${source.overlap_days.slice(0,6).join(", ")}${source.overlap_days.length>6?` and ${source.overlap_days.length-6} more dates`:""}.` : "Timeline has no visits for these photo dates. You can add an export from your phone."}</small>}
        {removingSource === source.id ? <div className="photo-actions" role="group" aria-label="Confirm context removal">
          <p>Remove this source? Automatic place matches may change. Your chosen places stay saved.</p>
          <button type="button" className="quiet" onClick={() => setRemovingSource(null)}>Keep source</button>
          <button type="button" className="quiet" onClick={() => void removeContext(source.id)}>Remove context</button>
        </div> : <button className="quiet" type="button" onClick={() => setRemovingSource(source.id)}>Remove {contextLabel[source.product]}</button>}
      </div>)}
    </details>}
    {transfers.length > 0 && <div className="photo-transfers">
      <p role="status">{transferring > 0 && `Transferring ${transferring} ${transferring === 1 ? "file" : "files"}. Keep this tab open. `}
        {transferring < transfers.length && "Some transfers need attention."}</p>
      <ul className="transfer-list">{transfers.slice(0, 12).map((file) => <li key={file.id}>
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
      </li>)}</ul>
    </div>}
    {page.transferring > 0 && !transfers.length && <details>
      <summary>{page.transferring} saved transfers</summary>
      <p>Choose the same files again to resume incomplete transfers.</p>
      <ul className="transfer-list">{page.transfers.map((item) => <li key={item.id}>{item.name}
        <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "library",
          input: { op: "cancel", upload: item.id } })}>Cancel saved transfer</button>
      </li>)}</ul>
    </details>}
  </section>{children && <div hidden={Boolean(library)}>{children}</div>}</>;
}
