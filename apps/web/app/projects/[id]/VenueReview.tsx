"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { saveVenueDecisions, venuePairs } from "@7book/domain/memory-venues";
import type { googleVenue } from "../../google-place-map";
import { MapsAttribution } from "./MemoryPlaces";
import { workspaceRequest } from "./workspace-client";

type Pair = Awaited<ReturnType<typeof venuePairs>>[number];
type Details = Awaited<ReturnType<typeof googleVenue>>;
type Result = Awaited<ReturnType<typeof saveVenueDecisions>>;
const mapUrl = (id: string) => "https://www.google.com/maps/search/?" +
  new URLSearchParams({ api: "1", query: "Saved place", query_place_id: id });

export function VenueReview({ project, revision }: { project: string; revision: number }) {
  const router = useRouter();
  const [pair, setPair] = useState<Pair>();
  const [names, setNames] = useState<Record<string, Details>>();
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<string>();
  const [merged, setMerged] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const region = useRef<HTMLElement>(null);

  useEffect(() => {
    const refresh = () => setVersion((current) => current + 1);
    window.addEventListener("7book-photo-activity", refresh);
    return () => window.removeEventListener("7book-photo-activity", refresh);
  }, []);

  useEffect(() => {
    if (busy) return;
    let active = true;
    void (async () => {
      const fresh: { pairs: Pair[]; undo?: string; merged?: boolean } = await workspaceRequest(project, undefined, "?venues=1");
      let pending = fresh.pairs;
      if (!active) return;
      setUndo(fresh.undo);
      setMerged(Boolean(fresh.merged));
      if (!pending.length) { setPair(undefined); return; }
      const { googleMapsKey, googleVenue } = await import("../../google-place-map");
      const key = await googleMapsKey().catch(() => null);
      if (!active) return;
      const details = new Map<string, Details>();
      const read = async (id: string) => {
        const current = details.get(id);
        if (current || !key) return current;
        const value = await Promise.race([
          googleVenue(key, id).catch(() => undefined),
          new Promise<undefined>((resolve) => window.setTimeout(resolve, 3500)),
        ]);
        if (value) details.set(id, value);
        return value;
      };
      const unchecked = pending.filter(({ checked }) => !checked).slice(0, 48);
      if (key && unchecked.length) {
        const { comparePlaceDetails } = await import("@7book/clustering/venue");
        const ids = [...new Set(unchecked.flatMap(({ first, second }) => [first, second]))];
        for (let index = 0; active && index < ids.length; index += 6) await Promise.all(ids.slice(index, index + 6).map(read));
        if (!active) return;
        const input = unchecked.flatMap(({ first, second }) => {
          const a = details.get(first);
          const b = details.get(second);
          return a && b ? [{ first, second, relation: comparePlaceDetails(a, b) }] : [];
        });
        if (input.length) {
          const result: Result = await workspaceRequest(project, { type: "venues", input });
          if (!active) return;
          pending = result.pairs;
          if (result.split || result.merged) {
            setUndo(result.undo);
            setMerged(Boolean(result.merged));
            setNotice(result.merged ? "Combined memories from the same place." :
              result.split === 1 ? "Separated a visit into its own memory." : `Separated ${result.split} visits into their own memories.`);
            router.refresh();
          }
        }
      }
      const withinMemory = pending.filter(({ acrossMemories }) => !acrossMemories);
      const next = withinMemory.find(({ checked }) => checked) ?? withinMemory[0];
      if (next) await Promise.all([read(next.first), read(next.second)]);
      if (active) { setPair(next); setNames(Object.fromEntries(details)); }
    })().catch(() => { if (active) setError("Couldn’t check these places. Open the memory to review its photos."); });
    return () => { active = false; };
  }, [project, revision, version, busy, router]);

  async function decide(relation: "same" | "different") {
    if (!pair || busy) return;
    setBusy(true);
    setError("");
    try {
      const { split, merged, undo }: Result = await workspaceRequest(project, { type: "venues", input: [{
        first: pair.first, second: pair.second, relation, reviewed: true,
      }] });
      setPair(undefined);
      if (undo) { setUndo(undo); setMerged(Boolean(merged)); }
      setNotice(merged ? "Combined memories from the same place." : split ? "Memory separated by place." : "Place comparison saved.");
      router.refresh();
      requestAnimationFrame(() => region.current?.focus({ preventScroll: true }));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t save your choice.");
    } finally { setBusy(false); }
  }

  async function undoSplit() {
    if (!undo || busy) return;
    setBusy(true); setError("");
    try {
      await workspaceRequest(project, { type: "board", input: { op: "undo", change: undo } });
      setUndo(undefined);
      setNotice("Memories restored.");
      router.refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t restore the memory.");
    } finally { setBusy(false); }
  }

  if (!pair && !notice && !error && !undo) return null;
  return <aside ref={region} tabIndex={-1} className="workspace-content" aria-label="Saved places">
    {(notice || undo) && <div className="photo-actions"><span role="status">{notice || (merged ? "Memories combined by place." : "Memories separated by place.")}</span>
      {undo && <button type="button" className="quiet" disabled={busy} onClick={() => void undoSplit()}>{merged ? "Undo place merge" : "Undo place split"}</button>}
    </div>}
    {pair && <details className="chip-panel">
      <summary>Review places in a memory</summary>
      <p>Were these photos taken at the same place?</p>
      <ul className="memory-places">{[[pair.first, pair.firstName], [pair.second, pair.secondName]].map(([id, label], index) => {
        const place = names?.[id!];
        return <li key={id}><a href={mapUrl(id!)} target="_blank" rel="noreferrer">
          {place?.label || label || `Saved place ${index + 1}`}
        </a>{place?.address && <small> · {place.address}</small>}{place && <> <MapsAttribution /></>}</li>;
      })}</ul>
      <div className="photo-actions">
        <button type="button" className="quiet" disabled={busy} onClick={() => void decide("same")}>Same place</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => void decide("different")}>Different places</button>
        <Link href={`/projects/${project}?view=memories&memory=${pair.memory}`}>View memory</Link>
      </div>
    </details>}
    {error && <p role="alert">{error}</p>}
  </aside>;
}
