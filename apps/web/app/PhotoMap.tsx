"use client";

import { GeoapifyAttribution } from "./GeoapifyAttribution";
import { MapPinned, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { readPhotoMap } from "@7book/domain/photos";
import { PhotoStrip } from "./projects/[id]/PhotoStrip";
import type { GooglePlace, Point, openGooglePhotoMap } from "./google-place-map";

type MapData = Awaited<ReturnType<typeof readPhotoMap>> & { googleMapsBrowserKey: string | null };
export type PhotoMapTarget = { name?: string; point?: Point; placeId?: string; context?: string };

export function PhotoMap({ project, memory, assets, openPhoto, target, initialOpen, onVisible, searchable }: {
  project?: string; memory?: string; assets?: string[]; openPhoto: (asset: string, opener: HTMLButtonElement) => void;
  target?: PhotoMapTarget; initialOpen?: boolean; onVisible?: (ids: string[] | null) => void; searchable?: boolean;
}) {
  const [open, setOpen] = useState(Boolean(target || initialOpen));
  const [activeFilter, setActiveFilter] = useState(Boolean(target));
  const id = useId();
  const [data, setData] = useState<MapData>();
  const [located, setLocated] = useState<{ points: MapData["points"]; unavailable: number }>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [issue, setIssue] = useState("");
  const [revision, setRevision] = useState(0);
  const [mapVersion, setMapVersion] = useState(0);
  const [text, setText] = useState("");
  const [results, setResults] = useState<GooglePlace[]>([]);
  const [searchStatus, setSearchStatus] = useState("");
  const map = useRef<Awaited<ReturnType<typeof openGooglePhotoMap>>>(null);
  const start = useRef(target?.point);
  const search = useRef(0);
  const queuedSearch = useRef<string>(undefined);
  const appliedTarget = useRef<PhotoMapTarget>(undefined);
  const publish = useRef(onVisible);
  publish.current = onVisible;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const key = assets?.join(",");
  const visibleData = useMemo(() => {
    if (!data) return;
    const visible = key === undefined ? null : new Set(key.split(","));
    const includes = ({ id }: { id: string }) => !visible || visible.has(id);
    return { points: data.points.filter(includes), venues: data.venues.filter(includes) };
  }, [data, key]);
  const points = located?.points;
  const latestPoints = useRef(points);
  latestPoints.current = points;
  const browserKey = data?.googleMapsBrowserKey;
  useEffect(() => { if (target) { setOpen(true); setActiveFilter(true); } }, [target]);

  useEffect(() => {
    if (!open) return;
    const refresh = () => setRevision((previous) => previous + 1);
    window.addEventListener("7book-photo-activity", refresh);
    return () => window.removeEventListener("7book-photo-activity", refresh);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ ...(project ? { project } : {}), ...(memory ? { memory } : {}),
      ...(!project && target?.context ? { context: target.context } : {}) });
    setIssue("");
    void fetch(`/api/photos/map?${query}`, { signal: abort.signal }).then(async (response) => {
      if (!response.ok) throw new Error();
      const map = await response.json();
      if (!abort.signal.aborted) setData(map);
    }).catch(() => { if (!abort.signal.aborted) setIssue("Could not load the photo locations."); });
    return () => abort.abort();
  }, [open, project, memory, revision, target?.context]);

  useEffect(() => {
    if (!open || !visibleData || !data?.googleMapsBrowserKey) return;
    const { points, venues } = visibleData;
    if (!venues.length) { setLocated({ points, unavailable: 0 }); return; }
    const abort = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(12_000), abort.signal]);
    const key = data.googleMapsBrowserKey;
    void import("./google-place-map").then(({ googlePhotoPoints }) => googlePhotoPoints(key, venues, signal))
      .catch(() => []).then((resolved) => {
        if (!abort.signal.aborted) setLocated({ points: [...points, ...resolved], unavailable: venues.length - resolved.length });
      });
    return () => abort.abort();
  }, [open, data, visibleData]);

  useEffect(() => {
    if (!open || !browserKey || !root.current) return;
    const abort = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(8500), abort.signal]);
    const container = root.current;
    const failure = () => { if (!abort.signal.aborted) setIssue("Google Maps couldn’t open."); };
    void import("./google-place-map").then(({ openGooglePhotoMap }) =>
      openGooglePhotoMap(browserKey, container, latestPoints.current ?? [], setChosen, failure, signal, (ids) => {
        if (latestPoints.current) setInView(ids);
      }, start.current)).then((handle) => {
      if (abort.signal.aborted) handle.destroy();
      else { map.current = handle; appliedTarget.current = undefined; setMapVersion((value) => value + 1); }
    }).catch(failure);
    return () => { abort.abort(); map.current?.destroy(); map.current = null; search.current++; };
  }, [open, browserKey]);
  useEffect(() => { if (points) map.current?.setPhotos(points); }, [mapVersion, points]);

  const [inView, setInView] = useState<string[]>();
  useEffect(() => { publish.current?.(open && activeFilter && data?.googleMapsBrowserKey && !issue ? inView ?? null : null); },
    [open, activeFilter, inView, data?.googleMapsBrowserKey, issue]);

  function select(place: GooglePlace) {
    window.clearTimeout(suggestTimer.current);
    map.current?.show(place);
    setText(place.name);
    setResults([]);
    setSearchStatus("");
    setActiveFilter(true);
    setChosen([]);
  }
  const suggestTimer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(suggestTimer.current), []);

  async function find(name: string, go: boolean) {
    if (!name.trim()) return;
    if (!map.current) { if (go) queuedSearch.current = name; return; }
    const request = ++search.current;
    try {
      const matches = await map.current.find(name.trim());
      if (request !== search.current) return;
      if (go && matches.length) select(matches[0]);
      else setResults(matches);
      setSearchStatus(matches.length ? "" : "No places found. Try a different name.");
    } catch {
      if (request === search.current) setSearchStatus("Place search is temporarily unavailable.");
    }
  }

  useEffect(() => {
    if (!open || !target || !map.current || appliedTarget.current === target) return;
    appliedTarget.current = target;
    if (target.point && !target.placeId) { map.current.centre(target.point); setText(target.name ?? ""); }
    else if (target.name && !target.placeId) void find(target.name, true);
    else if (target.placeId && data?.googleMapsBrowserKey) {
      const request = ++search.current;
      const key = data.googleMapsBrowserKey;
      void import("./google-place-map").then(async ({ googleVenue }) => {
        const venue = await googleVenue(key, target.placeId!).catch(() => null);
        if (!venue && target.point && request === search.current) {
          map.current?.centre(target.point);
          setText(target.name ?? "");
          return;
        }
        if (!venue) throw new Error("Place unavailable");
        if (!venue.point || request !== search.current || !map.current) return;
        start.current = venue.point;
        map.current.centre(venue.point);
        setText(venue.label);
      }).catch(() => { if (request === search.current) setSearchStatus("Could not reopen this place."); });
    }
  }, [open, target, mapVersion, data]);
  useEffect(() => {
    if (map.current && queuedSearch.current) {
      const name = queuedSearch.current;
      queuedSearch.current = undefined;
      void find(name, true);
    }
  }, [mapVersion]);

  return <div className="photo-location-map">
    {!initialOpen && <button ref={trigger} type="button" className="quiet" aria-expanded={open} aria-controls={open ? id : undefined}
      title="Google Maps displays the area from your photo locations" aria-label="Photo map with Google Maps"
      onClick={() => { setOpen(!open); if (!open && onVisible) setActiveFilter(true); }}><MapPinned size={17} /> Photo map</button>}
    {open && <section id={id} aria-label="Photos on Google Maps" onKeyDown={(event) => {
      if (event.key === "Escape" && !initialOpen) { event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    }}>
      {(!data || data.googleMapsBrowserKey && !located) && !issue && <p role="status">Loading photo locations…</p>}
      {issue ? <p role="status">{issue}</p> : data && !data.googleMapsBrowserKey ? <p>Google Maps is unavailable.</p>
        : located && !points?.length && !located.unavailable ? <p>These photos have no confirmed map locations.</p> : null}
      {!issue && !!located?.unavailable && <p role="status">{located.unavailable === 1 ? "One saved place couldn’t be shown."
        : `${located.unavailable} photo locations couldn’t be shown.`}</p>}
      {data?.googleMapsBrowserKey && <>
        {(searchable || onVisible) && <form className="map-photo-search" aria-label="Find photos on the map"
          onSubmit={(event) => { event.preventDefault(); window.clearTimeout(suggestTimer.current); void find(text, true); }}>
          <Search size={17} aria-hidden="true" />
          <input type="search" aria-label="Find a place" placeholder="Find a place on the map" value={text} maxLength={160}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setText(value); search.current++; queuedSearch.current = undefined; setResults([]);
              window.clearTimeout(suggestTimer.current);
              if (value.trim().length >= 3) suggestTimer.current = window.setTimeout(() => void find(value, false), 300);
            }}
            onKeyDown={(event) => { if (event.key === "ArrowDown") { event.preventDefault(); void find(text, false); } }} />
          {results.length > 0 && <select aria-label="Places on the map" value="" onChange={(event) => select(results[Number(event.currentTarget.value)])}>
            <option value="" disabled>Choose a place</option>
            {results.map(({ id, name, address }, index) => <option key={id ?? index} value={index}>{name}{address ? ` · ${address}` : ""}</option>)}
          </select>}
        </form>}
        {results.some(({ source }) => source === "geoapify") && <GeoapifyAttribution />}
        {searchStatus && <p role="status">{searchStatus}</p>}
        <div ref={root} className="interactive-map photo-geography" aria-label="Map with photo pins" hidden={!!issue} />
        {points && <small>{points.length} {points.length === 1 ? "photo" : "photos"} with a location{data.limited ? ` among the ${data.limit.toLocaleString("en-AU")} most recent photos` : ""} · Google Maps</small>}
        {chosen.length > 0 && <PhotoStrip compact>{chosen.map((asset, index) => <button type="button" className="suggestion-photo"
          key={asset} aria-label={`Open photo ${index + 1} at this location`} onClick={(event) => openPhoto(asset, event.currentTarget)}>
          <img src={`/api/photos/${asset}/thumbnail`} alt="" loading="lazy" />
        </button>)}</PhotoStrip>}
      </>}
    </section>}
  </div>;
}
