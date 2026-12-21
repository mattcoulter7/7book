"use client";

import { GeoapifyAttribution } from "./GeoapifyAttribution";
import { useEffect, useId, useRef, useState } from "react";
import type { SearchArea, SearchBoundary } from "@7book/contracts/photo-search";
import type { SavedPlace } from "@7book/contracts/saved-place";
import { placePoint as resultPoint, searchWorldwidePlaces, type GooglePlace, type openGooglePlaceMap } from "./google-place-map";

type PlaceValue = { placeLabel: string; latitude?: number; longitude?: number; googlePlaceId?: string | null; canonicalPlaceId?: string; fromReference?: boolean; resolvePin?: Point; placeDetails?: SavedPlace };
type Point = { latitude: number; longitude: number };
type MapHandle = Awaited<ReturnType<typeof openGooglePlaceMap>>;
type DirectoryPlace = { source: "directory"; canonicalPlaceId: string; name: string; point: Point | null; address?: string; distanceMeters?: number };
type PickerResult = GooglePlace | DirectoryPlace;

export function PlacePicker({ initial, centre, savedVenue, purpose, save, useArea, focusSearch, initialQuery, canonical }: {
  initialQuery?: string; initial?: PlaceValue; centre?: Point; focusSearch?: boolean; savedVenue?: { point: Point | null; label: string };
  canonical?: boolean;
} & ({ purpose?: "distance"; save: (value: PlaceValue) => void; useArea?: never }
  | { purpose: "area"; useArea: (label: string, area: SearchArea) => void; save?: never })) {
  const [chosen, setChosen] = useState<Point | null>(savedVenue?.point ?? existingPoint(initial));
  const [label, setLabel] = useState(initial?.placeLabel ?? "");
  const [placePoint, setPlacePoint] = useState<Point | null>(existingPoint(initial));
  const [placeDetails, setPlaceDetails] = useState(initial?.placeDetails);
  const [address, setAddress] = useState("");
  const [placeId, setPlaceId] = useState(initial?.googlePlaceId ?? null);
  const [canonicalId, setCanonicalId] = useState(initial?.canonicalPlaceId);
  const [credit, setCredit] = useState<GooglePlace["attributions"]>([]);
  const [query, setQuery] = useState(initialQuery ?? "");
  const [results, setResults] = useState<PickerResult[]>([]);
  const [highlight, setHighlight] = useState(-1);
  const [issue, setIssue] = useState("");
  const [searchStatus, setSearchStatus] = useState("");
  const [independent, setIndependent] = useState(false);
  const [ready, setReady] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [boundary, setBoundary] = useState<SearchBoundary>();
  const [radius, setRadius] = useState(5);
  const container = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const map = useRef<MapHandle>(null);
  const start = useRef(chosen ?? centre);
  const existingPin = useRef(chosen);
  const fromReference = useRef(initial?.fromReference);
  const coordinates = useRef(0);
  const search = useRef(0);
  const searchTimer = useRef<number>(undefined);
  const list = useId();

  async function namePin(position: Point) {
    setCanonicalId(undefined);
    const request = ++coordinates.current;
    setLookingUp(true);
    // Keep provider labels in the map session. Persist an independently resolved
    // label or the name typed by the user.
    const params = new URLSearchParams({ lat: String(position.latitude), lon: String(position.longitude) });
    const [google, independent] = await Promise.allSettled([
      map.current?.address(position),
      fetch("/api/map?" + params, { signal: AbortSignal.timeout(6000) }).then((response) => response.ok ? response.json() : null),
    ]);
    if (request !== coordinates.current) return;
    setAddress(google.status === "fulfilled" ? google.value ?? "" : "");
    if (independent.status === "fulfilled" && independent.value?.placeLabel) {
      setLabel((current) => current || independent.value.placeLabel);
      setPlaceDetails(independent.value.placeDetails);
      if (independent.value.source) setAddress([independent.value.placeLabel, independent.value.source === "personal" ? "Your places" : "Geoapify", independent.value.distanceMeters !== undefined ? `${Math.round(independent.value.distanceMeters)} m from pin` : null].filter(Boolean).join(" · "));
    }
    setLookingUp(false);
  }

  useEffect(() => {
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(8500)]);
    const unavailable = () => {
      setReady(false);
      setIssue("The map is unavailable. You can still name this place.");
    };
    async function initialize() {
      try {
        const response = await fetch("/api/map?config=1&picker=1", { signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        setIndependent(data.placeProvider === "geoapify");
        const target = container.current;
        if (!data.googleMapsBrowserKey || !target) throw new Error();
        const { googleVenue, openGooglePlaceMap } = await import("./google-place-map");
        const venue = savedVenue ?? (initial?.googlePlaceId && !initial.placeLabel && data.placeProvider !== "geoapify"
          ? await googleVenue(data.googleMapsBrowserKey, initial.googlePlaceId).catch(() => null) : null);
        signal.throwIfAborted();
        if (venue?.point) {
          start.current = venue.point;
          existingPin.current = venue.point;
          setChosen(venue.point);
        }
        const [longitude, latitude] = data.centre;
        const handle = await openGooglePlaceMap(data.googleMapsBrowserKey, target, start.current ?? { latitude, longitude },
          start.current ? 15 : 9, (position) => {
            fromReference.current = false;
            search.current++;
            setResults([]); setSearchStatus(""); setLabel(""); setAddress(""); setPlaceId(null); setPlaceDetails(undefined); setCredit([]); setBoundary(undefined);
            setChosen(position); setPlacePoint(position);
            void namePin(position);
          }, unavailable, signal);
        signal.throwIfAborted();
        map.current = handle;
        map.current.mark(existingPin.current);
        setReady(true);
        if (initial?.googlePlaceId) setAddress(venue?.label || initial.placeLabel);
        else if (existingPin.current && !initial?.placeLabel) void namePin(existingPin.current);
      } catch {
        if (!abort.signal.aborted) unavailable();
      }
    }
    void initialize();
    return () => {
      abort.abort();
      coordinates.current++;
      search.current++;
      map.current?.destroy();
      map.current = null;
    };
  }, []);

  useEffect(() => { if (ready) map.current?.mark(chosen); }, [chosen, ready]);
  useEffect(() => { if ((ready || independent) && focusSearch) searchInput.current?.focus({ preventScroll: true }); }, [ready, independent, focusSearch]);

  function select(item: PickerResult) {
    fromReference.current = false;
    ++search.current;
    ++coordinates.current;
    setLookingUp(false);
    setResults([]);
    setHighlight(-1);
    setSearchStatus("");
    if (item.source === "directory") {
      setCanonicalId(item.canonicalPlaceId);
      setPlaceId(null);
      setLabel(item.name);
      setAddress(item.name + " · Your places");
      setPlaceDetails(undefined);
      setChosen(item.point);
      setPlacePoint(item.point);
      setBoundary(undefined);
      setCredit([]);
      setQuery("");
      map.current?.mark(item.point);
      return;
    }
    setCanonicalId(undefined);
    setAddress([item.name, item.source === "personal" ? "Your places" : item.source === "geoapify" ? "Geoapify" : null, item.distanceMeters !== undefined ? `${Math.round(item.distanceMeters)} m from pin` : null, item.address].filter(Boolean).join(" · "));
    setPlaceId(item.id ?? null);
    setPlaceDetails(undefined);
    setCredit(item.attributions);
    const typedName = query.trim().normalize("NFC").toLocaleLowerCase() === item.name.normalize("NFC").toLocaleLowerCase() ? query.trim() : "";
    setLabel(item.id && item.id === initial?.googlePlaceId ? initial.placeLabel || typedName : typedName);
    const position = resultPoint(item.location);
    setChosen(position);
    setPlacePoint(null);
    setBoundary(undefined);
    map.current?.show(item);
    setQuery("");
    if (item.source === "geoapify" || item.source === "personal") {
      setLabel(item.name);
      setPlacePoint(position);
      setPlaceDetails({ ...position, regions: item.regions });
      setBoundary(item.boundary);
      return;
    }
    const current = coordinates.current;
    const params = new URLSearchParams({ q: query.trim() });
    if (purpose === "area") params.set("area", "1");
    setLookingUp(true);
    void fetch("/api/map?" + params, { signal: AbortSignal.timeout(6000) }).then(async (response) => {
      const matches: (Point & { placeLabel: string; boundary?: SearchBoundary })[] = response.ok ? await response.json() : [];
      const match = matches.find(({ placeLabel, latitude, longitude }) => placeLabel.toLocaleLowerCase() === item.name.toLocaleLowerCase()
        && (purpose || Math.hypot(latitude - position.latitude, longitude - position.longitude) < .003));
      if (coordinates.current !== current || !match) return;
      setPlacePoint({ latitude: match.latitude, longitude: match.longitude });
      setBoundary(match.boundary);
      setLabel((previous) => previous || match.placeLabel);
    }).catch(() => {}).finally(() => {
      if (coordinates.current === current) setLookingUp(false);
    });
  }

  async function find(chooseFirst = false) {
    if (query.trim().length < 2 || !map.current && !independent && !canonical) return;
    if (chooseFirst) window.clearTimeout(searchTimer.current);
    const request = ++search.current;
    setSearchStatus("Finding places…");
    try {
      const near = purpose === "area" ? undefined : chosen ?? (existingPoint(initial) ? start.current ?? undefined : undefined);
      const [publicMatches, directory] = await Promise.all([
        (map.current ? map.current.find(query.trim(), near) : independent ? searchWorldwidePlaces(null, query.trim(), near) : Promise.resolve([])).catch(() => []),
        canonical ? fetch("/api/library?" + new URLSearchParams({ directory: "1", q: query.trim() }), { cache: "no-store" })
          .then((response) => response.ok ? response.json() : { places: [] }).catch(() => ({ places: [] })) : Promise.resolve({ places: [] }),
      ]);
      const saved: DirectoryPlace[] = directory.places.filter((place: { id: string }) => /^[0-9a-f-]{36}$/iu.test(place.id))
        .map((place: { id: string; name: string; point: Point | null }) => ({ source: "directory", canonicalPlaceId: place.id, name: place.name, point: place.point }));
      const found: PickerResult[] = [...saved, ...publicMatches.filter((match) => !saved.some((place) => place.name === match.name && match.source === "personal"))];
      if (request !== search.current) return;
      if (chooseFirst && found.length) select(found[0]);
      else {
        setResults(found);
        setHighlight(-1);
        setSearchStatus(found.length ? "" : "No matching places.");
      }
    } catch {
      if (request === search.current) setSearchStatus("Place search is temporarily unavailable.");
    }
  }

  useEffect(() => {
    if ((!ready && !independent && !canonical) || query.trim().length < 3) return;
    const timeout = window.setTimeout(() => void find(), 450);
    searchTimer.current = timeout;
    return () => window.clearTimeout(timeout);
  }, [query, ready, independent, canonical]);

  return <div className="place-picker">
    {(independent || ready) && <small>{independent ? "Geoapify receives place searches and coordinates used for lookups." : "Google Maps receives the places and map locations you look up here."}</small>}
    <div className="place-combobox">
      <label>Find a place<input ref={searchInput} type="search" role="combobox" aria-autocomplete="list"
        aria-expanded={!!results.length} aria-controls={results.length ? list : undefined}
        aria-activedescendant={highlight >= 0 && results.length ? list + "-" + highlight : undefined}
        value={query} disabled={!ready && !independent && !canonical} maxLength={120} placeholder="Venue, landmark or address"
        onChange={(event) => {
          search.current++; setQuery(event.target.value); setResults([]); setHighlight(-1); setSearchStatus("");
        }} onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (results.length) select(results[Math.max(highlight, 0)]);
            else void find(true);
          }
          if (event.key === "Escape" && results.length) {
            event.stopPropagation(); setResults([]); setHighlight(-1);
          }
          if (results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setHighlight((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
          }
        }} /></label>
      {results.length > 0 && <div className="place-options">
        <ul id={list} role="listbox" aria-label="Matching places">{results.map((item, index) =>
          <li key={item.name + "-" + index} id={list + "-" + index} role="option" aria-selected={index === highlight}
            onPointerDown={(event) => event.preventDefault()} onClick={() => select(item)}>
            <strong>{item.name}</strong>{item.source && <small>{item.source === "personal" || item.source === "directory" ? "Your places" : "Geoapify"}{item.distanceMeters !== undefined && ` · ${Math.round(item.distanceMeters)} m from pin`}</small>}{item.address && <small>{item.address}</small>}
          </li>)}</ul>
        {results.some((item) => item.source === "geoapify") && <GeoapifyAttribution />}
        {results.some((item) => !item.source) && <small translate="no">Google Maps</small>}
      </div>}
    </div>
    {searchStatus && <small role="status">{searchStatus}</small>}
    <div className="place-map-container" hidden={!!issue}>
      <div ref={container} className="interactive-map" aria-busy={!ready && !issue}
        aria-label="Google Maps. Click to place a pin or search by name." />
      {!ready && !issue && <p role="status" className="place-map-loading">Opening map…</p>}
    </div>
    {issue ? <p role="status">{purpose ? "The map is unavailable." : issue}</p> : ready && <small>
      <span translate="no">Google Maps</span> · <a href="/legal/privacy">Privacy</a> · <a href="/legal/terms">Terms</a>
    </small>}
    {lookingUp && <small role="status">Finding this place…</small>}
    {address && <p className="place-address" role="status">{address}</p>}
    {credit.map(({ provider, providerURI }) => <small key={provider}>
      {providerURI?.startsWith("https://") ? <a href={providerURI} target="_blank" rel="noreferrer">{provider}</a> : provider}
    </small>)}
    {!purpose && (!address || !placeId && !label && !lookingUp) && <label>Place name<input value={label} maxLength={100}
      onChange={(event) => { setCanonicalId(undefined); setLabel(event.target.value); }} placeholder="Name this place" /></label>}
    {purpose === "area" ? <div className="photo-actions">
      {placePoint && !boundary && <label>Distance in kilometres<input type="number" min={0.1} max={1000} step="any" value={radius}
        onChange={(event) => setRadius(event.target.valueAsNumber)} /></label>}
      {placePoint && <button type="button" disabled={lookingUp || !boundary && !(radius >= .1 && radius <= 1000)}
        onClick={() => useArea(label || "Map area", { ...placePoint, radius: boundary ? 5 : radius, boundary })}>Search this area</button>}
      {ready && !placeId && <button type="button" className="quiet" onClick={() => {
        const area = map.current?.area();
        if (area) useArea("Visible map", { ...area.center, radius: 5, boundary: { bounds: area.bounds } });
      }}>Search the visible map</button>}
    </div> : <div className="photo-actions">
      <button type="button" disabled={lookingUp || (purpose ? !placePoint : canonical ? !canonicalId && !placeId && !label.trim() : !placePoint && !placeId && !label.trim())}
        onClick={() => save({ placeLabel: label.trim(), ...placePoint, googlePlaceId: placeId, canonicalPlaceId: canonicalId, placeDetails, fromReference: fromReference.current,
          resolvePin: !purpose && initial && !initial.placeLabel && !initial.googlePlaceId && !initial.fromReference && chosen
            && initial.latitude === chosen.latitude && initial.longitude === chosen.longitude ? chosen : undefined })}>{purpose ? "Sort by distance" : "Use this place"}</button>
      {!purpose && (initial?.placeLabel || initial?.googlePlaceId || existingPoint(initial)) && <button type="button" className="quiet"
        onClick={() => save({ placeLabel: "", latitude: undefined, longitude: undefined, googlePlaceId: null })}>Clear place</button>}
    </div>}
  </div>;
}

function existingPoint(value?: PlaceValue): Point | null {
  return value?.latitude === undefined || value.longitude === undefined ? null : { latitude: value.latitude, longitude: value.longitude };
}
