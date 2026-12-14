"use client";

import { MapPinned } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { readPhotoMap } from "@7book/domain/photos";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";

type MapData = Awaited<ReturnType<typeof readPhotoMap>> & { googleMapsBrowserKey: string | null };

export function PhotoMap({ project, memory, assets, openPhoto }: {
  project?: string; memory?: string; assets?: string[]; openPhoto: (asset: string, opener: HTMLButtonElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [data, setData] = useState<MapData>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [issue, setIssue] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const key = assets?.join(",");
  const points = useMemo(() => {
    const visible = key === undefined ? null : new Set(key.split(","));
    return data?.points.filter(({ id }) => !visible || visible.has(id));
  }, [data, key]);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ ...(project ? { project } : {}), ...(memory ? { memory } : {}) });
    setData(undefined);
    setChosen([]);
    setIssue("");
    void fetch(`/api/photos/map?${query}`, { signal: abort.signal }).then(async (response) => {
      if (!response.ok) throw new Error();
      const map = await response.json();
      if (!abort.signal.aborted) setData(map);
    }).catch(() => { if (!abort.signal.aborted) setIssue("Could not load the photo locations."); });
    return () => abort.abort();
  }, [open, project, memory]);

  useEffect(() => {
    if (!open || !points?.length || !data?.googleMapsBrowserKey || !root.current) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(8500), abort.signal]);
    const key = data.googleMapsBrowserKey;
    const container = root.current;
    let close: (() => void) | undefined;
    const failure = () => { if (!abort.signal.aborted) setIssue("Google Maps couldn’t open."); };
    void import("./google-place-map").then(({ openGooglePhotoMap }) =>
      openGooglePhotoMap(key, container, points, setChosen, failure, signal)).then((cleanup) => {
      if (abort.signal.aborted) cleanup();
      else close = cleanup;
    }).catch(failure);
    return () => { abort.abort(); close?.(); };
  }, [open, data, points]);

  return <div className="photo-location-map">
    <button ref={trigger} type="button" className="quiet" aria-expanded={open} aria-controls={open ? id : undefined}
      title="Google Maps displays the area from your photo locations" aria-label="Photo map with Google Maps"
      onClick={() => setOpen(!open)}><MapPinned size={17} /> Photo map</button>
    {open && <section id={id} aria-label="Photos on Google Maps" onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
      {!data && !issue && <p role="status">Loading photo locations…</p>}
      {issue ? <p role="status">{issue}</p> : data && !data.googleMapsBrowserKey ? <p>Google Maps is unavailable.</p>
        : data && !points?.length ? <p>These photos have no confirmed map locations.</p> : null}
      {data?.googleMapsBrowserKey && !!points?.length && <>
        <div ref={root} className="interactive-map photo-geography" aria-label="Map with photo pins" hidden={!!issue} />
        <small>{points.length} {points.length === 1 ? "photo" : "photos"} with a location{data.limited ? " in this view" : ""} · Google Maps</small>
        {chosen.length > 0 && <PhotoStrip compact>{chosen.map((asset, index) => <button type="button" className="suggestion-photo"
          key={asset} aria-label={`Open photo ${index + 1} at this location`} onClick={(event) => openPhoto(asset, event.currentTarget)}>
          <img src={`/api/photos/${asset}/thumbnail`} alt="" loading="lazy" />
        </button>)}</PhotoStrip>}
      </>}
    </section>}
  </div>;
}
