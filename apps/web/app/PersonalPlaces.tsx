"use client";

import Link from "next/link";
import { MapPin, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { PersonalPlace } from "@7book/domain/personal-places";

export function PersonalPlaces({ places }: { places: PersonalPlace[] }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("photos");
  const visible = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
    const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
    return places.filter((place) => terms.every((term) => normalize([place.name, ...place.regions].join(" ")).includes(term)))
      .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : b.assets.length - a.assets.length || a.name.localeCompare(b.name));
  }, [places, query, sort]);
  return <section className="workspace-content personal-places">
    <div className="section-heading"><h1>Your places</h1><label>Sort places<select value={sort} onChange={(event) => setSort(event.target.value)}>
      <option value="photos">Most photos</option><option value="name">Name</option>
    </select></label></div>
    <div className="photo-search"><div id="your-places-search" className="photo-search-panel"><div className="photo-search-entry">
      <Search size={17} aria-hidden="true" /><div className="photo-search-field"><input type="text" inputMode="search" aria-label="Search your places"
        value={query} placeholder="Search places" onChange={(event) => setQuery(event.target.value)} /></div>
      {query && <button type="button" className="icon-button" title="Clear place search" aria-label="Clear place search" onClick={() => setQuery("")}><X size={18} /></button>}
    </div></div></div>
    <p role="status">{visible.length} {visible.length === 1 ? "place" : "places"}{query && ` matching “${query}”`}</p>
    {!places.length ? <p>Named places you confirm on your photos and memories will appear here.</p> : !visible.length && <p>No matching places.</p>}
    <div className="personal-place-grid">{visible.map((place) => <article className="personal-place-card" key={place.id}>
      <Link href={"/places?place=" + place.id} className="personal-place-link">
        {place.assets[0] ? <img src={`/api/photos/${place.assets[0]}/thumbnail`} loading="lazy" alt="" /> : <span className="personal-place-empty"><MapPin size={36} aria-hidden="true" /></span>}
        <strong>{place.name}</strong>
        <small>{place.assets.length} {place.assets.length === 1 ? "photo" : "photos"}{place.regions.length ? " · " + place.regions.slice(0, 2).join(", ") : ""}</small>
        {!place.point && <small>No saved map pin</small>}
      </Link>
      {place.point && <a className="personal-place-map" href={`https://www.google.com/maps/search/?api=1&query=${place.point.latitude},${place.point.longitude}`}
        aria-label={`View ${place.name} on map`} target="_blank" rel="noreferrer"><MapPin size={18} /> View map</a>}
    </article>)}</div>
  </section>;
}
