"use client";

import Image from "next/image";
import Link from "next/link";
import { ImagePlus, ImageOff } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { hasPhotoExtension, maxPhotoBytes, photoAccept, type BookPhotos as PhotoPage, type PhotoFilter } from "@7book/contracts/photos";
import { useBookUploads } from "../../UploadManager";
import { useWorkspace, workspaceRequest } from "./workspace-client";

type Transfer = { id: string; name: string; percent: number; error: string | null };
type LibraryPage = { photos: { id: string; name: string }[]; next: string | null };
const filters: Record<PhotoFilter, string> = { all: "All", processing: "Processing", unassigned: "Needs memory", ready: "Ready", failed: "Failed" };

export function BookPhotos({ project, initial }: { project: string; initial: PhotoPage }) {
  const forBook = useBookUploads();
  const picker = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const [canUseFolder, setCanUseFolder] = useState(false);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [page, setPage] = useState(initial);
  const [filter, setFilter] = useState<PhotoFilter>("all");
  const [breadcrumbs, setBreadcrumbs] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [pageError, setPageError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [library, setLibrary] = useState<LibraryPage | null>(null);
  const [reuse, setReuse] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const { busy, error, mutate } = useWorkspace(project);
  const after = breadcrumbs.at(-1);

  useEffect(() => {
    setCanUseFolder("webkitdirectory" in document.createElement("input"));
    const uploader = forBook(project);
    const update = () => setTransfers(uploader.getFiles().filter((file) => !file.progress.uploadComplete).map((file) => ({
      id: file.id, name: file.name, percent: file.progress.percentage ?? 0, error: file.error ? String(file.error) : null,
    })));
    update();
    uploader.on("state-update", update);
    return () => { uploader.off("state-update", update); };
  }, [forBook, project]);

  useEffect(() => {
    const stop = new AbortController();
    let pending = false;
    const query = new URLSearchParams({ filter });
    if (after) query.set("after", after);
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch(`/api/projects/${project}/photos?${query}`, { signal: stop.signal, cache: "no-store" });
        if (!response.ok) throw new Error(response.status === 401 ? "Sign in again to view these photos." : "Could not refresh the photos.");
        const next: PhotoPage = await response.json();
        if (!stop.signal.aborted) { setPage(next); setPageError(""); }
      } catch (error) {
        if (!stop.signal.aborted) setPageError(error instanceof Error ? error.message : "Could not refresh the photos.");
      } finally { pending = false; }
    }
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(); }, 2500);
    return () => { stop.abort(); window.clearInterval(interval); };
  }, [project, after, filter, reload]);

  function add(files: FileList) {
    if (!files.length) return;
    const batch = crypto.randomUUID();
    const chosen = Array.from(files);
    const valid = chosen.filter((file) => file.size > 0 && file.size <= maxPhotoBytes && hasPhotoExtension(file.name));
    const rejected = chosen.filter((file) => !valid.includes(file));
    setNotice(rejected.length ? `Could not add ${rejected.slice(0, 4).map((file) => file.name).join(", ")}${rejected.length > 4 ? ` and ${rejected.length - 4} more` : ""}. Choose still photos up to 100 MB each.` : "");
    try {
      forBook(project).addFiles(valid.map((file) => ({
        data: file, name: file.name, type: file.type, meta: { batch, relativePath: file.webkitRelativePath || undefined },
      })));
    } catch { setNotice("Some files were already added or could not be opened. Check the transfer list."); }
  }

  function picked(event: ChangeEvent<HTMLInputElement>) {
    if (event.currentTarget.files) add(event.currentTarget.files);
    event.currentTarget.value = "";
  }
  async function loadLibrary(cursor?: string) {
    try { setLibrary(await workspaceRequest(project, undefined, cursor ? "?after=" + encodeURIComponent(cursor) : "")); }
    catch (error) { setNotice(error instanceof Error ? error.message : "Could not open your photo library."); }
  }
  const change = (id: string, values: string[]) => values.includes(id) ? values.filter((value) => value !== id) : [...values, id];
  const visibleSelection = selected.filter((id) => page.photos.some((photo) => photo.id === id));
  const finish = () => setReload((count) => count + 1);

  return <section className="panel photo-panel" aria-labelledby="add-photos">
    <div id="add-photos" className={dragging ? "photo-drop is-dragging" : "photo-drop"}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(event) => { event.preventDefault(); setDragging(false); add(event.dataTransfer.files); }}>
      <ImagePlus size={32} aria-hidden="true" />
      <div>
        <h2>Add photos</h2>
        <div className="photo-actions">
          <button type="button" onClick={() => picker.current?.click()}>Choose photos</button>
          {canUseFolder && <button type="button" className="quiet" onClick={() => folder.current?.click()}>Choose folder</button>}
          <button type="button" className="quiet" onClick={() => { if (library) { setLibrary(null); setReuse([]); } else void loadLibrary(); }}>
            {library ? "Close library" : "Reuse account photos"}</button>
        </div>
        <p>Drop files here. JPEG, PNG, WebP, HEIC and HEIF up to 100 MB each.</p>
      </div>
      <input ref={picker} type="file" aria-label="Choose photo files" hidden multiple accept={photoAccept} onChange={picked} />
      <input ref={(input) => { folder.current = input; input?.setAttribute("webkitdirectory", ""); }}
        type="file" aria-label="Choose a folder of photos" hidden multiple onChange={picked} />
    </div>
    {library && <section className="library-picker">
      <h3>Account photos</h3>
      {library.photos.length === 0 && <p>No other photos are available to reuse.</p>}
      <ul className="photo-grid">{library.photos.map((photo) => <li key={photo.id}><label>
        <Image src={`/api/photos/${photo.id}/thumbnail`} width={320} height={240} loading="lazy" unoptimized alt="" />
        <span><input type="checkbox" checked={reuse.includes(photo.id)} onChange={() => setReuse(change(photo.id, reuse))} /> {photo.name}</span>
      </label></li>)}</ul>
      <div className="photo-actions">
        {library.next && <button className="quiet" onClick={() => void loadLibrary(library.next!)}>More account photos</button>}
        <button disabled={busy || !reuse.length} onClick={() => void mutate({ type: "library", input: { op: "attach", assets: reuse } },
          () => { setReuse([]); setLibrary(null); finish(); })}>Add {reuse.length || ""} to this book</button>
      </div>
    </section>}
    {(notice || pageError || error) && <p role="alert">{error || pageError || notice}</p>}
    {transfers.length > 0 && <div className="photo-transfers">
      <p role="status">Transferring {transfers.length} photos. Keep this tab open while files transfer.</p>
      <ul className="transfer-list">{transfers.slice(0, 12).map((file) => <li key={file.id}>
        <span>{file.name}</span>
        {file.error ? <><span className="photo-issue">{file.error}</span><button className="quiet" type="button" onClick={() => {
          void forBook(project).retryUpload(file.id).catch(() => setNotice("Could not retry this upload. Check your connection and try again."));
        }}>Retry upload</button></> : <progress aria-label={`Upload progress for ${file.name}`} max={100} value={file.percent} />}
        <button type="button" className="quiet" onClick={() => forBook(project).removeFile(file.id)}>Stop transfer</button>
      </li>)}</ul>
    </div>}
    {page.transferring > 0 && !transfers.length && <details>
      <summary>{page.transferring} saved transfers</summary>
      <p>Choose the same files again to resume incomplete transfers.</p>
      <ul className="transfer-list">{page.transfers.map((item) => <li key={item.id}>{item.name}
        {item.failed && <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "library",
          input: { op: "retryUpload", upload: item.id } }, finish)}>Retry processing upload</button>}
        <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "library",
          input: { op: "cancel", upload: item.id } }, finish)}>Cancel saved transfer</button>
      </li>)}</ul>
    </details>}
    <div className="gallery-heading">
      <h2>Photos in this book</h2>
      <p>{page.total} photos{page.queued > 0 && ` · ${page.queued} processing`}{page.failed > 0 && ` · ${page.failed} need attention`}</p>
    </div>
    <div className="photo-actions">
      <label>Show <select value={filter} onChange={(event) => { setFilter(event.target.value as PhotoFilter); setBreadcrumbs([]); setSelected([]); }}>
        {Object.entries(filters).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {visibleSelection.length > 0 && <button className="quiet" disabled={busy} onClick={() => void mutate({
        type: "library", input: { op: "remove", assets: visibleSelection },
      }, () => { setSelected([]); setBreadcrumbs([]); finish(); })}>Remove {visibleSelection.length} from this book</button>}
    </div>
    {page.photos.length > 0 ? <ul className="photo-grid">
      {page.photos.map((photo) => <li key={photo.id}>
        <div className="photo-preview">
          {photo.thumbnail ? <Image src={`/api/photos/${photo.id}/thumbnail`} alt="" width={320} height={240} loading="lazy" unoptimized />
            : <ImageOff size={25} aria-hidden="true" />}
          {(photo.status === "processing" || photo.status === "failed") && <div className="stage-meter" title={photo.stage}>
            <span className="ring" style={{ background: `conic-gradient(var(--coral) ${photo.progress}%, var(--border) 0)` }} aria-hidden="true" />
            <span role="progressbar" aria-valuenow={photo.progress} aria-valuemin={0} aria-valuemax={100}
              aria-label={`Processing steps for ${photo.name}`}>{photo.progress}%</span>
          </div>}
        </div>
        <div className="photo-caption">
          <label><input type="checkbox" checked={selected.includes(photo.id)} onChange={() => setSelected(change(photo.id, selected))} /> <strong>{photo.name}</strong></label>
          <span>{photo.stage}</span>
          {photo.issue && <span className="photo-issue">{photo.issue}</span>}
          {photo.reasons.length > 0 && <Link href={`/projects/${project}?view=memories#exceptions`}>{photo.reasons.join(" · ")}</Link>}
          {photo.status === "failed" && <button type="button" className="quiet" disabled={busy}
            onClick={() => void mutate({ type: "analysis", asset: photo.id, mode: "retry" }, finish)}>Retry photo</button>}
          {photo.state === "ready" && photo.stage === "Not rated yet" && photo.status !== "failed" && <button className="quiet" disabled={busy}
            onClick={() => void mutate({ type: "analysis", asset: photo.id, mode: "rate" }, finish)}>Rate with 7book score</button>}
        </div>
      </li>)}
    </ul> : <p>{page.total ? "No photos match this filter." : "Add your first photos to start a memory."}</p>}
    {(breadcrumbs.length > 0 || page.next) && <div className="photo-actions pagination" aria-label="Photo pages">
      <button type="button" className="quiet" disabled={!breadcrumbs.length} onClick={() => { setSelected([]); setBreadcrumbs(breadcrumbs.slice(0, -1)); }}>Previous photos</button>
      <button type="button" className="quiet" disabled={!page.next || page.next === after} onClick={() => {
        if (page.next) { setSelected([]); setBreadcrumbs([...breadcrumbs, page.next]); }
      }}>More photos</button>
    </div>}
  </section>;
}
