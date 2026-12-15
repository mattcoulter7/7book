import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { BookError, id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { assessmentModel, loadAssessmentPrice } from "@7book/domain/assessment-cost";
import { getCreditBalance, hosted } from "@7book/domain/credits";
import { readProcessingReport } from "@7book/domain/processing-report";
import { readUploadReview, readUploadReviews, type UploadQuote } from "@7book/domain/upload-review";
import { RefreshWhilePending } from "../RefreshWhilePending";
import { approveBatch, discardBatch, savePrice } from "./actions";
import "./reports.css";

const number = new Intl.NumberFormat("en-AU");
const shortDate = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const money = (cost: number, currency: string) => new Intl.NumberFormat("en-AU", {
  style: "currency", currency, currencyDisplay: "code", maximumFractionDigits: cost > 0 && cost < 1 ? 6 : 2,
}).format(cost);
const plural = (count: number, word: string) => number.format(count) + " " + word + (count === 1 ? "" : "s");
function quoteCost(quote: UploadQuote) {
  if (quote.credits !== null) return plural(quote.credits, "credit");
  if (quote.cost !== null && quote.rate) return money(quote.cost, quote.rate.currency);
  return quote.toProcess === 0 ? "No processing cost" : "Add your model’s prices";
}

export default async function Reports({ searchParams }: { searchParams: Promise<{ batch?: string; days?: string; notice?: string; uploads?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  const period = query.days === "7" ? 7 : query.days === "90" ? 90 : 30;
  const uploadPage = query.uploads && /^[1-9]\d{0,4}$/u.test(query.uploads) ? Number(query.uploads) : 1;
  const pageSize = 25;
  const batch = query.batch ? id.safeParse(query.batch).data : undefined;
  if (query.batch && !batch) notFound();
  const [rows, batches, price, review, balance] = await Promise.all([
    readProcessingReport(user.id, period, user.timezone), readUploadReviews(user.id, (uploadPage - 1) * pageSize, pageSize + 1), loadAssessmentPrice(user.id),
    batch ? readUploadReview(user.id, batch).catch((error: unknown) => {
      if (error instanceof BookError && error.status === 404) notFound();
      throw error;
    }) : null,
    hosted && batch ? getCreditBalance(user.id) : null,
  ]);
  const timestamp = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: user.timezone });
  const totals = new Map<string, number>();
  for (const row of rows) for (const spend of row.spend) totals.set(spend.currency, (totals.get(spend.currency) ?? 0) + spend.cost);
  const assessments = rows.reduce((sum, row) => sum + row.runs, 0);
  const credits = rows.reduce((sum, row) => sum + row.credits, 0);
  const unpriced = rows.reduce((sum, row) => sum + row.unpriced, 0);
  const currencies = [...totals.keys()];
  const chart = [{ label: "Photos processed", values: rows.map((row) => row.photos) },
    ...(hosted ? [{ label: "Credits used", values: rows.map((row) => row.credits) }]
      : currencies.map((currency) => ({ label: "Estimated cost · " + currency,
        values: rows.map((row) => row.spend.find((entry) => entry.currency === currency)?.cost ?? 0) })))];
  const awaiting = batches.filter((entry) => entry.pending || entry.preparing);
  return <section className="workspace-content reports-page">
    <header><h1>Reports</h1></header>
    {review && batch && <section className="workspace-section report-review" aria-labelledby="review-upload">
      <Link href="/photos">← Photo library</Link>
      <h2 id="review-upload">{review.entry.name.join(", ") || "Upload details"}</h2>
      <p><time dateTime={review.entry.created_at.toISOString()}>{timestamp.format(review.entry.created_at)}</time></p>
      {query.notice === "changed" && <p role="alert">The estimate changed. Check the latest amount before approving.</p>}
      {query.notice === "approved" && <p role="status">Upload approved. Your photos will appear as they’re prepared.</p>}
      {query.notice === "discarded" && <p role="status">Unapproved files discarded.</p>}
      {review.entry.canceled && <p>This upload was canceled.</p>}
      {review.entry.preparing && <><p>Checking uploaded files for exact duplicates. The estimate will appear here when the check finishes.</p><RefreshWhilePending pending /></>}
      {review.quote && <>
        <h3>Review processing</h3>
        {review.quote.files > 0 && <p>{plural(review.quote.photos, "photo")} across {plural(review.quote.files, "file")} · {plural(review.quote.duplicates, "exact duplicate")}</p>}
        {review.quote.paused > 0 && <p>The assessment configuration changed. {plural(review.quote.paused, "photo")} in this upload need a new estimate before assessment resumes.</p>}
        {review.quote.fileNames.length > 0 && <details><summary>Uploaded files</summary><ul>
          {review.quote.fileNames.slice(0, 20).map((name, index) => <li key={index}>{name}</li>)}
          {review.quote.fileNames.length > 20 && <li>{review.quote.fileNames.length - 20} more files</li>}
        </ul></details>}
        <p>{!hosted && !review.quote.rate && review.quote.toProcess > 0
          ? <>{plural(review.quote.toProcess, "photo")} to process. Add model prices to calculate the estimate.</>
          : <><strong>{quoteCost(review.quote)}</strong> estimated for {plural(review.quote.toProcess, "photo")} to process.</>}</p>
        {review.quote.tokens && review.quote.toProcess > 0 && <p>
          About {number.format(review.quote.tokens.input * review.quote.toProcess)} input and {number.format(review.quote.tokens.output * review.quote.toProcess)} output tokens.
        </p>}
        {balance && <p>{plural(balance.available, "credit")} available. {review.quote.toProcess > balance.available && <>
          Photos will wait when the available credits run out. <Link href="/billing">View credits</Link>.
        </>}</p>}
        {review.quote.files > 0 && <p>This estimate covers the files checked so far. Any files received later need their own approval.
          Exact duplicates reuse existing library photos.</p>}
        {process.env.AI_PRIVACY_MODE === "external" && review.quote.toProcess > 0 &&
          <p>Photo assessment may send photos to an external service.</p>}
        <div className="photo-actions">
          {review.key && (hosted || review.quote.rate || review.quote.toProcess === 0)
            ? <form action={approveBatch}><input type="hidden" name="batch" value={batch} />
              <input type="hidden" name="quote" value={review.key} />
              <button type="submit" className="primary">Approve processing</button></form>
            : <a href="#assessment-prices">Add model prices to continue</a>}
          <Link href="/photos">Review later</Link>
        </div>
        {review.key && review.quote.files > 0 && <details>
          <summary>Discard unapproved files</summary>
          <p>Discard {plural(review.quote.files, "file")}? You’ll need to upload these files again to process them.</p>
          <form action={discardBatch}><input type="hidden" name="batch" value={batch} /><input type="hidden" name="quote" value={review.key} />
            <button className="quiet" type="submit">Confirm discard</button></form>
        </details>}
      </>}
      {review.history.length > 0 && <div><h3>Approved estimates</h3><ul>
        {review.history.map(({ approved_at, quote }) => <li key={approved_at.toISOString()}>
          {timestamp.format(approved_at)} · {quoteCost(quote)} · {plural(quote.toProcess, "photo")} to process · {plural(quote.duplicates, "exact duplicate")}
        </li>)}
      </ul></div>}
    </section>}
    {!hosted && <details className="workspace-section report-rates" id="assessment-prices" open={Boolean(review?.quote && !price) || query.notice === "price"}>
      <summary>Photo assessment prices</summary>
      {query.notice === "price" && <p role="alert">Check the prices for the current assessment model and save again.</p>}
      <p>Enter your prices per million tokens for <strong title={assessmentModel}>{assessmentModel.split("@")[0]}</strong>. Use zero if assessment is free.</p>
      <form action={savePrice} className="photo-actions">
        <input type="hidden" name="batch" value={batch ?? ""} /><input type="hidden" name="model" value={assessmentModel} />
        <label>Currency<select name="currency" defaultValue={price?.currency ?? "AUD"}>
          {["AUD", "USD", "EUR", "GBP", "NZD", "CAD"].map((value) => <option key={value}>{value}</option>)}
        </select></label>
        <label>Input price<input name="input" type="number" min="0" max="1000000" step="any" required defaultValue={price?.inputRate} /></label>
        <label>Output price<input name="output" type="number" min="0" max="1000000" step="any" required defaultValue={price?.outputRate} /></label>
        <button className="quiet" type="submit">Save prices</button>
      </form>
    </details>}
    {(batches.length > 0 || uploadPage > 1) && <section className="workspace-section">
      <h2>Uploads</h2>
      {awaiting.length > 0 && <p>Uploads awaiting review appear first.</p>}
      <ul className="report-uploads">{batches.slice(0, pageSize).map((entry) => <li key={entry.id}>
        <span><strong>{entry.name}</strong><time dateTime={entry.created_at.toISOString()}>{timestamp.format(entry.created_at)}</time></span>
        <Link href={"/reports?batch=" + entry.id}>{entry.preparing ? "Checking files" : entry.pending ? "Review processing" : "Upload details"}</Link>
      </li>)}</ul>
      {(uploadPage > 1 || batches.length > pageSize) && <nav className="photo-actions" aria-label="Upload report pages">
        {uploadPage > 1 && <Link className="quiet" href={"/reports?uploads=" + (uploadPage - 1)}>Newer uploads</Link>}
        {batches.length > pageSize && <Link className="quiet" href={"/reports?uploads=" + (uploadPage + 1)}>Older uploads</Link>}
      </nav>}
    </section>}
    <section className="workspace-section">
      <div className="section-heading"><h2>Photo processing</h2>
        <nav className="photo-actions" aria-label="Reporting period">{[7, 30, 90].map((days) =>
          <Link key={days} className="quiet" aria-current={days === period ? "page" : undefined} href={"/reports?days=" + days}>{days} days</Link>)}</nav>
      </div>
      <p>{plural(assessments, "completed assessment")} in this period{hosted ? " · " + plural(credits, "credit") + " used" : ""}.</p>
      {!hosted && <p>{[...totals].map(([currency, cost]) => money(cost, currency)).join(" · ") || "No priced assessments"}{totals.size > 0 && " estimated"}.
        {unpriced > 0 && ` ${plural(unpriced, "assessment")} without a price.`}</p>}
      {chart.map((series) => {
        const maximum = Math.max(...series.values, 0);
        return maximum > 0 && <figure key={series.label} className="usage-chart">
          <figcaption>{series.label}</figcaption>
          <div className="usage-bars" aria-hidden="true">{series.values.map((value, index) =>
            <span key={rows[index].day} style={{ height: value ? Math.max(3, value / maximum * 100) + "%" : "0" }} />)}</div>
          <div aria-hidden="true">{shortDate.format(new Date(rows[0].day))}<span>{shortDate.format(new Date(rows.at(-1)!.day))}</span></div>
        </figure>;
      })}
      <details><summary>Daily figures</summary><table className="usage-table"><thead><tr>
        <th>Date</th><th>Photos</th><th>Assessments</th>
        <th aria-label={hosted ? "Credits used" : "Estimated cost"}>{hosted ? "Credits" : "Cost"}</th>
      </tr></thead><tbody>{[...rows].reverse().map((row) => <tr key={row.day}>
        <th scope="row"><time dateTime={row.day}>{shortDate.format(new Date(row.day))}</time></th><td>{row.photos}</td><td>{row.runs}</td>
        <td>{hosted ? row.credits : row.spend.length ? row.spend.map(({ cost, currency }) =>
          <span key={currency} className="usage-table-cost">{money(cost, currency)}</span>) : "—"}</td>
      </tr>)}</tbody></table></details>
      {!hosted && <p>Costs cover successful photo assessments. Estimates use reported tokens when available and the estimate rates recorded for that assessment.</p>}
    </section>
  </section>;
}
