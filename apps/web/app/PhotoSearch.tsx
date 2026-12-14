"use client";

import { MapPin, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { SearchArea, SearchFacet } from "@7book/contracts/photo-search";
import type { readAccountGallery } from "@7book/domain/account-gallery";
import { PlacePicker } from "./PlacePicker";
import "./photo-search.css";

export type PhotoMatches = { ids: string[]; visual: boolean; gallery?: Awaited<ReturnType<typeof readAccountGallery>> };
const names = { tag: "Tag", person: "Person", place: "Place", date: "Date" } as const;

function keepSearchFocusVisible(target: HTMLElement) {
  const toolbar = target.closest(".is-selecting")?.querySelector(".gallery-selection-bar");
  if (!toolbar) return;
  const field = target.getBoundingClientRect(), bar = toolbar.getBoundingClientRect();
  if (field.left < bar.right && field.right > bar.left && field.bottom > bar.top) {
    window.scrollBy({ top: field.bottom - bar.top + 10, behavior: "instant" });
  }
}

export function PhotoSearch({ project, memory, reuse, details, shared, ready, version, visibleCount, compact, onChange }: {
  project?: string; memory?: string; reuse?: boolean; details?: boolean; shared?: boolean; ready?: boolean; version?: number | null;
  visibleCount?: number; compact?: boolean;
  onChange: (matches: PhotoMatches | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [description, setDescription] = useState<string>();
  const [facets, setFacets] = useState<SearchFacet[]>([]);
  const [area, setArea] = useState<{ label: string; value: SearchArea }>();
  const [showMap, setShowMap] = useState(false);
  const [suggestions, setSuggestions] = useState<SearchFacet[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(true);
  const [feedback, setFeedback] = useState("");
  const [limited, setLimited] = useState(false);
  const [pending, setPending] = useState(false);
  const [activity, setActivity] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const suggestionList = useRef<HTMLDivElement>(null);
  const mapTrigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const active = Boolean(text.trim() || facets.length || area);
  const publish = useRef(onChange);
  publish.current = onChange;

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const reveal = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && control.current?.contains(active)) keepSearchFocusVisible(active);
    };
    window.addEventListener("resize", reveal);
    return () => window.removeEventListener("resize", reveal);
  }, [open]);

  useEffect(() => {
    if (!open || shared || description) return;
    let timer: number | undefined;
    const refresh = () => {
      if (timer === undefined && !document.hidden) timer = window.setTimeout(() => {
        timer = undefined;
        setActivity((current) => current + 1);
      }, 1800);
    };
    window.addEventListener("7book-photo-activity", refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener("7book-photo-activity", refresh); };
  }, [description, open, shared]);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    if (!active) publish.current(null);
    setFeedback("");
    setLimited(false);
    setPending(true);
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/photo-search", { method: "POST", signal: abort.signal,
          headers: { "content-type": "application/json" }, body: JSON.stringify({ project, memory, reuse, ready,
            details: active && details, text: description ?? text, visual: Boolean(description), facets, area: area?.value }),
        });
        const result = await response.json();
        if (abort.signal.aborted) return;
        if (!response.ok) throw new Error(result.message);
        setSuggestions(result.suggestions);
        setLimited(result.limited);
        if (active) {
          publish.current({ ids: result.ids, visual: Boolean(description), gallery: result.gallery });
        }
      } catch (error) {
        if (!abort.signal.aborted) setFeedback(error instanceof Error && error.message.startsWith("Visual search")
          ? error.message : "Photo search is temporarily unavailable. Edit the search to try again.");
      } finally { if (!abort.signal.aborted) setPending(false); }
    }, description ? 0 : 260);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [active, activity, area, description, details, facets, memory, open, project, ready, reuse, text, version]);

  function clear() {
    setText(""); setFacets([]); setArea(undefined); setDescription(undefined); setSuggestions([]); setShowMap(false);
    setShowSuggestions(true); publish.current(null);
  }

  function close() {
    clear(); setOpen(false); trigger.current?.focus({ preventScroll: true });
  }

  function add(facet: SearchFacet) {
    if (facets.length >= 12) return;
    setFacets([...facets, facet]); setText(""); setDescription(undefined); setSuggestions([]);
    input.current?.focus({ preventScroll: true });
  }

  return <div ref={control} className={compact ? "photo-search photo-search-compact" : "photo-search"}
    onFocusCapture={(event) => keepSearchFocusVisible(event.target)} onKeyDown={(event) => {
    if (event.defaultPrevented || event.key !== "Escape" || !open) return;
    event.stopPropagation();
    if (showMap) { setShowMap(false); mapTrigger.current?.focus({ preventScroll: true }); }
    else if (active) { clear(); input.current?.focus({ preventScroll: true }); }
    else close();
  }}>
    <button ref={trigger} className={compact ? "icon-button" : "quiet photo-search-trigger"} type="button" aria-controls={panel} aria-expanded={open}
      aria-label={compact ? "Search photos" : undefined} title={compact ? "Search photos" : undefined}
      onClick={() => open ? close() : setOpen(true)}><Search size={compact ? 21 : 17} aria-hidden="true" />{!compact && "Search photos"}</button>
    <div hidden={!open} id={panel}>
      {open && <div className="photo-search-panel">
        <div className="photo-search-entry">
          <input ref={input} type="search" autoComplete="off" aria-label="Search photos" maxLength={160} value={text}
            placeholder={shared ? "Tags or a description" : "People, tags, places, dates…"}
            onChange={(event) => { setText(event.target.value); setDescription(undefined); setSuggestions([]); setShowSuggestions(true); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && showSuggestions && suggestions.length) {
                event.preventDefault(); suggestionList.current?.querySelector("button")?.focus();
              } else if (event.key === "Enter") { event.preventDefault(); setShowSuggestions(false); }
            }} onFocus={() => setShowSuggestions(true)} />
          {active && <button type="button" className="icon-button" aria-label="Clear photo search" title="Clear photo search"
            onClick={() => { clear(); input.current?.focus({ preventScroll: true }); }}><X size={18} /></button>}
        </div>
        {(facets.length > 0 || area) && <div className="photo-search-chips" aria-label="Applied photo filters">
          {facets.map((facet) => <button type="button" className="quiet" key={`${facet.kind}:${facet.label}`}
            aria-label={`Remove ${names[facet.kind].toLowerCase()} ${facet.label}`} onClick={() => {
              setFacets(facets.filter((value) => value !== facet)); input.current?.focus({ preventScroll: true });
            }}>{facet.label}<X size={14} aria-hidden="true" /></button>)}
          {area && <button type="button" className="quiet" aria-label={`Remove area ${area.label}`} onClick={() => {
            setArea(undefined); input.current?.focus({ preventScroll: true });
          }}>{area.label}<X size={14} aria-hidden="true" /></button>}
        </div>}
        {showSuggestions && suggestions.length > 0 && !showMap && <div className="photo-search-chips" ref={suggestionList} aria-label="Search suggestions">
          {suggestions.map((facet) => <button type="button" className="quiet" key={`${facet.kind}:${facet.label}`}
            aria-label={`${names[facet.kind]} ${facet.label}`} disabled={facets.length >= 12} onClick={() => add(facet)}>
            <small>{names[facet.kind]}</small>{facet.label}
          </button>)}
        </div>}
        <div className="photo-actions photo-search-actions">
          {!shared && <button ref={mapTrigger} type="button" className="quiet" aria-expanded={showMap}
            onClick={() => setShowMap(!showMap)}><MapPin size={17} aria-hidden="true" />{showMap ? "Close map" : "Search an area"}</button>}
          {text.trim() && <button type="button" className="quiet" aria-pressed={Boolean(description)} onClick={() => {
            setDescription(description ? undefined : text.trim()); setShowSuggestions(false);
          }}>{description ? "Search photo details" : "Find by description"}</button>}
        </div>
        {showMap && <PlacePicker purpose="area" centre={area?.value} useArea={(label, value) => {
          setArea({ label, value }); setShowMap(false); mapTrigger.current?.focus({ preventScroll: true });
        }} />}
        {(active || feedback) && <p role="status">{pending ? "Searching photos…" : feedback || (visibleCount !== undefined &&
          (limited && visibleCount === 120 ? "Showing the 120 closest visual matches" :
            `${visibleCount.toLocaleString("en-AU")} ${visibleCount === 1 ? "matching photo" : "matching photos"}`))}</p>}
      </div>}
    </div>
  </div>;
}
