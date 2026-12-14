"use client";

import { ChevronDown, FolderInput, Plus, X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import type { BoardMemory } from "@7book/domain/board";
import { InlineField } from "./InlineMemory";
import type { Trip } from "./board-layout";

export const photoTotal = (count: number) => `${count} ${count === 1 ? "photo" : "photos"}`;
const memoryTotal = (count: number) => `${count} ${count === 1 ? "memory" : "memories"}`;
export const groupingLabel: Record<NonNullable<BoardMemory["grouping"]>, string> = {
  time: "Grouped by time", place: "Grouped by place", similarity: "Grouped by similar photos", manual: "Grouped by you",
  uncertain: "Check this grouping", theme: "Recurring theme",
};

export function TripBranch({ trip, memories, open, toggle, busy, revision, rename, addMemory, children }: {
  trip: Trip; memories: BoardMemory[]; open: boolean; toggle: () => void; busy: boolean; revision: number;
  rename: (trip: Trip, title: string, revision: number, previous: string) => Promise<number>;
  addMemory?: () => void; children: ReactNode;
}) {
  const total = memories.reduce((sum, memory) => sum + memory.photos.length, 0);
  const dates = memories.flatMap(({ day }) => day ?? []).sort();
  const first = dates[0];
  const last = dates.at(-1);
  const date = first && first !== last ? `${first} – ${last}` : first;
  const covers = memories.flatMap((memory) => memory.photos.find((photo) => photo.id === memory.hero) ?? memory.photos[0] ?? []).slice(0, 3);
  const section = `trip-children-${trip.id}`;
  return <section className="timeline-trip" data-memory-trip={trip.id} data-board-shift={"trip:" + trip.id} aria-label={trip.title}>
    <div className="timeline-trip-head">
      <button type="button" className="icon-button timeline-trip-toggle" onClick={toggle} aria-expanded={open} aria-controls={section}
        aria-label={(open ? "Collapse " : "Expand ") + trip.title} title={(open ? "Collapse " : "Expand ") + trip.title} disabled={busy}>
        <ChevronDown size={22} aria-hidden="true" />
      </button>
      <div className="timeline-trip-info">
        <InlineField kind="trip-title" value={trip.title} revision={revision} storageKey={"7book-trip-title-" + trip.id}
          save={(title, expected, previous) => rename(trip, title, expected, previous)} />
        <small>{[date, groupingLabel[trip.source], memoryTotal(memories.length), photoTotal(total)].filter(Boolean).join(" · ")}</small>
      </div>
      {!open && covers.length > 0 && <div className="timeline-trip-covers" aria-hidden="true">{covers.map(({ id }) =>
        <img key={id} src={`/api/photos/${id}/thumbnail`} alt="" loading="lazy" />)}</div>}
    </div>
    <div id={section} hidden={!open} className="timeline-trip-children" data-trip-children={trip.id}>
      {open && Boolean(trip.places?.filter(({ name }) => name).length) && <details className="trip-places">
        <summary>Places in this trip</summary>
        <ul>{trip.places?.flatMap(({ name, latitude, longitude, photos }) => name
          ? [<li key={`${name}-${latitude}-${longitude}`}>{name} · {photoTotal(photos)}</li>] : [])}</ul>
      </details>}
      {open && children}
      {open && addMemory && <button type="button" className="quiet" aria-label={"New memory in " + trip.title} onClick={addMemory}>
        <Plus size={18} aria-hidden="true" /> New memory here
      </button>}
    </div>
  </section>;
}

export function TripDestination({ memory, trips, busy, move }: {
  memory: BoardMemory; trips: Trip[]; busy: boolean; move: (memory: BoardMemory, trip: string | null) => void;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const close = () => { if (disclosure.current) disclosure.current.open = false; trigger.current?.focus(); };
  const choose = (trip: string | null) => { close(); move(memory, trip); };
  return <details ref={disclosure} className="timeline-destination" onKeyDown={(event) => {
    if (event.key === "Escape" && disclosure.current?.open) { event.stopPropagation(); close(); }
  }}>
    <summary ref={(node) => { trigger.current = node; }} className="icon-button" title="Move to a trip" aria-disabled={busy || undefined}
      aria-label={"Move " + memory.title + " to a trip"} onClick={(event) => { if (busy) event.preventDefault(); }}>
      <FolderInput size={18} aria-hidden="true" />
    </summary>
    <div className="chip-panel timeline-destinations" aria-label="Move to a trip">
      {trips.filter(({ id }) => id !== memory.trip?.id).map(({ id, title }) =>
        <button key={id} className="quiet" type="button" disabled={busy} onClick={() => choose(id)}>{title}</button>)}
      <button className="quiet" type="button" disabled={busy} onClick={() => choose("new")}>Create a trip</button>
      {memory.trip && <button className="quiet" type="button" disabled={busy} onClick={() => choose(null)}>Leave this trip</button>}
    </div>
  </details>;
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
      {Boolean(preview.themes) && <p>{preview.themes} recurring {preview.themes === 1 ? "theme brings" : "themes bring"} together single photos from different days.</p>}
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
