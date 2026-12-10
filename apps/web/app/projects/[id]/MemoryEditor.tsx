"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { InlineField, MemoryChips, MemoryStory, memorySave } from "./InlineMemory";
import type { listMemories, MemoryPhoto, readMemory } from "@7book/domain/memories";
import type { Pick } from "@7book/selection";
import { useWorkspace } from "./workspace-client";
import { playMemoryNavigation, rememberMemoryNavigation } from "./memory-motion";

type Detail = NonNullable<Awaited<ReturnType<typeof readMemory>>>;
const dimensionLabels = { impact: "Visual impact", composition: "Composition", lightColour: "Light & colour",
  moment: "Moment & storytelling", technical: "Technical execution", distinctiveness: "Editorial distinctiveness" };

function Score({ photo }: { photo: MemoryPhoto }) {
  if (!photo.assessment) {
    if (photo.legacy) return <details className="score"><summary>Previous quality rubric</summary>
      {photo.legacy.score !== null && <p>{photo.legacy.score}/100</p>}
      {photo.legacy.summary && <p>{photo.legacy.summary}</p>}
      {photo.legacy.explanation && <p>{photo.legacy.explanation}</p>}
    </details>;
    return <span>{photo.visionState === "failed" ? "Rating unavailable" : photo.visionState === "running" ? "Judging photo" : "Not rated yet"}</span>;
  }
  const { score, dimensions, positive, limitation, uncertainty } = photo.assessment;
  const band = score >= 85 ? "Standout" : score >= 70 ? "Book-worthy" : score >= 55 ? "Good contender" : "An alternative";
  return <details className="score">
    <summary><strong>{score}/100</strong> · {band}</summary>
    <p>The 7book score · Instagram worthiness</p>
    <dl>{Object.entries(dimensions).map(([name, value]) => <div key={name}>
      <dt>{dimensionLabels[name as keyof typeof dimensionLabels]}</dt><dd><meter max={10} value={value} aria-label={dimensionLabels[name as keyof typeof dimensionLabels]} /> {value}/10</dd>
    </div>)}</dl>
    <p>{positive}</p>{limitation && <p>{limitation}</p>}<p>Uncertainty · {uncertainty}</p>
  </details>;
}

export function MemoryEditor({ project, initial, memories, returnPage }: {
  project: string; initial: Detail; memories: Awaited<ReturnType<typeof listMemories>>["memories"]; returnPage?: string;
}) {
  const { memory, photos, suggestion } = initial;
  const [draftPicks, setDraftPicks] = useState<{ picks: Pick[]; hero: string | null; revision: number } | null>(null);
  const router = useRouter();
  const [sort, setSort] = useState("added");
  const [replacement, setReplacement] = useState("");
  const [compare, setCompare] = useState<string[]>([]);
  const [moving, setMoving] = useState("");
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<string | null>(null);
  const { busy, error, mutate } = useWorkspace(project);
  const baseline = { picks: initial.picks, hero: memory.hero, revision: memory.revision };
  const selection = draftPicks ?? (memory.selection_accepted ? baseline : { ...baseline, picks: suggestion.picks, hero: suggestion.hero });
  const hero = photos.find((photo) => photo.id === selection.hero);
  const heroImage = useRef<HTMLImageElement>(null);
  useEffect(() => playMemoryNavigation(project, "detail", () => heroImage.current), [project, memory.id]);
  const suggestionsChanged = JSON.stringify(initial.picks) !== JSON.stringify(suggestion.picks);
  const stackGroups = Array.from(Map.groupBy(photos, (photo) => photo.stack).values()).filter((group) => group.length > 1);
  const ordered = sort === "score" ? [...photos].sort((a, b) => (b.assessment?.score ?? -1) - (a.assessment?.score ?? -1)) : photos;
  const path = `/projects/${project}`;
  const back = returnPage ? path + "?view=book&page=" + encodeURIComponent(returnPage) : path + "?view=memories#memory-" + memory.id;
  const differing = suggestion.picks.filter((pick) => !initial.picks.some((saved) => saved.asset === pick.asset));
  const dropped = initial.picks.filter((pick) => !suggestion.picks.some((proposed) => proposed.asset === pick.asset));
  const photoName = (id: string) => photos.find((photo) => photo.id === id)?.name ?? "Photo";


  function change(picks: Pick[], preferred = selection.hero) {
    setDraftPicks({ picks, hero: picks.some((pick) => pick.asset === preferred) ? preferred : picks[0]?.asset ?? null, revision: selection.revision });
    setNotice("");
  }
  function choose(asset: string) {
    const removed = selection.picks.some((pick) => pick.asset === asset);
    if (removed) return change(selection.picks.filter((pick) => pick.asset !== asset));
    const stack = photos.find((photo) => photo.id === asset)?.stack;
    const conflict = selection.picks.find((pick) => photos.find((photo) => photo.id === pick.asset)?.stack === stack);
    if (conflict || selection.picks.length >= 7) { setReplacement(asset); return; }
    change([...selection.picks, { asset, pinned: false }]);
  }
  function reorder(from: number, direction: number) {
    const next = [...selection.picks];
    [next[from], next[from + direction]] = [next[from + direction], next[from]];
    change(next);
  }
  function edit(input: unknown, message: string, after?: () => void) {
    void mutate({ type: "memory", memory: memory.id, input }, (result) => {
      setUndo(result.change ?? null);
      setNotice(message);
      after?.();
    });
  }
  function move(merge = false) {
    if (moving && compare.length) edit({ op: "move", revision: memory.revision, assets: compare, to: moving === "new" ? null : moving, merge },
      merge ? "Photos merged. The source story is still available in Memories." : "Photos moved.", () => { setCompare([]); setMoving(""); });
  }

  return <div className="workspace-content">
    <div className="photo-actions"><Link className="quiet" href={back} onNavigate={() => {
      if (!returnPage) rememberMemoryNavigation(project, memory.id, "board", heroImage.current);
    }}>{returnPage ? "← Return to spread" : "← Back to memories"}</Link></div>
    <section className={`memory-hero accent-${memory.accent % 4}`}>
      {hero && <Image ref={heroImage} src={`/api/photos/${hero.id}/preview`} width={1100} height={520} alt={hero.name} priority unoptimized />}
      <div><InlineField kind="title" value={memory.title} revision={memory.revision} storageKey={`7book-draft-${memory.id}-title`}
        save={async (text, expected) => { const next = await memorySave(project, memory.id, "title")(text, expected); router.refresh(); return next; }} />
        <MemoryChips project={project} detail={initial} />
        <span className="pill">{selection.picks.length}/7 photos</span></div>
    </section>
    <section className="workspace-section">
      <div className="section-heading"><h2>Photo picks</h2><label>Sort <select value={sort} onChange={(event) => setSort(event.target.value)}>
        <option value="added">Import order</option><option value="score">7book score</option></select></label></div>
      {!memory.selection_accepted && <p>These provisional picks can change while photos are processing. Save the picks you want to keep.</p>}
      {photos.some((photo) => !photo.assessment) && <p>Unrated photos use a neutral score in the provisional ranking.</p>}
      {memory.selection_accepted && suggestionsChanged && <details>
        <summary>Review new suggestions</summary>
        <div className="comparison">
          <div><strong>Saved picks</strong><ul>{initial.picks.map((pick) => <li key={pick.asset}>{photoName(pick.asset)}{dropped.some((item) => item.asset === pick.asset) && " · Would be replaced"}</li>)}</ul></div>
          <div><strong>Suggested picks</strong><ul>{suggestion.picks.map((pick) => <li key={pick.asset}>{photoName(pick.asset)}{differing.some((item) => item.asset === pick.asset) && " · New pick"}</li>)}</ul></div>
        </div>
        <button type="button" className="quiet" onClick={() => {
          const kept = selection.picks.filter((pick) => suggestion.picks.some((item) => item.asset === pick.asset));
          const next = [...kept, ...suggestion.picks.filter((item) => !kept.some((pick) => pick.asset === item.asset))];
          change(next, next.some((pick) => pick.asset === selection.hero) ? selection.hero : suggestion.hero);
        }}>Review these picks</button>
      </details>}
      {replacement && <div className="empty-block" role="group" aria-label="Replace a photo">
        <p>Choose which pick to replace with {photoName(replacement)}.</p>
        <div className="photo-actions">{selection.picks.filter((pick) => {
          const stack = photos.find((photo) => photo.id === replacement)?.stack;
          const conflict = selection.picks.find((candidate) => photos.find((photo) => photo.id === candidate.asset)?.stack === stack);
          return !conflict || pick.asset === conflict.asset;
        }).map((pick) => <button key={pick.asset} className="quiet" type="button" onClick={() => {
          change(selection.picks.map((item) => item.asset === pick.asset ? { asset: replacement, pinned: false } : item),
            selection.hero === pick.asset ? replacement : selection.hero);
          setReplacement("");
        }}>{photoName(pick.asset)}{pick.pinned ? " · Pinned" : ""}</button>)}
        <button type="button" className="quiet" onClick={() => setReplacement("")}>Cancel replacement</button></div>
      </div>}
      {selection.picks.length > 0 && <ol className="picks-strip">{selection.picks.map((pick, index) => <li key={pick.asset}>
        <Image src={`/api/photos/${pick.asset}/thumbnail`} width={160} height={120} alt="" unoptimized />
        <span>{photoName(pick.asset)}</span>
        <div className="photo-actions">
          <button className="quiet" type="button" aria-label={"Move " + photoName(pick.asset) + " earlier"} disabled={index === 0} onClick={() => reorder(index, -1)}>←</button>
          <button className="quiet" type="button" aria-label={"Move " + photoName(pick.asset) + " later"} disabled={index === selection.picks.length - 1} onClick={() => reorder(index, 1)}>→</button>
        </div>
      </li>)}</ol>}
      {stackGroups.length > 0 && <div className="stack-groups"><h3>Similar shots</h3>
        {stackGroups.map((group) => <details key={group[0].stack} className="stack-card">
          <summary><span className="stack-cover"><Image src={`/api/photos/${group[0].id}/thumbnail`} alt="" width={68} height={52} unoptimized /></span>
            {group.length} similar shots</summary>
          <div className="board-strip">{group.map((photo) => <div key={photo.id} className="stack-option">
            <Image src={`/api/photos/${photo.id}/thumbnail`} alt={photo.name} width={160} height={120} unoptimized loading="lazy" />
            <Score photo={photo} />
            {selection.picks.some((pick) => pick.asset === photo.id)
              ? <strong>Keeper</strong>
              : <button className="quiet" type="button" disabled={photo.excluded} onClick={() => choose(photo.id)}>Choose keeper</button>}
            <button className="quiet" type="button" disabled={busy} onClick={() => edit({
              op: "stackGroup", revision: memory.revision, asset: photo.id, destination: null,
            }, "Photo moved out of the stack.", () => setDraftPicks(null))}>Split out</button>
          </div>)}</div>
        </details>)}
      </div>}
      <ul className="photo-grid editor-grid">{ordered.map((photo) => {
        const pick = selection.picks.find((item) => item.asset === photo.id);
        const stackSize = photos.filter((item) => item.stack === photo.stack).length;
        return <li key={photo.id} className={pick ? "picked-photo" : undefined}>
          <div className="photo-preview"><Image src={`/api/photos/${photo.id}/thumbnail`} alt="" width={320} height={240} unoptimized loading="lazy" /></div>
          <div className="photo-caption">
            <strong>{photo.name}</strong>
            <Score photo={photo} />
            <span>{photo.excluded ? "Excluded" : pick?.pinned ? "Pinned by you" : pick ? suggestion.explanations[photo.id] ?? "Selected" : stackSize > 1 ? "Similar alternative" : "Available"}</span>
            {stackSize > 1 && <small>{stackSize} photos in this stack</small>}
            <div className="photo-actions">
              <button type="button" className="quiet" disabled={photo.excluded} aria-pressed={Boolean(pick)} onClick={() => choose(photo.id)}>{pick ? "Remove pick" : "Choose"}</button>
              {pick && <button type="button" className="quiet" aria-pressed={pick.pinned} onClick={() => change(selection.picks.map((item) =>
                item.asset === photo.id ? { ...item, pinned: !item.pinned } : item))}>{pick.pinned ? "Unpin" : "Pin"}</button>}
              {pick && <button className="quiet" type="button" aria-pressed={selection.hero === photo.id}
                onClick={() => change(selection.picks, photo.id)}>{selection.hero === photo.id ? "Hero" : "Make hero"}</button>}
            </div>
            <label><input type="checkbox" checked={compare.includes(photo.id)}
              onChange={() => setCompare(compare.includes(photo.id) ? compare.filter((item) => item !== photo.id) : [...compare, photo.id])} /> Compare or move</label>
            <details>
              <summary>Photo settings</summary>
              <form className="form-stack" onSubmit={(event) => {
                event.preventDefault(); const form = new FormData(event.currentTarget);
                edit({ op: "focal", revision: memory.revision, asset: photo.id, point: { x: Number(form.get("x")), y: Number(form.get("y")) } }, "Focal point saved.");
              }}>
                <label>Focal point left–right<input name="x" type="range" min="0" max="1" step="0.01" defaultValue={photo.focal_x} /></label>
                <label>Focal point top–bottom<input name="y" type="range" min="0" max="1" step="0.01" defaultValue={photo.focal_y} /></label>
                <button className="quiet" disabled={busy}>Save focal point</button>
              </form>
              {!pick && <button className="quiet" type="button" disabled={busy} onClick={() => edit({
                op: "exclude", revision: memory.revision, asset: photo.id, excluded: !photo.excluded,
              }, photo.excluded ? "Photo restored." : "Photo excluded.")}>{photo.excluded ? "Restore photo" : "Exclude photo"}</button>}
            </details>
          </div>
        </li>;
      })}</ul>
      {compare.length > 0 && <div className="empty-block">
        {compare.length === 2 && <div className="comparison">{compare.map((id) => <Image key={id} src={`/api/photos/${id}/preview`}
          width={540} height={390} alt={photoName(id)} unoptimized />)}</div>}
        <div className="photo-actions">
          {compare.length === 2 && <><button type="button" className="quiet" disabled={busy}
            onClick={() => edit({ op: "stackGroup", revision: memory.revision, asset: compare[0], destination: compare[1] }, "Stacks merged.", () => setCompare([]))}
            >Merge stacks</button>
            <button type="button" className="quiet" disabled={busy}
              onClick={() => edit({ op: "stack", revision: memory.revision, left: compare[0], right: compare[1], together: false }, "Shots separated.", () => setCompare([]))}
            >Different shots</button></>}
          <label>Move {compare.length} photos to <select value={moving} onChange={(event) => setMoving(event.target.value)}>
            <option value="">Choose memory</option><option value="new">New memory</option>
            {memories.filter((item) => item.id !== memory.id).map((item) => <option value={item.id} key={item.id}>{item.title}</option>)}
          </select></label>
          <button type="button" className="quiet" disabled={busy || !moving} onClick={() => move()}>Move selected photos</button>
          <button type="button" className="quiet" disabled={busy || photos.length === 0 || photos.some((photo) => !compare.includes(photo.id)) || !moving || moving === "new"}
            onClick={() => move(true)}>Merge into selected memory</button>
        </div>
      </div>}
    </section>
    <MemoryStory project={project} detail={initial} />
    <div className="editor-footer">
      <Link className="quiet" href={back} onNavigate={() => {
        if (!returnPage) rememberMemoryNavigation(project, memory.id, "board", heroImage.current);
      }}>Return</Link>
      <button type="button" disabled={busy || (!draftPicks && memory.selection_accepted)} onClick={() => edit({ op: "selection", fields: {
        revision: selection.revision, picks: selection.picks, hero: selection.hero,
      } }, "Photo picks saved.", () => setDraftPicks(null))}>Save {selection.picks.length} picks</button>
      {draftPicks && <button type="button" className="quiet" onClick={() => setDraftPicks(null)}>Reset picks</button>}
      {(error || notice) && <p role={error ? "alert" : "status"}>{error || notice}</p>}
      {undo && <button className="quiet" disabled={busy} onClick={() => void mutate({ type: "board", input: { op: "undo", change: undo } },
        (result) => { setUndo(null); setNotice(result.message); setDraftPicks(null); })}>Undo stack change</button>}
    </div>
  </div>;
}
