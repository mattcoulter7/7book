"use client";

import { ChevronDown, Plus, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { BoardMemory } from "@7book/domain/board";
import { MapsAttribution, useMemoryPlaces } from "./MemoryPlaces";
import type { Trip } from "./board-layout";
import { InlineField } from "./InlineMemory";

export const photoTotal = (count: number) => `${count} ${count === 1 ? "photo" : "photos"}`;
const memoryTotal = (count: number) => `${count} ${count === 1 ? "memory" : "memories"}`;
export const groupingLabel: Record<NonNullable<BoardMemory["grouping"]>, string> = {
  time: "Grouped by time", place: "Grouped by place", similarity: "Grouped by similar photos", manual: "Grouped by you",
  uncertain: "Check this grouping", theme: "Check this grouping",
};

export function TripBranch({ trip, memories, open, toggle, busy, addMemory, children, receiving, rename }: {
  trip: Trip; memories: BoardMemory[]; open: boolean; toggle: () => void; busy: boolean;
  addMemory?: () => void; children: ReactNode; receiving?: boolean;
  rename?: { revision: number; storageKey: string; save: (title: string, revision: number, previous: string) => Promise<number> };
}) {
  const total = memories.reduce((sum, memory) => sum + memory.photos.length, 0);
  const dates = memories.flatMap(({ day }) => day ?? []).sort();
  const first = dates[0];
  const last = dates.at(-1);
  const date = first && first !== last ? `${first} – ${last}` : first;
  const covers = memories.flatMap((memory) => memory.photos.find((photo) => photo.id === memory.hero) ?? memory.photos[0] ?? []).slice(0, 3);
  const section = `trip-children-${trip.id}`;
  const destinations = trip.destinations ?? [];
  const places = useMemoryPlaces(destinations);
  const title = trip.title;
  return <section id={"trip-" + trip.id} tabIndex={-1} className={"timeline-trip" + (receiving ? " receiving-trip" : "")}
    data-memory-trip={trip.id} data-board-shift={"trip:" + trip.id} aria-label={title}>
    <div className="timeline-trip-head">
      <button type="button" className="icon-button timeline-trip-toggle" onClick={toggle} aria-expanded={open} aria-controls={section}
        aria-label={(open ? "Collapse " : "Expand ") + title} title={(open ? "Collapse " : "Expand ") + title} disabled={busy}>
        <ChevronDown size={22} aria-hidden="true" />
      </button>
      <div className="timeline-trip-info">
        <span ref={places.ref} aria-hidden="true" />
        {rename ? <InlineField kind="trip-title" value={title} {...rename} /> : <h3>{title}</h3>}
        <small>{[date, groupingLabel[trip.source], memoryTotal(memories.length), photoTotal(total)].filter(Boolean).join(" · ")}</small>
      </div>
      {!open && covers.length > 0 && <div className="timeline-trip-covers" aria-hidden="true">{covers.map(({ id }) =>
        <img key={id} src={`/api/photos/${id}/thumbnail`} alt="" loading="lazy" />)}</div>}
    </div>
    <div id={section} hidden={!open} className="timeline-trip-children" data-trip-children={trip.id}>
      {open && Boolean(destinations.length) && <details className="trip-places">
        <summary>Places in this trip</summary>
        <ul>{places.places.map(({ name, googlePlaceId, photos, fromGoogle }) =>
          <li key={googlePlaceId ?? name}>{name || "Saved place"} · {photoTotal(photos)} {fromGoogle && <MapsAttribution />}</li>)}</ul>
      </details>}
      {open && children}
      {open && addMemory && <button type="button" className="quiet" aria-label={"New memory in " + title} onClick={addMemory}>
        <Plus size={18} aria-hidden="true" /> New memory here
      </button>}
    </div>
  </section>;
}

export type RegroupPreview = { revision: number; planKey: string; trips: number; memories: number; themes?: number; photos: number; preserved: number; review: number };
export type RegroupState = { pending: true } | { preview: RegroupPreview } | { error: string };

export function RegroupPanel({ state, revision, busy, applying, refresh, apply, close }: {
  state: RegroupState; revision: number; busy: boolean; applying: boolean;
  refresh: () => void; apply: (revision: number) => void; close: () => void;
}) {
  const preview = "preview" in state ? state.preview : null;
  const stale = preview && preview.revision !== revision;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);
  return <section ref={panel} tabIndex={-1} className="chip-panel timeline-regroup" id="regroup-preview" aria-label="Regrouping preview"
    aria-busy={applying || "pending" in state}>
    <div className="section-heading"><h3>Regrouping preview</h3>
      <button type="button" className="icon-button" title="Close preview" aria-label="Close regrouping preview" disabled={busy} onClick={close}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
    {"pending" in state && <p role="status">Checking how these photos could fit together…</p>}
    {"error" in state && <p role="alert">{state.error}</p>}
    {preview && <>
      <p role="status">{photoTotal(preview.photos)} checked · {memoryTotal(preview.memories)} in the proposed timeline · {preview.trips} proposed {preview.trips === 1 ? "trip" : "trips"}.</p>
      {preview.preserved > 0 && <p>Photo assignments stay the same in {memoryTotal(preview.preserved)} with existing edits.</p>}
      {preview.review > 0 && <p>{preview.review} to review in Unsorted or marked memories.</p>}
    </>}
    {stale && <p role="status">The photos changed. Check the grouping again before applying it.</p>}
    <div className="photo-actions">
      {preview && !stale && <button type="button" className="quiet" disabled={busy} onClick={() => apply(preview.revision)}>
        {applying ? "Regrouping…" : "Apply regrouping"}
      </button>}
      {(stale || "error" in state) && <button type="button" className="quiet" disabled={busy} onClick={refresh}>Check again</button>}
    </div>
  </section>;
}
