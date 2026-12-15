"use client";

import { MapPin, Search, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { PhotoPersonOption, SearchArea, SearchFacet } from "@7book/contracts/photo-search";
import type { readAccountGallery } from "@7book/domain/account-gallery";
import type { readReceivedPhotos } from "@7book/domain/photo-access";
import { mapConfiguration, placePoint } from "./google-place-map";
import { PlacePicker } from "./PlacePicker";
import type { PhotoMapTarget } from "./PhotoMap";
import "./photo-search.css";

export type PhotoMatches = { ids: string[]; visual: boolean; gallery?: Awaited<ReturnType<typeof readAccountGallery>>;
  received?: Awaited<ReturnType<typeof readReceivedPhotos>> };
const names = { tag: "Tag", person: "Person", place: "Place", date: "Date" } as const;

function keepSearchFocusVisible(target: HTMLElement) {
  const toolbar = target.closest(".is-selecting")?.querySelector(".gallery-selection-bar");
  if (!toolbar) return;
  const field = target.getBoundingClientRect(), bar = toolbar.getBoundingClientRect();
  if (field.left < bar.right && field.right > bar.left && field.bottom > bar.top) {
    window.scrollBy({ top: field.bottom - bar.top + 10, behavior: "instant" });
  }
}

export function PhotoSearch({ project, memory, reuse, details, shared, sharedLibrary, ready, version, visibleCount, compact, initialDay, onBrowse, onChange }: {
  project?: string; memory?: string; reuse?: boolean; details?: boolean; shared?: boolean; ready?: boolean; version?: number | null;
  visibleCount?: number; compact?: boolean; sharedLibrary?: boolean;
  initialDay?: string; onBrowse?: (target: PhotoMapTarget) => void;
  onChange: (matches: PhotoMatches | null) => void;
}) {
  const [text, setText] = useState("");
  const [description, setDescription] = useState<string>();
  const [facets, setFacets] = useState<SearchFacet[]>(() => initialDay ? [{ kind: "date", label: initialDay }] : []);
  const [area, setArea] = useState<{ label: string; value: SearchArea }>();
  const [showMap, setShowMap] = useState(false);
  const [independent, setIndependent] = useState(false);
  useEffect(() => { if (onBrowse && !shared) void mapConfiguration().then(({ placeProvider }) => setIndependent(placeProvider === "geoapify")).catch(() => {}); }, [Boolean(onBrowse), shared]);
  const [worldwide, setWorldwide] = useState<import("./google-place-map").GooglePlace[]>([]);
  const [suggestions, setSuggestions] = useState<SearchFacet[]>([]);
  const [people, setPeople] = useState<PhotoPersonOption[]>([]);
  const [hasMe, setHasMe] = useState(false);
  const [me, setMe] = useState(false);
  const [peopleMode, setPeopleMode] = useState<"include" | "only">("include");
  const [personQuery, setPersonQuery] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(true);
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const [feedback, setFeedback] = useState("");
  const [limited, setLimited] = useState(false);
  const [pending, setPending] = useState(false);
  const [activity, setActivity] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const control = useRef<HTMLDivElement>(null);
  const filters = useRef<HTMLDetailsElement>(null);
  const panel = useId();
  const active = Boolean(text.trim() || facets.length || area || me);
  const publish = useRef(onChange);
  publish.current = onChange;

  useEffect(() => {
    const reveal = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && control.current?.contains(active)) keepSearchFocusVisible(active);
    };
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, []);

  useEffect(() => {
    if (shared || description) return;
    let timer: number | undefined;
    const refresh = () => {
      if (timer === undefined && !document.hidden) timer = window.setTimeout(() => {
        timer = undefined;
        setActivity((current) => current + 1);
      }, 1800);
    };
    window.addEventListener("7book-photo-activity", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("7book-photo-activity", refresh); };
  }, [description, shared]);

  useEffect(() => {
    const abort = new AbortController();
    if (!active) publish.current(null);
    setFeedback("");
    setLimited(false);
    setPending(true);
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/photo-search", { method: "POST", signal: abort.signal,
          headers: { "content-type": "application/json" }, body: JSON.stringify({ project, memory, reuse, ready,
            details: active && details, text: description ?? text, visual: Boolean(description), facets, peopleMode, me, sharedLibrary, area: area?.value }),
        });
        const result = await response.json();
        if (abort.signal.aborted) return;
        if (!response.ok) throw new Error(result.message);
        setSuggestions(result.suggestions);
        if (result.personOptions) setPeople(result.personOptions);
        if (typeof result.hasMe === "boolean") setHasMe(result.hasMe);
        setLimited(result.limited);
        if (active) {
          publish.current({ ids: result.ids, visual: Boolean(description), gallery: result.gallery, received: result.received });
        }
      } catch (error) {
        if (!abort.signal.aborted) setFeedback(error instanceof Error && error.message.startsWith("Visual search")
          ? error.message : "Photo search is temporarily unavailable. Edit the search to try again.");
      } finally { if (!abort.signal.aborted) setPending(false); }
    }, description ? 0 : 260);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [active, activity, area, description, details, facets, me, memory, peopleMode, project, ready, reuse, sharedLibrary, text, version]);

  useEffect(() => {
    setWorldwide([]);
    const query = text.trim();
    if (!onBrowse || shared || description || query.length < 3 || !showSuggestions || pending ||
      suggestions.some(({ kind, label }) => kind === "place" && label.toLowerCase() === query.toLowerCase())) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void import("./google-place-map").then(async ({ mapConfiguration, searchWorldwidePlaces }) => {
        const { placeProvider } = await mapConfiguration();
        if (active && placeProvider !== "geoapify") {
          const matches = await searchWorldwidePlaces(null, query);
          if (active) setWorldwide(matches.slice(0, 3));
        }
      }).catch(() => {});
    }, 350);
    return () => { active = false; window.clearTimeout(timer); };
  }, [Boolean(onBrowse), shared, description, text, suggestions, pending, showSuggestions]);

  function clear() {
    setText(""); setFacets([]); setArea(undefined); setDescription(undefined); setSuggestions([]); setShowMap(false);
    setPeopleMode("include"); setMe(false); setShowSuggestions(true); publish.current(null);
  }

  const pickedPeople = facets.filter(({ kind }) => kind === "person");
  const suggestionsToShow: SearchFacet[] = [...suggestions.filter(({ kind }) => kind !== "person" || text.trim()),
    ...[...new Set(worldwide.map(({ name }) => name))].filter((name) => !suggestions.some(({ kind, label }) => kind === "place" && label === name))
      .map((label) => ({ kind: "place" as const, label }))];
  const expanded = Boolean(showSuggestions && text.trim() && suggestionsToShow.length && !showMap && facets.length < 12);
  const listId = panel + "-suggestions";
  const selected = activeSuggestion < suggestionsToShow.length ? activeSuggestion : -1;
  useEffect(() => {
    if (expanded && selected >= 0) {
      const item = document.getElementById(`${listId}-${selected}`);
      const list = item?.closest('[role="listbox"]');
      if (!item || !list) return;
      const row = item.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    }
  }, [listId, expanded, selected]);

  function add(facet: SearchFacet) {
    setActiveSuggestion(-1);
    if (facet.kind === "place" && onBrowse) {
      const result = worldwide.find(({ name }) => name === facet.label);
      onBrowse(result ? { name: result.name, point: placePoint(result.location) }
        : { name: facet.label });
      setText(""); setArea(undefined); setDescription(undefined); setSuggestions([]);
      return;
    }
    if (facets.length >= 12) return;
    setFacets([...facets, facet]); setText(""); setDescription(undefined); setSuggestions([]);
    input.current?.focus({ preventScroll: true });
  }

  return <div ref={control} className={compact ? "photo-search photo-search-compact" : "photo-search"}
    onFocusCapture={(event) => keepSearchFocusVisible(event.target)} onKeyDown={(event) => {
    if (event.defaultPrevented || event.key !== "Escape") return;
    if (expanded) {
      event.preventDefault();
      event.stopPropagation();
      setShowSuggestions(false);
      setActiveSuggestion(-1);
      return;
    }
    if (!active && !showMap && !filters.current?.open) return;
    event.stopPropagation();
    if (showMap) { setShowMap(false); input.current?.focus({ preventScroll: true }); }
    else if (filters.current?.open) { filters.current.open = false; filters.current.querySelector("summary")?.focus(); }
    else if (active) { clear(); input.current?.focus({ preventScroll: true }); }
  }}>
    <div id={panel} className="photo-search-panel">
        <div className="photo-search-entry">
          <Search size={17} aria-hidden="true" />
          <div className="photo-search-field" onBlur={(event) => {
            if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return;
            setShowSuggestions(false);
            setActiveSuggestion(-1);
          }}>
          <input ref={input} type="search" role="combobox" aria-autocomplete="list" aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined} aria-activedescendant={expanded && selected >= 0 ? `${listId}-${selected}` : undefined}
            autoComplete="off" aria-label="Search photos" maxLength={160} value={text}
            placeholder={shared ? "People or tags" : "People, tags, places…"}
            onChange={(event) => { setText(event.target.value); setDescription(undefined); setSuggestions([]); setShowSuggestions(true); setActiveSuggestion(-1); }}
            onKeyDown={(event) => {
              if ((event.key === "ArrowDown" || event.key === "ArrowUp") && suggestionsToShow.length && !showMap && facets.length < 12) {
                event.preventDefault();
                setShowSuggestions(true);
                setActiveSuggestion(event.key === "ArrowDown" ? (selected + 1) % suggestionsToShow.length
                  : (selected <= 0 ? suggestionsToShow.length - 1 : selected - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (expanded && selected >= 0) {
                  add(suggestionsToShow[selected]);
                  return;
                }
                const exact = suggestionsToShow.find(({ kind, label }) => kind === "place" &&
                  label.toLocaleLowerCase() === text.trim().toLocaleLowerCase());
                if (exact && onBrowse) add(exact);
                setShowSuggestions(false);
              }
            }} onFocus={() => setShowSuggestions(true)} />
          {expanded && <ul id={listId} role="listbox" className="photo-search-suggestions" aria-label="Search suggestions">
            {suggestionsToShow.map((facet, index) => <li role="presentation" key={`${facet.kind}:${facet.personKey ?? facet.label}`}>
              <button type="button" tabIndex={-1} id={`${listId}-${index}`} role="option" aria-selected={index === selected}
                onMouseDown={(event) => event.preventDefault()} onClick={() => add(facet)}>
                <small>{names[facet.kind]}</small> {facet.label}{facet.kind === "place" && worldwide.some(({ name }) => name === facet.label) && <small>Google Maps</small>}
              </button>
            </li>)}
          </ul>}
          </div>
          {independent && onBrowse && text.trim().length >= 2 && !description && <button type="button" className="icon-button"
            aria-label="Find this place on the map" title="Find this place on the map"
            onClick={() => { setShowMap(true); setShowSuggestions(false); }}><MapPin size={17} /></button>}
          {active && <button type="button" className="icon-button" aria-label="Clear photo search" title="Clear photo search"
            onClick={() => { clear(); input.current?.focus({ preventScroll: true }); }}><X size={18} /></button>}
          <details ref={filters} className="photo-search-filters"><summary aria-label="Photo search filters" title="Photo search filters">
            <SlidersHorizontal size={18} aria-hidden="true" />{(pickedPeople.length > 0 || me) && <span>{pickedPeople.length + Number(me)}</span>}
          </summary><div className="photo-search-filter-panel">
            {(!shared || people.length > 0 || hasMe) && <><label>People <select aria-label="People" value={peopleMode} onChange={(event) => setPeopleMode(event.currentTarget.value === "only" ? "only" : "include")}>
              <option value="include">Include these people</option><option value="only">Only these people</option>
            </select></label>
              {people.length > 0 || hasMe ? <>{people.length > 8 && <input type="search" aria-label="Find a person" placeholder="Find a person" value={personQuery}
                onChange={(event) => setPersonQuery(event.currentTarget.value)} />}
                <div className="photo-search-people">{hasMe && <label><input type="checkbox" checked={me} onChange={(event) => setMe(event.currentTarget.checked)} /> Me</label>}
                  {people.filter(({ label, importedLabel }) => [label, importedLabel ?? ""].some((value) =>
                    value.toLocaleLowerCase().includes(personQuery.toLocaleLowerCase()))).map((person) => {
                  const selected = pickedPeople.some(({ personKey }) => personKey === person.personKey);
                  return <label key={person.personKey}><input type="checkbox" checked={selected} disabled={!selected && facets.length >= 12} onChange={() => {
                    setFacets((current) => selected ? current.filter(({ kind, personKey }) => kind !== "person" || personKey !== person.personKey)
                      : [...current, { kind: "person", label: person.label, personKey: person.personKey }]);
                  }} /> {person.label}{people.filter(({ label }) => label === person.label).length > 1 && person.importedLabel
                    ? " · " + person.importedLabel : ""}</label>;
                })}</div></> : <small>People appear when your photos include names.</small>}
              {!shared && <button type="button" className="quiet" aria-expanded={showMap}
                onClick={() => { if (filters.current) filters.current.open = false; setShowMap(!showMap); input.current?.focus({ preventScroll: true }); }}><MapPin size={17} aria-hidden="true" />{showMap ? "Close map" : "Search an area"}</button>}</>}
            <label>Search by <select aria-label="Search by" value={description ? "visual" : "text"} onChange={(event) => {
              setDescription(event.currentTarget.value === "visual" ? text.trim() || undefined : undefined);
              if (filters.current) filters.current.open = false;
            }}><option value="text">Photo details</option><option value="visual" disabled={!text.trim()}>Description</option></select></label>
          </div></details>
        </div>
        {(facets.length > 0 || area || me) && <div className="photo-search-chips" aria-label="Applied photo filters">
          {me && <button type="button" className="quiet" aria-label="Remove Me filter" onClick={() => {
            setMe(false); input.current?.focus({ preventScroll: true });
          }}>Me<X size={14} aria-hidden="true" /></button>}
          {facets.map((facet) => <button type="button" className="quiet" key={`${facet.kind}:${facet.personKey ?? facet.label}`}
            aria-label={`Remove ${names[facet.kind].toLowerCase()} ${facet.label}`} onClick={() => {
              setFacets(facets.filter((value) => value !== facet)); input.current?.focus({ preventScroll: true });
            }}>{facet.label}<X size={14} aria-hidden="true" /></button>)}
          {area && <button type="button" className="quiet" aria-label={`Remove area ${area.label}`} onClick={() => {
            setArea(undefined); input.current?.focus({ preventScroll: true });
          }}>{area.label}<X size={14} aria-hidden="true" /></button>}
        </div>}
        {showMap && <PlacePicker initialQuery={independent ? text : undefined} purpose="area" centre={area?.value} useArea={(label, value) => {
          if (onBrowse && !independent) {
            onBrowse(label === "Visible map" ? { point: value } : { name: label });
            setArea(undefined); setText("");
          } else {
            setArea({ label, value });
            if (independent) setText("");
          }
          setShowMap(false); input.current?.focus({ preventScroll: true });
        }} />}
        {(active || feedback) && <p role="status">{pending ? "Searching photos…" : feedback || (visibleCount !== undefined &&
          (limited && visibleCount === 120 ? "Showing the 120 closest visual matches" :
            `${visibleCount.toLocaleString("en-AU")} ${visibleCount === 1 ? "matching photo" : "matching photos"}`))}</p>}
    </div>
  </div>;
}
