"use client";

import { ChevronDown, FolderOpen, Image, ImagePlus, X } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { hasPhotoExtension, isPhotoArchive, maxArchiveBytes, maxPhotoBytes, photoAccept, type BookPhotos as PhotoPage } from "@7book/contracts/photos";
import { useBookUploads, useUploadStatus } from "../../UploadManager";
import { libraryMutation, PhotoGallery } from "../../PhotoGallery";
import { GoogleDriveImport } from "../../GoogleDriveImport";
import type { googleDriveConfig } from "@7book/domain/google-drive";
import { useWorkspace } from "./workspace-client";

type Transfer = { id: string; name: string; bytes: number; size: number; error: boolean };
type Gallery = Awaited<ReturnType<typeof import("@7book/domain/account-gallery").readAccountGallery>>;
const isSidecar = (file: File) => /\.(?:xmp|json)$/iu.test(file.name) && file.size <= 200_000 && file.size > 0;
const units = (bytes: number) => bytes < 1024 * 1024 ? Math.round(bytes / 1024) + " KB" : (bytes / 1024 ** 2).toFixed(1) + " MB";

export function BookPhotos({ project, initial, allowReuse = false, credits, allowGoogle = false, drive, heading, children }: {
  project: string; initial: PhotoPage; uploadOnly?: boolean; allowReuse?: boolean; credits?: number; allowGoogle?: boolean; drive?: ReturnType<typeof googleDriveConfig>; heading?: string; children?: ReactNode;
}) {
  const forBook = useBookUploads();
  const uploads = useUploadStatus();
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [canUseFolder, setCanUseFolder] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [page, setPage] = useState(initial);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [googleOpen, setGoogleOpen] = useState(false);
  const sources = useRef<HTMLDivElement>(null);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const [library, setLibrary] = useState<Gallery | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const libraryRequest = useRef<AbortController | null>(null);
  const libraryClose = useRef<HTMLButtonElement>(null);
  const { busy, error, mutate } = useWorkspace(project);
  const transferring = transfers.filter((file) => !file.error).length;

  useEffect(() => {
    const openFromLink = (event?: Event) => {
      const target = event?.target;
      if ((!event || event.type === "hashchange") && location.hash === "#add-photos"
        || target instanceof Element && target.closest('a[href$="#add-photos"]')) setSourcesOpen(true);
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
        const response = await fetch(`/api/projects/${project}/photos`, { signal: stop.signal });
        if (response.ok && !stop.signal.aborted) setPage(await response.json());
      } catch {}
    };
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => { stop.abort(); window.clearInterval(timer); };
  }, [project]);

  async function add(files: FileList) {
    const chosen = Array.from(files);
    const photos = chosen.filter((file) => file.size > 0 && (hasPhotoExtension(file.name) && file.size <= maxPhotoBytes
      || isPhotoArchive(file.name) && file.size <= maxArchiveBytes));
    const sidecars = chosen.filter(isSidecar);
    const rejected = chosen.filter((file) => !photos.includes(file) && !sidecars.includes(file));
    const storageKey = "7book-import-" + project;
    const previous = sessionStorage.getItem(storageKey);
    const batch = photos.length ? crypto.randomUUID() : previous ?? crypto.randomUUID();
    if (photos.length) sessionStorage.setItem(storageKey, batch);
    const messages: string[] = [];
    if (rejected.length) messages.push(`${rejected.length} files could not be added.`);
    try {
      forBook(project).addFiles(photos.map((file) => ({ data: file, name: file.name, type: file.type,
        meta: { batch: isPhotoArchive(file.name) ? crypto.randomUUID() : batch, transfer: crypto.randomUUID(), ...(file.webkitRelativePath ? { relativePath: file.webkitRelativePath } : {}) } })));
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

  return <><section className="photo-panel" aria-label="Photo uploads">
    <div className="section-heading photo-import-heading">
      {heading && <h1>{heading}</h1>}
      <div className="photo-actions">
        <div id="add-photos" ref={sources} className={dragging ? "photo-sources is-dragging" : "photo-sources"}
          onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); closeSources(); void add(event.dataTransfer.files); }}>
          <button ref={sourceTrigger} className="button coral source-toggle" type="button" aria-expanded={sourcesOpen}
            aria-controls={sourcesOpen ? "photo-sources" : undefined}
            onClick={() => { if (sourcesOpen) closeSources(); else setSourcesOpen(true); }}>
            <ImagePlus size={18} /> Add photos <ChevronDown size={16} />
          </button>
          {sourcesOpen && <div id="photo-sources" className={"source-options" + (heading ? " align-end" : "")}>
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
                <label><input type="checkbox" name="consent" value="selected-photos" required />
                  Allow 7book to download the photos I select. I’ll review the estimate before processing starts.</label>
                <button type="submit">Open Google Photos</button>
                <a href="/legal/privacy">Privacy policy</a>
              </form> : <p role="status">Direct import isn’t available here yet.</p>}
            </>}
            {drive && <GoogleDriveImport project={project} config={drive} close={() => closeSources()} />}
            <small>Review the processing estimate after your files upload.</small>
            {credits !== undefined && <small>New photos use 1 credit each. <a href="/billing">{credits} available</a></small>}
          </div>}
          <input ref={picker} type="file" aria-label="Choose photos or ZIP" hidden multiple accept={photoAccept + ",.zip,.json,.xmp"} onChange={picked} />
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
      <PhotoGallery initial={library} project={project} reuse headerAction={
        <button ref={libraryClose} className="icon-button" type="button" aria-label="Close library" title="Close library" onClick={closeLibrary}><X size={18} /></button>
      } />
    </div>}
    {(notice || error) && <p role={error ? "alert" : "status"}>{error || notice}</p>}
    {transfers.length > 0 && <div className="photo-transfers">
      <p role="status">{transferring > 0 && `Transferring ${transferring} ${transferring === 1 ? "file" : "files"}. `}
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
