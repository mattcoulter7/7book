"use client";

import Link from "next/link";
import { useState } from "react";
import { PrintPage } from "../../../../../packages/book/PrintPage";
import type { readBook } from "@7book/domain/books";
import { useWorkspace } from "./workspace-client";

type Book = NonNullable<Awaited<ReturnType<typeof readBook>>>;

export function BookPreview({ project, book: data, requested, zoom }: {
  project: string; book: Book; requested?: string; zoom: boolean;
}) {
  const { book, scene, cover, suggested, issues, warnings, manual, exports } = data;
  const [confirmed, setConfirmed] = useState(false);
  const [resolution, setResolution] = useState(false);
  const [notice, setNotice] = useState("");
  const [coverChoice, setCoverChoice] = useState<string | null>(null);
  const [downloadPage, setDownloadPage] = useState("1");
  const [map, setMap] = useState<boolean | null>(null);
  const { busy, error, mutate } = useWorkspace(project);
  const start = Math.min(scene.pages.length, Math.max(1, Math.floor(Number(requested) || 1)));
  const pageNumber = start === scene.pages.length || start === 1 ? start : start - start % 2;
  const page = scene.pages[pageNumber - 1];
  const spread = pageNumber === 1 || pageNumber === scene.pages.length ? [page] : scene.pages.slice(pageNumber - 1, pageNumber + 1);
  const path = `/projects/${project}?view=book`;
  const pageUrl = (number: number, enlarged = zoom) => `${path}&page=${number}${enlarged ? "&zoom=1" : ""}#book-pages`;
  const source = (asset: string) => `/api/photos/${asset}/preview`;
  const currentChoice = coverChoice ?? cover?.id ?? "";
  const choice = data.photos.find((photo) => photo.id === currentChoice);
  const saveCover = (asset: string | null, x = 0.5, y = 0.5) => void mutate({
    type: "book", input: { op: "cover", revision: book.revision, asset, x, y },
  }, () => { setCoverChoice(null); setNotice(asset ? "Cover choice saved." : "Automatic cover enabled."); });

  return <div className="workspace-content">
    <section id="book-pages" className={zoom ? "workspace-section preview-section zoomed" : "workspace-section preview-section"}>
      <div className="section-heading"><h2>{spread.length === 1 ? page.label : page.memory ? page.label : "Memory map"}</h2>
        <Link href={pageUrl(pageNumber, !zoom)} className="quiet">{zoom ? "Fit to screen" : "Enlarge preview"}</Link></div>
      <div className={spread.length === 1 ? "print-spread single" : "print-spread"}>
        {spread.map((item) => <div className="print-sheet" key={item.number}><PrintPage page={item} source={source} /></div>)}
      </div>
      <div className="section-heading print-nav">
        <div className="photo-actions">
          {pageNumber > 1 && <Link className="quiet" href={pageUrl(Math.max(1, pageNumber - 2))}>← Previous</Link>}
          <span>{spread.length === 2 ? `Pages ${pageNumber}–${pageNumber + 1}` : `Page ${pageNumber}`} of {scene.pages.length}</span>
          {pageNumber < scene.pages.length && <Link className="quiet" href={pageUrl(pageNumber === 1 ? 2 : pageNumber + 2)}>Next →</Link>}
        </div>
        {page.memory && <Link className="button coral" href={`/projects/${project}?view=memories&memory=${page.memory}&page=${pageNumber}`}>Edit memory</Link>}
      </div>
      <nav className="spread-index" aria-label="Jump to a spread">
        {scene.pages.filter((item) => item.number === 1 || item.side === "left").map((item) => <Link key={item.number}
          href={pageUrl(item.number)} aria-current={pageNumber === item.number ? "page" : undefined}>{item.label}</Link>)}
      </nav>
    </section>
    <div className="book-controls">
      <section className="workspace-section form-stack">
        <h2>Cover &amp; map</h2>
        <label className="check-line"><input type="checkbox" checked={map ?? book.map} disabled={busy} onChange={async (event) => {
          const enabled = event.target.checked;
          setMap(enabled);
          if (!await mutate({ type: "book", input: { op: "map", enabled, revision: book.revision } })) setMap(null);
        }} /> Include the two-page memory map</label>
        {data.invalidCover && <p role="alert">The saved cover photo is unavailable. Choose a replacement.</p>}
        {!data.photos.length ? <p>Save photo picks in a memory to put a photo on the cover.</p> : <>
          <p>{book.cover_asset && !data.invalidCover ? "Saved cover photo" : suggested?.score !== null ? "Suggested cover photo" : "Provisional cover photo"} · {cover?.alt}</p>
          <div className="photo-actions">
            <button className="quiet" disabled={busy || !suggested} onClick={() => saveCover(suggested!.id, suggested!.focalX, suggested!.focalY)}>Use suggested cover</button>
            {book.cover_asset && <button className="quiet" disabled={busy} onClick={() => saveCover(null)}>Use automatic cover</button>}
          </div>
          <form key={currentChoice} className="form-stack" onSubmit={(event) => {
            event.preventDefault(); const form = new FormData(event.currentTarget);
            saveCover(currentChoice, Number(form.get("x")), Number(form.get("y")));
          }}>
            <label>Cover photo<select value={currentChoice} onChange={(event) => setCoverChoice(event.target.value)}>
              {data.photos.map((photo) => <option key={photo.id} value={photo.id}>{photo.alt}{photo.score !== null ? ` · ${photo.score}/100` : ""}</option>)}
            </select></label>
            <label>Focal point left–right<input type="range" name="x" min="0" max="1" step="0.01" defaultValue={cover?.id === currentChoice ? cover.focalX : choice?.focalX ?? 0.5} /></label>
            <label>Focal point top–bottom<input type="range" name="y" min="0" max="1" step="0.01" defaultValue={cover?.id === currentChoice ? cover.focalY : choice?.focalY ?? 0.5} /></label>
            <button disabled={busy || !currentChoice}>Save cover photo</button>
          </form>
        </>}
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
        <button disabled={busy || issues.length > 0 || (manual && !confirmed) || (warnings.length > 0 && !resolution)}
          onClick={() => void mutate({ type: "book", input: { op: "export", revision: book.revision, request: crypto.randomUUID(),
            manualReview: confirmed, acceptResolution: resolution, expectedCover: cover?.id ?? null } },
          () => setNotice("Export queued. You can leave and download it from here when it finishes."))}>Export book &amp; pages</button>
        {(notice || error) && <p role={error ? "alert" : "status"}>{error || notice}</p>}
        {exports.length > 0 && <div><h3>Exports</h3>
          <ul className="export-list">{exports.map((job) => {
            const target = `/api/projects/${project}/exports/${job.id}/`;
            return <li key={job.id}>
              <strong>{job.state === "done" ? "Ready" : job.state === "running" ? "Rendering" : job.state === "failed" ? "Needs retry" : "Queued"}</strong>
              <time suppressHydrationWarning dateTime={job.created_at.toISOString()}>{new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short" }).format(job.created_at)}</time>
              {job.issue && job.state === "failed" && <span>{job.issue}</span>}
              {job.state === "failed" && <button className="quiet" disabled={busy} onClick={() => void mutate({
                type: "book", input: { op: "retryExport", job: job.id },
              })}>Retry export</button>}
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
