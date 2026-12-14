"use client";

import { useEffect, useRef, useState } from "react";
import type { Map as MapInstance, Marker as MapMarker, StyleSpecification } from "maplibre-gl";
import type { SearchArea, SearchBoundary } from "@7book/contracts/photo-search";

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
  const [issue, setIssue] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const [suggestedLabel, setSuggestedLabel] = useState("");
  const [boundary, setBoundary] = useState<SearchBoundary>();
  const [radius, setRadius] = useState("5");
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapInstance | null>(null);
  const marker = useRef<MapMarker | null>(null);
  const Marker = useRef<typeof import("maplibre-gl").Marker | null>(null);
  const start = useRef(chosen ?? centre);

  function placePin(value: Point) {
    setChosen(value);
    if (distance) { setLabel(""); setSuggestedLabel(""); setBoundary(undefined); }
  }

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const [library, response] = await Promise.all([import("maplibre-gl"), fetch("/api/map", { signal: abort.signal })]);
        if (!response.ok) throw new Error("Map unavailable");
        const data = await response.json();
        if (abort.signal.aborted || !container.current) return;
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
      } catch {
        if (!abort.signal.aborted) setIssue(distance ? "The map couldn’t open. You can still search for a place."
          : "The map couldn’t open. You can still use a place name.");
      }
    })();
    return () => { abort.abort(); marker.current?.remove(); marker.current = null; map.current?.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    if (!loaded || !map.current || !Marker.current) return;
    if (!chosen) { marker.current?.remove(); marker.current = null; return; }
    if (!marker.current) {
      marker.current = new Marker.current({ color: "#ba380a", draggable: true }).setLngLat([chosen.longitude, chosen.latitude]).addTo(map.current);
      marker.current.on("dragend", () => {
        const point = marker.current?.getLngLat().wrap();
        if (point) placePin({ longitude: point.lng, latitude: point.lat });
      });
    } else marker.current.setLngLat([chosen.longitude, chosen.latitude]);
  }, [chosen, loaded]);

  useEffect(() => {
    setMatches([]);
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
  }, [search, areaSearch]);

  useEffect(() => {
    setSuggestedLabel("");
    if (!chosen || areaSearch) return;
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
  }, [chosen, areaSearch]);

  return <div className="place-picker">
    <label>Find a place<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Venue, landmark, or address" /></label>
    {searchStatus && <p role="status">{searchStatus}</p>}
    {matches.length > 0 && <div className="photo-actions" aria-label="Matching places">{matches.map((item) => <button key={`${item.placeLabel}-${item.latitude}-${item.longitude}`} type="button" className="quiet"
      onClick={() => {
        start.current = item;
        setChosen(item); setLabel(item.placeLabel); setSearch(""); setMatches([]); setBoundary(item.boundary);
        const bounds = item.boundary?.bounds;
        if (bounds && bounds[2] <= bounds[3]) map.current?.fitBounds([[bounds[2], bounds[0]], [bounds[3], bounds[1]]], { padding: 22, animate: false, maxZoom: 15 });
        else map.current?.jumpTo({ center: [item.longitude, item.latitude], zoom: item.specific ? 16 : 11 });
      }}>{item.placeLabel}{item.detail && <small>{item.detail}</small>}</button>)}</div>}
    <div ref={container} className="interactive-map" aria-busy={!loaded && !issue} aria-label={distance
      ? "Choose a starting point on the map. You can also search or use the map centre."
      : "Click the map to place a pin. Use place search as a keyboard alternative."} />
    {issue && <p>{issue}</p>}
    {distance && !loaded && !issue && <p role="status">Loading map…</p>}
    {!distance && <label>Place name<input value={label} maxLength={100} onChange={(event) => setLabel(event.target.value)} placeholder={suggestedLabel || (chosen ? "Name this spot" : "Add a place name")} /></label>}
    {areaSearch ? <div className="photo-actions">
      {chosen && (boundary ? <span>{label} {boundary.polygons?.length ? "boundary" : "area"}</span> : <label>Distance (km)
        <input type="number" aria-label="Distance in kilometres" min={0.1} max={1000} step="any" value={radius}
          onChange={(event) => setRadius(event.target.value)} /></label>)}
      {chosen && <button type="button" disabled={!boundary && (+radius < .1 || +radius > 1000)}
        onClick={() => useArea(label || "Map pin", { ...chosen, radius: boundary ? 5 : +radius, boundary })}>Search this area</button>}
      {loaded && <button type="button" className="quiet" onClick={() => {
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
      {distance && loaded && <button type="button" className="quiet" onClick={() => {
        const center = map.current?.getCenter().wrap();
        if (center) placePin({ longitude: center.lng, latitude: center.lat });
      }}>Use map centre</button>}
      {!distance && chosen && <button type="button" className="quiet" onClick={() => setChosen(null)}>Remove pin</button>}
      {!distance && <button type="button" className="quiet" onClick={() => save({ placeLabel: "" })}>Leave unknown</button>}
    </div>}
  </div>;
}
