"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check,Download,X } from "lucide-react";
import Link from "next/link";
import {useRouter,useSearchParams} from "next/navigation";
import type { readBook } from "@7book/domain/books";
import { bookFormats, bookSize } from "@7book/book/formats";
import { pdfMegabyte } from "@7book/book/pdf-size";
import { PhotoScore } from "../../PhotoScore";
import { PrintPhotoReplacement } from "./PrintPhotoReplacement";
import { BookPages } from "./BookPages";
import { BookSettingsDialog } from "./BookSettingsDialog";
import { BookUndoNotice,publishSettingsReceipt,clearSettingsReceipt } from "./BookUndoNotice";
import {safeProofReturn,withProofReturn} from "./book-navigation";
import { PhotoStrip } from "./PhotoStrip";
import { bookRevisionEvent,publishBookRevision,useWorkspace,type BookRevisionNotice } from "./workspace-client";
import { bookOccurrences, occurrenceLink,resolveOccurrence } from "@7book/book/occurrences";
import { bookPageCounts } from "@7book/book/page-counts";
import {PrintPage} from "@7book/book/PrintPage";

type Book = NonNullable<Awaited<ReturnType<typeof readBook>>>;
const pdfSize = (bytes: number) => new Intl.NumberFormat("en-AU", { maximumFractionDigits: 1 }).format(bytes / pdfMegabyte) + " MB";


export function BookPreview({ project,actor, book: data, requested, memory, zoom, collaborator, header, migrationReviewRequired, migrationReview }: {
  project: string; actor:string; book: Book; requested?: string; memory?: string; zoom: boolean; collaborator?: boolean; header?: ReactNode; migrationReviewRequired?: boolean; migrationReview?: ReactNode;
}) {
  const { book, scene, cover, issues, warnings, manual, blocked, exports, previewHash } = data;
  const search=useSearchParams();
  const router=useRouter();
  const selectedAsset=search.get("photo");
  const downloadFocus=Boolean(!collaborator&&search.get("download")==="1");
  const downloadReturn=useRef<{url:string;scroll:number;opener:HTMLElement|null}|null>(null);
  const downloadHeading=useRef<HTMLHeadingElement>(null);
  const wasDownloadFocused=useRef(downloadFocus);
  useEffect(()=>{
    if(!collaborator&&window.location.hash==="#export"&&!downloadFocus){
      const url=new URL(window.location.href);url.searchParams.set("download","1");url.hash="";
      window.history.replaceState(null,"",url);
    }
  },[collaborator,downloadFocus]);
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
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [settingsRequests,setSettingsRequests]=useState(0);
  const [reviewLengthOnReturn,setReviewLengthOnReturn]=useState(false);
  useEffect(()=>{
    if(downloadFocus||!reviewLengthOnReturn)return;
    setReviewLengthOnReturn(false);setSettingsRequests(current=>current+1);
  },[downloadFocus,reviewLengthOnReturn]);
  function reviewLength(){
    if(downloadFocus){setReviewLengthOnReturn(true);returnToBook();}
    else setSettingsRequests(current=>current+1);
  }
  const [committedRevision,setCommittedRevision]=useState({project,revision:0});
  const [savingTitle,setSavingTitle]=useState<string|null>(null);
  const awaitingBook=savingTitle===project||committedRevision.project===project&&committedRevision.revision>book.revision;
  useEffect(()=>{
    const waitForRevision=(event:Event)=>{
      const detail=(event as CustomEvent<BookRevisionNotice>).detail;
      if(detail.project!==project)return;
      if("revision" in detail){
        if(detail.actor!==undefined&&detail.actor!==actor)return;
        setCommittedRevision(current=>({project,revision:Math.max(current.project===project?current.revision:0,detail.revision)}));
      }else setSavingTitle(current=>detail.titleSaving?project:current===project?null:current);
    };
    window.addEventListener(bookRevisionEvent,waitForRevision);
    return()=>window.removeEventListener(bookRevisionEvent,waitForRevision);
  },[project,actor]);
  const [coverOpen,setCoverOpen]=useState(false);
  const coverDialog=useRef<HTMLDialogElement>(null);
  const coverOpener=useRef<HTMLElement|null>(null);
  useEffect(()=>{
    const element=coverDialog.current;
    if(!coverOpen||!element)return;
    element.showModal();
    return()=>{element.close();requestAnimationFrame(()=>{if(coverOpener.current?.isConnected)coverOpener.current.focus({preventScroll:true});});};
  },[coverOpen]);
  const currentExport = previewHash ? exports.find((job) => job.previewHash === previewHash) : undefined;
  const focusedReady=downloadFocus&&currentExport?.state==="done";
  const exportRequest = useRef<{ key: string; request: string } | undefined>(undefined);
  const occurrences = useMemo(() => bookOccurrences(scene), [scene]);
  const warnedPhotos = new Set(warnings.map(({ asset }) => asset)).size;
  const [review, setReview] = useState("");
  const reviewNeeded = Boolean(issues.length || warnings.length || manual);
  const reviewKey = JSON.stringify([previewHash, book.revision, cover?.id, issues, warnings, manual]);
  const confirmed = review === reviewKey;
  const [notice, setNotice] = useState("");
  const [downloadPage, setDownloadPage] = useState("1");
  const [pageEdit,setPageEdit]=useState<{op:"cover";asset:string|null;revision:number}|null>(null);
  const [exporting, setExporting] = useState(false);
  const [cropPending, setCropPending] = useState(false);
  const [pdfDraft, setPdfLimit] = useState<string | null>(null);
  const downloadOptions = useRef<HTMLDetailsElement>(null);
  const [limitIssue, setLimitIssue] = useState("");
  const pdfLimit = pdfDraft ?? String(book.pdf_limit_mb ?? "");
  const pdfLimitChanged = pdfLimit.trim() !== String(book.pdf_limit_mb ?? "");
  const { busy, error, mutate } = useWorkspace(project);
  const pending = pageEdit?.revision === book.revision ? pageEdit : null;
  const coverChoice=pending?pending.asset:(data.invalidCover?null:book.cover_asset);
  const counts=bookPageCounts(scene);
  const interiorCount=counts.inside;
  const lengthMismatch=book.length_mode==="custom"&&book.custom_inside_pages!==null&&book.custom_inside_pages!==undefined&&book.custom_inside_pages!==interiorCount;
  const lengthNotice=lengthMismatch?<div className="proof-undo" role="status"><div><strong>{book.custom_inside_pages} requested · {interiorCount} inside pages now</strong><p>Choose the length before exporting new pages.</p></div>
    <button type="button" className="quiet" disabled={busy||awaitingBook||Boolean(pending)||cropPending} onClick={reviewLength}>Review book length</button></div>:null;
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
    if (!await mutate({ type: "book", input: { ...input, x: photo?.focalX, y: photo?.focalY } },()=>{clearSettingsReceipt(project,actor);setCoverOpen(false);})) setPageEdit(null);
  }

  const selectedOccurrence=selectedAsset?resolveOccurrence(occurrences,{asset:selectedAsset,page:Number(search.get("page")??requested),
    role:search.get("role")==="cover"?"cover":search.get("role")==="interior"?"interior":undefined,
    side:search.get("side")==="left"?"left":search.get("side")==="right"?"right":undefined}):undefined;
  const settings=<BookSettingsDialog project={project} data={data} selected={selectedOccurrence} collaborator={collaborator}
    disabled={busy||!!pending||cropPending||awaitingBook||downloadFocus} openRequests={settingsRequests} onOpenChange={setSettingsOpen} onApplied={receipt=>{
      setExporting(false);
      publishBookRevision({project,actor,revision:receipt.revision});
      if(receipt.change)publishSettingsReceipt(project,actor,{change:receipt.change,revision:receipt.revision,selected:receipt.previous});
      const selected=receipt.selected??receipt.previous;
      if(selected){
        const target=new URL(occurrenceLink(project,selected,zoom),window.location.origin);
        if(!receipt.selected&&receipt.page!==undefined){target.searchParams.set("page",String(receipt.page));if(receipt.memory)target.searchParams.set("memory",receipt.memory);}
        window.history.replaceState(history.state?.proofProject===project?{proofProject:project}:null,"",withProofReturn(target.pathname+target.search+target.hash,safeProofReturn(search.get("return"))));
      }
    }}/>;
  const coverPicker=coverOpen&&<dialog ref={coverDialog} className="book-task-dialog" aria-label="Change cover" onCancel={event=>{event.preventDefault();if(!busy)setCoverOpen(false);}}>
    <header className="task-dialog-header"><h2>Change cover</h2><button type="button" className="quiet icon-button" aria-label="Cancel" disabled={busy} onClick={()=>setCoverOpen(false)}><X size={20}/></button></header>
    <p>Choose a cover photo or let 7book choose automatically.</p>
    <PhotoStrip compact>
      <button type="button" className="quiet" aria-pressed={!coverChoice} disabled={busy||!!pending} onClick={()=>void chooseCover()}>Automatic</button>
      {data.coverPhotos.map((photo,index)=><button key={photo.id} type="button" className="suggestion-photo cover-option"
        aria-label={"Use "+(data.stories.find(story=>story.id===photo.memory)?.title??"book")+" photo "+(index+1)}
        aria-pressed={coverChoice===photo.id} disabled={busy||!!pending} onClick={()=>void chooseCover(photo)}>
        <img src={collaborator?`/api/projects/${project}/shared-photo/${photo.id}`:`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy"/><PhotoScore score={photo.score}/>
      </button>)}
    </PhotoStrip>
    {error&&<p role="alert">{error}</p>}
  </dialog>;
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
  const exportButton = <button className={"coral"} disabled={busy || !!pending || cropPending || settingsOpen || coverOpen || awaitingBook || pdfLimitChanged || Boolean(limitIssue) || blocked || lengthMismatch || migrationReviewRequired || (reviewNeeded && !confirmed)}
    onClick={() => { setExporting(true);
      if (exportRequest.current?.key !== reviewKey) exportRequest.current = { key: reviewKey, request: crypto.randomUUID() };
      void mutate({ type: "book", input: { op: "export", revision: book.revision, request: exportRequest.current.request,
        manualReview: confirmed, acceptResolution: confirmed, expectedCover: cover?.id ?? null, expectedPreview: previewHash } },
      () => {setNotice("Export requested. You can leave and come back to download it when it’s ready.");showDownloads();}); }}>{<Download size={18} />}{"Export book"}</button>;
  const directExport = Boolean(header && !currentExport && !reviewNeeded && !blocked && !lengthMismatch && !migrationReviewRequired);
  const headerAction = !collaborator && header && (directExport ? exportButton : <button type="button" className="coral" disabled={cropPending||settingsOpen||coverOpen||awaitingBook||busy||!!pending} onClick={showDownloads}><Download size={18} />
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
          {currentExport?.state==="done"&&<span className="download-ready"><Check size={16} aria-hidden="true"/>Ready to download</span>}
          <h1 ref={downloadHeading} tabIndex={-1}>{book.title}</h1>
          {downloadCover&&<div className="download-cover"><PrintPage page={downloadCover} dimensions={{width:scene.width,height:scene.height}} source={asset=>asset.startsWith("map-")?"":`/api/photos/${asset}/thumbnail`}/></div>}
          <small>{counts.inside} inside {counts.inside===1?"page":"pages"}{counts.inside!==counts.exported?` · ${counts.exported} PDF pages`:""} · {bookFormats[book.size].label.split(" · ").at(-1)}{focusedReady&&<> · <time suppressHydrationWarning dateTime={currentExport.created_at.toISOString()}>Made {new Intl.DateTimeFormat("en-AU", {dateStyle:"medium"}).format(currentExport.created_at)}</time></>}</small>
        </div>}
        {!downloadFocus&&<h2>{"Export book"}</h2>}
        {lengthNotice}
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
    {lengthNotice}
    {migrationReviewRequired && <p className="migration-status" role="status">Your book has been updated. Review the pages, then confirm below.</p>}
    <BookPages actor={actor} scene={scene} requested={requested} memory={memory} project={project} zoom={zoom} collaborator={collaborator}
      visits={data.visits} settingsPending={awaitingBook} photoSequence={data.photoSequence} settings={settings} settingsUndo={<BookUndoNotice project={project} actor={actor} revision={book.revision} proof/>} onPrintOptions={collaborator?undefined:showDownloads} memoryRevisions={data.memoryRevisions} onCropPending={setCropPending} keptAssets={data.photos.filter((photo) => photo.pinned).map((photo) => photo.id)}
      onChangeCover={data.coverPhotos.length > 0 ? () => {coverOpener.current=document.activeElement instanceof HTMLElement?document.activeElement:null;setCoverOpen(true);} : undefined} />
    {coverPicker}
    {migrationReview}
    </div>
    {downloadFocus&&<div className="book-controls proof-controls">{output}</div>}
  </div>;
}
