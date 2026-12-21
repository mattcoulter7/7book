"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, SlidersHorizontal,X } from "lucide-react";
import Link from "next/link";
import {useRouter,useSearchParams} from "next/navigation";
import type { readBook,readBookSizePreview } from "@7book/domain/books";
import { bookFormats, bookSize, inchBookSizes, paperBookSizes, type BookSize } from "@7book/book/formats";
import { pdfMegabyte } from "@7book/book/pdf-size";
import { PhotoScore } from "../../PhotoScore";
import { PrintPhotoReplacement } from "./PrintPhotoReplacement";
import { BookPages } from "./BookPages";
import { PhotoStrip } from "./PhotoStrip";
import { useWorkspace } from "./workspace-client";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import {PrintPage} from "@7book/book/PrintPage";

type Book = NonNullable<Awaited<ReturnType<typeof readBook>>>;
type PageOption = "include_cover" | "map" | "include_closing";
const pdfSize = (bytes: number) => new Intl.NumberFormat("en-AU", { maximumFractionDigits: 1 }).format(bytes / pdfMegabyte) + " MB";
const metricBookSizes = (Object.keys(bookFormats) as BookSize[]).filter((size) =>
  size !== "legacy" && ![...inchBookSizes, ...paperBookSizes].some((other) => other === size));

export function BookPreview({ project, book: data, requested, memory, zoom, collaborator, header, migrationReviewRequired, migrationReview }: {
  project: string; book: Book; requested?: string; memory?: string; zoom: boolean; collaborator?: boolean; header?: ReactNode; migrationReviewRequired?: boolean; migrationReview?: ReactNode;
}) {
  const { book, scene, cover, issues, warnings, manual, blocked, exports, previewHash } = data;
  const search=useSearchParams();
  const router=useRouter();
  const selectedAsset=search.get("photo");
  const downloadFocus=Boolean(!collaborator&&search.get("download")==="1");
  const downloadReturn=useRef<{url:string;scroll:number;opener:HTMLElement|null}|null>(null);
  const downloadHeading=useRef<HTMLHeadingElement>(null);
  const wasDownloadFocused=useRef(downloadFocus);
  function showDownloads(){
    if(collaborator||downloadFocus)return;
    const url=new URL(window.location.href);
    downloadReturn.current={url:url.pathname+url.search+url.hash,scroll:window.scrollY,opener:document.activeElement instanceof HTMLElement?document.activeElement:null};
    url.searchParams.set("download","1");url.hash="";
    window.history.pushState(null,"",url);
  }
  function focusMigrationReview() {
    const review = document.getElementById("book-update-review");
    review?.scrollIntoView({ block: "start", behavior: "instant" });
    document.getElementById("book-update-heading")?.focus({ preventScroll: true });
  }
  function returnToReview() {
    const url = new URL(window.location.href);
    url.searchParams.delete("download");
    url.hash = "book-update-review";
    if (downloadFocus) router.replace(url.pathname + url.search + url.hash, { scroll: false });
    else {
      window.history.replaceState(null, "", url);
      focusMigrationReview();
    }
  }
  function returnToBook(){
    const url=new URL(window.location.href);url.searchParams.delete("download");
    // Downloading an attachment can alter browser history. Navigate to the saved
    // proof URL explicitly so the return works after a download or a direct entry.
    router.replace(downloadReturn.current?.url??url.pathname+url.search+"#book-pages",{scroll:false});
  }
  useEffect(()=>{
    if(downloadFocus){wasDownloadFocused.current=true;window.scrollTo({top:0,behavior:"instant"});downloadHeading.current?.focus({preventScroll:true});return;}
    if(!wasDownloadFocused.current)return;
    wasDownloadFocused.current=false;
    const previous=downloadReturn.current;
    downloadReturn.current=null;
    requestAnimationFrame(()=>{
      if (window.location.hash === "#book-update-review") {
        focusMigrationReview();
        return;
      }
      window.scrollTo({top:previous?.scroll??0,behavior:"instant"});
      (previous?.opener?.isConnected?previous.opener:document.querySelector<HTMLElement>(".proof-primary button,.proof-primary a"))?.focus({preventScroll:true});
    });
  },[downloadFocus]);
  const [sizeDraft,setSizeDraft]=useState<BookSize|null>(null);
  const [sizePreview,setSizePreview]=useState<Awaited<ReturnType<typeof readBookSizePreview>>|null>(null);
  const [sizePreviewIssue,setSizePreviewIssue]=useState("");
  const [sizePreviewLoading,setSizePreviewLoading]=useState(false);
  const [sizePreviewRetry,setSizePreviewRetry]=useState(0);
  const currentExport = previewHash ? exports.find((job) => job.previewHash === previewHash) : undefined;
  const focusedReady=downloadFocus&&currentExport?.state==="done";
  const exportRequest = useRef<{ key: string; request: string } | undefined>(undefined);
  const occurrences = useMemo(() => bookOccurrences(scene), [scene]);
  const [sizeUndo, setSizeUndo] = useState<{ size: BookSize; revision: number }>();
  const warnedPhotos = new Set(warnings.map(({ asset }) => asset)).size;
  const [review, setReview] = useState("");
  const reviewNeeded = Boolean(issues.length || warnings.length || manual);
  const reviewKey = JSON.stringify([previewHash, book.revision, cover?.id, issues, warnings, manual]);
  const confirmed = review === reviewKey;
  const [notice, setNotice] = useState("");
  const [downloadPage, setDownloadPage] = useState("1");
  const [audienceQuery, setAudienceQuery] = useState("");
  const [pageEdit, setPageEdit] = useState<{ op: PageOption; enabled: boolean; revision: number }
    | { op: "size"; size: BookSize; revision: number }
    | { op: "photo_fit"; fit: "fill" | "fit"; revision: number }
    | { op: "pick_count"; count: number; revision: number }
    | { op: "audience"; audience: string[]; revision: number }
    | { op: "cover"; asset: string | null; revision: number } | null>(null);
  const [exporting, setExporting] = useState(false);
  const [cropPending, setCropPending] = useState(false);
  const [pdfDraft, setPdfLimit] = useState<string | null>(null);
  const downloadOptions = useRef<HTMLDetailsElement>(null);
  const [limitIssue, setLimitIssue] = useState("");
  const pdfLimit = pdfDraft ?? String(book.pdf_limit_mb ?? "");
  const pdfLimitChanged = pdfLimit.trim() !== String(book.pdf_limit_mb ?? "");
  const { busy, error, mutate } = useWorkspace(project);
  const pending = pageEdit?.revision === book.revision ? pageEdit : null;
  const sizeControl = useRef<HTMLSelectElement>(null);
  const restoreSizeFocus = useRef(false);
  useEffect(()=>{
    if(!sizeDraft){setSizePreview(null);setSizePreviewIssue("");setSizePreviewLoading(false);return;}
    const controller=new AbortController();setSizePreviewLoading(true);setSizePreviewIssue("");setSizePreview(null);
    const query=new URLSearchParams({sizePreview:sizeDraft,revision:String(book.revision),...(selectedAsset?{asset:selectedAsset}:{})});
    void fetch(`/api/projects/${project}/workspace?${query}`,{signal:controller.signal,cache:"no-store"}).then(async response=>{
      const result=await response.json();if(!response.ok)throw new Error(result.message??"Could not preview this size.");
      if(!controller.signal.aborted)setSizePreview(result);
    }).catch(error=>{if(!controller.signal.aborted)setSizePreviewIssue(error instanceof Error?error.message:"Could not preview this size.");})
      .finally(()=>{if(!controller.signal.aborted)setSizePreviewLoading(false);});
    return()=>controller.abort();
  },[sizeDraft, book.revision, project, selectedAsset, sizePreviewRetry]);
  useEffect(() => {
    if (busy || pending || !restoreSizeFocus.current) return;
    restoreSizeFocus.current = false;
    if (document.activeElement === document.body) sizeControl.current?.focus({ preventScroll: true });
  }, [busy, pending]);
  const coverChoice = pending?.op === "cover" ? pending.asset : data.invalidCover ? null : book.cover_asset;
  const audience = pending?.op === "audience" ? pending.audience : book.audience;
  const available = "audienceOptions" in data ? data.audienceOptions ?? [] : [];
  const options = [...available, ...audience.filter((key) => !available.some((option) => option.key === key))
    .map((key) => ({ key, label: key.startsWith("person:") ? key.slice(7) : "Unavailable profile", kind: "unavailable" }))];
  const interiorCount = scene.pages.length - Number(book.include_cover);
  const estimate = "pdfEstimate" in data ? data.pdfEstimate : undefined;

  async function savePdfLimit(badInput: boolean) {
    if (badInput) { setLimitIssue("Enter a whole number from 1 to 10,000 MB."); return; }
    if (!pdfLimitChanged || busy) return;
    const value = pdfLimit.trim() === "" ? null : Number(pdfLimit);
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 10000)) {
      setLimitIssue("Enter a whole number from 1 to 10,000 MB.");
      return;
    }
    setLimitIssue("");
    setExporting(false);
    if (await mutate({ type: "book", input: { op: "pdfLimit", revision: book.revision, megabytes: value } })) {
      setPdfLimit(null);
    } else setLimitIssue("The limit couldn’t be saved. Leave the field again to retry.");
  }

  async function chooseCover(photo?: Book["coverPhotos"][number]) {
    const input = { op: "cover" as const, asset: photo?.id ?? null, revision: book.revision };
    setExporting(false);
    setPageEdit(input);
    if (!await mutate({ type: "book", input: { ...input, x: photo?.focalX, y: photo?.focalY } })) setPageEdit(null);
  }

  const Settings = "details";
  async function applySize(size:BookSize){
    const input={op:"size" as const,size,revision:book.revision};
    restoreSizeFocus.current=document.activeElement===sizeControl.current;
    setExporting(false);setPageEdit(input);
    if(!await mutate({type:"book",input},()=>setSizeUndo({size:book.size,revision:book.revision+1})))setPageEdit(null);
    else setSizeDraft(null);
  }
  const previewPage=scene.pages.find(page=>page.memory&&page.frames.some(frame=>frame.asset===selectedAsset))??scene.pages.find(page=>page.memory&&page.frames.length)??scene.pages[0];
  const activePreview=sizePreview&&sizePreview.revision===book.revision&&sizePreview.size===sizeDraft?sizePreview:null;
  const settings = <Settings className={"book-size-settings"} id="book-settings" onToggle={event=>{if(!(event.currentTarget as HTMLDetailsElement).open)setSizeDraft(null)}}>
        {<summary>{<><SlidersHorizontal size={17} /><span className="settings-long">Size &amp; layout · {bookFormats[book.size].label.split(" · ").at(-1)}</span><span className="settings-short">Size</span></>}</summary>}
        <div className="book-setting-fields form-stack">
        {<><div className="section-heading"><h3>Book settings</h3><button className="icon-button" type="button" aria-label="Close book settings" onClick={()=>{const details=document.getElementById("book-settings") as HTMLDetailsElement|null;if(details){details.open=false;details.querySelector("summary")?.focus();}}}><X size={19}/></button></div>
        <div className="size-preview-card" data-size-preview={activePreview?.size??book.size} aria-label="Current book size preview">
          {(activePreview?.page??previewPage)&&<PrintPage page={(activePreview?.page??previewPage)!} dimensions={{width:activePreview?.width??scene.width,height:activePreview?.height??scene.height}} source={asset=>collaborator?`/api/projects/${project}/shared-photo/${asset}`:`/api/photos/${asset}/thumbnail`}/>}
          <div><strong>{bookFormats[activePreview?.size??book.size].label.split(" · ").at(-1)}</strong><small>{activePreview?.pages??scene.pages.length} pages · {activePreview?.collages??scene.pages.filter(page=>page.frames.length>1).length} collages</small>{sizePreviewLoading&&<small role="status">Preparing size preview…</small>}</div>
        </div></>}
        <label>Book size <select aria-label="Book size" ref={sizeControl} value={pending?.op === "size" ? pending.size : sizeDraft??book.size} disabled={busy || !!pending || cropPending}
          onChange={async (event) => {
            const size=bookSize(event.target.value);
            setSizeDraft(size===book.size?null:size);
          }}>
          {([["VistaPrint Australia", metricBookSizes], ["Inch sizes", inchBookSizes], ["A4 and A5", paperBookSizes]] as const).map(([label, sizes]) =>
            <optgroup key={label} label={label}>{sizes.map((size) => <option value={size} key={size}>{bookFormats[size].label}</option>)}</optgroup>)}
          <option value="legacy">{bookFormats.legacy.label}</option>
        </select></label>
        {sizePreviewIssue&&sizeDraft&&<p role="alert">{sizePreviewIssue} <button type="button" className="quiet" onClick={()=>setSizePreviewRetry(value=>value+1)}>Retry preview</button></p>}
        {sizeDraft&&<div className="photo-actions size-preview-actions"><button type="button" className="quiet" disabled={busy||!!pending} onClick={()=>setSizeDraft(null)}>Cancel size</button><button type="button" className="coral" disabled={busy||!!pending||cropPending||!activePreview} onClick={()=>void applySize(sizeDraft)}>Apply size</button></div>}
        {pending?.op === "size" && <small role="status">Updating the preview…</small>}
        {sizeUndo && book.revision === sizeUndo.revision && <div className="photo-actions"><span role="status">{scene.pages.length} pages in this size.</span>
          <button type="button" className="quiet" disabled={busy || !!pending || cropPending} onClick={async () => {
            if (await mutate({ type: "book", input: { op: "size", size: sizeUndo.size, revision: book.revision } })) setSizeUndo(undefined);
          }}>Undo size change</button></div>}
        <label>Photos per memory <select aria-label="Photos per memory" value={pending?.op === "pick_count" ? pending.count : book.pick_count} disabled={busy || !!pending || cropPending}
          onChange={async (event) => {
            const input = { op: "pick_count" as const, count: Number(event.target.value), revision: book.revision };
            setExporting(false);
            setPageEdit(input);
            if (!await mutate({ type: "book", input })) setPageEdit(null);
          }}>{Array.from({ length: 7 }, (_, index) => <option key={index + 1}>{index + 1}</option>)}</select></label>
        <label>Photo framing <select aria-label="Photo framing" value={pending?.op === "photo_fit" ? pending.fit : book.photo_fit} disabled={busy || !!pending || cropPending}
          onChange={async (event) => {
            const input = { op: "photo_fit" as const, fit: event.target.value === "fit" ? "fit" as const : "fill" as const, revision: book.revision };
            setExporting(false);
            setPageEdit(input);
            if (!await mutate({ type: "book", input })) setPageEdit(null);
          }}><option value="fill">Fill frames</option><option value="fit">Fit whole photos</option></select></label>
        {([["include_cover", "Include cover page"], ["map", "Include the memory map and places"],
          ["include_closing", "Include closing page"]] as const).map(([op, label]) =>
          <label className="check-line" key={op}><input type="checkbox" checked={pending?.op === op ? pending.enabled : book[op]}
            disabled={busy || !!pending} onChange={async (event) => {
            const input = { op, enabled: event.target.checked, revision: book.revision };
            setExporting(false);
            setPageEdit(input);
            if (!await mutate({ type: "book", input })) setPageEdit(null);
          }} /> {label}</label>)}
        {!collaborator && <details className="book-audience">
          <summary>Audience {audience.length > 0 && <small>· {options.filter(({ key }) => audience.includes(key)).map(({ label }) => label).join(", ")}</small>}</summary>
          <p>Everyone selected here should appear on the cover.</p>
          {options.length > 7 && <input type="search" value={audienceQuery} aria-label="Find audience members" placeholder="Find a person"
            onChange={(event) => setAudienceQuery(event.currentTarget.value)} />}
          <div className="photo-search-people">{options.filter(({ label }) => label.toLocaleLowerCase().includes(audienceQuery.toLocaleLowerCase())).map(({ key, label, kind }) =>
            <label key={key}><input type="checkbox" checked={audience.includes(key)} disabled={busy || !!pending}
              onChange={async (event) => {
                const next = event.currentTarget.checked ? [...audience, key] : audience.filter((item) => item !== key);
                const input = { op: "audience" as const, audience: next, revision: book.revision };
                setExporting(false);
                setPageEdit(input);
                if (!await mutate({ type: "book", input })) setPageEdit(null);
              }} /> {label} <small>{kind === "profile" ? "Profile" : kind === "person" ? "Google Photos" : "No longer available"}</small></label>)}</div>
        </details>}
        {book.include_cover && audience.length > 0 && !data.coverPhotos.length && <p>No photos in this book include everyone in the audience.</p>}
        {book.include_cover && data.coverPhotos.length > 0 && <details className="cover-picker" id="cover-options">
          <summary>{cover && <img src={collaborator ? `/api/projects/${project}/shared-photo/${cover.id}` : `/api/photos/${cover.id}/thumbnail`} alt="" />}
            Cover photo <small>{coverChoice ? "Selected" : "Automatic"}</small>
          </summary>
          <PhotoStrip compact>
            <button className="quiet" type="button" aria-pressed={!coverChoice} disabled={busy || !!pending} onClick={() => void chooseCover()}>
              Automatic
            </button>
            {data.coverPhotos.map((photo, index) => <button key={photo.id} type="button" className="suggestion-photo cover-option"
              aria-label={"Use " + (data.stories.find((story) => story.id === photo.memory)?.title ?? "book") + " photo " + (index + 1)}
              aria-pressed={coverChoice === photo.id} disabled={busy || !!pending} onClick={() => void chooseCover(photo)}>
              <img src={collaborator ? `/api/projects/${project}/shared-photo/${photo.id}` : `/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" /><PhotoScore score={photo.score} />
            </button>)}
          </PhotoStrip>
        </details>}
        {error && !exporting && <p role="alert">{error}</p>}
        </div>
      </Settings>;
  const earlierExports = exports.filter((job) => job.id !== currentExport?.id);
  const exportRows = (jobs: Book["exports"]) => <ul className="export-list">{jobs.map((job) => {
    const target = `/api/projects/${project}/exports/${job.id}/`;
    const focusedCurrent=focusedReady&&job.id===currentExport?.id;
    return <li key={job.id}>
      <strong role="status">{job.id !== currentExport?.id ? "Earlier version · " : ""}{job.state === "done" ? "Ready" : job.state === "running" ? "Making your files" : job.state === "failed" ? "Could not finish" : "Waiting"}</strong>
      <time suppressHydrationWarning dateTime={job.created_at.toISOString()}>{new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short" }).format(job.created_at)}</time>
      <small>{bookFormats[bookSize(job.size)].label}</small>
      {job.pdfBytes !== null && <small>PDF · {pdfSize(job.pdfBytes)}{job.pdfLimitMb ? ` · ${job.pdfLimitMb} MB limit` : ""}</small>}
      {job.issue && job.state === "failed" && <span>{job.issue}</span>}
      {job.state === "failed" && !job.issue?.includes("size limit") && <button type="button" className="quiet" disabled={busy || !!pending}
        onClick={() => {
          setExporting(true);
          void mutate({ type: "book", input: { op: "retryExport", job: job.id, revision: book.revision } },
            () => setNotice("Export requested again. It uses the same pages as before."));
        }}>Try this export again</button>}
      {job.state === "done" && <>
        <div className="photo-actions"><a className="quiet" href={target + "book.pdf"}>{"Send a copy (PDF)"}</a>
          {job.pageImages && !focusedCurrent && <a className="quiet" href={target + "page-images.zip"}>Page images ZIP</a>}
          <a className="quiet" href={target + "pages.zip"}>All pages ZIP</a></div>
        <details id={focusedCurrent?"current-print-pages":undefined}><summary>Individual pages</summary>
          <label>Page<input type="number" min={1} max={job.pages ?? undefined} value={downloadPage} onChange={(event) => setDownloadPage(event.target.value)} /></label>
          {Number.isInteger(Number(downloadPage)) && Number(downloadPage) >= 1 && Number(downloadPage) <= (job.pages ?? 0) && <div className="photo-actions">
            <a href={target + "page-" + Number(downloadPage) + ".pdf"}>Page PDF</a>
            <a href={target + "page-" + Number(downloadPage) + ".png"}>Page PNG</a>
          </div>}
        </details>
        {<small>A downloaded or sent copy can be kept by its recipient. Sending a file gives no access to this book.</small>}
      </>}
    </li>;
  })}</ul>;
  const exportButton = <button className={"coral"} disabled={busy || !!pending || cropPending || pdfLimitChanged || Boolean(limitIssue) || blocked || migrationReviewRequired || (reviewNeeded && !confirmed)}
    onClick={() => { setExporting(true);
      if (exportRequest.current?.key !== reviewKey) exportRequest.current = { key: reviewKey, request: crypto.randomUUID() };
      void mutate({ type: "book", input: { op: "export", revision: book.revision, request: exportRequest.current.request,
        manualReview: confirmed, acceptResolution: confirmed, expectedCover: cover?.id ?? null, expectedPreview: previewHash } },
      () => {setNotice("Export requested. You can leave and come back to download it when it’s ready.");showDownloads();}); }}>{<Download size={18} />}{"Export book"}</button>;
  const directExport = Boolean(header && !currentExport && !reviewNeeded && !blocked && !migrationReviewRequired);
  const headerAction = !collaborator && header && (directExport ? exportButton : <button type="button" className="coral" disabled={cropPending||busy||!!pending} onClick={showDownloads}><Download size={18} />
    {currentExport?.state === "done" ? "Downloads" : currentExport?.state === "pending" || currentExport?.state === "running" ? "Making files" : currentExport?.state === "failed" ? "Export status" : "Review & export"}</button>);
  const readyDownload=currentExport?.state==="done"?<a className="button coral" href={`/api/projects/${project}/exports/${currentExport.id}/book.pdf`}>{downloadFocus&&<Download size={18}/>}Download PDF</a>:null;
  const downloadCover=scene.pages.find(page=>page.label==="Title")??scene.pages.find(page=>page.memory&&page.frames.length);
  const omissionLink="omissions" in data&&typeof data.omissions==="number"&&data.omissions>0?<p><Link href={`/projects/${project}?view=photos&unplaced=1`}>{data.omissions} {data.omissions === 1 ? "photo is" : "photos are"} missing a place or date and won’t print.</Link></p>:null;
  const DownloadDetails=focusedReady?"details":"div";
  function openPageDownloads(){
    const settings=document.getElementById("download-details") as HTMLDetailsElement|null;
    const pages=document.getElementById("current-print-pages") as HTMLDetailsElement|null;
    if(settings)settings.open=true;
    if(pages){pages.open=true;pages.querySelector("summary")?.focus({preventScroll:true});pages.scrollIntoView({block:"nearest"});}
  }
  const output = !collaborator && <section className={`workspace-section form-stack${downloadFocus?" focused-download":""}`} id="export">
        {downloadFocus&&<div className="download-heading">
          {currentExport?.state==="done"&&<span className="download-ready">Ready to download</span>}
          <h1 ref={downloadHeading} tabIndex={-1}>{book.title}</h1>
          {downloadCover&&<div className="download-cover"><PrintPage page={downloadCover} dimensions={{width:scene.width,height:scene.height}} source={asset=>asset.startsWith("map-")?"":`/api/photos/${asset}/thumbnail`}/></div>}
          <small>{scene.pages.length} pages · {bookFormats[book.size].label.split(" · ").at(-1)}{focusedReady&&" · 300 PPI target"}</small>
        </div>}
        {!downloadFocus&&<h2>{"Export book"}</h2>}
        {downloadFocus&&readyDownload}
        {focusedReady&&<>
          <div className="download-quick-actions">
            {currentExport.pageImages&&<a href={`/api/projects/${project}/exports/${currentExport.id}/page-images.zip`}>Page images (.zip)</a>}
            <button className="quiet" type="button" onClick={openPageDownloads}>View pages</button>
          </div>
          <small>Printing is separate. Share the PDF to send a finished copy.</small>
          {omissionLink}
          {warnedPhotos>0&&<small>{warnedPhotos} {warnedPhotos===1?"image":"images"} below 300 PPI after cropping.</small>}
          <button type="button" className="quiet" onClick={returnToBook}>Return to book</button>
        </>}
        <DownloadDetails className="download-details" id={focusedReady?"download-details":undefined}>
        {focusedReady&&<summary>{earlierExports.length?"Print options and earlier downloads":"Print options"}</summary>}
        <p>{bookFormats[book.size].label} · 300 PPI target</p>
        <details ref={downloadOptions} open={undefined}><summary>Download options</summary>
        {estimate && <p>Estimated PDF size at full quality · {pdfSize(estimate.low)} to {pdfSize(estimate.high)}</p>}
        <label>Maximum PDF size (MB)
          <input type="number" min={1} max={10000} step={1} value={pdfLimit} placeholder="No limit" disabled={busy}
            aria-describedby="pdf-limit-help" aria-invalid={Boolean(limitIssue)} onChange={(event) => {
              setPdfLimit(event.currentTarget.value);
              setLimitIssue("");
             }} onBlur={(event) => void savePdfLimit(event.currentTarget.validity.badInput)} onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }} />
        </label>
        <small id="pdf-limit-help">Leave blank for full quality. A limit may reduce photo detail in the book PDF. Print page files stay at full quality.</small>
        {limitIssue && <small role="alert">{limitIssue}</small>}
        </details>
        <p>7book designs and exports your pages. You arrange printing separately.</p>
        {book.size !== "legacy" && <details>
          <summary>Printing with VistaPrint</summary>
          <p>Check that <a href="https://www.vistaprint.com.au/photo-gifts/hardcover-photo-books" target="_blank" rel="noreferrer">VistaPrint Australia’s photo book editor</a> offers your selected size.
            Unzip the page images and upload them as JPEGs. Review the cover, page edges and binding in VistaPrint’s preview. Use the PDF as a proof of your whole book.</p>
          {(interiorCount < 24 || interiorCount > 120) && <p>This book has {interiorCount} interior {interiorCount === 1 ? "page" : "pages"}. VistaPrint advertises 24–120 for hardcover books. Check the page range for your chosen binding.</p>}
        </details>}
        {!focusedReady&&omissionLink}
        {issues.length > 0 && <ul className="preflight">{issues.map((item, index) => <li key={index}>{item}</li>)}</ul>}
        {warnings.length > 0 && <details>
          <summary>{warnedPhotos} {warnedPhotos === 1 ? "image" : "images"} below 300 PPI after cropping</summary>
          <ul className="print-warning-photos">{warnings.map((warning, index) => {
            const photo = data.photos.find((item) => item.id === warning.asset);
            return <li key={warning.page + warning.asset}>
              <Link href={(() => {
                const occurrence = occurrences.byAsset[warning.asset]?.find((item) => item.page === warning.page);
                return occurrence ? occurrenceLink(project, occurrence) : `/projects/${project}?view=photos&photo=${warning.asset}`;
              })()}>
                <img src={"/api/photos/" + warning.asset + "/thumbnail"} alt="" loading="lazy" />
                <span>{`Page ${warning.page} may look soft`} <small>{warning.ppi} PPI</small></span>
              </Link>
              {photo && warnings.findIndex(item => item.asset === warning.asset) === index &&
                <PrintPhotoReplacement asset={warning.asset} project={project} revision={book.revision} />}
            </li>;
          })}</ul>
        </details>}
        {manual && <p>Some selected photos are still waiting for a rating or similarity check.</p>}
        {blocked && !scene.pages.some((page) => page.memory && page.frames.length) && <p>Include at least one memory with a photo to export.</p>}
        {migrationReviewRequired && <p><a href="#book-update-review" onClick={event => { event.preventDefault(); returnToReview(); }}>Review your updated book</a> before exporting new pages. Your earlier downloads are available below.</p>}
        {reviewNeeded && !currentExport && !blocked && !migrationReviewRequired && <label className="check-line"><input type="checkbox" checked={confirmed}
          onChange={(event) => setReview(event.target.checked ? reviewKey : "")} />
          I’ve reviewed the preview and want to export it as shown.</label>}
        {currentExport?.state === "done" ? !downloadFocus&&readyDownload
          : currentExport?.state === "pending" || currentExport?.state === "running" ? <p role="status">Making your files. You can leave and return for your download.</p>
          : currentExport?.state === "failed" && currentExport.issue?.includes("size limit") ? <>
            <p role="status">{currentExport.issue}</p><button type="button" onClick={() => {
              if (downloadOptions.current) {
                downloadOptions.current.open = true;
                downloadOptions.current.querySelector("input")?.focus();
              }
            }}>Change PDF size limit</button>
          </> : currentExport?.state === "failed" ? <button disabled={busy} onClick={() => {
            setExporting(true); void mutate({ type: "book", input: { op: "retryExport", job: currentExport.id } });
          }}>Retry export</button>
          : directExport&&!downloadFocus ? null : exportButton}
        {exporting && error ? <p role="alert">{error}</p> : notice && currentExport?.state !== "done" && <p role="status">{notice}</p>}

        {currentExport && <div><h3>Print files</h3>{exportRows([currentExport])}</div>}
        {earlierExports.length > 0 && <details><summary>Earlier downloads · {earlierExports.length}</summary>{exportRows(earlierExports)}<Link href="/reports?period=all">All downloads in Reports</Link></details>}
        </DownloadDetails>
        {downloadFocus&&!focusedReady&&<button type="button" className="quiet" onClick={returnToBook}>Return to book</button>}
      </section>;
  return <div className="workspace-content">
    <div className="proof-main" hidden={downloadFocus}>
    {header && <div className="proof-workspace-header">{header}{headerAction && <div className="proof-primary">{headerAction}</div>}</div>}
    {migrationReviewRequired && <p className="migration-status" role="status">Your book has been updated. Review the pages, then confirm below.</p>}
    <BookPages scene={scene} requested={requested} memory={memory} project={project} zoom={zoom} collaborator={collaborator}
      visits={data.visits}  settings={settings} memoryRevisions={data.memoryRevisions} onCropPending={setCropPending} keptAssets={data.photos.filter((photo) => photo.pinned).map((photo) => photo.id)}
      onChangeCover={data.coverPhotos.length > 0 ? () => {
        const settings = document.getElementById("book-settings") as HTMLDetailsElement | null;
        const cover = document.getElementById("cover-options") as HTMLDetailsElement | null;
        if (settings) settings.open = true;
        if (cover) { cover.open = true; cover.scrollIntoView({ block: "nearest" }); cover.querySelector("summary")?.focus({ preventScroll: true }); }
      } : undefined} />
    {migrationReview}
    </div>
    <div className={"book-controls proof-controls"}>
      {<>{output}</>}
    </div>
  </div>;
}
