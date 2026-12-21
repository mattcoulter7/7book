"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { MapPin, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { PlaceDirectoryEntry } from "@7book/domain/personal-places";

export function PlaceThumbnail({assets}:{assets:string[]}) {
  const [failed,setFailed]=useState(0);
  const asset=assets[failed];
  return asset?<img src={`/api/photos/${asset}/thumbnail`} loading="lazy" alt="" onError={()=>setFailed(index=>index+1)}/>:<span className="personal-place-empty"><MapPin size={36} aria-hidden="true" /></span>;
}

export function PersonalPlaces({ places,prototype=false,canAddDetails=false }: { places: PlaceDirectoryEntry[];prototype?:boolean;canAddDetails?:boolean }) {
  const params = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [sort, setSort] = useState(params.get("sort") ?? "recent");
  const [savedOnly,setSavedOnly]=useState(params.get("saved")==="1");
  function update(nextQuery: string, nextSort: string,nextSaved=savedOnly) {
    setQuery(nextQuery); setSort(nextSort);
    setSavedOnly(nextSaved);
    const url = new URL(window.location.href);
    if (nextQuery) url.searchParams.set("q", nextQuery); else url.searchParams.delete("q");
    if (nextSort !== "recent") url.searchParams.set("sort", nextSort); else url.searchParams.delete("sort");
    if(nextSaved)url.searchParams.set("saved","1");else url.searchParams.delete("saved");
    window.history.replaceState(null, "", url);
  }
  const visible = useMemo(() => {
    const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
    const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
    return places.filter((place) => (!savedOnly||place.saved)&&terms.every((term) => normalize([place.name, ...place.regions].join(" ")).includes(term)))
      .sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "visits" ? (b.visits?.length ?? 0) - (a.visits?.length ?? 0)
        : sort === "recent" ? (b.visits?.[0]?.day ?? "").localeCompare(a.visits?.[0]?.day ?? "") || a.name.localeCompare(b.name)
          : b.assets.length - a.assets.length || a.name.localeCompare(b.name));
  }, [places, query, sort,savedOnly]);
  const scope={...(query?{q:query}:{}),...(sort!=="recent"?{sort}:{}),...(savedOnly?{saved:"1"}:{})};
  const sortControl=<label>{!prototype&&"Sort places"}<select aria-label="Sort places" value={sort} onChange={(event) => update(query, event.target.value)}>
      <option value="recent">Recent visit</option><option value="visits">Most visits</option><option value="photos">Most photos</option><option value="name">Name</option>
    </select></label>;
  return <section className={`workspace-content personal-places${prototype?" place-directory-prototype":""}`}>
    <div className="section-heading"><h1>Your places</h1>{prototype?(canAddDetails&&<Link className="button quiet" href={`/place-details?${new URLSearchParams({return:`/places?${new URLSearchParams(scope)}`})}`}><Plus size={18}/> Add place details</Link>):sortControl}</div>
    <div className={prototype?"place-directory-tools":undefined}>
    <div className="photo-search"><div id="your-places-search" className="photo-search-panel"><div className="photo-search-entry">
      <Search size={17} aria-hidden="true" /><div className="photo-search-field"><input type="text" inputMode="search" aria-label="Search your places"
        value={query} placeholder={prototype?"Find a place":"Search places"} onChange={(event) => update(event.target.value, sort)} /></div>
      {query && <button type="button" className="icon-button" title="Clear place search" aria-label="Clear place search" onClick={() => update("", sort)}><X size={18} /></button>}
    </div></div></div>
    {prototype&&<><div className="place-directory-scope" role="group" aria-label="Filter places"><button type="button" aria-pressed={!savedOnly} onClick={()=>update(query,sort,false)}>All places</button><button type="button" aria-pressed={savedOnly} onClick={()=>update(query,sort,true)}>Saved</button></div>{sortControl}</>}
    </div>
    <p role="status" className={prototype&&!query&&!savedOnly?"directory-count-idle":undefined}>{visible.length} {visible.length === 1 ? "place" : "places"}{query && ` matching “${query}”`}</p>
    {!places.length ? <p>Named places you confirm on your photos and memories will appear here.</p> : !visible.length && <p>No matching places.</p>}
    <div className="personal-place-grid">{visible.map((place) => {const candidates=[...new Set([...(place.visits??[]).flatMap(visit=>visit.asset?[visit.asset]:[]),...place.assets])].slice(0,8);return <article className="personal-place-card" key={place.id}>
      <Link href={"/places?" + new URLSearchParams({ place: place.id, ...scope })} className="personal-place-link">
        <PlaceThumbnail key={candidates.join(":")} assets={candidates}/>
        <strong>{place.name}</strong>
        {place.visits !== undefined && <small>{place.saved ? "Saved" : "Identified"} · {place.visits.length} {place.visits.length === 1 ? "book visit" : "book visits"}</small>}
        <small>{place.assets.length} {place.assets.length === 1 ? "photo" : "photos"}{place.regions.length ? " · " + place.regions.slice(0, 2).join(", ") : ""}</small>
        {!place.point && <small>No saved map pin</small>}
      </Link>
      {place.point && <a className="personal-place-map" href={`https://www.google.com/maps/search/?api=1&query=${place.point.latitude},${place.point.longitude}`}
        aria-label={`View ${place.name} on map`} target="_blank" rel="noreferrer"><MapPin size={18} /> View map</a>}
    </article>})}</div>
  </section>;
}
