"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, Check, Layers, Pin, Star } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MemoryStory } from "./InlineMemory";
import type { listMemories, MemoryPhoto, readMemory } from "@7book/domain/memories";
import type { Pick } from "@7book/selection";
import { PhotoLightbox } from "../../PhotoLightbox";
import { PhotoScore } from "../../PhotoScore";
import { PhotoMap } from "../../PhotoMap";
import { PhotoSearch, type PhotoMatches } from "../../PhotoSearch";
import { SimilarityView } from "../../SimilarityView";
import { PhotoStrip } from "./PhotoStrip";
import { useWorkspace, WorkspaceError, workspaceRequest } from "./workspace-client";
import { playMemoryNavigation, rememberMemoryNavigation } from "./memory-motion";
import { occurrenceLabel, occurrenceLink, type OccurrenceIndex } from "@7book/book/occurrences";

type Detail = NonNullable<Awaited<ReturnType<typeof readMemory>>>;
type Picks = { picks: Pick[]; hero: string | null };
type Pending = Picks & { revision: number; selectionRevision: number; membershipRevision: number; stackRevision: number };
const points = (value: number) => (value * 100).toFixed(1);

function usePicks(project: string, detail: Detail) {
  const router = useRouter();
  const { memory } = detail;
  const key = "7book-picks-" + memory.id;
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirmed, setConfirmed] = useState<(Picks & { revision: number }) | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const queue = useRef<Pending | null>(null);
  const running = useRef(false);
  const latest = useRef(memory);
  latest.current = memory;
  const accepted = memory.selection_accepted || Boolean(confirmed && confirmed.revision > memory.revision);
  const saved = confirmed && confirmed.revision > memory.revision ? confirmed :
    { picks: detail.picks, hero: memory.hero };
  const selection = pending ?? saved;

  useEffect(() => {
    try {
      const json = sessionStorage.getItem(key);
      if (json) { const value = JSON.parse(json) as Pending; queue.current = value; setPending(value); }
    } catch {}
  }, [key]);
  useEffect(() => {
    const resume = () => setError("");
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, []);

  function enqueue(next: Pending) {
    queue.current = next;
    setPending(next);
    sessionStorage.setItem(key, JSON.stringify(next));
  }

  useEffect(() => {
    if (!pending || saving || error || running.current) return;
    const timer = window.setTimeout(async () => {
      if (queue.current !== pending || running.current) return;
      running.current = true;
      setSaving(true);
      const current = latest.current;
      const samePhotos = (record: Detail["memory"]) => record.selection_revision === pending.selectionRevision
        && record.membership_revision === pending.membershipRevision && record.stack_revision === pending.stackRevision;
      const expected = samePhotos(current) ? Math.max(pending.revision, current.revision) : pending.revision;
      const persist = (revision: number) => workspaceRequest(project, { type: "memory", memory: memory.id, input: { op: "selection",
        fields: { revision, picks: pending.picks, hero: pending.hero } } });
      try {
        const result = await persist(expected).catch(async (error: unknown) => {
          if (!(error instanceof WorkspaceError) || error.code !== "REVISION_CONFLICT") throw error;
          const refreshed: Detail = await workspaceRequest(project, undefined, "?memory=" + memory.id);
          if (!samePhotos(refreshed.memory) || refreshed.memory.revision <= expected) throw error;
          return persist(refreshed.memory.revision);
        });
        setConfirmed({ picks: pending.picks, hero: pending.hero, revision: result.revision });
        if (queue.current === pending) {
          queue.current = null;
          setPending(null);
          sessionStorage.removeItem(key);
        } else if (queue.current) {
          enqueue({ ...queue.current, revision: result.revision, selectionRevision: pending.selectionRevision + 1, stackRevision: pending.stackRevision + 1 });
        }
        router.refresh();
      } catch (error) { setError(error instanceof Error ? error.message : "Could not save your picks."); }
      finally { running.current = false; setSaving(false); }
    }, 240);
    return () => window.clearTimeout(timer);
  }, [pending, saving, error, project, memory.id, router]);

  function change(picks: Pick[], preferred = selection.hero) {
    const base = queue.current;
    const hero = picks.some((pick) => pick.asset === preferred) ? preferred : picks[0]?.asset ?? null;
    enqueue({ picks, hero, revision: base?.revision ?? Math.max(memory.revision, confirmed?.revision ?? 0),
      selectionRevision: base?.selectionRevision ?? memory.selection_revision, membershipRevision: base?.membershipRevision ?? memory.membership_revision,
      stackRevision: base?.stackRevision ?? memory.stack_revision });
    setError("");
  }

  return { selection, accepted, change, saving, error, pending, retry: () => { router.refresh(); setError(""); },
    discard: () => { queue.current = null; setPending(null); setError(""); sessionStorage.removeItem(key); } };
}

export function MemoryEditor({ project, initial, memories, returnPage, collaborator, initialPhoto, occurrences }: {
  project: string; initial: Detail; memories: Awaited<ReturnType<typeof listMemories>>["memories"]; returnPage?: string; collaborator?: boolean;
  initialPhoto?: string;
  occurrences?: OccurrenceIndex;
}) {
  const { memory, photos, suggestion } = initial;
  const modern = Boolean(occurrences && memory.place_id);
  const router = useRouter();
  const [showAllScores, setShowAllScores] = useState(false);
  const editing = usePicks(project, initial);
  const [conflictPicks, setConflictPicks] = useState<Picks>(() => ({
    picks: initial.savedPlacePicks.map(({ asset, pinned }) => ({ asset, pinned })),
    hero: initial.savedPlacePicks.find(({ was_hero }) => was_hero)?.asset ?? initial.savedPlacePicks[0]?.asset ?? null,
  }));
  const selection = memory.place_pick_conflict ? conflictPicks : editing.selection;
  function change(picks: Pick[], preferred = selection.hero) {
    if (!memory.place_pick_conflict) return editing.change(picks, preferred);
    setConflictPicks({ picks, hero: picks.some(({ asset }) => asset === preferred) ? preferred : picks[0]?.asset ?? null });
  }
  const [replacement, setReplacement] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(() => photos.some((photo) => photo.id === initialPhoto) ? initialPhoto! : null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [similarPhotos, setSimilarPhotos] = useState<string[] | null>(null);
  const [matches, setMatches] = useState<PhotoMatches | null>(null);
  const [stack, setStack] = useState<string | null>(null);
  const [compare, setCompare] = useState<string | null>(null);
  const [against, setAgainst] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<{ change: string } | { revision: number; included: boolean } | null>(null);
  const { busy, error, mutate } = useWorkspace(project);
  const conflictSelectionValid = selection.picks.length > 0 && selection.picks.length <= memory.pick_count &&
    selection.picks.every(({ asset }) => photos.some((photo) => photo.id === asset && !photo.excluded)) &&
    new Set(selection.picks.map(({ asset }) => photos.find(({ id }) => id === asset)?.stack)).size === selection.picks.length;
  const hero = photos.find((photo) => photo.id === selection.hero);
  const heroImage = useRef<HTMLImageElement>(null);
  useEffect(() => playMemoryNavigation(project, "detail", () => heroImage.current), [project, memory.id]);
  const path = "/projects/" + project;
  const returnOccurrence = initialPhoto && occurrences?.byAsset[initialPhoto]?.find((item) => item.memory === memory.id);
  const back = returnPage ? returnOccurrence ? occurrenceLink(project, returnOccurrence) : path + "?view=book&page=" + encodeURIComponent(returnPage) : path + "?view=memories#memory-" + memory.id;
  const byStack = Map.groupBy(photos, (photo) => photo.stack);
  const selectedIds = new Set(selection.picks.map((pick) => pick.asset));
  const alternatives = photos.filter((photo) => !selectedIds.has(photo.id));
  const arranged = [...selection.picks.flatMap((pick) => photos.find((photo) => photo.id === pick.asset) ?? []), ...alternatives];
  const nearbyIds = similarPhotos ? new Set(similarPhotos) : null;
  const ranks = matches && new Map(matches.ids.map((id, index) => [id, index]));
  const searchPhotos = ranks ? arranged.filter(({ id }) => ranks.has(id)) : null;
  if (matches?.visual && searchPhotos && ranks) searchPhotos.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!);
  const candidates = searchPhotos ? searchPhotos.filter(({ id }) => !nearbyIds || nearbyIds.has(id)) : arranged;
  const viewOrder = viewing && candidates.some(({ id }) => id === viewing) && matches ? candidates
    : viewing && nearbyIds?.has(viewing) ? arranged.filter(({ id }) => nearbyIds.has(id)) : arranged;
  const viewIndex = viewOrder.findIndex(({ id }) => id === viewing);
  const viewed = viewOrder[viewIndex];
  const stackRepresentatives = new Set([...Map.groupBy(arranged, (photo) => photo.stack).values()]
    .map((group) => (group.find((photo) => photo.stackKey) ?? group[0]).id));
  const comparePhoto = photos.find(({ id }) => id === compare);
  const againstPhoto = photos.find(({ id }) => id === against);
  const suggested = suggestion.picks.some((item) => !selectedIds.has(item.asset));
  const changingPicks = Boolean(editing.pending);
  const busyEdit = busy || changingPicks;

  function edit(input: unknown, message: string, after?: () => void) {
    if (busyEdit) return;
    void mutate({ type: "memory", memory: memory.id, input }, (result) => {
      setUndo(result.change ? { change: result.change } : null);
      setNotice(message);
      after?.();
    });
  }

  function choose(photo: MemoryPhoto) {
    if (photo.excluded) return;
    const pick = selection.picks.find((item) => item.asset === photo.id);
    if (modern && !memory.place_pick_conflict) {
      if (pick) { edit({ op: "photoPreference", revision: memory.revision, asset: photo.id, mode: "leave" }, "Photo left out."); return; }
      if (selection.picks.some((item) => photos.find(({ id }) => id === item.asset)?.stack === photo.stack) || selection.picks.length >= memory.pick_count) {
        setReplacement(photo.id); return;
      }
      edit({ op: "photoPreference", revision: memory.revision, asset: photo.id, mode: "keep" }, "Photo kept in your book."); return;
    }
    if (pick?.pinned) { setNotice("Unpin this photo first to remove it from your picks."); return; }
    if (pick) { change(selection.picks.filter((item) => item.asset !== photo.id)); return; }
    const conflict = selection.picks.some((item) => photos.find(({ id }) => id === item.asset)?.stack === photo.stack);
    if (conflict || selection.picks.length >= memory.pick_count) { setReplacement(photo.id); return; }
    change([...selection.picks, { asset: photo.id, pinned: false }]);
  }

  function include(included = !memory.included, revision = memory.revision) {
    if (busyEdit) return;
    void mutate({ type: "memory", memory: memory.id, input: { op: "story", fields: { revision, included } } }, (result) => {
      setUndo({ revision: Number(result.revision), included: !included });
      setNotice(included ? "Memory included in the book." : "Memory left out of the book.");
    });
  }

  function changeOrder(photo: string, delta: number) {
    const index = selection.picks.findIndex((pick) => pick.asset === photo);
    const next = [...selection.picks];
    if (!next[index + delta]) return;
    if (modern) { edit({ op: "pickOrder", revision: memory.revision, asset: photo, other: next[index + delta].asset }, "Photo order saved."); return; }
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    change(next);
  }

  function applySuggestions() {
    const picks = selection.picks.filter((pick) => pick.pinned);
    const stackOf = new Map(photos.map((photo) => [photo.id, photo.stack]));
    const occupied = new Set(picks.map((pick) => stackOf.get(pick.asset)));
    for (const proposed of suggestion.picks) {
      const stack = stackOf.get(proposed.asset);
      if (picks.length >= memory.pick_count) break;
      if (!stack || occupied.has(stack)) continue;
      picks.push({ asset: proposed.asset, pinned: false });
      occupied.add(stack);
    }
    change(picks, suggestion.hero);
  }

  const replacementPhoto = photos.find(({ id }) => id === replacement);
  const conflicts = replacementPhoto ? selection.picks.filter((pick) => photos.find(({ id }) => id === pick.asset)?.stack === replacementPhoto.stack) : [];
  const replaceable = (conflicts.length ? conflicts : selection.picks).filter((pick) => !pick.pinned);

  return <div className="workspace-content memory-editor">
    <div className="photo-actions"><Link className="quiet" href={back} scroll={!!returnPage} onNavigate={() => {
      if (!returnPage) rememberMemoryNavigation(project, memory.id, "board", heroImage.current);
    }}>{returnPage ? "← Return to spread" : "← Back to memories"}</Link>
      {memory.trip && <Link className="quiet button" scroll={false} href={path + "?view=memories#trip-" + memory.trip}>Go to trip</Link>}
      {memory.included && (modern && occurrences?.byMemory[memory.id]?.length ? <Link href={occurrenceLink(project, occurrences.byMemory[memory.id][0])}>
        {occurrences.byMemory[memory.id][0].page === occurrences.byMemory[memory.id].at(-1)!.page ? occurrenceLabel(occurrences.byMemory[memory.id][0]) : `Pages ${occurrences.byMemory[memory.id][0].page}–${occurrences.byMemory[memory.id].at(-1)!.page}`}</Link>
        : <Link className="icon-button" aria-label="Preview this memory" title="Preview this memory"
          href={`/projects/${project}?view=book&memory=${memory.id}&zoom=1#book-pages`}><BookOpen size={21} /></Link>)}
      {modern && <Link href={`/projects/${project}?view=book&place=${memory.place_id}`}>{initial.context.location || memory.title}</Link>}
    </div>
    <section className={"memory-hero memory-editor-hero accent-" + memory.accent % 4 + (hero ? "" : " no-hero")}>
      <MemoryStory project={project} detail={initial} include={() => include()} collaborator={collaborator}
        extra={!memory.place_id && photos.length > 0 && memories.length > 1 ? <details><summary>Merge into another memory</summary>
          <p>This moves every photo and leaves this story outside the book.</p>
          {memories.filter(({ id }) => id !== memory.id).map((target) =>
            <button className="quiet" key={target.id} disabled={busyEdit} onClick={() => edit({ op: "move", revision: memory.revision,
              assets: photos.map(({ id }) => id), to: target.id, merge: true }, "Memory photos merged.")}>{target.title}</button>)}
        </details> : undefined} />
      {hero && <button className="memory-hero-photo" type="button" aria-label="Open featured photo" onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true }); setViewing(hero.id);
      }}>
        <img key={hero.id} ref={heroImage} src={"/api/photos/" + hero.id + "/preview"} alt=""
          onError={(event) => {
            if (event.currentTarget.src.endsWith("/preview")) event.currentTarget.src = "/api/photos/" + hero.id + "/thumbnail";
          }} style={{ objectPosition: hero.focal_x * 100 + "% " + hero.focal_y * 100 + "%" }} />
      </button>}
    </section>
    <section className="workspace-section memory-curation" aria-label="Photo picks">
      <div className="section-heading"><h2>Photos <small className="pill" aria-live="polite">{modern ? `${selection.picks.length} picked` : `${selection.picks.length}/${memory.pick_count} picked`}</small></h2>
        {editing.saving && <small role="status">Saving picks…</small>}
        {memory.automatic_picks && !editing.accepted && !changingPicks && photos.some((photo) => !photo.excluded) &&
          <small role="status">Choosing picks…</small>}
      </div>
      {memory.place_pick_conflict && <div className="photo-actions" role="status">
        <span>{memory.place_pick_conflict} Your previous choices are still saved. Adjust the checks on the photos below.</span>
        <button type="button" disabled={busy || !conflictSelectionValid} onClick={() => void mutate({ type: "memory", memory: memory.id,
          input: { op: "resolvePlacePicks", fields: { revision: memory.revision, ...selection } } }, () => setNotice("Saved picks updated."))}>
          Use these picks
        </button>
      </div>}
      {!!photos.length && <PhotoSearch project={project} memory={memory.id} ready shared={collaborator} version={memory.revision}
        visibleCount={matches ? candidates.length : undefined} onChange={setMatches} />}
      <div className="photo-view-tools">
        {!collaborator && <PhotoMap project={project} memory={memory.id} assets={(searchPhotos ?? photos).map(({ id }) => id)}
          openPhoto={(id, opener) => { opener.focus({ preventScroll: true }); setViewing(id); }} />}
        <SimilarityView assets={(searchPhotos ?? photos).map(({ id }) => id)} project={project} inBook onFilter={setSimilarPhotos}
          photos={(searchPhotos ?? photos).map(({ id, assessment, legacy }) => ({ id, member: memory.id,
            score: assessment?.score ?? legacy?.score ?? null, keeper: selectedIds.has(id) }))}
          openPhoto={(id, opener) => { opener.focus({ preventScroll: true }); setViewing(id); }} />
      </div>
      {editing.error && <div role="alert" className="photo-actions">
        {editing.error}<button className="quiet" onClick={editing.retry}>Try again</button><button className="quiet" onClick={editing.discard}>Discard local picks</button>
      </div>}
      {(error || notice) && <div className="photo-actions" role={error ? "alert" : "status"}><span>{error || notice}</span>
        {undo && ("change" in undo ? <button className="quiet" disabled={busyEdit} onClick={() => void mutate({ type: "board",
          input: { op: "undo", change: undo.change } }, () => { setUndo(null); setNotice("Change undone."); })}>Undo</button>
          : <button className="quiet" disabled={busyEdit} onClick={() => include(undo.included, undo.revision)}>Undo</button>)}
      </div>}
      {!!suggestion.picks.length && <details><summary>{editing.accepted && suggested ? "Review suggested picks" : "How picks are suggested"}</summary>
        <p>Each score shows the points that photo earned when it was suggested. Variety is measured against the earlier picks in that round.</p>
        {suggestion.comparison ? <details className="comparison-ballots">
          <summary>Photo comparison order</summary>
          {suggestion.comparison.ballots.length ? suggestion.comparison.ballots.map((ballot, index, ballots) =>
            <details key={index}><summary>{index === ballots.length - 1 ? "Final comparison" : `Comparison group ${index + 1}`}</summary>
              {[ballot.forward, ballot.reverse].map((order, pass) => <div key={pass}>
                <p>Pass {pass + 1}, highest to lowest</p>
                <PhotoStrip compact>{order.map((asset, rank) => <button type="button" className="suggestion-photo cover-option" key={asset}
                  aria-label={`Open comparison rank ${rank + 1}`} onClick={() => setViewing(asset)}>
                  <img src={`/api/photos/${asset}/thumbnail`} alt="" loading="lazy" /><span className="tile-score">{rank + 1}</span>
                </button>)}</PhotoStrip>
              </div>)}
            </details>) : <p>This comparison was saved before individual passes were recorded.</p>}
          <ol>{Object.entries(suggestion.comparison.scores).sort((a, b) => b[1] - a[1]).map(([asset, score]) =>
            <li key={asset}><button type="button" className="quiet comparison-result" onClick={() => setViewing(asset)}>
              <img src={`/api/photos/${asset}/thumbnail`} alt="" loading="lazy" /> {points(score)}/100 comparison score
            </button></li>)}</ol>
        </details> : <p>The individual assessment supplies the quality points while a comparison is unavailable.</p>}
        <div className="pick-calculations">
          {Object.entries(suggestion.calculations).filter(([, result]) => result.included || showAllScores)
            .sort(([, left], [, right]) => Number(right.included) - Number(left.included) || left.round - right.round || right.total - left.total)
            .map(([asset, result]) => <details key={asset}>
              <summary className="pick-calculation"><img src={`/api/photos/${asset}/thumbnail`} alt="" loading="lazy" />
                <span>{result.included ? `Suggested in round ${result.round}` : `Considered in round ${result.round}`}</span>
                <strong>{points(result.total)} points</strong></summary>
              <dl className="pick-weight-list">
                <div><dt>Memory comparison</dt><dd>{points(result.comparison)}</dd></div>
                <div><dt>7book assessment</dt><dd>{points(result.assessment)}</dd></div>
                <div><dt>Visual variety and subjects</dt><dd>{points(result.variety)}</dd></div>
                <div><dt>People coverage</dt><dd>{points(result.people)}</dd></div>
                <div><dt>Shot types</dt><dd>{points(result.shot)}</dd></div>
                <div><dt>Capture times</dt><dd>{points(result.time)}</dd></div>
              </dl>
              <button type="button" className="quiet" onClick={() => setViewing(asset)}>Open photo</button>
            </details>)}
        </div>
        {Object.values(suggestion.calculations).some((result) => !result.included) && <button className="quiet" type="button"
          onClick={() => setShowAllScores(!showAllScores)} aria-expanded={showAllScores}>{showAllScores ? "Hide other photos" : "Show other photos considered"}</button>}
        {editing.accepted && suggested && <>
          <p>{suggestion.picks.length} suggested photos. Pinned photos stay in your picks.</p>
          <PhotoStrip>{suggestion.picks.map((item) => {
            const name = photos.find(({ id }) => id === item.asset)?.name ?? "suggested photo";
            const reason = suggestion.explanations[item.asset];
            return <button className="suggestion-photo" key={item.asset} type="button"
              aria-label={`Open ${name}${reason ? " · " + reason : ""}`} title={reason} onClick={() => setViewing(item.asset)}>
              <img src={"/api/photos/" + item.asset + "/thumbnail"} alt="" loading="lazy" />
            </button>;
          })}</PhotoStrip>
          {!modern && <button className="quiet" onClick={applySuggestions}>Use suggested picks</button>}
        </>}
      </details>}
      {replacementPhoto && <div className="replacement-picker" role="group" aria-label="Replace a pick">
        <p>{replaceable.length ? "Which photo should this replace?" : "Unpin a pick before replacing it."}</p>
        <div className="photo-actions">{replaceable.map((pick) => <button className="quiet suggestion-photo" key={pick.asset}
          aria-label={"Replace " + (photos.find(({ id }) => id === pick.asset)?.name ?? "pick")} onClick={() => {
            if (modern) { edit({ op: "photoPreference", revision: memory.revision, asset: replacementPhoto.id, mode: "replace", replace: pick.asset }, "Photo replaced and kept.", () => setReplacement(null)); return; }
            change(selection.picks.map((item) => item.asset === pick.asset ? { asset: replacementPhoto.id, pinned: false } : item),
              selection.hero === pick.asset ? replacementPhoto.id : selection.hero);
            setReplacement(null);
          }}><img src={"/api/photos/" + pick.asset + "/thumbnail"} alt="" loading="lazy" /></button>)}
          <button className="quiet" onClick={() => setReplacement(null)}>Cancel</button>
        </div>
      </div>}
      {!photos.length && <p>Photos added to this memory will appear here.</p>}
      <div className="curation-grid">
        {candidates.filter((photo) => matches || (nearbyIds ? nearbyIds.has(photo.id) : selectedIds.has(photo.id) || stackRepresentatives.has(photo.id) || compare)).map((photo) => {
          const pick = selection.picks.find((item) => item.asset === photo.id);
          const stackSize = byStack.get(photo.stack)?.length ?? 0;
          return <div key={photo.id} className={"board-tile curation-tile" + (!pick && editing.accepted && selection.picks.length ? " alternate" : "")}>
            <button className="board-picture" aria-label={"Open " + photo.name} onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              if (compare && compare !== photo.id) setAgainst(photo.id); else setViewing(photo.id);
            }}>
              <img src={"/api/photos/" + photo.id + "/thumbnail"} alt="" loading="lazy" decoding="async" />
            </button>
            <PhotoScore score={photo.assessment?.score ?? photo.legacy?.score} />
            {occurrences?.byAsset[photo.id]?.find((item) => item.memory === memory.id) && <Link className="tile-page-link"
              href={occurrenceLink(project, occurrences.byAsset[photo.id].find((item) => item.memory === memory.id)!)}>
              {occurrenceLabel(occurrences.byAsset[photo.id].find((item) => item.memory === memory.id)!)}</Link>}
            {!photo.excluded && <button className={"check-circle tile-select" + (pick ? " current-pick" : "")} aria-pressed={Boolean(pick)}
              aria-label={pick ? "Remove pick" : "Pick photo"} title={pick ? "Remove pick" : "Pick photo"} onClick={() => choose(photo)}><Check size={16} /></button>}
            {pick?.pinned && <span className="tile-badge tile-keeper" role="img" aria-label="Pinned" title="Pinned"><Pin size={15} /></span>}
            {selection.hero === photo.id && <span className="tile-badge curation-featured" role="img" aria-label="Featured" title="Featured"><Star size={15} /></span>}
            {stackSize > 1 && <button className="tile-badge tile-stack stack-trigger" aria-label={"Open stack of " + stackSize + " photos"}
              title={`${stackSize} similar photos`} onClick={() => { setStack(photo.stack); setViewing(photo.id); }}><Layers size={15} />{stackSize}</button>}
          </div>;
        })}
      </div>
      {compare && !against && <p role="status">Open a second photo to compare. <button className="quiet" onClick={() => setCompare(null)}>Cancel</button></p>}
      {comparePhoto && againstPhoto && <div className="replacement-picker" aria-label="Compare photos">
        <div className="comparison">{[comparePhoto, againstPhoto].map((photo) =>
          <img key={photo.id} src={"/api/photos/" + photo.id + "/thumbnail"} alt={photo.name} />)}</div>
        <div className="photo-actions">
          {comparePhoto.stack !== againstPhoto.stack && <button className="quiet" disabled={busyEdit}
            onClick={() => edit({ op: "stackGroup", revision: memory.revision, asset: compare, destination: against }, "Stacks merged.",
              () => { setCompare(null); setAgainst(null); })}>Merge stacks</button>}
          <button className="quiet" disabled={busyEdit} onClick={() => edit({ op: "stack", revision: memory.revision, left: compare, right: against, together: false },
            "Shots separated.", () => { setCompare(null); setAgainst(null); })}>Different shots</button>
          <button className="quiet" onClick={() => { setCompare(null); setAgainst(null); }}>Close comparison</button>
        </div>
      </div>}
    </section>
    {viewed && <PhotoLightbox asset={viewed.id} project={project} label={viewed.name} score={viewed.assessment?.score ?? viewed.legacy?.score} collaborator={collaborator}
      occurrences={occurrences ? occurrences.byAsset[viewed.id] ?? [] : undefined} scopedPlace={modern ? { id: memory.place_id!, title: initial.context.location || memory.title } : undefined}
      scopedMemory={memory.id} onLocate={(url) => { if (!busyEdit) router.push(url); else setNotice("Saving your photo changes. Try again shortly."); }}
      close={() => { setViewing(null); setStack(null); }}
      previous={viewIndex > 0 ? () => { setStack(null); setViewing(viewOrder[viewIndex - 1].id); } : undefined}
      next={viewIndex < viewOrder.length - 1 ? () => { setStack(null); setViewing(viewOrder[viewIndex + 1].id); } : undefined}
      actions={<>
        {!viewed.excluded && <button className="icon-button" aria-pressed={selectedIds.has(viewed.id)} aria-label={selectedIds.has(viewed.id) ? "Remove pick" : "Pick photo"}
          title={selectedIds.has(viewed.id) ? "Remove pick" : "Pick photo"} onClick={() => { choose(viewed); if (!selectedIds.has(viewed.id)) setViewing(null); }}><Check size={20} /></button>}
        {selectedIds.has(viewed.id) && <>
          <button className="icon-button" aria-pressed={selection.picks.some((pick) => pick.asset === viewed.id && pick.pinned)}
            aria-label="Pin pick" title="Pin pick" onClick={() => modern ? edit({ op: "photoPreference", revision: memory.revision, asset: viewed.id,
              mode: selection.picks.some((pick) => pick.asset === viewed.id && pick.pinned) ? "unpin" : "keep" }, "Photo preference saved.")
              : change(selection.picks.map((pick) => pick.asset === viewed.id ? { ...pick, pinned: !pick.pinned } : pick))}><Pin size={20} /></button>
          <button className="icon-button" aria-pressed={selection.hero === viewed.id} aria-label="Feature photo" title="Feature photo"
            onClick={() => modern ? edit({ op: "photoPreference", revision: memory.revision, asset: viewed.id, mode: "feature" }, "Photo featured.") : change(selection.picks, viewed.id)}><Star size={21} /></button>
        </>}
        {(byStack.get(viewed.stack)?.length ?? 0) > 1 && <button className="icon-button" aria-label="Similar shots" aria-expanded={Boolean(stack)} title="Similar shots"
          onClick={() => setStack(stack ? null : viewed.stack)}><Layers size={20} /></button>}
      </>} infoActions={<div className="photo-actions">
            <button className="quiet" onClick={() => { setCompare(viewed.id); setAgainst(null); setViewing(null); }}>Compare with another photo</button>
            {!selectedIds.has(viewed.id) && <button className="quiet" disabled={busyEdit} onClick={() => edit({ op: "exclude", revision: memory.revision,
              asset: viewed.id, excluded: !viewed.excluded }, viewed.excluded ? "Photo restored." : "Photo excluded.")}>{viewed.excluded ? "Restore photo" : "Exclude photo"}</button>}
            {selection.picks.findIndex(({ asset }) => asset === viewed.id) > 0 &&
              <button className="quiet" onClick={() => changeOrder(viewed.id, -1)}>Move pick left</button>}
            {selectedIds.has(viewed.id) && selection.picks.at(-1)?.asset !== viewed.id &&
              <button className="quiet" onClick={() => changeOrder(viewed.id, 1)}>Move pick right</button>}
      </div>}>
      {stack && <div className="lightbox-info" aria-label="Compare similar shots">
        <PhotoStrip>{byStack.get(stack)?.map((photo) => <button className="suggestion-photo" key={photo.id}
          aria-label={"View " + photo.name} aria-pressed={viewed.id === photo.id} onClick={() => setViewing(photo.id)}>
          <img src={"/api/photos/" + photo.id + "/thumbnail"} alt="" loading="lazy" />
        </button>)}</PhotoStrip>
        {!viewed.excluded && !viewed.stackKey && <button type="button" className="quiet" disabled={busyEdit}
          onClick={() => edit({ op: "stackKey", revision: memory.revision, asset: viewed.id }, "Key photo updated.")}>Make key photo</button>}
        {viewed.stackKey && <span>Key photo</span>}
        <button className="quiet" disabled={busyEdit} onClick={() => edit({ op: "stackGroup", revision: memory.revision, asset: viewed.id, destination: null },
          "Photo moved out of the stack.", () => setStack(null))}>Split out</button>
      </div>}
      {notice && <span className="sr-only" role="status">{notice}</span>}
    </PhotoLightbox>}
    {!collaborator && !memory.place_id && <details className="memory-delete"><summary>Manage memory</summary>
      {confirmDelete ? <div className="photo-actions" role="group" aria-label="Confirm memory deletion">
        <p>This removes the memory and its spread. Its photos will move to Unsorted.</p>
        <button type="button" disabled={busyEdit} onClick={() => edit({ op: "delete", revision: memory.revision }, "Memory deleted.",
          () => router.replace(path + "?view=memories"))}>Delete memory</button>
        <button type="button" className="quiet" disabled={busyEdit} onClick={() => setConfirmDelete(false)}>Cancel</button>
        {error && <p role="alert">{error}</p>}
      </div> : <button type="button" className="quiet" onClick={() => setConfirmDelete(true)}>Delete memory</button>}
    </details>}
  </div>;
}
