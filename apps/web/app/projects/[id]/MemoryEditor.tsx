"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { listMemories, MemoryPhoto, readMemory } from "@7book/domain/memories";
import type { Pick } from "@7book/selection";
import { useWorkspace, workspaceRequest } from "./workspace-client";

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

function StoryDraft({ detail, busy, run }: { detail: Detail; busy: boolean; run: (input: unknown) => void }) {
  const draft = detail.draft;
  const [context, setContext] = useState(draft?.context ?? "");
  const [guided, setGuided] = useState(false);
  const [step, setStep] = useState(0);
  const questions = ["What do you remember most?", "Who was with you, if you’d like to say?", "What small detail would you like to keep?"];
  const [answers, setAnswers] = useState(["", "", ""]);
  const revision = detail.memory.revision;
  const request = () => run({ op: "request", revision, context: [...answers, context].filter(Boolean).join("\n").slice(0, 2600) });
  return <details className="story-draft" open={draft?.state === "pending" || draft?.state === "ready" || undefined}>
    <summary>Write with AI</summary>
    <p>7book uses the local model and selected photo observations to draft a story for you to review.</p>
    <label>What would you like to remember?<textarea rows={3} maxLength={1800} value={context} onChange={(event) => setContext(event.target.value)} /></label>
    <div className="photo-actions">
      <button type="button" className="quiet" disabled={busy} onClick={() => setGuided(!guided)}>{guided ? "Stop questions" : "Tell me a little more"}</button>
      <button type="button" disabled={busy || draft?.state === "pending"} onClick={request}>{draft ? "Regenerate draft" : "Just draft it"}</button>
    </div>
    {guided && <div className="interview form-stack">
      <label>{questions[step]}<textarea rows={2} maxLength={250} value={answers[step]}
        onChange={(event) => setAnswers(answers.map((answer, index) => index === step ? event.target.value : answer))} /></label>
      <div className="photo-actions">
        <button className="quiet" type="button" disabled={step === 0} onClick={() => setStep(step - 1)}>Previous question</button>
        <button className="quiet" type="button" onClick={() => step === questions.length - 1 ? setGuided(false) : setStep(step + 1)}
          >{step === questions.length - 1 ? "Finish questions" : answers[step] ? "Next question" : "Skip question"}</button>
        <button className="quiet" type="button" onClick={() => { setAnswers(["", "", ""]); setStep(0); }}>Clear answers</button>
      </div>
    </div>}
    {draft?.state === "pending" && <p role="status">Drafting on the local model. You can keep editing.</p>}
    {draft?.state === "failed" && <p role="status">The local draft could not finish. Try again or write in the story fields.</p>}
    {draft?.state === "applied" && <p role="status">Draft applied.</p>}
    {draft?.state === "ready" && draft.output && <DraftFields key={draft.id} draft={draft.output} busy={busy}
      stale={draft.revision !== revision} run={(fields) => run({ op: "apply", revision, draft: draft.id, ...fields })} />}
    {draft && <button className="quiet" type="button" disabled={busy} onClick={() => {
      run({ op: "discard", draft: draft.id }); setContext(""); setAnswers(["", "", ""]);
    }}>{draft.state === "pending" ? "Cancel draft" : "Discard draft and answers"}</button>}
  </details>;
}

function DraftFields({ draft, busy, stale, run }: {
  draft: NonNullable<NonNullable<Detail["draft"]>["output"]>; busy: boolean; stale: boolean;
  run: (input: { title?: string; description?: string }) => void;
}) {
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description);
  return <div className="form-stack draft-fields">
    {stale && <p role="status">The memory changed while this draft was running. Compare it with your current story before applying it.</p>}
    <label>Draft title<input maxLength={70} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
    <label>Draft description<textarea maxLength={600} rows={4} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
    {draft.uncertainties?.map((item, index) => <small key={index}>{item}</small>)}
    <div className="photo-actions">
      <button type="button" className="quiet" disabled={busy || !title.trim()} onClick={() => run({ title })}>Apply title</button>
      <button type="button" className="quiet" disabled={busy || !description.trim()} onClick={() => run({ description })}>Apply description</button>
      <button type="button" disabled={busy || !title.trim() || !description.trim()} onClick={() => run({ title, description })}>Apply both</button>
    </div>
  </div>;
}

export function MemoryEditor({ project, initial, memories, returnPage }: {
  project: string; initial: Detail; memories: Awaited<ReturnType<typeof listMemories>>["memories"]; returnPage?: string;
}) {
  const { memory, photos, suggestion } = initial;
  const [draftPicks, setDraftPicks] = useState<{ picks: Pick[]; hero: string | null; revision: number } | null>(null);
  const [storyRevision, setStoryRevision] = useState<number | null>(null);
  const storyForm = useRef<HTMLFormElement>(null);
  const [sort, setSort] = useState("added");
  const [replacement, setReplacement] = useState("");
  const [compare, setCompare] = useState<string[]>([]);
  const [moving, setMoving] = useState("");
  const [notice, setNotice] = useState("");
  const { busy, error, mutate } = useWorkspace(project);
  const baseline = { picks: initial.picks, hero: memory.hero, revision: memory.revision };
  const selection = draftPicks ?? (memory.selection_accepted ? baseline : { ...baseline, picks: suggestion.picks, hero: suggestion.hero });
  const hero = photos.find((photo) => photo.id === selection.hero);
  const suggestionsChanged = JSON.stringify(initial.picks) !== JSON.stringify(suggestion.picks);
  const ordered = sort === "score" ? [...photos].sort((a, b) => (b.assessment?.score ?? -1) - (a.assessment?.score ?? -1)) : photos;
  const path = `/projects/${project}`;
  const back = returnPage ? path + "?view=book&page=" + encodeURIComponent(returnPage) : path + "?view=memories#memory-" + memory.id;
  const differing = suggestion.picks.filter((pick) => !initial.picks.some((saved) => saved.asset === pick.asset));
  const dropped = initial.picks.filter((pick) => !suggestion.picks.some((proposed) => proposed.asset === pick.asset));
  const photoName = (id: string) => photos.find((photo) => photo.id === id)?.name ?? "Photo";

  useEffect(() => {
    document.getElementById("memory-edit-title")?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (storyRevision === null) storyForm.current?.reset();
  }, [memory.revision, storyRevision]);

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
    void mutate({ type: "memory", memory: memory.id, input }, () => { setNotice(message); after?.(); });
  }
  function saveStory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const latitude = form.get("latitude");
    const longitude = form.get("longitude");
    if (Boolean(latitude) !== Boolean(longitude)) { setNotice("Enter both map coordinates or leave them blank."); return; }
    edit({ op: "story", fields: {
      revision: storyRevision ?? memory.revision, title: form.get("title"), description: form.get("description"),
      startDate: form.get("startDate") || null, endDate: form.get("endDate") || null, location: form.get("location"),
      included: form.has("included"), position: Number(form.get("position")),
      locationConfirmed: form.has("locationConfirmed"), coordinates: latitude && longitude ? { latitude: Number(latitude), longitude: Number(longitude) } : null,
    } }, "Story saved.", () => setStoryRevision(null));
  }
  function move(merge = false) {
    if (moving && compare.length) edit({ op: "move", revision: memory.revision, assets: compare, to: moving === "new" ? null : moving, merge },
      merge ? "Photos merged. The source story is still available in Memories." : "Photos moved.", () => { setCompare([]); setMoving(""); });
  }

  return <div className="workspace-content">
    <div className="photo-actions"><Link className="quiet" href={back}>{returnPage ? "← Return to spread" : "← Back to memories"}</Link></div>
    <section className={`memory-hero accent-${memory.accent % 4}`}>
      {hero && <Image src={`/api/photos/${hero.id}/preview`} width={1100} height={520} alt={hero.name} priority unoptimized />}
      <div><h2 tabIndex={-1} id="memory-edit-title">{memory.title}</h2>
        <p>{[memory.start_date, memory.location].filter(Boolean).join(" · ")}</p>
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
              {!photo.assessment && photo.visionState !== "pending" && photo.visionState !== "running" &&
                <button className="quiet" type="button" disabled={busy} onClick={() => void mutate({ type: "analysis", asset: photo.id, mode: "rate" })}>Rate with 7book score</button>}
            </details>
          </div>
        </li>;
      })}</ul>
      {compare.length > 0 && <div className="empty-block">
        {compare.length === 2 && <div className="comparison">{compare.map((id) => <Image key={id} src={`/api/photos/${id}/preview`}
          width={540} height={390} alt={photoName(id)} unoptimized />)}</div>}
        <div className="photo-actions">
          {compare.length === 2 && [true, false].map((together) => <button type="button" className="quiet" key={String(together)} disabled={busy}
            onClick={() => edit({ op: "stack", revision: memory.revision, left: compare[0], right: compare[1], together }, "Stack correction saved.", () => setCompare([]))}
            >{together ? "Same shot stack" : "Different shots"}</button>)}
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
    <section className="workspace-section story-section">
      <h2>Memory story</h2>
      <form ref={storyForm}
        className="form-stack" onSubmit={saveStory} onChange={() => setStoryRevision(storyRevision ?? memory.revision)}>
        <label>Title<input name="title" defaultValue={memory.title} required maxLength={70} /></label>
        <label>Description<textarea name="description" defaultValue={memory.description} rows={5} maxLength={600} /></label>
        <div className="comparison">
          <label>First day<input name="startDate" type="date" defaultValue={memory.start_date ?? ""} /></label>
          <label>Last day<input name="endDate" type="date" defaultValue={memory.end_date ?? ""} /></label>
          <label>Location label<input name="location" defaultValue={memory.location} maxLength={100} placeholder="Leave blank if unknown" /></label>
          <label>Book order<input name="position" type="number" min={1} max={100000} defaultValue={memory.position} required /></label>
        </div>
        <details><summary>Map coordinates</summary>
          <div className="comparison">
            <label>Latitude<input name="latitude" type="number" min="-90" max="90" step="any" defaultValue={memory.latitude ?? ""} /></label>
            <label>Longitude<input name="longitude" type="number" min="-180" max="180" step="any" defaultValue={memory.longitude ?? ""} /></label>
          </div>
        </details>
        <label><input type="checkbox" name="locationConfirmed" defaultChecked={memory.location_confirmed} /> Confirm this place or mark it unknown</label>
        <label><input type="checkbox" name="included" defaultChecked={memory.included} /> Include this memory in the book</label>
        <div className="photo-actions">
          <button disabled={busy}>Save story</button>
          <button className="quiet" type="button" onClick={async () => {
            if (!storyForm.current) return;
            const form = new FormData(storyForm.current);
            try {
              await workspaceRequest(project, { type: "textFit", memory: memory.id, input: {
                title: form.get("title"), description: form.get("description"), location: form.get("location"),
                start: form.get("startDate") || null, end: form.get("endDate") || null, picks: selection.picks.length,
              } });
              setNotice("This story fits the spread.");
            } catch (error) { setNotice(error instanceof Error ? error.message : "Could not check the text."); }
          }}>Check text fit</button>
        </div>
      </form>
      <StoryDraft detail={initial} busy={busy} run={(input) => {
        void mutate({ type: "story", memory: memory.id, input }, () => setStoryRevision(null));
      }} />
      <p className="field-help">Open the book preview to verify text fit and print resolution.</p>
    </section>
    <div className="editor-footer">
      <Link className="quiet" href={back}>Return</Link>
      <button type="button" disabled={busy || (!draftPicks && memory.selection_accepted)} onClick={() => edit({ op: "selection", fields: {
        revision: selection.revision, picks: selection.picks, hero: selection.hero,
      } }, "Photo picks saved.", () => setDraftPicks(null))}>Save {selection.picks.length} picks</button>
      {draftPicks && <button type="button" className="quiet" onClick={() => setDraftPicks(null)}>Reset picks</button>}
      {(error || notice) && <p role={error ? "alert" : "status"}>{error || notice}</p>}
    </div>
  </div>;
}
