"use client";

import { GeoapifyAttribution } from "../../GeoapifyAttribution";
import { ImageOff } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { photoReview, ReviewCard, ReviewUndo } from "@7book/domain/photo-review";
import type { readReplacement } from "@7book/domain/memories";
import type { PlaceOption } from "../../google-place-map";
import { PhotoLightbox } from "../../PhotoLightbox";
import { suggestionGuide } from "../../suggestion-guide";
import { useBookUploads, useUploadStatus } from "../../UploadManager";
import { WorkspaceError, workspaceRequest } from "./workspace-client";
import { PhotoStrip } from "./PhotoStrip";

type Review = Awaited<ReturnType<typeof photoReview>>;
type Applied = ReviewUndo & { asset: string; key: string };
const date = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeZone: "UTC" });
const time = new Intl.DateTimeFormat("en-AU", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
type Filter = ReviewCard["type"] | "";
const identity = (card?: ReviewCard) => card ? card.asset + ":" + card.key : "";
const queueIndex = (queue: ReviewCard[], card?: ReviewCard) => {
  const index = queue.findIndex((item) => identity(item) === identity(card));
  return index >= 0 || card?.change.kind === "exception" ? index : queue.findIndex((item) =>
    item.asset === card?.asset && item.change.kind !== "exception");
};

export function PhotoReview({ project, library, initial, focus, printOnly = false }: {
  project: string; library: string; initial: Review; focus?: string; printOnly?: boolean;
}) {
  const [review, setReview] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [details, setDetails] = useState<{ asset: string; panel?: "info" | "place" }>();
  const [filter, setFilter] = useState<Filter>("");
  const [undoType, setUndoType] = useState<Review["settings"][number]["type"]>();
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [places, setPlaces] = useState<{ key: string; options: PlaceOption[]; index: number; unavailable?: boolean }>();
  const [lookingUp, setLookingUp] = useState(false);
  const [googleLabel, setGoogleLabel] = useState<{ key: string; label: string }>();
  const active = useRef(false);
  const content = useRef<HTMLElement>(null);
  const lastInteraction = useRef(0);
  const [applied, setApplied] = useState<Applied>();
  const [finished, setFinished] = useState(false);
  const storageKey = "7book-review-undo-" + project;
  const opener = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const filmstrip = useRef<HTMLElement>(null);
  const cursorKey = "7book-review-position:" + project + ":" + (focus || (printOnly ? "print" : "all"));
  const { card } = review;
  const cardScope = identity(card);
  const currentIndex = queueIndex(review.queue, card);
  const place = card?.change.kind === "place" ? card.change : undefined;
  const lookup = place?.lookup;
  const coordinate = place?.value.placeDetails ?? (place?.value.latitude !== undefined && place.value.longitude !== undefined
    ? { latitude: place.value.latitude, longitude: place.value.longitude } : undefined);
  const savedId = place?.value.googlePlaceId;
  const saved = card?.lookupKey ? review.lookupOptions?.[card.lookupKey] : undefined;
  const matched = places?.key === cardScope ? places : saved ? { key: cardScope,
    options: saved.filter(({ id }) => !card?.rejectedVenues?.includes(id)), index: 0, unavailable: false } : undefined;
  const option = matched?.options[matched.index];
  const label = option?.label ?? (googleLabel?.key === cardScope ? googleLabel?.label : undefined);
  const position = option?.point ?? coordinate ?? (lookup?.atPin ? lookup.near : undefined);
  const mapId = option?.source === "geoapify" || option?.source === "personal" ? undefined : option?.id ?? savedId;
  const map = position || mapId ? "https://www.google.com/maps/search/?" + new URLSearchParams({
    api: "1", query: position ? position.latitude + "," + position.longitude : label || place?.value.placeLabel || "Saved place",
    ...(mapId ? { query_place_id: mapId } : {}),
  }) : undefined;

  useEffect(() => {
    const next = review.queue[currentIndex + 1]?.asset;
    if (!next) return;
    const image = new Image();
    image.src = "/api/photos/" + next + "/preview";
  }, [currentIndex, review.queue]);

  useEffect(() => {
    let mounted = true;
    async function restore(data: Review, picked: boolean) {
      if (!mounted) return;
      setOnlyPicked(picked);
      try {
        const saved: { key: string; index: number; tail?: string; count?: number; revision?: number } | null = JSON.parse(
          sessionStorage.getItem(cursorKey + (picked ? ":picked" : "")) ?? "null");
        if (!saved) { setReview(data); return; }
        let restored = data.queue.find((item) => identity(item) === saved.key);
        if (!restored && saved.key.includes(":")) {
          const [asset, key] = saved.key.split(":");
          if (data.queue.some((item) => item.asset === asset)) {
            const query = new URLSearchParams({ review: "1", prefer: asset, preferKey: key });
            if (focus) query.set("focus", focus);
            if (picked) query.set("onlyPicked", "1");
            if (printOnly) query.set("print", "1");
            const result: Review = await workspaceRequest(project, undefined, "?" + query);
            if (!mounted) return;
            if (identity(result.card) === saved.key) { data = result; restored = result.card; }
          }
        }
        restored ??= data.queue[saved.index];
        const end = saved.key === "end" && saved.tail === identity(data.queue.at(-1)) &&
          saved.count === data.queue.length && saved.revision === data.revision;
        setFinished(end);
        setReview({ ...data, card: end ? undefined : restored ?? data.card });
      } catch { setReview(data); }
    }
    let picked = false;
    try { picked = !focus && !printOnly && sessionStorage.getItem(cursorKey + ":filter") === "picked"; } catch {}
    if (picked) {
      active.current = true;
      setBusy(true);
      void workspaceRequest(project, undefined, "?review=1&onlyPicked=1")
        .then((data: Review) => restore(data, true))
        .catch(() => restore(initial, false))
        .finally(() => { if (mounted) { active.current = false; setBusy(false); } });
    } else void restore(initial, false);
    return () => { mounted = false; };
  }, [cursorKey, focus, printOnly, project]);

  useEffect(() => {
    const strip = filmstrip.current?.querySelector<HTMLElement>("[data-photo-strip]");
    const active = strip?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!strip || !active) return;
    const viewport = strip.getBoundingClientRect();
    const tile = active.getBoundingClientRect();
    if (tile.left < viewport.left) strip.scrollLeft += tile.left - viewport.left;
    else if (tile.right > viewport.right) strip.scrollLeft += tile.right - viewport.right;
  }, [currentIndex]);

  function show(next: Review, choice: ReviewCard | undefined, end = false, picked = onlyPicked) {
    setReview({ ...next, card: choice });
    setFinished(end);
    try {
      sessionStorage.setItem(cursorKey + (picked ? ":picked" : ""), JSON.stringify({
        key: end ? "end" : identity(choice), index: queueIndex(next.queue, choice), tail: identity(next.queue.at(-1)),
        count: next.queue.length, revision: next.revision,
      }));
      sessionStorage.setItem(cursorKey + ":filter", picked ? "picked" : "");
    } catch {}
  }

  async function lookupGooglePlace() {
    if (!card || card.lookupKey || !lookup && !savedId || lookingUp) return;
    setLookingUp(true);
    try {
      const { googleMapsKey, googleVenue, photoPlaceOptions } = await import("../../google-place-map");
      if (!lookup && savedId) {
        const key = await googleMapsKey();
        if (key) setGoogleLabel({ key: cardScope, label: (await googleVenue(key, savedId)).label });
        return;
      }
      if (!lookup) return;
      const found = await photoPlaceOptions(lookup);
      setPlaces({ key: cardScope, options: found.filter(({ id }) => !card.rejectedVenues?.includes(id)), index: 0 });
    } catch {
      setPlaces({ key: cardScope, options: [], index: 0, unavailable: true });
    } finally { setLookingUp(false); }
  }

  useEffect(() => {
    try {
      const saved: Applied | null = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      setApplied(saved && (!focus || saved.asset === focus) ? saved : undefined);
    } catch {}
  }, [focus, storageKey]);

  function remember(value?: Applied) {
    setApplied(value);
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {}
  }

  function open(asset: string, trigger: HTMLElement, panel?: "place") {
    if (busy) return;
    opener.current = trigger;
    setDetails({ asset, panel: panel ?? (asset === card?.asset ? "info" : undefined) });
  }

  async function advance(decision?: "apply" | "dismiss" | "skip" | "undo", restart = false, keepFocus = false, picked = onlyPicked,
    rejectVenue?: string, type = filter, selectedPlace?: NonNullable<ReviewCard["choices"]>[number]) {
    if (active.current) return;
    if (decision === "skip") {
      const next = review.queue[currentIndex + 1];
      setIssue("");
      setNotice("");
      show(review, next, !next);
      heading.current?.focus({ preventScroll: true });
      return;
    }
    active.current = true;
    setBusy(true);
    if (picked !== onlyPicked) setOnlyPicked(picked);
    setIssue("");
    setNotice("");
    try {
      const query = new URLSearchParams({ review: "1" });
      if (focus) query.set("focus", focus);
      if (printOnly) query.set("print", "1");
      if (picked) query.set("onlyPicked", "1");
      if (type) query.set("suggestion", type);
      let next: Review | undefined;
      if (card && (decision === "apply" || decision === "dismiss")) {
        const result = await workspaceRequest(project, { type: "review", input: { decision, asset: card.asset, key: selectedPlace?.key ?? card.key,
          revision: review.revision, guard: selectedPlace?.guard ?? card.guard, rejectVenue, conflictKey: selectedPlace ? card.key : undefined,
          navigation: rejectVenue ? undefined : { focus, onlyPicked: picked, printOnly, type: type || undefined },
          venue: selectedPlace?.venue ?? (decision === "apply" && option ? { id: option.id, label: option.label, text: lookup?.text, point: option.point, source: option.source } : undefined) } });
        if (rejectVenue && matched) {
          setPlaces({ ...matched, index: matched.index + 1 });
          return;
        }
        if (result.undo) remember({ ...result.undo, asset: card.asset, key: card.key });
        next = result.next;
        query.set("prefer", card.asset);
        if (decision === "dismiss" && place) query.set("placeFirst", "1");
      }
      if (decision === "undo" && applied) {
        await workspaceRequest(project, { type: "review", input: { decision, kind: applied.kind, change: applied.change } });
        remember();
        setNotice("Change undone.");
        query.set("prefer", applied.asset);
        query.set("preferKey", applied.key);
      }
      if (keepFocus && card && picked === onlyPicked) {
        query.set("prefer", card.asset); query.set("preferKey", card.key);
      }
      next ??= await workspaceRequest(project, undefined, "?" + query) as Review;
      const same = identity(next.card) === cardScope ? next.card : next.queue.find((item) => identity(item) === cardScope);
      const alternative = (decision === "apply" || decision === "dismiss") && card &&
        next.card?.asset === card.asset && next.card.change.kind !== "exception" ? next.card : undefined;
      const successor = review.queue.slice(currentIndex + 1).map((item) => identity(item))
        .find((key) => next.queue.some((item) => identity(item) === key));
      const choice = restart || decision === "undo" ? next.card :
        alternative || same || next.queue.find((item) => identity(item) === successor) ||
        (currentIndex < 0 && !finished ? next.card : undefined);
      show(next, choice, !choice && next.queue.length > 0, picked);
      setFilter(type);
      if (decision === "dismiss" && card && next.placeExhausted) {
        opener.current = heading.current;
        setDetails({ asset: card.asset, panel: "place" });
      } else if (picked === onlyPicked && (!keepFocus || next.card?.asset !== card?.asset || next.card?.key !== card?.key)) {
        requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
      }
    } catch (error) {
      if (decision === "undo" && error instanceof WorkspaceError && ["UNDO_STALE", "PHOTO_CHANGED"].includes(error.code ?? "")) remember();
      if (picked !== onlyPicked) setOnlyPicked(onlyPicked);
      setIssue(error instanceof Error ? error.message : "This suggestion could not be updated.");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (printOnly || details || busy || finished) return;
    let stopped = false, pending = false, checked = 0;
    let timer: number | undefined;
    const idle = () => !document.hidden && !active.current && Date.now() - lastInteraction.current >= 900 &&
      !(content.current?.contains(document.activeElement) && document.activeElement?.matches("select, input, summary, :focus-visible"));
    const noteScroll = () => { lastInteraction.current = Date.now(); };
    const refresh = async () => {
      if (pending || !idle() || Date.now() - checked < 3000) return;
      pending = true;
      checked = Date.now();
      const query = new URLSearchParams({ review: "1" });
      if (focus) query.set("focus", focus);
      if (onlyPicked) query.set("onlyPicked", "1");
      if (filter) query.set("suggestion", filter);
      if (card) { query.set("prefer", card.asset); query.set("preferKey", card.key); }
      try {
        const next: Review = await workspaceRequest(project, undefined, "?" + query);
        if (stopped || !idle()) return;
        const current = identity(next.card) === cardScope ? next.card : next.queue.find((item) => identity(item) === cardScope);
        if (JSON.stringify(next) !== JSON.stringify(review)) show(next, current ?? next.card);
      } catch {} finally { pending = false; }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => { await refresh(); if (!stopped) schedule(); },
        review.pendingPlaceLookups || review.applyingSuggestions ? 4000 : 30000);
    };
    schedule();
    window.addEventListener("scroll", noteScroll, { passive: true });
    window.addEventListener("7book-photo-activity", refresh);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener("scroll", noteScroll);
      window.removeEventListener("7book-photo-activity", refresh);
    };
  }, [review, busy, details, printOnly, finished, filter, onlyPicked, project, focus]);

  async function setAutomation(type: Review["settings"][number]["type"], enabled: boolean, undo = false) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setIssue("");
    try {
      const settings: Review["settings"] = await workspaceRequest(project, { type: "suggestionPreference", input: { type, enabled, undo } });
      setReview((current) => ({ ...current, settings }));
      setUndoType(undefined);
      setNotice(enabled ? "Automatic suggestions are on." : undo ? (type === "rotation" || type === "move" ? "Undo queued for automatic changes. Newer edits are kept." : "Automatic changes with no newer edits were undone.") : "Automatic suggestions are off.");
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not save suggestion settings.");
    } finally {
      active.current = false;
      setBusy(false);
    }
    if (undo) await advance(undefined, true);
  }

  return <section ref={content} className="workspace-content photo-review"
    onPointerDownCapture={() => { lastInteraction.current = Date.now(); }}
    onTouchMoveCapture={() => { lastInteraction.current = Date.now(); }}>
    <div className="section-heading">
      <h2 ref={heading} tabIndex={-1}>{printOnly ? "Print quality" : "Action required"}</h2>
      <span aria-live="polite">{printOnly
        ? `${review.remaining} ${review.remaining === 1 ? "photo" : "photos"} to review`
        : <>{review.suggestions} {review.suggestions === 1 ? "suggestion" : "suggestions"}{review.exceptions > 0 &&
          ` · ${review.exceptions} ${review.exceptions === 1 ? "photo issue" : "photo issues"}`}</>}</span>
      <nav className="photo-actions" aria-label="Review views">
        {printOnly ? <Link href={`/projects/${project}?view=review`}>All suggestions</Link> : <>
          <Link href={`/projects/${project}?view=review&section=print`}>Print quality</Link>
          <Link href={`/projects/${project}?view=review&section=standouts`}>Unpicked standouts</Link>
        </>}
      </nav>
    </div>
    {!printOnly && <div className="review-filter">
      <label>Suggestion type <select value={filter} disabled={busy} onChange={(event) =>
        void advance(undefined, true, false, onlyPicked, undefined, event.currentTarget.value as Filter)}>
        <option value="">All types</option>
        {Object.entries(suggestionGuide).map(([type, { label }]) => <option key={type} value={type}>
          {label} ({review.counts?.[type as ReviewCard["type"]] ?? 0})
        </option>)}
      </select></label>
      {filter && <small>{suggestionGuide[filter].description}</small>}
      <Link href={`/how-it-works#${filter ? "suggestion-" + filter : "suggestions"}`}>How suggestions work</Link>
      {!focus && <details><summary>Automatic suggestions</summary>
        <p>Enabled changes are applied as your photos are checked. Conflicting places and rotations of photos in multiple books stay in review.</p>
        {(review.settings ?? []).map(({ type, enabled, applied }) => <div key={type}>
          <label><input type="checkbox" checked={enabled} disabled={busy || Boolean(undoType)} onChange={(event) => {
            if (!event.target.checked && applied) setUndoType(type);
            else void setAutomation(type, event.target.checked);
          }} /> {suggestionGuide[type].label}</label>
          {undoType === type && <div role="group" aria-label="Undo automatic changes">
            <p>Also undo previous automatic changes for {suggestionGuide[type].label.toLowerCase()} in this book? Your manual edits will stay.</p>
            <div className="photo-actions">
              <button type="button" className="quiet" disabled={busy} onClick={() => void setAutomation(type, false, true)}>Turn off and undo</button>
              <button type="button" className="quiet" disabled={busy} onClick={() => void setAutomation(type, false)}>Turn off and keep changes</button>
              <button type="button" className="quiet" disabled={busy} onClick={() => setUndoType(undefined)}>Cancel</button>
            </div>
          </div>}
        </div>)}
      </details>}
    </div>}
    {!focus && !printOnly && <div className="review-filter">
      <label><input type="checkbox" checked={onlyPicked} disabled={busy}
        onChange={(event) => void advance(undefined, true, true, event.target.checked)} /> Only review photos picked for the book</label>
      <small>Reviewing all photos is recommended. Better metadata can strengthen memories and improve future picks.</small>
    </div>}
    {!printOnly && review.pendingPlaceLookups > 0 && <p role="status">{review.pendingPlaceLookups} place {review.pendingPlaceLookups === 1 ? "lookup" : "lookups"} pending</p>}
    {(applied || notice) && <div className="review-feedback photo-actions">
      <span role="status">{notice || "Change applied."}</span>
      {applied && <button type="button" className="quiet" disabled={busy} onClick={() => void advance("undo")}>Undo</button>}
    </div>}
    {card ? <article aria-label="Photo to review" aria-busy={busy}>
      <button type="button" className="review-picture" aria-label="Open photo details"
        onClick={(event) => open(card.asset, event.currentTarget)}>
        {card.thumbnail ? <img src={`/api/photos/${card.asset}/preview`} alt="Photo to review"
          onError={(event) => {
            const image = event.currentTarget;
            if (image.src.endsWith("/preview")) image.src = `/api/photos/${card.asset}/thumbnail`;
          }} /> : <ImageOff size={36} />}
      </button>
      <div className="review-choice">
        {!printOnly && card.type !== "placeConflict" && <small>{suggestionGuide[card.type].label}</small>}
        <h3>{option?.label || (!place?.value.placeLabel && label) || card.title}</h3>
        {label && (option?.source === "personal" ? <small>Your places</small> : option?.source === "geoapify" ? <GeoapifyAttribution />
          : <small className="google-place-attribution" translate="no">Google Maps</small>)}
        {option?.address && option.address !== option.label && <p>{option.address}</p>}
        {map && <div className="review-place-pin">
          <a href={map} target="_blank" rel="noreferrer">{option?.cameraDistanceMeters === undefined ? "Check pin on Google Maps" : "View suggested place on Google Maps"}</a>
        </div>}
        {option?.cameraDistanceMeters !== undefined && <small>About {option.source ? Math.round(option.cameraDistanceMeters) : Math.round(option.cameraDistanceMeters / 10) * 10} m from the {lookup?.referencePin ? "reference" : "camera"} pin</small>}
        {!review.geoapifyMode && !lookup && savedId && !place?.value.placeLabel && !label && <button type="button" className="quiet" disabled={lookingUp}
          onClick={() => void lookupGooglePlace()}>Show saved place</button>}
        {lookup && !matched && (card.lookupKey ? <small role="status">Finding places in the background…</small>
          : <button type="button" className="quiet" disabled={lookingUp} onClick={() => void lookupGooglePlace()}>
            {lookingUp ? "Looking up places…" : "Look up places"}</button>)}
        {lookup && matched && !option && <small>{matched.unavailable ? "Place lookup is unavailable. You can pick a place on the map." : "No matching place found."}</small>}
        {option && matched && matched.options.length > 1 && <small>Place {matched.index + 1} of {matched.options.length}</small>}
        {(card.affected ?? 1) > 1 && <small>This updates {card.affected} photos together.</small>}
        {card.change.kind === "date" && <strong>{"day" in card.change.value
          ? date.format(new Date(card.change.value.day + "T12:00:00Z"))
          : time.format(new Date(card.change.value.capture.replace(" ", "T").slice(0, 19) + "Z"))}</strong>}
        <p>{card.evidence}</p>
        {card.choices && <>
          <ul className="review-place-choices">
            {card.choices.map((choice) => <li key={choice.key}>
              <strong>{choice.label}</strong>
              {choice.venue?.source && <small>{choice.venue.source === "personal" ? "Your places" : "Geoapify"}{choice.venue.cameraDistanceMeters !== undefined && ` · ${choice.venue.cameraDistanceMeters} m from pin`}</small>}
              <small>{(choice.sources ?? [choice.type]).map((source) => suggestionGuide[source].label).join(" · ")}</small>
              {card.choices?.some((other) => other !== choice && other.label === choice.label) && choice.point &&
                <small>{choice.venue?.address || `${choice.point.latitude.toFixed(4)}, ${choice.point.longitude.toFixed(4)}`}</small>}
              <p>{choice.evidence}</p>
              <div className="photo-actions">
                <button type="button" disabled={busy} onClick={() => void advance("apply", true, false, onlyPicked, undefined, filter, choice)}
                  aria-label={`Use ${choice.label} (${suggestionGuide[choice.type].label})`}>{`Use ${choice.label}`}</button>
                {choice.point && <a href={`https://www.google.com/maps/search/?api=1&query=${choice.point.latitude},${choice.point.longitude}`}
                  target="_blank" rel="noreferrer" aria-label={`Check ${choice.label} on Google Maps`}>Check on map</a>}
              </div>
            </li>)}
          </ul>
          {card.choices.some(({ venue }) => venue?.source === "geoapify") && <GeoapifyAttribution />}
        </>}
        {card.change.kind === "move" && <Link href={`/projects/${project}?view=memories&memory=${card.change.value.memory}`}
          target="_blank" rel="noreferrer">View destination memory <small>(opens in a new tab)</small></Link>}
        {printOnly && (card.repairable && card.memory
          ? <Link href={`/projects/${project}?view=memories&memory=${card.memory}&photo=${card.asset}`}>Open in memory</Link>
          : <Link href={`/projects/${project}?view=book#book-settings`}>Choose a different cover</Link>)}
        {!!card.references.length && <div className="review-references" role="group" aria-label="Reference photos">
          {card.references.map((asset, index) => <button key={asset} type="button" className="quiet" aria-label={`Open reference photo ${index + 1}`}
            onClick={(event) => open(asset, event.currentTarget)}><img className="review-evidence" src={`/api/photos/${asset}/thumbnail`} alt="" /></button>)}
        </div>}
        <div className="photo-actions">
          {card.change.kind === "exception"
            ? card.type === "placeConflict" || card.title === "Place unknown" || card.title === "Photo locations disagree"
              ? <button type="button" onClick={(event) => open(card.asset, event.currentTarget, "place")}>Pick a place</button>
              : <button type="button" onClick={(event) => open(card.asset, event.currentTarget)}>Open photo</button>
            : (!lookup || option?.id) && <button type="button" disabled={busy} onClick={() => void advance("apply")}>Apply suggestion</button>}
          {lookup && matched && !option && <button type="button" className="quiet" disabled={busy}
            onClick={(event) => open(card.asset, event.currentTarget, "place")}>Pick a place</button>}
          {card.change.kind !== "exception" && !matched?.unavailable && <button type="button" className="quiet" disabled={busy || Boolean(lookup && !matched)}
            onClick={() => {
              if (option?.id && matched && matched.index + 1 < matched.options.length) void advance("dismiss", false, true, onlyPicked, option.id);
              else void advance("dismiss");
            }}>{card.alternatives || matched && matched.index + 1 < matched.options.length ? "Try another suggestion" : "Dismiss suggestion"}</button>}
          <button type="button" className="quiet" disabled={busy} onClick={() => void advance("skip")}>Review later</button>
        </div>
        {card.repairable && <ReplacementPhoto key={card.asset}
          card={card} library={library} project={project} revision={review.revision} onReplace={() => void advance()} />}
      </div>
    </article> : <div className="workspace-section">
      <p>{focus ? "You’ve reached the end of the suggestions for this photo." : finished ? "You’ve reached the end of this pass." : printOnly ? "No photos need attention for printing." : "You’re caught up."}</p>
      {focus ? <Link href={`/projects/${project}?view=review`}>Review other photos</Link>
        : <button type="button" className="quiet" disabled={busy} onClick={() => void advance(undefined, true)}>Check again</button>}
    </div>}
    {review.queue.length > 1 && <nav ref={filmstrip} className="review-filmstrip" aria-label="Browse review photos">
      <PhotoStrip compact>{review.queue.map((item, index) => <button key={identity(item)} type="button" className="suggestion-photo"
        data-review-position={index} aria-current={index === currentIndex ? "true" : undefined}
        aria-label={`${index + 1} of ${review.queue.length} · ${item.title}`} title={item.title}
        tabIndex={index === Math.max(0, currentIndex) ? 0 : -1} aria-disabled={busy}
        onClick={() => { if (!busy) { setIssue(""); setNotice(""); show(review, item); } }}
        onKeyDown={(event) => {
          const next = event.key === "Home" ? 0 : event.key === "End" ? review.queue.length - 1
            : event.key === "ArrowLeft" ? index - 1 : event.key === "ArrowRight" ? index + 1 : -1;
          if (busy || !review.queue[next]) return;
          event.preventDefault();
          show(review, review.queue[next]);
          filmstrip.current?.querySelector<HTMLElement>(`[data-review-position="${next}"]`)?.focus({ preventScroll: true });
        }}>
        {item.thumbnail ? <img src={`/api/photos/${item.asset}/thumbnail`} alt="" loading="lazy" /> : <ImageOff size={22} aria-hidden="true" />}
      </button>)}</PhotoStrip>
    </nav>}
    {issue && <div className="photo-actions"><p role="alert">{issue}</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void advance()}>Refresh suggestion</button></div>}
    {details && <PhotoLightbox asset={details.asset} available={details.asset !== card?.asset || card.thumbnail} project={project}
      label={details.panel ? "Photo to review" : "Reference photo"} returnFocus={opener.current} reviewing
      initialPanel={details.panel} manualPlace={details.panel === "place"}
      close={() => { setDetails(undefined); void advance(undefined, false, true); }} />}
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
      : candidate?.batch ? <Link href={"/reports?batch=" + candidate.batch}>Review processing for the new photo</Link>
      : upload ? "Uploading the new photo…" : "Waiting for the new photo to be prepared…"}</small>}
    {candidate?.state === "ready" && <div className="photo-actions">
      <img className="review-evidence" src={`/api/photos/${candidate.id}/thumbnail`} alt="Replacement photo" />
      <button type="button" disabled={saving} onClick={() => void replace()}>Replace photo in book</button>
    </div>}
    {issue && <p role="alert">{issue}</p>}
  </details>;
}
