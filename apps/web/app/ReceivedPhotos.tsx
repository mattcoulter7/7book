"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { readReceivedPhotos } from "@7book/domain/photo-access";
import { PhotoLightbox } from "./PhotoLightbox";
import { PhotoScore } from "./PhotoScore";
import { PhotoSearch, type PhotoMatches } from "./PhotoSearch";
import styles from "./ReceivedPhotos.module.css";

type Photos = Awaited<ReturnType<typeof readReceivedPhotos>>;

export function ReceivedPhotos({ initial }: { initial: Photos }) {
  const [photos, setPhotos] = useState(initial);
  const [matches, setMatches] = useState<PhotoMatches | null>(null);
  const [viewing, setViewing] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState("");
  const photoButtons = useRef(new Map<string, HTMLButtonElement>());
  const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
  const displayed = matches && ranks ? [...(matches.received?.photos ?? [])]
    .sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!) : photos.photos;

  async function more() {
    if (!photos.next || loading) return;
    setLoading(true);
    setIssue("");
    try {
      const response = await fetch("/api/photo-access?received=1&after=" + photos.next, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const next: Photos = await response.json();
      setPhotos({ photos: [...photos.photos, ...next.photos], next: next.next });
    } catch { setIssue("Could not load more shared photos."); }
    finally { setLoading(false); }
  }

  const index = displayed.findIndex(({ id }) => id === viewing);

  return <section className={`workspace-section ${styles.gallery}`} aria-label="Photos shared with you">
    <h1>All photos</h1>
    {(photos.photos.length > 0 || matches) && <PhotoSearch shared sharedLibrary details ready visibleCount={matches?.ids.length} onChange={setMatches} />}
    {matches?.received?.next && <p>Showing the first {displayed.length} matches. Refine your search to see a smaller set.</p>}
    {!displayed.length && <div className={styles.empty}><p>{matches ? "No matching photos." : "Photos other people share with you will appear here."}</p></div>}
    {displayed.length > 0 && <div className={`received-photos ${styles.grid}`}>
      {displayed.map((photo, index) => <button type="button" className={`board-picture cover-option ${styles.tile}`} key={photo.id}
        ref={node => { if (node) photoButtons.current.set(photo.id, node); else photoButtons.current.delete(photo.id); }}
        aria-label={`Open shared photo ${index + 1}`} onClick={() => setViewing(photo.id)}>
        <img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" />
        <PhotoScore score={photo.score} />
      </button>)}
    </div>}
    {!matches && photos.next && <button type="button" className="quiet" disabled={loading} onClick={() => void more()}>
      {loading ? "Loading photos…" : "Show more photos"}
    </button>}
    {issue && <p role="alert">{issue}</p>}
    {viewing && <PhotoLightbox asset={viewing} label="Shared photo" score={displayed[index]?.score} collaborator close={() => {
      const opener = photoButtons.current.get(viewing);
      setViewing(undefined);
      requestAnimationFrame(() => opener?.focus({ preventScroll: true }));
    }}
      previous={index > 0 ? () => setViewing(displayed[index - 1].id) : undefined}
      next={index >= 0 && index < displayed.length - 1 ? () => setViewing(displayed[index + 1].id) : undefined} />}
  </section>;
}

export function PhotoAccessTabs({ shared,compact=false }: { shared: boolean;compact?:boolean }) {
  return <nav className={`project-tabs ${styles.scope}${compact ? ` ${styles.compact}` : ""}`} aria-label="Photo library">
    <Link href="/photos" aria-current={shared ? undefined : "page"}>My photos</Link>
    <Link href="/photos?view=shared" aria-current={shared ? "page" : undefined}>Shared with me</Link>
  </nav>;
}
