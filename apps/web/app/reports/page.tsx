import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { BookError, id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { assessmentModel, loadAssessmentPrice } from "@7book/domain/assessment-cost";
import { getCreditBalance, hosted } from "@7book/domain/credits";
import { z } from "zod";
import { ReportPeriod } from "./ReportPeriod";
import { readDownloadReport, readProcessingReport, reportBounds, reportingPeriods } from "@7book/domain/processing-report";
import { bookFormats, bookSize } from "@7book/book/formats";
import { pool } from "@7book/db";
import { readUploadReview, readUploadReviews, type UploadQuote } from "@7book/domain/upload-review";
import { UploadBatchProgress } from "../UploadBatchProgress";
import { RefreshWhilePending } from "../RefreshWhilePending";
import { approveBatch, continuePartialUpload, discardBatch, recalculateCosts, savePrice } from "./actions";
import "./reports.css";
import { listContextReceipts,contextHistoryPage,contextHistoryPageSize } from "@7book/domain/account-context-import";
import { contextLabel } from "@7book/contracts/takeout";
import { readPhotoUploadReceipt, readPhotoUploadSummaries } from "@7book/domain/upload-receipt";
import { ArrowLeft, ChevronRight, FileImage, FileText } from "lucide-react";
import { ReceiptModal, UploadReceiptLink } from "./ReceiptModal";
import { ScopedGalleryLink } from "../ScopedGalleryLink";
import {serviceReturn} from "../service-return";

const number = new Intl.NumberFormat("en-AU");
const shortDate = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const calendarDate = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeZone: "UTC" });
const money = (cost: number, currency: string) => new Intl.NumberFormat("en-AU", {
  style: "currency", currency, currencyDisplay: "code", maximumFractionDigits: cost > 0 && cost < 1 ? 6 : 2,
}).format(cost);
const plural = (count: number, word: string) => number.format(count) + " " + word + (count === 1 ? "" : "s");
function quoteCost(quote: UploadQuote) {
  if (quote.credits !== null) return plural(quote.credits, "credit");
  if (quote.cost !== null && quote.rate) return money(quote.cost, quote.rate.currency);
  return quote.toProcess === 0 ? "No processing cost" : "Add your model’s prices";
}

export default async function Reports({ searchParams }: { searchParams: Promise<{ batch?: string; period?: string; from?: string; through?: string; notice?: string; uploads?: string; downloads?: string;imports?:string;return?:string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  const safeReturn=serviceReturn(query.return,"");
  const helpReturn=safeReturn.startsWith("/help?")||safeReturn==="/help"||safeReturn.startsWith("/help#")?safeReturn:undefined;
  const period = z.enum(reportingPeriods).safeParse(query.period).data ?? "month";
  const from = z.iso.date().safeParse(query.from).data;
  const through = z.iso.date().safeParse(query.through).data;
  const invalidDates = period === "custom" && (!from || !through || from > through);
  const operator = !hosted && user.is_owner;
  const range = invalidDates ? null : await reportBounds(period, user.timezone, from, through);
  const periodQuery = new URLSearchParams({ period, ...(from ? { from } : {}), ...(through ? { through } : {}),...(helpReturn?{return:helpReturn}:{}) });
  const contextPage=contextHistoryPage(query.imports);
  const contextReceipts=range?await listContextReceipts(user.id,range,(contextPage-1)*contextHistoryPageSize,contextHistoryPageSize+1):[];
  const uploadPage = query.uploads && /^[1-9]\d{0,4}$/u.test(query.uploads) ? Number(query.uploads) : 1;
  const pageSize = 25;
  const batch = query.batch ? id.safeParse(query.batch).data : undefined;
  if (query.batch && !batch) notFound();
  const downloadPage = Math.max(1, Math.min(10000, Number.parseInt(query.downloads ?? "1", 10) || 1));
  function reportPath(changes:Record<string,string|null>={}){
    const params=new URLSearchParams(periodQuery);
    for(const [name,page] of [["uploads",uploadPage],["downloads",downloadPage],["imports",contextPage]] as const)if(page>1)params.set(name,String(page));
    for(const [name,value] of Object.entries(changes)){if(value===null||value==="1")params.delete(name);else params.set(name,value);}
    return "/reports?"+params;
  }
  const contextReportPath=(page:number)=>reportPath({imports:String(page)});
  const [rows, batches, price, review, balance, downloads] = await Promise.all([
    invalidDates ? [] : readProcessingReport(user.id, period, user.timezone, from, through), invalidDates ? [] : readUploadReviews(user.id, (uploadPage - 1) * pageSize, pageSize + 1, undefined, range ?? undefined,false,undefined,true), loadAssessmentPrice(user.id),
    batch ? readUploadReview(user.id, batch,{history:true}).catch((error: unknown) => {
      if (error instanceof BookError && error.status === 404) notFound();
      throw error;
    }) : null,
    hosted ? getCreditBalance(user.id) : null,
    range ? readDownloadReport(user.id, range, (downloadPage - 1) * 25) : [],
  ]);
  const completedReceipt=review&&batch&&(review.entry.archived||!review.quote&&!review.entry.preparing&&!review.progress?.processing?.active&&!review.entry.awaitingFiles)
    ? await readPhotoUploadReceipt(user.id,batch) : null;
  const summaries=await readPhotoUploadSummaries(user.id,batches.slice(0,pageSize).map(entry=>entry.id));
  const photoReceiptPath=batch?reportPath({batch}):undefined;
  const timestamp = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: user.timezone });
  const totals = new Map<string, number>();
  const spendKey = ({ currency, actual }: { currency: string; actual: boolean }) => currency + (actual ? " reported" : " estimated");
  for (const row of rows) for (const spend of row.spend) {
    const key = spendKey(spend);
    totals.set(key, (totals.get(key) ?? 0) + spend.cost);
  }
  const tokenTotal = rows.reduce((sum, row) => sum + row.input + row.output, 0);
  const elapsed = rows.reduce((sum, row) => sum + row.elapsed, 0);
  const assessments = rows.reduce((sum, row) => sum + row.runs, 0);
  const credits = rows.reduce((sum, row) => sum + row.credits, 0);
  const unpriced = rows.reduce((sum, row) => sum + row.unpriced, 0);
  const chart = [{ label: hosted ? "Credits used" : "Photos processed", values: rows.map(row=>hosted?row.credits:row.photos) }];
  const processed=rows.reduce((sum,row)=>sum+row.photos,0);
  const costSummary=[...totals].map(([key,cost])=>money(cost,key.split(" ")[0])+" "+key.split(" ")[1]).join(" · ");
  const contextPeriod=period==="custom"&&from&&through
    ? `${calendarDate.format(new Date(from+"T12:00:00Z"))} – ${calendarDate.format(new Date(through+"T12:00:00Z"))}`
    : ({today:"Today",week:"This week",month:"This month",year:"This year",all:"All time",custom:"Custom dates"} as const)[period];
  const contextHistory = range&&(contextReceipts.length>0||contextPage>1)&&<section id="report-context-history" className="workspace-section report-context-card"><div className="section-heading"><div><h2>Place details</h2>{contextPage>1&&<small>{contextPeriod}</small>}</div><Link href={`/place-details?manage=1&imports=${contextPage}&return=${encodeURIComponent(contextReportPath(contextPage))}`}>Manage sources</Link></div>
    <ul className="report-uploads">{contextReceipts.slice(0,contextHistoryPageSize).map((receipt,index)=>{
      const source=receipt.products.map(product=>contextLabel[product.product]).join(", ")||"Place details";
      const sameSource=contextReceipts.filter(other=>other.products.map(product=>contextLabel[product.product]).join(", ")===receipt.products.map(product=>contextLabel[product.product]).join(", ")&&timestamp.format(new Date(other.createdAt))===timestamp.format(new Date(receipt.createdAt))).length>1;
      const granted=new Set(receipt.result?.sources.flatMap(item=>item.sourceId?[item.sourceId]:[])).size;
      const savedStatus=granted>0&&receipt.activeSources?.length===0?"Removed":granted>(receipt.activeSources?.length??granted)?"Some details removed":"Saved details";
      const anchor=`context-receipt-${receipt.id}`;
      return <li key={receipt.id}><Link id={anchor} className="report-row" href={`/place-details?receipt=${receipt.id}&return=${encodeURIComponent(`${contextReportPath(contextPage)}#${anchor}`)}`}>
        <span className="report-thumb"><FileText size={23} aria-hidden="true"/></span><span className="report-row-main"><strong>{source}</strong><time dateTime={receipt.createdAt}>{timestamp.format(new Date(receipt.createdAt))}</time>{sameSource&&<small>{receipt.files[0]?.name&&`${receipt.files[0].name} · `}Import {(contextPage-1)*contextHistoryPageSize+index+1}</small>}</span>
        <span className="report-row-status"><strong>0 credits</strong><small>{receipt.state==="confirmed"||receipt.checking?"View progress":receipt.state==="active"?savedStatus:receipt.state==="inspecting"?"Continue import":"Import details"}</small></span><ChevronRight size={18} aria-hidden="true"/>
      </Link></li>;
    })}</ul>
    {(contextPage>1||contextReceipts.length>contextHistoryPageSize)&&<nav className="photo-actions" aria-label="Place detail report pages"><span>Page {contextPage}</span>{contextPage>1&&<Link href={`${contextReportPath(contextPage-1)}#report-context-history`}>Newer imports</Link>}{contextReceipts.length>contextHistoryPageSize&&<Link href={`${contextReportPath(contextPage+1)}#report-context-history`}>Older imports</Link>}</nav>}
  </section>;
  return <section className={`workspace-content reports-page${" report-cards"}`}>
    <header className="section-heading report-heading"><div className="report-heading-title"><Link className="back-link" href={helpReturn??"/"}><ArrowLeft size={16} aria-hidden="true"/>{helpReturn?"Back to Help":"Back"}</Link><h1 id="reports-heading" tabIndex={-1}>Reports</h1></div><ReportPeriod key={period} period={period} from={from} through={through} returnPath={helpReturn} /></header>
    {<div className="report-overview">
      <section className="report-balance"><small>{hosted?"Credits available":"Processing costs"}</small><h2>{hosted&&balance?plural(balance.available,"credit")+" left":costSummary||"No priced assessments"}</h2>
        <p>{hosted?<Link href="/billing">View credits</Link>:unpriced?plural(unpriced,"assessment")+" without a price":"Costs for the selected period."}</p></section>
      <section className="workspace-section report-summary"><small>Processing</small><h2>{plural(processed,"photo")}{hosted&&` · ${plural(credits,"credit")}`}</h2>
        <p>{plural(assessments,"completed assessment")}</p></section>
    </div>}
    {completedReceipt&&photoReceiptPath&&review&&<ReceiptModal owner={user.id} key={completedReceipt.id} closePath={reportPath()} batch={completedReceipt.id}>
      <div className="receipt-identity">{completedReceipt.representative&&<img src={`/api/photos/${completedReceipt.representative}/thumbnail`} alt="Photo from this upload"/>}
        <div><strong>{completedReceipt.title}</strong>{review.entry.name.join(", ")!==completedReceipt.title&&review.entry.name.some(name=>/\.zip$/iu.test(name))&&<small>{review.entry.name.join(", ")}</small>}<time dateTime={completedReceipt.created_at.toISOString()}>{timestamp.format(completedReceipt.created_at)}</time></div></div>
      <dl className="receipt-totals">
        <div><dt>Photos in this upload</dt><dd>{number.format(completedReceipt.recordedPhotos)}</dd></div>
        {completedReceipt.recordedPhotos!==completedReceipt.photos&&<div><dt>Still available</dt><dd>{number.format(completedReceipt.photos)}</dd></div>}
        <div><dt>Assessed for this upload</dt><dd>{number.format(completedReceipt.assessed)}</dd></div>
        <div><dt>Already assessed</dt><dd>{number.format(completedReceipt.alreadyAssessed)}</dd></div>
        {review.entry.failed>0&&<div><dt>Files that failed</dt><dd>{review.entry.failed}</dd></div>}
        <div><dt>{hosted?"Credits charged":"Assessment cost"}</dt><dd>{hosted ? plural(completedReceipt.credits,"credit") :
          completedReceipt.costs.length?completedReceipt.costs.map(cost=>money(cost.cost,cost.currency)+" "+(cost.actual?"reported":"estimated")).join(" · "):
          completedReceipt.assessed?"Price unavailable":"No new assessment charge"}</dd></div>
      </dl>
      {!hosted&&completedReceipt.unpriced>0&&<p>{plural(completedReceipt.unpriced,"assessment")} without a recorded price.</p>}
      {review.entry.canceled&&<p>This upload was canceled.</p>}
      {review.entry.archived&&<><p>The source book is archived. You can still view this upload’s history and available photos.</p>
        {review.entry.expectedFiles!==null&&<p>{Math.min(review.entry.receivedFiles,review.entry.expectedFiles)} of {review.entry.expectedFiles} selected files received.</p>}
        {review.entry.reviewPending&&!review.entry.canceled&&<p>Processing approval is pending. Restore the source book to review it.</p>}
        {review.progress?.scan?.active&&<p>{review.progress.scan.checked} of {review.progress.scan.total} files checked.</p>}
        {review.progress?.processing?.active&&<p>{review.progress.processing.done} of {review.progress.processing.total} photos processed. Previously approved processing is still running.</p>}
      </>}
      {(completedReceipt.books.length>0||completedReceipt.photos>0)&&<div className="receipt-actions">
        {completedReceipt.books.length===1&&<Link className={`button ${completedReceipt.photos>0?"quiet":"coral"}`} href={`/projects/${completedReceipt.books[0].id}?${new URLSearchParams({view:"book",return:photoReceiptPath})}`}>View book</Link>}
        {completedReceipt.books.length>1&&<details><summary>View book ({completedReceipt.books.length})</summary><ul className="receipt-books">{completedReceipt.books.map(book=><li key={book.id}><Link href={`/projects/${book.id}?${new URLSearchParams({view:"book",return:photoReceiptPath})}`}>{book.title}</Link></li>)}</ul></details>}
        {completedReceipt.photos>0&&<ScopedGalleryLink owner={user.id} className="button coral receipt-photos-link" href={`/photos?${new URLSearchParams({batch:completedReceipt.id,return:photoReceiptPath})}`}>View {plural(completedReceipt.photos,"photo")}</ScopedGalleryLink>}
      </div>}
      {review.history.length>0&&<details><summary>Approved estimates</summary><ul>{review.history.map(({approved_at,quote})=><li key={approved_at.toISOString()}>{timestamp.format(approved_at)} · {quoteCost(quote)} · {plural(quote.toProcess,"photo")} to process</li>)}</ul></details>}
    </ReceiptModal>}
    {review && batch && !completedReceipt && <section className="workspace-section report-review" aria-labelledby="review-upload">
      <Link href="/photos">← Photo library</Link>
      <h2 id="review-upload">{review.entry.name.join(", ") || "Upload details"}</h2>
      <p><time dateTime={review.entry.created_at.toISOString()}>{timestamp.format(review.entry.created_at)}</time></p>
      {query.notice === "changed" && <p role="alert">The estimate changed. Check the latest amount before approving.</p>}
      {query.notice === "approved" && <p role="status">Upload approved. Your photos will appear as they’re prepared.</p>}
      {query.notice === "discarded" && <p role="status">Processing declined for the items in this estimate.</p>}
      {review.entry.failed > 0 && <p role="status">{plural(review.entry.failed, "file")} had no readable supported photos. Add the photos or a different ZIP to try again.</p>}
      {review.entry.canceled && <p>This upload was canceled.</p>}
      <UploadBatchProgress progress={review.progress} pending={review.quote ? 1 : 0} detail />
      {review.entry.expectedFiles !== null && <p>{Math.min(review.entry.receivedFiles, review.entry.expectedFiles)} of {review.entry.expectedFiles} selected files received.</p>}
      {review.entry.expectedFiles !== null && review.entry.receivedFiles > 0 && review.entry.receivedFiles < review.entry.expectedFiles && !review.entry.activeFiles && !review.entry.canceled && <form action={continuePartialUpload}><input type="hidden" name="reportPath" value={photoReceiptPath??reportPath()}/>
        <input type="hidden" name="batch" value={batch} /><button type="submit" className="quiet">Continue with received files</button></form>}
      {review.entry.preparing && !review.quote && !review.progress?.scan && !review.progress?.files.some((file) => file.state === "pending") && <p role="status">Waiting to check files.</p>}
      <RefreshWhilePending pending={Boolean(review.entry.preparing || review.progress?.processing?.active)} timeout={0} />
      {review.quote && <>
        <h3>Review processing</h3>
        {review.quote.files > 0 && <p>{plural(review.quote.photos, "photo")} across {plural(review.quote.files, "file")} · {plural(review.quote.duplicates, "exact duplicate")}</p>}
        {review.quote.paused > 0 && <p>The assessment configuration changed. {plural(review.quote.paused, "photo")} in this upload need a new estimate before assessment resumes.</p>}
        {review.quote.fileNames.length > 0 && <details><summary>Uploaded files</summary><ul>
          {review.quote.fileNames.slice(0, 20).map((name, index) => <li key={index}>{name}</li>)}
          {review.quote.fileNames.length > 20 && <li>{review.quote.fileNames.length - 20} more files</li>}
        </ul></details>}
        <p>{!hosted && !review.quote.rate && review.quote.toProcess > 0
          ? <>{plural(review.quote.toProcess, "photo")} to process. {operator ? "Add model prices to calculate the estimate." : "The processing estimate is currently unavailable."}</>
          : <><strong>{quoteCost(review.quote)}</strong> estimated for {plural(review.quote.toProcess, "photo")} to process.</>}</p>
        {balance && <p>{plural(balance.available, "credit")} available. {review.quote.toProcess > balance.available && <>
          Photos will wait when the available credits run out. <Link href="/billing">View credits</Link>.
        </>}</p>}
        {review.quote.files > 0 && <p>This estimate covers the files checked so far. Any files received later need their own approval.
          Exact duplicates reuse existing library photos.</p>}
        {process.env.AI_PRIVACY_MODE === "external" && review.quote.toProcess > 0 &&
          <p>Photo assessment may send photos to an external service.</p>}
        <div className="photo-actions">
          {review.key && (hosted || review.quote.rate || review.quote.toProcess === 0)
            ? <form action={approveBatch}><input type="hidden" name="reportPath" value={photoReceiptPath??reportPath()}/><input type="hidden" name="batch" value={batch} />
              <input type="hidden" name="quote" value={review.key} />
              <button type="submit" className="primary">Approve processing</button></form>
          : operator ? <a href="#assessment-prices">Add model prices to continue</a> : <p>The estimate is unavailable. Contact the service owner.</p>}
          <Link href="/photos">Review later</Link>
        </div>
        {review.key && <details>
          <summary>Reject processing</summary>
          {review.quote.files > 0 && <p>Discard {plural(review.quote.files, "file")}? You’ll need to upload those files again to process them.</p>}
          {review.quote.paused > 0 && <p>Stop the pending assessment of {plural(review.quote.paused, "photo")}.</p>}
          <form action={discardBatch}><input type="hidden" name="reportPath" value={photoReceiptPath??reportPath()}/><input type="hidden" name="batch" value={batch} /><input type="hidden" name="quote" value={review.key} />
            <button className="quiet" type="submit">Confirm rejection</button></form>
        </details>}
      </>}
      {review.history.length > 0 && <div><h3>Approved estimates</h3><ul>
        {review.history.map(({ approved_at, quote }) => <li key={approved_at.toISOString()}>
          {timestamp.format(approved_at)} · {quoteCost(quote)} · {plural(quote.toProcess, "photo")} to process · {plural(quote.duplicates, "exact duplicate")}
        </li>)}
      </ul></div>}
    </section>}
    {query.notice === "recalculated" && <p role="status">Historical estimates recalculated using saved prices. Available token counts and timing were reused.</p>}
    {operator && <details className="workspace-section report-rates" id="assessment-prices" open={Boolean(review?.quote && !price) || query.notice === "price"}>
      <summary>Photo assessment prices</summary>
      {query.notice === "price" && <p role="alert">Check the prices for the current assessment model and save again.</p>}
      <p>Enter your prices per million tokens for <strong title={assessmentModel}>{assessmentModel.split("@")[0]}</strong>. Use zero if assessment is free.</p>
      <form action={savePrice} className="photo-actions"><input type="hidden" name="reportPath" value={photoReceiptPath??reportPath()}/>
        <input type="hidden" name="batch" value={batch ?? ""} /><input type="hidden" name="model" value={assessmentModel} />
        <label>Currency<select name="currency" defaultValue={price?.currency ?? "AUD"}>
          {["AUD", "USD", "EUR", "GBP", "NZD", "CAD"].map((value) => <option key={value}>{value}</option>)}
        </select></label>
        <label>Input price<input name="input" type="number" min="0" max="1000000" step="any" required defaultValue={price?.inputRate} /></label>
        <label>Output price<input name="output" type="number" min="0" max="1000000" step="any" required defaultValue={price?.outputRate} /></label>
        <button className="quiet" type="submit">Save prices</button>
      </form>
      {price && <form action={recalculateCosts}><input type="hidden" name="reportPath" value={photoReceiptPath??reportPath()}/>
        <p>Estimate earlier assessments for this model using its saved prices and available usage.</p>
        <button className="quiet" type="submit">Recalculate historical costs</button>
      </form>}
    </details>}
    {contextPage>1&&contextHistory}
    {<section className={`workspace-section report-upload-card${!batches.length?" report-empty":""}`}>
      <h2>Uploads</h2>
      {!batches.length&&<p>No photo uploads in this period.</p>}
      <RefreshWhilePending pending={Boolean(batches.some(entry=>!entry.canceled&&(!entry.archived&&entry.preparing||entry.progress?.processing?.active||entry.progress?.scan?.active||entry.activeFiles>0)))} timeout={0} />
      <ul className="report-uploads">{batches.slice(0, pageSize).map(entry=>{
        const summary=summaries.get(entry.id);
        const active=Boolean(!entry.canceled&&(!entry.archived&&entry.preparing||entry.progress?.processing?.active||entry.progress?.scan?.active||entry.activeFiles>0));
        const action=entry.archived?"Archived upload details":entry.canceled?"Canceled upload":entry.pending?"Review processing":active?"View progress":entry.failed?"View upload issue":"Upload details";
        const cost=summary?(hosted?plural(summary.credits,"credit"):summary.costs.map(cost=>`${money(cost.cost,cost.currency)} ${cost.actual?"reported":"estimated"}`).join(" · ")||
          (summary.assessed?"Price unavailable":"No new charge")):undefined;
        const title=summary?.title??entry.name;
        const archiveName=entry.name!==title&&/\.zip(?:,|$)/iu.test(entry.name)?entry.name:undefined;
        return <li key={entry.id}>
          <UploadReceiptLink owner={user.id} batch={entry.id} href={reportPath({batch:entry.id})}>
            <span className="report-thumb">{summary?.representative?<img src={`/api/photos/${summary.representative}/thumbnail`} alt="" loading="lazy"/>:<FileImage size={23} aria-hidden="true"/>}</span>
            <span className="report-row-main"><strong>{title}</strong>{archiveName&&<small>{archiveName}</small>}<time dateTime={entry.created_at.toISOString()}>{timestamp.format(entry.created_at)}</time>
              <small>{summary&&summary.recordedPhotos>0?plural(summary.recordedPhotos,"photo"):entry.receivedFiles>0?plural(entry.receivedFiles,"received file"):"No photos received"}{summary&&summary.recordedPhotos!==summary.photos?` · ${plural(summary.photos,"photo")} available`:""}</small></span>
            <span className="report-row-status"><strong>{entry.pending&&!entry.archived?"Review estimate":cost??""}</strong>{active&&cost&&!entry.pending&&<small>So far</small>}<small>{action}</small>{entry.archived&&entry.pending>0&&!entry.canceled&&<small>Approval pending</small>}{entry.archived&&entry.missingFiles>0&&!entry.canceled&&<small>{entry.receivedFiles} of {entry.expectedFiles} files received</small>}{!hosted&&Boolean(summary?.unpriced)&&<small>Some prices unavailable</small>}</span><ChevronRight size={18} aria-hidden="true"/>
          </UploadReceiptLink>
          {active&&<UploadBatchProgress progress={entry.progress} pending={entry.archived?0:entry.pending}/>}
        </li>;
      })}</ul>
      {(uploadPage > 1 || batches.length > pageSize) && <nav className="photo-actions" aria-label="Upload report pages"><span>Page {uploadPage}</span>
        {uploadPage > 1 && <Link className="quiet" href={reportPath({uploads:String(uploadPage-1)})}>Newer uploads</Link>}
        {batches.length > pageSize && <Link className="quiet" href={reportPath({uploads:String(uploadPage+1)})}>Older uploads</Link>}
      </nav>}
    </section>}
    {(rows.length>0||invalidDates)&&<section className="workspace-section report-processing-card">
      <div className="section-heading"><h2>{hosted?"Credits by day":"Photo processing by day"}</h2>

      </div>
      {invalidDates && <p role="status">Choose a start and end date in order.</p>}
      {chart.map((series) => {
        const maximum = series.values.reduce((max, value) => Math.max(max, value), 0);
        return maximum > 0 && <figure key={series.label} className="usage-chart">
          <figcaption>{series.label}</figcaption>
          {rows.length<=14?<div className="daily-usage" aria-hidden="true">{series.values.map((value,index)=><div key={rows[index].day}>
            <div><span>{shortDate.format(new Date(rows[index].day))}</span><strong>{plural(value,hosted?"credit":"photo")}</strong></div>
            <span className="daily-usage-track"><span style={{width:`${value/maximum*100}%`}}/></span></div>)}</div>:<>
          <div className="usage-bars" aria-hidden="true">{series.values.map((value, index) =>
            <span key={rows[index].day} style={{ height: value ? Math.max(3, value / maximum * 100) + "%" : "0" }} />)}</div>
          <div aria-hidden="true">{shortDate.format(new Date(rows[0].day))}<span>{shortDate.format(new Date(rows.at(-1)!.day))}</span></div>
          </>}
        </figure>;
      })}
      <details><summary>Daily figures</summary>
      <p>{plural(assessments, "completed assessment")} in this period{hosted ? " · " + plural(credits, "credit") + " used" : ""}.</p>
      {operator && (tokenTotal > 0 || elapsed > 0) && <p>{plural(tokenTotal, "recorded token")} · {number.format(elapsed)} ms of processing time</p>}
      {!hosted && <p>{[...totals].map(([key, cost]) => {
        const [currency, source] = key.split(" ");
        return money(cost, currency) + " " + source;
      }).join(" · ") || "No priced assessments"}.
        {unpriced > 0 && ` ${plural(unpriced, "assessment")} without a price.`}</p>}
      <table className="usage-table"><thead><tr>
        <th>Date</th><th>Photos</th><th>Assessments</th>
        <th aria-label={hosted ? "Credits used" : "Cost"}>{hosted ? "Credits" : "Cost"}</th>
      </tr></thead><tbody>{[...rows].reverse().map((row) => <tr key={row.day}>
        <th scope="row"><time dateTime={row.day}>{shortDate.format(new Date(row.day))}</time></th><td>{row.photos}</td><td>{row.runs}</td>
        <td>{hosted ? row.credits : row.spend.length ? row.spend.map((entry) =>
          <span key={spendKey(entry)} className="usage-table-cost">{money(entry.cost, entry.currency)} {entry.actual ? "reported" : "estimated"}</span>) : "—"}</td>
      </tr>)}</tbody></table>
      {!hosted && <p>Costs cover completed photo assessments. {operator ? "Reported costs come from the processing service. Estimates use saved rates and the best available token counts." : "Reported amounts reflect available processing receipts. Estimated amounts use your approved rates."}</p>}
      </details>
    </section>}
    {<section className={`workspace-section${!downloads.length?" report-empty":""}`}><h2>Downloads</h2>
      {!downloads.length ? <p>No exports in this period.</p> : <ul className="report-uploads report-downloads">{downloads.slice(0,25).map(job=>{
        const ready=job.state==="done"&&job.expires_at>new Date();
        const state=ready?"Ready":job.state==="done"?"Expired":job.state==="failed"?"Could not finish":"Making files";
        const identity=<><span className="report-thumb"><FileText size={23} aria-hidden="true"/></span><span className="report-row-main"><strong>{job.title}</strong><time dateTime={job.created_at.toISOString()}>{timestamp.format(job.created_at)} · Revision {job.revision}</time><small>{bookFormats[bookSize(job.size)].label}{job.pages?` · ${plural(job.pages,"page")}`:""}</small></span><span className="report-row-status"><strong>{state}</strong></span></>;
        return <li key={job.id}>{ready?<details className="report-download"><summary className="report-row">{identity}<ChevronRight size={18} aria-hidden="true"/></summary><div className="photo-actions report-download-actions"><a className="quiet button" href={`/api/projects/${job.project}/exports/${job.id}/book.pdf`}>Download PDF</a><a href={`/api/projects/${job.project}/exports/${job.id}/${job.pageImages?"page-images.zip":"pages.zip"}`}>Print files</a></div></details>:<div className="report-row">{identity}</div>}</li>;
      })}</ul>}
      {(downloadPage > 1 || downloads.length > 25) && <nav className="photo-actions" aria-label="Download report pages">
        <span>Page {downloadPage}</span>
        {downloadPage > 1 && <Link href={reportPath({downloads:String(downloadPage-1)})}>Newer downloads</Link>}
        {downloads.length > 25 && <Link href={reportPath({downloads:String(downloadPage+1)})}>Older downloads</Link>}
      </nav>}
    </section>}
    {contextPage===1&&contextHistory}
  </section>;
}
