"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Map as MapInstance, Marker as MapMarker, StyleSpecification } from "maplibre-gl";
import type { SearchArea, SearchBoundary } from "@7book/contracts/photo-search";
import type { GooglePlace, openGooglePlaceMap } from "./google-place-map";

type PlaceValue = { placeLabel: string; latitude?: number; longitude?: number };
type Point = { latitude: number; longitude: number };
type SearchResult = Point & { placeLabel: string; detail?: string; specific?: boolean; boundary?: SearchBoundary };
let protocol: { tile: (...args: never[]) => unknown } | undefined;

export function PlacePicker({ initial, centre, purpose, save, useArea }: {
  initial?: PlaceValue; centre?: Point;
} & ({ purpose?: "distance"; save: (value: PlaceValue) => void; useArea?: never }
  | { purpose: "area"; useArea: (label: string, area: SearchArea) => void; save?: never })) {
  const areaSearch = purpose === "area";
  const distance = Boolean(purpose);
  const [label, setLabel] = useState(initial?.placeLabel ?? "");
  const [chosen, setChosen] = useState<Point | null>(initial?.latitude === undefined || initial.longitude === undefined
    ? null : { latitude: initial.latitude, longitude: initial.longitude });
  const [matches, setMatches] = useState<SearchResult[]>([]);
  const [googleMatches, setGoogleMatches] = useState<GooglePlace[]>([]);
  const [googleAvailable, setGoogleAvailable] = useState(false);
  const [googleRequested, setGoogleRequested] = useState(false);
  const [googleIssue, setGoogleIssue] = useState("");
  const [provider, setProvider] = useState<"loading" | "google" | "local">("loading");
  const [address, setAddress] = useState("");
  const [coordinates, setCoordinates] = useState({ latitude: "", longitude: "" });
  const [issue, setIssue] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const [suggestedLabel, setSuggestedLabel] = useState("");
  const [boundary, setBoundary] = useState<SearchBoundary>();
  const [radius, setRadius] = useState("5");
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapInstance | null>(null);
  const google = useRef<Awaited<ReturnType<typeof openGooglePlaceMap>> | null>(null);
  const searchSeq = useRef(0);
  const addressSeq = useRef(0);
  const marker = useRef<MapMarker | null>(null);
  const Marker = useRef<typeof import("maplibre-gl").Marker | null>(null);
  const start = useRef(chosen ?? centre);
  const googleDisclosure = useId();

  function placePin(value: Point) {
    setChosen(value);
    addressSeq.current++;
    setAddress("");
    if (distance) { setLabel(""); setSuggestedLabel(""); setBoundary(undefined); }
  }

  useEffect(() => {
    const abort = new AbortController();
    setProvider("loading"); setLoaded(false); setIssue(""); setSearchStatus(""); setGoogleMatches([]); setAddress("");
    void (async () => {
      try {
        const response = await fetch("/api/map", { signal: abort.signal });
        if (!response.ok) throw new Error("Map unavailable");
        const data = await response.json();
        if (abort.signal.aborted || !container.current) return;
        setGoogleAvailable(Boolean(data.googleMapsBrowserKey));
        if (googleRequested && data.googleMapsBrowserKey) {
          const timeout = AbortSignal.timeout(8500);
          const signal = AbortSignal.any([abort.signal, timeout]);
          const target = container.current;
          const [longitude, latitude] = data.centre;
          try {
            const { openGooglePlaceMap } = await import("./google-place-map");
            const opening = openGooglePlaceMap(data.googleMapsBrowserKey, target, start.current ?? { latitude, longitude },
              start.current ? 11 : 9, placePin, () => {
                google.current?.destroy(); google.current = null;
                if (!abort.signal.aborted) {
                  setGoogleRequested(false);
                  setGoogleIssue("Google Maps couldn’t open. Showing the 7book map.");
                }
              }, signal);
            google.current = await Promise.race([opening, new Promise<never>((_, reject) => {
              if (signal.aborted) reject(signal.reason);
              else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            })]);
            if (abort.signal.aborted) { google.current.destroy(); google.current = null; return; }
            setProvider("google"); setLoaded(true);
            return;
          } catch {
            if (abort.signal.aborted) return;
            setGoogleRequested(false);
            setGoogleIssue("Google Maps couldn’t open. Showing the 7book map.");
            return;
          }
        }
        await openLocal();

      async function openLocal() {
        setProvider("local"); setLoaded(false); setGoogleMatches([]); setAddress("");
        const library = await import("maplibre-gl");
        if (abort.signal.aborted || !container.current || map.current) return;
        library.setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());
        if (data.tiles && !protocol) {
          const { Protocol } = await import("pmtiles");
          if (abort.signal.aborted) return;
          const handler = new Protocol();
          library.addProtocol("pmtiles", handler.tile);
          protocol = handler as unknown as typeof protocol;
        }
        Marker.current = library.Marker;
        const startPoint = start.current;
        const style: StyleSpecification = { version: 8, sources: {
          world: { type: "geojson", data: data.world, attribution: "Natural Earth" },
          victoria: { type: "geojson", data: data.local, attribution: data.attribution },
          ...(data.tiles ? { regional: { type: "vector", url: "pmtiles://" + window.location.origin + "/api/map?tiles=1", attribution: "© OpenStreetMap contributors" } } : {}),
        }, layers: [
          { id: "water-colour", type: "background", paint: { "background-color": "#b9dfe5" } },
          { id: "land", type: "fill", source: "world", paint: { "fill-color": "#c7ddc4" } },
          { id: "vic-land", type: "fill", source: "victoria", filter: ["==", ["get", "kind"], "land"], paint: { "fill-color": "#d9e4cb" } },
          { id: "vic-roads", type: "line", source: "victoria", filter: ["==", ["get", "kind"], "road"], minzoom: 9,
            paint: { "line-color": "#fff8ee", "line-width": 1.6 } },
          ...(data.tiles ? [
            { id: "water", type: "fill" as const, source: "regional", "source-layer": "water", paint: { "fill-color": "#b9dfe5" } },
            { id: "roads", type: "line" as const, source: "regional", "source-layer": "roads", minzoom: 9,
              paint: { "line-color": "#fff8ee", "line-width": 1.4 } },
          ] : []),
        ] };
        const instance = new library.Map({ container: container.current, style,
          center: startPoint ? [startPoint.longitude, startPoint.latitude] : data.centre, zoom: startPoint ? 11 : 9,
          attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, maxZoom: 16 });
        map.current = instance;
        instance.addControl(new library.NavigationControl({ showCompass: false }), "top-right");
        instance.on("click", (event) => placePin({ longitude: event.lngLat.wrap().lng, latitude: event.lngLat.lat }));
        instance.on("load", () => setLoaded(true));
        instance.on("error", () => setIssue(distance ? "Some map detail is unavailable. You can still search for a place."
          : "Some map detail is unavailable. You can still use a place name."));
      }
      } catch {
        if (!abort.signal.aborted) { setProvider("local"); setIssue(distance ? "The map couldn’t open. You can still search for a place."
          : "The map couldn’t open. You can still use a place name."); }
      }
    })();
    return () => {
      abort.abort(); searchSeq.current++; addressSeq.current++;
      google.current?.destroy(); google.current = null;
      marker.current?.remove(); marker.current = null; map.current?.remove(); map.current = null;
    };
  }, [googleRequested]);

  useEffect(() => {
    if (provider === "google") { google.current?.mark(chosen); return; }
    if (!loaded || !map.current || !Marker.current) return;
    if (!chosen) { marker.current?.remove(); marker.current = null; return; }
    if (!marker.current) {
      marker.current = new Marker.current({ color: "#ba380a", draggable: true }).setLngLat([chosen.longitude, chosen.latitude]).addTo(map.current);
      marker.current.on("dragend", () => {
        const point = marker.current?.getLngLat().wrap();
        if (point) placePin({ longitude: point.lng, latitude: point.lat });
      });
    } else marker.current.setLngLat([chosen.longitude, chosen.latitude]);
  }, [chosen, loaded, provider]);

  useEffect(() => {
    setMatches([]);
    if (provider !== "local") return;
    if (search.trim().length < 2) { setSearchStatus(""); return; }
    setSearchStatus("Looking for places…");
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({ q: search });
      if (areaSearch) query.set("area", "1");
      if (start.current) {
        query.set("lat", String(start.current.latitude));
        query.set("lon", String(start.current.longitude));
      }
      fetch("/api/map?" + query, { signal: abort.signal }).then(async (response) => {
        if (!response.ok) throw new Error();
        const results: SearchResult[] = await response.json();
        if (abort.signal.aborted) return;
        setMatches(results);
        setSearchStatus(results.length ? "" : "No matching places. Try a name and suburb.");
      }).catch(() => { if (!abort.signal.aborted) setSearchStatus("Place search is unavailable. You can still choose a pin."); });
    }, 250);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [search, areaSearch, provider]);

  useEffect(() => {
    setSuggestedLabel("");
    if (!chosen || areaSearch || provider !== "local") return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(`/api/map?lat=${chosen.latitude.toFixed(5)}&lon=${chosen.longitude.toFixed(5)}`, { signal: abort.signal }).then(async (response) => {
        if (response.ok) {
          const match = await response.json();
          if (!abort.signal.aborted) setSuggestedLabel(match?.placeLabel ?? "");
        }
      }).catch(() => {});
    }, 250);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [chosen, areaSearch, provider]);

  async function findWithGoogle() {
    if (!google.current || search.trim().length < 2 || searchStatus === "Looking for places…") return;
    const seq = ++searchSeq.current;
    setGoogleMatches([]); setSearchStatus("Looking for places…");
    try {
      const found = await google.current.find(search.trim(), start.current ?? undefined);
      if (seq !== searchSeq.current || !google.current) return;
      setGoogleMatches(found);
      setSearchStatus(found.length ? "" : "No matching places. Try a name and suburb.");
    } catch {
      if (seq === searchSeq.current && google.current) setSearchStatus("Place search is unavailable. You can still choose a pin.");
    }
  }

  async function findAddress() {
    if (!chosen || !google.current) return;
    const seq = ++addressSeq.current;
    setAddress("Looking up this pin…");
    try {
      const result = await google.current.address(chosen);
      if (seq === addressSeq.current && google.current) setAddress(result || "There’s no address for this pin.");
    } catch {
      if (seq === addressSeq.current && google.current) setAddress("The address lookup is unavailable.");
    }
  }

  const lat = Number(coordinates.latitude), lon = Number(coordinates.longitude);
  const validCoordinates = coordinates.latitude.trim() && coordinates.longitude.trim() && Number.isFinite(lat) && Number.isFinite(lon)
    && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

  return <div className="place-picker">
    {googleAvailable && <div className="photo-actions">
      <button className="quiet" type="button" aria-pressed={googleRequested} aria-describedby={googleRequested ? undefined : googleDisclosure} onClick={() => {
        setGoogleIssue(""); setGoogleRequested(!googleRequested);
      }}>
        {googleRequested ? "Use 7book map" : "Look up on Google Maps"}
      </button>
      {!googleRequested && <small id={googleDisclosure}>Google receives the map location you view and the places you look up there.</small>}
    </div>}
    {googleIssue && <p role="status">{googleIssue}</p>}
    <div className="photo-actions"><label>Find a place<input type="search" value={search} maxLength={120} onChange={(event) => {
      searchSeq.current++; setSearch(event.target.value); setGoogleMatches([]); setSearchStatus("");
    }} onKeyDown={(event) => {
      if (provider === "google" && event.key === "Enter") { event.preventDefault(); void findWithGoogle(); }
    }} placeholder="Venue, landmark, or address" /></label>
      {provider === "google" && <button className="quiet" type="button" disabled={search.trim().length < 2 || searchStatus === "Looking for places…"}
        onClick={() => void findWithGoogle()}>Search places</button>}
    </div>
    {searchStatus && <p role="status">{searchStatus}</p>}
    {googleMatches.length > 0 && provider === "google" && <div className="photo-actions" aria-label="Matching places">
      {googleMatches.map((item, index) => <div key={index}>
        <button type="button" className="quiet place-match" onClick={() => {
          google.current?.show(item); setGoogleMatches([]); setSearchStatus("Choose the photo’s location on the map, or enter its coordinates.");
        }}><span>{item.name}</span>{item.address && <small>{item.address}</small>}</button>
        {item.attributions.map(({ provider, providerURI }, attribution) => <small key={attribution}>
          {providerURI && /^https:\/\//u.test(providerURI) ? <a href={providerURI} target="_blank" rel="noreferrer">{provider}</a> : provider}
        </small>)}
      </div>)}<small className="google-map-credit" translate="no">Google Maps</small>
    </div>}
    {matches.length > 0 && <div className="photo-actions" aria-label="Matching places">{matches.map((item) => <button key={`${item.placeLabel}-${item.latitude}-${item.longitude}`} type="button" className="quiet place-match"
      onClick={() => {
        start.current = item;
        setChosen(item); setLabel(item.placeLabel); setSearch(""); setMatches([]); setBoundary(item.boundary);
        const bounds = item.boundary?.bounds;
        if (bounds && bounds[2] <= bounds[3]) map.current?.fitBounds([[bounds[2], bounds[0]], [bounds[3], bounds[1]]], { padding: 22, animate: false, maxZoom: 15 });
        else map.current?.jumpTo({ center: [item.longitude, item.latitude], zoom: item.specific ? 16 : 11 });
      }}><span>{item.placeLabel}</span>{item.detail && <small>{item.detail}</small>}</button>)}</div>}
    <div ref={container} className="interactive-map" aria-busy={!loaded && !issue} aria-label={provider === "google"
      ? "Google Maps. Click to place a pin, or enter coordinates below." : distance
      ? "Choose a starting point on the map. You can also search or use the map centre."
      : "Click the map to place a pin. Use place search as a keyboard alternative."} />
    {issue && <p>{issue}</p>}
    {distance && !loaded && !issue && <p role="status">Loading map…</p>}
    {provider === "google" && <>
      <small><span className="google-map-credit" translate="no">Google Maps</span> · <a href="/legal/privacy" target="_blank" rel="noreferrer">Privacy</a> · <a href="/legal/terms" target="_blank" rel="noreferrer">Terms</a></small>
      <details><summary>Enter coordinates</summary><div className="photo-actions">
        <label>Latitude<input type="number" step="any" min={-90} max={90} value={coordinates.latitude}
          onChange={(event) => setCoordinates({ ...coordinates, latitude: event.target.value })} /></label>
        <label>Longitude<input type="number" step="any" min={-180} max={180} value={coordinates.longitude}
          onChange={(event) => setCoordinates({ ...coordinates, longitude: event.target.value })} /></label>
        <button className="quiet" type="button" disabled={!validCoordinates} onClick={() => placePin({ latitude: lat, longitude: lon })}>Set map pin</button>
      </div></details>
      {chosen && !areaSearch && <div className="photo-actions">
        <button className="quiet" type="button" disabled={address === "Looking up this pin…"} onClick={() => void findAddress()}>Look up pin address</button>
        {address && <p role="status">{address} <small className="google-map-credit" translate="no">· Google Maps</small></p>}
      </div>}
    </>}
    {!distance && <label>Place name<input value={label} maxLength={100} onChange={(event) => setLabel(event.target.value)} placeholder={suggestedLabel || (chosen ? "Name this spot" : "Add a place name")} /></label>}
    {areaSearch ? <div className="photo-actions">
      {chosen && (boundary ? <span>{label} {boundary.polygons?.length ? "boundary" : "area"}</span> : <label>Distance (km)
        <input type="number" aria-label="Distance in kilometres" min={0.1} max={1000} step="any" value={radius}
          onChange={(event) => setRadius(event.target.value)} /></label>)}
      {chosen && <button type="button" disabled={!boundary && (+radius < .1 || +radius > 1000)}
        onClick={() => useArea(label || "Map pin", { ...chosen, radius: boundary ? 5 : +radius, boundary })}>Search this area</button>}
      {loaded && provider === "local" && <button type="button" className="quiet" onClick={() => {
        const extent = map.current?.getBounds();
        const center = map.current?.getCenter().wrap();
        if (!extent || !center) return;
        const longitude = (value: number) => ((value + 540) % 360) - 180;
        const [west, east] = extent.getEast() - extent.getWest() >= 360 ? [-180, 180] : [longitude(extent.getWest()), longitude(extent.getEast())];
        useArea("Map area", { latitude: center.lat, longitude: center.lng, radius: 5,
          boundary: { bounds: [Math.max(-90, extent.getSouth()), Math.min(90, extent.getNorth()), west, east] } });
      }}>Search the visible map</button>}
    </div> : <div className="photo-actions">
      <button type="button" disabled={!chosen && (distance || !label.trim())}
        onClick={() => save({ placeLabel: label.trim() || suggestedLabel, ...chosen })}>{distance ? "Sort by distance" : "Save place"}</button>
      {distance && loaded && provider === "local" && <button type="button" className="quiet" onClick={() => {
        const center = map.current?.getCenter().wrap();
        if (center) placePin({ longitude: center.lng, latitude: center.lat });
      }}>Use map centre</button>}
      {!distance && chosen && <button type="button" className="quiet" onClick={() => setChosen(null)}>Remove pin</button>}
      {!distance && <button type="button" className="quiet" onClick={() => save({ placeLabel: "" })}>Leave unknown</button>}
    </div>}
  </div>;
}
