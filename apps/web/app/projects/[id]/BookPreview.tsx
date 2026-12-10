"use client";

import { useState } from "react";
import type { readBook } from "@7book/domain/books";
import { BookPages } from "./BookPages";
import { useWorkspace } from "./workspace-client";

type Book = NonNullable<Awaited<ReturnType<typeof readBook>>>;
type PageOption = "include_cover" | "map" | "include_closing";

export function BookPreview({ project, book: data, requested, zoom }: {
  project: string; book: Book; requested?: string; zoom: boolean;
}) {
  const { book, scene, cover, issues, warnings, manual, exports } = data;
  const [confirmed, setConfirmed] = useState(false);
  const [resolution, setResolution] = useState(false);
  const [notice, setNotice] = useState("");
  const [downloadPage, setDownloadPage] = useState("1");
  const [pageEdit, setPageEdit] = useState<{ op: PageOption; enabled: boolean; revision: number }
    | { op: "cover"; asset: string | null; revision: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const { busy, error, mutate } = useWorkspace(project);
  const pending = pageEdit?.revision === book.revision ? pageEdit : null;

  return <div className="workspace-content">
    <BookPages pages={scene.pages} requested={requested} project={project} zoom={zoom} />
    <div className="book-controls">
      <section className="workspace-section form-stack">
        <h2>Book pages</h2>
        {([["include_cover", "Include cover page"], ["map", "Include the two-page memory map"],
          ["include_closing", "Include closing page"]] as const).map(([op, label]) =>
          <label className="check-line" key={op}><input type="checkbox" checked={pending?.op === op ? pending.enabled : book[op]}
            disabled={busy || !!pending} onChange={async (event) => {
            const input = { op, enabled: event.target.checked, revision: book.revision };
            setExporting(false);
            setPageEdit(input);
            if (!await mutate({ type: "book", input })) setPageEdit(null);
          }} /> {label}</label>)}
        {book.include_cover && data.photos.length > 0 && <label>Cover photo
          <select value={pending?.op === "cover" ? pending.asset ?? (data.invalidCover ? "automatic" : "")
            : data.invalidCover ? "" : book.cover_asset ?? ""} disabled={busy || !!pending} onChange={async (event) => {
            const photo = data.photos.find((item) => item.id === event.target.value);
            const input = { op: "cover" as const, asset: photo?.id ?? null, revision: book.revision };
            setExporting(false);
            setPageEdit(input);
            if (!await mutate({ type: "book", input: { ...input, x: photo?.focalX, y: photo?.focalY } })) setPageEdit(null);
          }}>
              {data.invalidCover && <option value="" disabled>Saved photo unavailable</option>}
              <option value={data.invalidCover ? "automatic" : ""}>Automatic · highest-rated book photo</option>
              {data.photos.map((photo) => <option key={photo.id} value={photo.id}>{photo.alt}{photo.score !== null ? ` · ${photo.score}/100` : ""}</option>)}
          </select>
        </label>}
        {error && !exporting && <p role="alert">{error}</p>}
      </section>
      <section className="workspace-section form-stack" id="export">
        <h2>Print &amp; export</h2>
        <p>Landscape pages · 10 × 8 inches · 300 PPI target</p>
        {issues.length > 0 && <ul className="preflight">{issues.map((item, index) => <li key={index}>{item}</li>)}</ul>}
        {warnings.length > 0 && <details>
          <summary>{warnings.length} images below 300 PPI after cropping</summary>
          <ul>{warnings.map((warning) => <li key={warning.page + warning.asset}>
            Page {warning.page} · {data.photos.find((photo) => photo.id === warning.asset)?.alt} · {warning.ppi} PPI
          </li>)}</ul>
        </details>}
        {warnings.length > 0 && <label className="check-line"><input type="checkbox" checked={resolution} onChange={(event) => setResolution(event.target.checked)} />
          Export with these resolution warnings</label>}
        {manual && <label className="check-line"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          I reviewed the selected photos and similar shots manually</label>}
        <button disabled={busy || !!pending || issues.length > 0 || (manual && !confirmed) || (warnings.length > 0 && !resolution)}
          onClick={() => { setExporting(true); void mutate({ type: "book", input: { op: "export", revision: book.revision, request: crypto.randomUUID(),
            manualReview: confirmed, acceptResolution: resolution, expectedCover: cover?.id ?? null } },
          () => setNotice("Export queued. You can leave and download it from here when it finishes.")); }}>Export book &amp; pages</button>
        {exporting && error ? <p role="alert">{error}</p> : notice && <p role="status">{notice}</p>}
        {exports.length > 0 && <div><h3>Exports</h3>
          <ul className="export-list">{exports.map((job) => {
            const target = `/api/projects/${project}/exports/${job.id}/`;
            return <li key={job.id}>
              <strong>{job.state === "done" ? "Ready" : job.state === "running" ? "Rendering" : job.state === "failed" ? "Could not finish" : "Queued"}</strong>
              <time suppressHydrationWarning dateTime={job.created_at.toISOString()}>{new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short" }).format(job.created_at)}</time>
              {job.issue && job.state === "failed" && <span>{job.issue}</span>}
              {job.state === "done" && <>
                <div className="photo-actions"><a className="quiet" href={target + "book.pdf"}>Book PDF</a>
                  <a className="quiet" href={target + "pages.zip"}>All pages ZIP</a></div>
                <details><summary>Individual pages</summary>
                  <label>Page<input type="number" min={1} max={job.pages ?? undefined} value={downloadPage} onChange={(event) => setDownloadPage(event.target.value)} /></label>
                  {Number.isInteger(Number(downloadPage)) && Number(downloadPage) >= 1 && Number(downloadPage) <= (job.pages ?? 0) && <div className="photo-actions">
                    <a href={target + "page-" + Number(downloadPage) + ".pdf"}>Page PDF</a>
                    <a href={target + "page-" + Number(downloadPage) + ".png"}>Page PNG</a>
                  </div>}
                </details>
              </>}
            </li>;
          })}</ul>
        </div>}
      </section>
    </div>
  </div>;
}
