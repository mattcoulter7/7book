"use client";

import { useState } from "react";
import { PhotoSearch, type PhotoMatches } from "../../PhotoSearch";

export function SharedPhotos({ project, photos }: { project: string; photos: { id: string }[] }) {
  const [matches, setMatches] = useState<PhotoMatches | null>(null);
  if (!photos.length) return null;
  const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
  const visible = photos.map(({ id }, index) => ({ id, index })).filter(({ id }) => !ranks || ranks.has(id));
  if (ranks && matches?.visual) visible.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!);
  return <details className="workspace-section"><summary>Project photos</summary>
    <PhotoSearch project={project} shared ready visibleCount={matches ? visible.length : undefined} onChange={setMatches} />
    <div className="shared-photos">{visible.map(({ id, index }) => {
      const source = `/api/projects/${project}/shared-photo/${id}`;
      return <a key={id} href={source} target="_blank" rel="noreferrer" aria-label={`Open photo ${index + 1}`}>
        <img src={source} alt="" loading="lazy" />
      </a>;
    })}</div>
  </details>;
}
