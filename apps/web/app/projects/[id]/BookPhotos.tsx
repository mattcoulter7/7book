"use client";

import Image from "next/image";
import { ImagePlus, ImageOff } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { hasPhotoExtension, maxPhotoBytes, photoAccept, type BookPhotos as PhotoPage } from "@7book/contracts/photos";
import { useBookUploads } from "../../UploadManager";

type Transfer = { id: string; name: string; percent: number; error: boolean };

export function BookPhotos({ project, initial }: { project: string; initial: PhotoPage }) {
  const forBook = useBookUploads();
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [page, setPage] = useState(initial);
  const [breadcrumbs, setBreadcrumbs] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [pageError, setPageError] = useState("");
  const [dragging, setDragging] = useState(false);
  const after = breadcrumbs.at(-1);

  useEffect(() => {
    const uploader = forBook(project);
    const update = () => setTransfers(uploader.getFiles().filter((file) => !file.progress.uploadComplete).map((file) => ({
      id: file.id, name: file.name, percent: file.progress.percentage ?? 0, error: Boolean(file.error),
    })));
    update();
    uploader.on("state-update", update);
    return () => { uploader.off("state-update", update); };
  }, [forBook, project]);

  useEffect(() => {
    const stop = new AbortController();
    let busy = false;
    const endpoint = `/api/projects/${project}/photos` + (after ? `?after=${encodeURIComponent(after)}` : "");
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        const response = await fetch(endpoint, { signal: stop.signal, cache: "no-store" });
        if (!response.ok) throw new Error(response.status === 401 ? "Sign in again to view these photos." : "Could not refresh the photos.");
        const next: PhotoPage = await response.json();
        if (!stop.signal.aborted) {
          setPage(next);
          setPageError("");
        }
      } catch (error) {
        if (!stop.signal.aborted) setPageError(error instanceof Error ? error.message : "Could not refresh the photos.");
      } finally {
        busy = false;
      }
    }
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(); }, 2_000);
    return () => { stop.abort(); window.clearInterval(interval); };
  }, [project, after]);

  function add(files: FileList) {
    if (!files.length) return;
    const batch = crypto.randomUUID();
    const chosen = Array.from(files);
    const valid = chosen.filter((file) => file.size > 0 && file.size <= maxPhotoBytes && hasPhotoExtension(file.name));
    const skipped = chosen.length - valid.length;
    const message = skipped ? `${skipped} ${skipped === 1 ? "file was" : "files were"} skipped. Choose supported photos up to 100 MB each.` : "";
    setNotice(message);
    try {
      forBook(project).addFiles(valid.map((file) => ({
        data: file, name: file.name, type: file.type,
        meta: { batch, relativePath: file.webkitRelativePath || undefined },
      })));
    } catch {
      setNotice(message || "Some files couldn’t be added. Try choosing them again.");
    }
  }

  function picked(event: ChangeEvent<HTMLInputElement>) {
    if (event.currentTarget.files) add(event.currentTarget.files);
    event.currentTarget.value = "";
  }

  const inProgress = transfers.filter((file) => !file.error).length;

  return <section className="panel photo-panel" aria-labelledby="upload-title">
    <h2 id="upload-title">Upload photos</h2>
    <div className={dragging ? "photo-drop is-dragging" : "photo-drop"}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(event) => { event.preventDefault(); setDragging(false); add(event.dataTransfer.files); }}>
      <ImagePlus size={30} aria-hidden="true" />
      <div>
        <div className="photo-actions">
          <button type="button" className="button" onClick={() => picker.current?.click()}>Choose photos</button>
          <button type="button" className="quiet" onClick={() => folder.current?.click()}>Choose folder</button>
        </div>
        <p>Or drop photos here. JPEG, PNG, WebP, HEIC and HEIF up to 100 MB each.</p>
      </div>
      <input ref={picker} type="file" aria-label="Choose photo files" hidden multiple accept={photoAccept} onChange={picked} />
      <input ref={(input) => { folder.current = input; input?.setAttribute("webkitdirectory", ""); }}
        type="file" aria-label="Choose a folder of photos" hidden multiple onChange={picked} />
    </div>
    {notice && <p role="alert">{notice}</p>}
    {pageError && <p role="alert">{pageError}</p>}
    {transfers.length > 0 && <div className="photo-transfers">
      {inProgress > 0 && <p role="status">Uploading {inProgress} {inProgress === 1 ? "photo" : "photos"}. Keep this tab open while files transfer.</p>}
      <ul className="transfer-list">
        {transfers.slice(0, 8).map((file) => <li key={file.id}>
          <span>{file.name}</span>
          {file.error ? <button className="quiet" type="button" aria-label={`Retry ${file.name}`} onClick={() => {
            void forBook(project).retryUpload(file.id).catch(() => setNotice("Couldn’t retry this upload. Sign in or check your connection and try again."));
          }}>Retry upload</button> : <progress aria-label={`Upload progress for ${file.name}`} max={100} value={file.percent} />}
        </li>)}
      </ul>
      {transfers.length > 8 && <p>{transfers.length - 8} more transfers in the queue.</p>}
    </div>}
    {page.transferring > 0 && !inProgress && <p role="status">If a transfer was interrupted, choose the same files to resume it.</p>}
    <div className="gallery-heading">
      <h2>Photos in this book</h2>
      <p aria-live="polite">{page.total} {page.total === 1 ? "photo" : "photos"}
        {page.queued > 0 && ` · ${page.queued} preparing`}{page.failed > 0 && ` · ${page.failed} couldn’t open`}</p>
    </div>
    {page.photos.length > 0 && <ul className="photo-grid">
      {page.photos.map((photo) => <li key={photo.id}>
        <div className="photo-preview">
          {photo.thumbnail ? <Image src={`/api/photos/${photo.id}/thumbnail`} alt="" width={320} height={240} unoptimized />
            : <ImageOff size={25} aria-hidden="true" />}
        </div>
        <div className="photo-caption">
          <strong>{photo.name}</strong>
          {photo.state === "queued" && <span>Preparing photo</span>}
          {photo.issue && <span className="photo-issue">{photo.issue}</span>}
          {photo.reasons.length > 0 && <span>{photo.reasons.join(" · ")}</span>}
        </div>
      </li>)}
    </ul>}
    {page.total === 0 && !transfers.length && <p>Photos you add will appear here.</p>}
    {(breadcrumbs.length > 0 || page.next) && <div className="photo-actions pagination" aria-label="Photo pages">
      <button type="button" className="quiet" disabled={!breadcrumbs.length} onClick={() => setBreadcrumbs(breadcrumbs.slice(0, -1))}>Previous photos</button>
      <button type="button" className="quiet" disabled={!page.next || page.next === after} onClick={() => {
        if (page.next) setBreadcrumbs([...breadcrumbs, page.next]);
      }}>More photos</button>
    </div>}
  </section>;
}
