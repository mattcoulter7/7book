"use client";

import { useId, useState } from "react";
import Link from "next/link";
import type { GalleryPhoto } from "@7book/domain/account-gallery";
import type { readBook } from "@7book/domain/books";
import { PhotoScore } from "../../PhotoScore";
import { PhotoStrip } from "./PhotoStrip";
import { useWorkspace } from "./workspace-client";

export function StandoutPhotos({ project, photos, data }: {
  project: string; photos: GalleryPhoto[]; data: NonNullable<Awaited<ReturnType<typeof readBook>>>;
}) {
  const [selected, setSelected] = useState<string>();
  const [memory, setMemory] = useState("");
  const [replacement, setReplacement] = useState<string>();
  const [notice, setNotice] = useState("");
  const [minimum, setMinimum] = useState(80);
  const minimumControl = useId();
  const { busy, error, mutate } = useWorkspace(project);
  const visible = photos.filter(({ score }) => score != null && score >= minimum);
  const next = visible.find(({ id }) => id === selected);
  const stories = data.stories.filter((story) => story.photos.length > 0);

  return <section className="workspace-content">
    <Link href={`/projects/${project}?view=review`}>← Action required</Link>
    <h2>Unpicked standouts</h2>
    <div className="standouts-score">
      <label htmlFor={minimumControl}>Minimum score</label>
      <output htmlFor={minimumControl}>{minimum}</output>
      <input id={minimumControl} type="range" min={0} max={100} value={minimum} onChange={(event) => setMinimum(event.currentTarget.valueAsNumber)} />
    </div>
    {!visible.length && <p>No unpicked photos rated {minimum} or above.</p>}
    {visible.length > 0 && <div className="standout-photos">
      {visible.map((photo) => <button type="button" key={photo.id} className="suggestion-photo cover-option"
        aria-label={`Select standout rated ${photo.score} out of 100`} aria-pressed={selected === photo.id} onClick={() => {
          setSelected(photo.id); setMemory(stories.some(({ id }) => id === photo.member) ? photo.member! : ""); setReplacement(undefined); setNotice("");
        }}>
        <img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" /><PhotoScore score={photo.score} />
      </button>)}
    </div>}
    {next && <div className="workspace-section form-stack">
      <h3>Replace a photo in the book</h3>
      {stories.length ? <>
        <label>Memory<select value={memory} onChange={(event) => { setMemory(event.target.value); setReplacement(undefined); }}>
          <option value="">Choose a memory</option>
          {stories.map((story) => <option key={story.id} value={story.id}>{story.title}</option>)}
        </select></label>
        {memory && <PhotoStrip>{data.photos.filter((photo) => photo.memory === memory).map((photo, index) => <button type="button"
          key={photo.id} className="suggestion-photo cover-option" aria-label={`Replace photo ${index + 1}`} aria-pressed={replacement === photo.id}
          onClick={() => setReplacement(photo.id)}><img src={`/api/photos/${photo.id}/thumbnail`} alt="" loading="lazy" />
          <PhotoScore score={photo.score} />
        </button>)}</PhotoStrip>}
        {replacement && <button type="button" disabled={busy} onClick={() => void mutate({ type: "standout", input: {
          revision: data.book.revision, asset: next.id, memory, replace: replacement,
        } }, () => { setSelected(undefined); setReplacement(undefined); setNotice("Photo swapped. The previous photo stays in the memory."); })}>
          Replace selected photo
        </button>}
      </> : <p>Photos you choose for spreads will appear here.</p>}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
