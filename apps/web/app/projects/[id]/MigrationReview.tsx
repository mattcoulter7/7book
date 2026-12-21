"use client";

import Link from "next/link";
import { useWorkspace } from "./workspace-client";
import type { readMigrationReview } from "@7book/domain/place-day-conversion";

type Review = NonNullable<Awaited<ReturnType<typeof readMigrationReview>>>;

export function MigrationReview({ project, review, onProof, proofBlocked }: {
  project: string; review: Review; onProof: boolean; proofBlocked: boolean;
}) {
  const { busy, error, mutate } = useWorkspace(project);
  if (!onProof) return review.reviewRequired ? <div className="migration-status">
    <span>Your book has been updated. Review the pages before exporting.</span>
    <Link href={`/projects/${project}?view=book`}>Review pages</Link>
  </div> : null;
  const conflicts = new Map<string, number>();
  for (const issue of review.report.conflicts) {
    const label = issue.startsWith("Merged memories") ? "Memories with the same place and day have joined."
      : issue.startsWith("Split edited memory") ? "An edited memory spans several visits."
      : issue.startsWith("Unplaced photo") ? "A photo from an edited memory needs a place or day."
      : issue.startsWith("Photo choices") ? "Saved photo choices need your attention."
      : issue.startsWith("Previous inclusion choices") ? "Some joined photos were left out of your earlier book and remain left out."
      : issue.startsWith("The original cover") ? "Check your cover photo."
      : "Check the original place, date and photo choices.";
    conflicts.set(label, (conflicts.get(label) ?? 0) + 1);
  }
  return <section className="workspace-section form-stack" id="book-update-review" aria-label="Book update review">
    <h2 id="book-update-heading" tabIndex={-1}>{review.reviewRequired ? "Review your updated book" : "Previous book details"}</h2>
    <p>Your photos and earlier downloads are still saved. Your draft now groups each visit by place and day.</p>
    {review.reviewRequired && review.report.unplaced.length > 0 && <p>{review.report.unplaced.length} {review.report.unplaced.length === 1 ? "photo needs" : "photos need"} a place or date before appearing on a page.</p>}
    {!!conflicts.size && <details><summary>What needs checking</summary><ul>{[...conflicts].map(([label, count]) => <li key={label}>{label} ({count})</li>)}</ul></details>}
    {!!review.originalMemories.length && <details><summary>Previous memory titles and notes</summary>
      {review.originalMemories.map(memory => <article key={memory.id}><h3>{memory.title}</h3>{memory.description && <p>{memory.description}</p>}{memory.context_note && <p>{memory.context_note}</p>}</article>)}
    </details>}
    {review.reviewRequired && <div className="photo-actions">
      <button className="coral" type="button" disabled={busy || proofBlocked} onClick={() => void mutate({ type: "reviewMigration", revision: review.revision, reportHash: review.reportHash })}>
        {busy ? "Saving..." : "Keep this updated book"}</button>
      <Link href={`/projects/${project}?view=photos`}>See photos</Link>
    </div>}
    {review.reviewRequired && proofBlocked && <p>Resolve the remaining print or photo choices before confirming the book.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
