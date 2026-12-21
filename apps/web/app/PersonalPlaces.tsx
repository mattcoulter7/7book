"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { MapPin, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { PlaceDirectoryEntry } from "@7book/domain/personal-places";

export function PersonalPlaces({ places }: { places: PlaceDirectoryEntry[] }) {
  const params = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [sort, setSort] = useState(params.get("sort") ?? "recent");
  function update(nextQuery: string, nextSort: string) {
    setQuery(nextQuery); setSort(nextSort);
    const url = new URL(window.location.href);
    if (nextQuery) url.searchParams.set("q", nextQuery); else url.searchParams.delete("q");
    if (nextSort !== "recent") url.searchParams.set("sort", nextSort); else url.searchParams.delete("sort");
    window.history.replaceState(null, "", url);
  }
  const visible = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
    const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
    return places.filter((place) => terms.every((term) => normalize([place.name, ...place.regions].join(" ")).includes(term)))
      .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "visits" ? (b.visits?.length ?? 0) - (a.visits?.length ?? 0)
        : sort === "recent" ? (b.visits?.[0]?.day ?? "").localeCompare(a.visits?.[0]?.day ?? "") || a.name.localeCompare(b.name)
          : b.assets.length - a.assets.length || a.name.localeCompare(b.name));
  }, [places, query, sort]);
  return <section className="workspace-content personal-places">
    <div className="section-heading"><h1>Your places</h1><label>Sort places<select value={sort} onChange={(event) => update(query, event.target.value)}>
      <option value="recent">Recent visit</option><option value="visits">Most visits</option><option value="photos">Most photos</option><option value="name">Name</option>
    </select></label></div>
    <div className="photo-search"><div id="your-places-search" className="photo-search-panel"><div className="photo-search-entry">
      <Search size={17} aria-hidden="true" /><div className="photo-search-field"><input type="text" inputMode="search" aria-label="Search your places"
        value={query} placeholder="Search places" onChange={(event) => update(event.target.value, sort)} /></div>
      {query && <button type="button" className="icon-button" title="Clear place search" aria-label="Clear place search" onClick={() => update("", sort)}><X size={18} /></button>}
    </div></div></div>
    <p role="status">{visible.length} {visible.length === 1 ? "place" : "places"}{query && ` matching “${query}”`}</p>
    {!places.length ? <p>Named places you confirm on your photos and memories will appear here.</p> : !visible.length && <p>No matching places.</p>}
    <div className="personal-place-grid">{visible.map((place) => <article className="personal-place-card" key={place.id}>
      <Link href={"/places?" + new URLSearchParams({ place: place.id, ...(query ? { q: query } : {}), ...(sort !== "recent" ? { sort } : {}) })} className="personal-place-link">
        {place.assets[0] ? <img src={`/api/photos/${place.assets[0]}/thumbnail`} loading="lazy" alt="" /> : <span className="personal-place-empty"><MapPin size={36} aria-hidden="true" /></span>}
        <strong>{place.name}</strong>
        {place.visits !== undefined && <small>{place.saved ? "Saved" : "Identified"} · {place.visits.length} {place.visits.length === 1 ? "book visit" : "book visits"}</small>}
        <small>{place.assets.length} {place.assets.length === 1 ? "photo" : "photos"}{place.regions.length ? " · " + place.regions.slice(0, 2).join(", ") : ""}</small>
        {!place.point && <small>No saved map pin</small>}
      </Link>
      {place.point && <a className="personal-place-map" href={`https://www.google.com/maps/search/?api=1&query=${place.point.latitude},${place.point.longitude}`}
        aria-label={`View ${place.name} on map`} target="_blank" rel="noreferrer"><MapPin size={18} /> View map</a>}
    </article>)}</div>
  </section>;
}
