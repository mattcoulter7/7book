"use client";

import { ImageOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { photoReview, ReviewCard } from "@7book/domain/photo-review";
import type { readReplacement } from "@7book/domain/memories";
import { PhotoLightbox } from "../../PhotoLightbox";
import { useBookUploads, useUploadStatus } from "../../UploadManager";
import { workspaceRequest } from "./workspace-client";

type Review = Awaited<ReturnType<typeof photoReview>>;
const date = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const time = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });

export function PhotoReview({ project, library, initial }: { project: string; library: string; initial: Review }) {
  const [review, setReview] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [details, setDetails] = useState(false);
  const skip = useRef<string>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const { card } = review;

  async function advance(decision?: "apply" | "dismiss" | "skip", restart = false) {
    if (busy) return;
    setBusy(true);
    setIssue("");
    setNotice("");
    try {
      if (restart) skip.current = undefined;
      if (card && (decision === "apply" || decision === "dismiss")) {
        await workspaceRequest(project, { type: "review", input: { decision, asset: card.asset, key: card.key, revision: review.revision } });
      }
      if (card && decision === "skip") skip.current = card.asset;
      const query = new URLSearchParams({ review: "1" });
      if (skip.current) query.set("after", skip.current);
      if (card && (decision === "dismiss" || decision === "apply")) query.set("prefer", card.asset);
      setReview(await workspaceRequest(project, undefined, "?" + query));
      if (decision === "apply") setNotice("Change applied.");
      requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "This suggestion could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="workspace-content photo-review">
    <div className="section-heading">
      <h2 ref={heading} tabIndex={-1}>Action required</h2>
      <span aria-live="polite">{review.remaining} {review.remaining === 1 ? "photo" : "photos"} to review</span>
      <Link href={`/projects/${project}?view=review&section=standouts`}>Standouts without a memory</Link>
    </div>
    {card ? <article aria-label="Photo to review" aria-busy={busy}>
      <button type="button" className="review-picture" aria-label="Open photo details" onClick={() => setDetails(true)}>
        {card.thumbnail ? <img src={`/api/photos/${card.asset}/preview`} alt="Photo to review"
          onError={(event) => {
            const image = event.currentTarget;
            if (image.src.endsWith("/preview")) image.src = `/api/photos/${card.asset}/thumbnail`;
          }} /> : <ImageOff size={36} />}
      </button>
      <div className="review-choice">
        <h3>{card.title}</h3>
        {card.change.kind === "date" && <strong>{"day" in card.change.value
          ? date.format(new Date(card.change.value.day + "T12:00:00Z"))
          : time.format(new Date(card.change.value.capture.replace(" ", "T").slice(0, 19) + "Z"))}</strong>}
        <p>{card.evidence}</p>
        {card.anchor && <img className="review-evidence" src={`/api/photos/${card.anchor}/thumbnail`} alt="Photo supporting this suggestion" />}
        <div className="photo-actions">
          {card.change.kind === "exception"
            ? <button type="button" onClick={() => setDetails(true)}>Open photo</button>
            : <button type="button" disabled={busy} onClick={() => void advance("apply")}>Apply suggestion</button>}
          {card.change.kind !== "exception" && <button type="button" className="quiet" disabled={busy}
            onClick={() => void advance("dismiss")}>{card.alternatives ? "Try another suggestion" : "Dismiss suggestion"}</button>}
          <button type="button" className="quiet" disabled={busy} onClick={() => void advance("skip")}>Review later</button>
        </div>
        {card.repairable && <ReplacementPhoto key={card.asset}
          card={card} library={library} project={project} revision={review.revision} onReplace={() => void advance()} />}
      </div>
    </article> : <div className="workspace-section">
      <p>{skip.current ? "You’ve reached the end of this pass." : "You’re caught up."}</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void advance(undefined, true)}>Check again</button>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {issue && <div className="photo-actions"><p role="alert">{issue}</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void advance()}>Refresh suggestion</button></div>}
    {details && card && <PhotoLightbox asset={card.asset} available={card.thumbnail} project={project} label="Photo to review"
      initialPanel="info" close={() => { setDetails(false); void advance(); }} />}
  </section>;
}

function ReplacementPhoto({ card, library, project, revision, onReplace }: {
  card: ReviewCard; library: string; project: string; revision: number; onReplace: () => void;
}) {
  const getUploader = useBookUploads();
  const uploads = useUploadStatus();
  const key = "7book-print-replacement-" + project + "-" + card.asset;
  const [transfer, setTransfer] = useState("");
  const [candidate, setCandidate] = useState<Awaited<ReturnType<typeof readReplacement>>>();
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  const upload = uploads.files.find((file) => file.transfer === transfer);

  useEffect(() => { setTransfer(sessionStorage.getItem(key) ?? ""); }, [key]);
  useEffect(() => {
    if (!transfer || candidate?.state === "ready" || candidate?.state === "failed") return;
    let canceled = false;
    const check = async () => {
      try {
        const value = await workspaceRequest(project, undefined, "?replacement=" + transfer);
        if (!canceled) setCandidate(value);
      } catch {}
    };
    void check();
    const timer = window.setInterval(check, 3000);
    return () => { canceled = true; window.clearInterval(timer); };
  }, [project, transfer, candidate?.state]);

  async function replace() {
    setIssue("");
    setSaving(true);
    try {
      await workspaceRequest(project, { type: "replacePhoto", input: { revision, transfer, asset: card.asset } });
      sessionStorage.removeItem(key);
      setTransfer("");
      setCandidate(undefined);
      onReplace();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not replace the photo.");
    } finally { setSaving(false); }
  }

  return <details className="review-replacement">
    <summary>Upload a higher-resolution version</summary>
    <input type="file" aria-label="Upload a higher-resolution version" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
      disabled={saving || Boolean(upload && !upload.failed)} onChange={(event) => {
        const selected = event.target.files?.[0];
        if (!selected) return;
        const next = crypto.randomUUID();
        try {
          getUploader(library).addFile({ name: selected.name, data: selected, type: selected.type, source: "Print review",
            meta: { transfer: next, batch: next } });
          sessionStorage.setItem(key, next);
          setCandidate(undefined);
          setTransfer(next);
          setIssue("");
        } catch (error) { setIssue(error instanceof Error ? error.message : "Could not open this upload."); }
      }} />
    {transfer && candidate?.state !== "ready" && <small role="status">{upload?.failed || candidate?.state === "failed"
      ? "This upload could not finish. Choose a photo and try again."
      : upload ? "Uploading the new photo…" : "Waiting for the new photo to be prepared…"}</small>}
    {candidate?.state === "ready" && <div className="photo-actions">
      <img className="review-evidence" src={`/api/photos/${candidate.id}/thumbnail`} alt="Replacement photo" />
      <button type="button" disabled={saving} onClick={() => void replace()}>Replace photo in book</button>
    </div>}
    {issue && <p role="alert">{issue}</p>}
  </details>;
}
