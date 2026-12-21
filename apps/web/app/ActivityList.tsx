"use client";

import Link from "next/link";
import { CircleStop } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { readActivity } from "@7book/domain/activity";
import type { readUploadReviews } from "@7book/domain/upload-review";
import { UploadBatchProgress } from "./UploadBatchProgress";
import { stopActivity, type UploadSummary } from "./UploadManager";

type ActivityItem = Awaited<ReturnType<typeof readActivity>>[number];
type Upload = UploadSummary["files"][number];
type Batch = { project: string; batch: string; name: string; book: string | null; started: Date | number | null; local: Upload[] };
const batchDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });
const batchDetails = (batch: Batch) => [batch.book, batch.started !== null ? batchDate.format(new Date(batch.started)) : null].filter(Boolean).join(" · ");

export function needsAttention(item: ActivityItem) {
  return item.status === "Could not finish" || item.status === "Could not open this photo" || item.status === "Could not open this upload"
    || item.status === "Awaiting approval";
}

const bytes = (count: number) => count < 1024 ** 2 ? Math.round(count / 1024) + " KB" : (count / 1024 ** 2).toFixed(1) + " MB";

function active(item: ActivityItem) {
  return item.cancelable || ["In progress", "Waiting", "Will try again", "Waiting for credits"].includes(item.status);
}

function StopButton({ label, disabled, onClick }: { label: string; disabled: boolean; onClick: () => void }) {
  return <button className="icon-button activity-stop" type="button" disabled={disabled} aria-label={label} title={label} onClick={onClick}>
    <CircleStop size={19} aria-hidden="true" />
  </button>;
}

export function ActivityList({ items, uploads, canceling, cancel, close, modern }: {
  items: ActivityItem[]; uploads: UploadSummary; canceling: boolean; cancel: (action: () => Promise<unknown>) => Promise<void>;
  close: () => void;
  modern?: boolean;
}) {
  const [receipts, setReceipts] = useState<Awaited<ReturnType<typeof readUploadReviews>>>([]);
  useEffect(() => {
    if (!modern) return;
    const abort = new AbortController();
    const refresh = async () => {
      try { const response = await fetch("/api/activity?receipts=1", { signal: abort.signal }); if (response.ok && !abort.signal.aborted) setReceipts(await response.json()); } catch {}
    };
    void refresh(); const timer = window.setInterval(refresh, 5000);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [modern]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const confirmationButton = useRef<HTMLButtonElement>(null);
  const lastBatchButton = useRef<HTMLButtonElement | null>(null);
  const transferring = uploads.count - uploads.failed;
  const groups = [...Map.groupBy(items, (item) => item.reassess ? item.id : item.asset ?? item.upload ?? item.id)];
  const rows = [
    ...groups.map(([id, steps]) => {
      const item = steps.find((step) => step.cancelable) ?? steps[0];
      const estimate = steps.find((step) => active(step) && step.estimate)?.estimate;
      return { kind: "activity" as const, id, item, steps, estimate, rank: estimate ? 0 : steps.some(active) ? 1 : 2 };
    }),
    ...uploads.files.map((file) => ({ kind: "upload" as const, id: file.id, file, estimate: undefined, rank: file.failed ? 2 : 1 })),
  ].sort((a, b) => a.rank - b.rank || (a.estimate?.minutes ?? 0) - (b.estimate?.minutes ?? 0)
    || (a.estimate?.ahead ?? 0) - (b.estimate?.ahead ?? 0));

  const batches = new Map<string, Batch>();
  for (const item of items) {
    if (item.reassess || !item.cancelable || !item.batch || !item.project) continue;
    const key = item.project + "/" + item.batch;
    if (!batches.has(key)) batches.set(key, { project: item.project, batch: item.batch, name: item.name ?? "Photos",
      book: item.batchBook, started: item.batchStarted, local: [] });
  }
  for (const file of uploads.files) {
    if (!file.batch) continue;
    const key = file.project + "/" + file.batch;
    const batch = batches.get(key) ?? { project: file.project, batch: file.batch, name: file.name, book: null, started: file.started, local: [] };
    batch.local.push(file);
    batches.set(key, batch);
  }
  const chosen = confirm ? batches.get(confirm) : undefined;

  useEffect(() => { if (confirm) confirmationButton.current?.focus({ preventScroll: true }); }, [confirm]);

  function closeConfirmation() {
    setConfirm(null);
    lastBatchButton.current?.focus({ preventScroll: true });
  }

  return <>
    {transferring > 0 && <div>
      <p>Uploading {transferring} {transferring === 1 ? "file" : "files"} · {bytes(uploads.bytes)} of {bytes(uploads.total)}
        {uploads.bytesPerSecond > 0 && <> · {bytes(uploads.bytesPerSecond)}/s</>}</p>
      <progress aria-label="Photo transfer" max={uploads.total || 1} value={uploads.bytes} />
    </div>}
    {uploads.failed > 0 && <p>Some uploads need attention. Open the book’s photo uploads to resume them.</p>}
    {modern && transferring > 0 && <small>Keep this tab open until device transfers finish. Processing continues after you leave.</small>}
    {modern && receipts.length > 0 && <section aria-label="Current uploads">
      <p>{receipts[0].total} {receipts[0].total === 1 ? "upload" : "uploads"} in progress or needing attention</p>
      {receipts.map((entry) => <div key={entry.id} className="gallery-review-upload">
        <strong>{entry.name}</strong>
        {entry.expectedFiles !== null && <small>{Math.min(entry.receivedFiles, entry.expectedFiles)} of {entry.expectedFiles} files received</small>}
        <UploadBatchProgress progress={entry.progress} pending={entry.preparing ? 0 : entry.pending} />
        {entry.missingFiles > 0 && !entry.activeFiles && <small>{entry.missingFiles} {entry.missingFiles === 1 ? "file hasn't" : "files haven't"} arrived</small>}
        <Link href={entry.draft ? `/projects/${entry.draft}?view=photos#add-photos` : entry.intent ? `/photos?make=1&intent=${entry.intent}#add-photos` : `/reports?batch=${entry.id}`} onClick={close}>{entry.pending && !entry.preparing ? "Review processing" : "Upload details"}</Link>
      </div>)}
      {receipts[0].total > receipts.length && <Link href="/reports" onClick={close}>See all uploads</Link>}
    </section>}
    {(batches.size > 0 || confirm) && <details className="activity-upload-actions" onToggle={(event) => {
      if (!event.currentTarget.open) setConfirm(null);
    }} onKeyDown={(event) => {
      if (confirm && event.key === "Escape") { event.stopPropagation(); closeConfirmation(); }
    }}>
      <summary>Manage uploads</summary>
      <ul className="activity-list">{[...batches].map(([key, batch]) => <li key={key}>
        <span>Upload containing {batch.name}<small>{batchDetails(batch)}</small></span>
        <button type="button" className="quiet" disabled={canceling}
          aria-label={["Cancel entire upload containing " + batch.name, batchDetails(batch)].filter(Boolean).join(" · ")}
          onClick={(event) => { lastBatchButton.current = event.currentTarget; setConfirm(key); }}>Cancel entire upload</button>
      </li>)}</ul>
      {confirm && <div className="activity-confirm" role="group" aria-label="Confirm upload cancellation">
        <p>{chosen ? `Stop transfers and unfinished photo processing for the upload containing ${chosen.name}? Saved photos stay in your library.`
          : "This upload is no longer in progress."}</p>
        {chosen && batchDetails(chosen) && <p className="muted">{batchDetails(chosen)}</p>}
        <div className="photo-actions">
          <button ref={confirmationButton} type="button" className="quiet" onClick={closeConfirmation}>{chosen ? "Keep upload" : "Close"}</button>
          {chosen && <button type="button" disabled={canceling} onClick={() => void cancel(async () => {
            const result = await stopActivity({ project: chosen.project, batch: chosen.batch });
            chosen.local.forEach((file) => file.remove());
            setConfirm(null);
            return result;
          })}>Cancel upload</button>}
        </div>
      </div>}
    </details>}
    {!rows.length && !receipts.length && <p>No recent activity.</p>}
    {modern && receipts.length > 0 && rows.length > 0 && <details><summary>Individual photo activity ({rows.length} shown)</summary>{activityEntries()}</details>}
    {(!modern || !receipts.length) && activityEntries()}
  </>;

  function activityEntries() { return <ul className="activity-list activity-entries">
      {rows.map((row) => {
        if (row.kind === "upload") {
          const { file } = row;
          return <li key={"local:" + file.id}><div className="activity-item">
            <span>{file.name}<small>{file.failed ? "Transfer interrupted" : "Uploading"}</small></span>
            <StopButton label={"Cancel upload of " + file.name} disabled={canceling} onClick={() => void cancel(file.cancel)} />
          </div></li>;
        }
        const { id, item, steps, estimate } = row;
        const issue = steps.find(needsAttention);
        const target = item.reassess ? { reassessment: item.id } : item.asset ? { asset: item.asset }
          : item.upload && item.project ? { upload: item.upload, project: item.project } : null;
        return <li key={id}>
          <div className="activity-item">
            {item.asset && <img src={`/api/photos/${item.asset}/thumbnail`} width={38} height={38} loading="lazy" alt="" />}
            {steps.length === 1 ? <span>{item.name ?? item.label}<small>{item.status === item.label ? item.status : `${item.label} · ${item.status}`}</small></span>
              : <details><summary>{item.name ?? item.label} · {(issue ?? item).status}</summary>
                <ul>{steps.map((step) => <li key={step.id}>{step.label} · {step.status}</li>)}</ul>
              </details>}
            {item.cancelable && target && <StopButton disabled={canceling} label={`Cancel ${item.asset ? "processing" : "upload"} for ${item.name ?? "this photo"}`}
              onClick={() => void cancel(() => stopActivity(target))} />}
          </div>
          {item.link && <Link href={item.link.href} onClick={close}>{item.link.label}</Link>}
          {estimate && <small>About {estimate.minutes} {estimate.minutes === 1 ? "minute" : "minutes"}{!modern && ` · ${estimate.perMinute} photos/min across 7book`}</small>}
          {item.status === "Waiting for credits" && <Link href="/billing">Top up credits</Link>}
        </li>;
      })}
    </ul>; }
}
