"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Heart, MapPin, Plus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { changeDirectoryPreference, PlaceDirectoryEntry } from "@7book/domain/personal-places";
import { PlacePicker } from "./PlacePicker";
import { consumePlaceDetailForward, rememberPlaceDetailForward, rememberPlaceGalleryForward } from "./place-gallery-navigation";

type Input = Parameters<typeof changeDirectoryPreference>[1];

export function PlaceThumbnail({assets}:{assets:string[]}) {
  const [failed,setFailed]=useState(0);
  const asset=assets[failed];
  return asset?<img src={`/api/photos/${asset}/thumbnail`} loading="lazy" alt="" onError={()=>setFailed(index=>index+1)}/>:<span className="personal-place-empty"><MapPin size={36} aria-hidden="true" /></span>;
}

export function PlacePhotosLink({owner,href,children,className,label}:{owner:string;href:string;children:ReactNode;className?:string;label?:string}) {
  return <Link href={href} className={className} aria-label={label} onNavigate={()=>rememberPlaceGalleryForward(owner,href)}>{children}</Link>;
}

const displayName = (place: PlaceDirectoryEntry) => place.nickname ?? place.name;
const visitCount = (place: PlaceDirectoryEntry) => place.days.filter(({ day }) => day !== null).length;
const bookCount = (place: PlaceDirectoryEntry) => new Set(place.visits.map(visit => visit.project)).size;
const count = (value: number, singular: string) => `${value} ${value === 1 ? singular : singular + "s"}`;

async function change(input: Input) {
  const response = await fetch("/api/place-directory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? "Could not save this place.");
  return result as PlaceDirectoryEntry | null;
}

function useDirectoryAction(update: (previous: PlaceDirectoryEntry | undefined, next: PlaceDirectoryEntry | null) => void) {
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [undo, setUndo] = useState<{ previous: PlaceDirectoryEntry; current: PlaceDirectoryEntry }>();
  const router = useRouter();
  const running = useRef(false);
  async function apply(input: Input, before?: PlaceDirectoryEntry, undoing = false) {
    if (running.current) return false;
    running.current = true;
    setBusy(true); setIssue("");
    try {
      const result = await change(input);
      update(before, result);
      if (input.op === "favorite" && before && result && !undoing) setUndo({ previous: before, current: result });
      else setUndo(undefined);
      setNotice(input.op === "nickname" ? "Private name saved." : input.op === "favorite" && !input.favorite ? "Removed from saved places." : "Place saved.");
      return true;
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not save this place.");
      router.refresh();
      return false;
    } finally { running.current = false; setBusy(false); }
  }
  function favorite(place: PlaceDirectoryEntry) {
    return apply({ op: "favorite", place: place.id, favorite: !place.saved, preference: place.preferenceId, revision: place.preferenceRevision }, place);
  }
  function restore() {
    if (!undo) return;
    void apply({ op: "favorite", place: undo.current.id, favorite: undo.previous.saved, preference: undo.current.preferenceId, revision: undo.current.preferenceRevision }, undo.current, true);
  }
  const feedback = <>
    {notice && <div className="place-preference-notice"><span role="status">{notice}</span>{undo && <button type="button" className="quiet" disabled={busy} onClick={restore}>Undo</button>}</div>}
    {issue && <p role="alert">{issue}</p>}
  </>;
  return { busy, issue, apply, favorite, feedback };
}

function Favorite({ place, busy, toggle }: { place: PlaceDirectoryEntry; busy: boolean; toggle: () => void }) {
  return <button type="button" className="place-favorite" aria-pressed={place.saved} aria-label={`${place.saved ? "Remove from saved places" : "Save place"}: ${displayName(place)}`}
    title={place.saved ? "Remove from saved places" : "Save place"} disabled={busy} onClick={toggle}><Heart size={22} fill={place.saved ? "currentColor" : "none"} aria-hidden="true" /></button>;
}

function SavePlace({ close, opener, busy, issue, save }: { close: () => void; opener: HTMLElement | null; busy: boolean; issue: string; save: (input: Input) => Promise<boolean> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const request = useRef(crypto.randomUUID());
  const [pending, setPending] = useState<Omit<Extract<Input, { op: "save" }>, "label">>();
  const [name, setName] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => { dialog.current?.close(); opener?.focus({ preventScroll: true }); };
  }, [opener]);
  async function commit(input: Extract<Input, { op: "save" }>) {
    if (await save(input)) close();
  }
  return <dialog ref={dialog} className="save-directory-place" aria-label="Save a place" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="section-heading"><h2>Save a place</h2><button ref={closeButton} className="icon-button" type="button" aria-label="Close save place" disabled={busy} onClick={close}><X size={20} /></button></div>
    <p>Your saved place is private. Saving it does not change where your photos were taken.</p>
    {pending ? <form onSubmit={event => { event.preventDefault(); void commit({ ...pending, label: name.trim() }); }}>
      <label>Place name<input autoFocus value={name} maxLength={200} required onChange={event => setName(event.target.value)} /></label>
      <button type="submit" className="coral" disabled={busy || !name.trim()}>Save place</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => setPending(undefined)}>Choose another place</button>
    </form> : <PlacePicker save={value => {
      if (busy) return;
      const next = { op: "save" as const, request: request.current,
        point: value.latitude !== undefined && value.longitude !== undefined ? { latitude: value.latitude, longitude: value.longitude } : null,
        canonical: value.canonicalPlaceId, google: value.googlePlaceId ?? undefined };
      if (!value.placeLabel.trim()) setPending(next);
      else void commit({ ...next, label: value.placeLabel.trim() });
    }} />}
    {issue && <p role="alert">{issue}</p>}
  </dialog>;
}

export function PersonalPlaces({ places,owner,canAddDetails=false }: { places: PlaceDirectoryEntry[];owner:string;canAddDetails?:boolean }) {
  const params = useSearchParams();
  const [entries, setEntries] = useState(places);
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [sort, setSort] = useState(params.get("sort") ?? "recent");
  const [savedOnly,setSavedOnly]=useState(params.get("saved")==="1");
  const [saving, setSaving] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { setEntries(places); }, [places]);
  const actions = useDirectoryAction((before, next) => {
    setEntries(current => {
      const retained = current.filter(item => item.id !== before?.id && item.id !== next?.id && !next?.aliasIds.includes(item.id));
      return next ? [...retained, next] : retained;
    });
    if (savedOnly && before?.saved && next && !next.saved) requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(".place-preference-notice button")?.focus({ preventScroll: true });
    });
    else if (savedOnly && before && !before.saved && next?.saved) requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-place-id="${next.id}"] .place-favorite`)?.focus({ preventScroll: true });
    });
  });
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
    return entries.filter(place => (!savedOnly || place.saved) && terms.every(term => normalize([place.name, place.nickname ?? "", ...place.regions].join(" ")).includes(term)))
      .sort((a, b) => sort === "name" ? displayName(a).localeCompare(displayName(b)) : sort === "visits" ? visitCount(b) - visitCount(a) || displayName(a).localeCompare(displayName(b))
        : sort === "recent" ? (b.days[0]?.day ?? "").localeCompare(a.days[0]?.day ?? "") || displayName(a).localeCompare(displayName(b))
          : b.assets.length - a.assets.length || displayName(a).localeCompare(displayName(b)));
  }, [entries, query, sort,savedOnly]);
  const scope={...(query?{q:query}:{}),...(sort!=="recent"?{sort}:{}),...(savedOnly?{saved:"1"}:{})};
  const scopeKey=new URLSearchParams(scope).toString();
  const returnKey=`7book-place-directory-return:${owner}`;
  useLayoutEffect(()=>{
    let anchor:{scope:string;place:string;top:number}|undefined;
    try {
      const record=sessionStorage.getItem(returnKey);
      if(record)anchor=JSON.parse(record);
      if(anchor?.scope!==scopeKey){if(record)sessionStorage.removeItem(returnKey);return;}
    } catch { return; }
    if(!anchor||typeof anchor.place!=="string"||!Number.isFinite(anchor.top))return;
    const saved=anchor;
    let second=0;
    const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
      try {sessionStorage.removeItem(returnKey);} catch { /* The in-memory anchor is still valid. */ }
      const card=document.querySelector<HTMLElement>(`[data-place-id="${CSS.escape(saved.place)}"] .personal-place-link`);
      const target=card??document.getElementById("place-directory-heading");
      target?.focus({preventScroll:true});
      window.scrollTo({top:card?saved.top:0,behavior:"instant"});
      if(card&&(card.getBoundingClientRect().bottom<=0||card.getBoundingClientRect().top>=innerHeight))card.scrollIntoView({block:"nearest"});
    });});
    return ()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);};
  },[returnKey,scopeKey]);
  function rememberPlace(place:string,href:string){
    rememberPlaceDetailForward(owner,href);
    try {sessionStorage.setItem(returnKey,JSON.stringify({scope:scopeKey,place,top:window.scrollY}));} catch { /* Browsing still works when storage is unavailable. */ }
  }
  const sortControl=<label><select aria-label="Sort places" value={sort} onChange={(event) => update(query, event.target.value)}>
      <option value="recent">Recent visit</option><option value="visits">Most visits</option><option value="photos">Most photos</option><option value="name">Name</option>
    </select></label>;
  return <section className={`workspace-content personal-places${" place-directory-cards"}`}>
    <div className="section-heading place-directory-heading"><div className="place-directory-title"><Link href="/" className="back-link"><ArrowLeft size={17} aria-hidden="true" /> Back</Link><h1 id="place-directory-heading" tabIndex={-1}>Your places</h1></div>
      <div className="photo-actions"><button ref={saveButton} type="button" className="quiet directory-save" onClick={() => setSaving(true)}><Plus size={18} /> Save a place</button>
        {canAddDetails && <Link className="quiet button" href={`/place-details?${new URLSearchParams({ return: `/places?${new URLSearchParams(scope)}` })}`}>Add place details</Link>}</div>
    </div>
    {actions.feedback}
    <div className={"place-directory-tools"}>
    <div className="directory-search"><input type="text" inputMode="search" aria-label="Search your places"
        value={query} placeholder="Find a place" onChange={(event) => update(event.target.value, sort)} />
      {query && <button type="button" className="icon-button" title="Clear place search" aria-label="Clear place search" onClick={() => update("", sort)}><X size={18} /></button>}
    </div>
    {<><div className="place-directory-scope" role="group" aria-label="Filter places"><button type="button" aria-pressed={!savedOnly} onClick={()=>update(query,sort,false)}>All places</button><button type="button" aria-pressed={savedOnly} onClick={()=>update(query,sort,true)}>Saved</button></div>{sortControl}</>}
    </div>
    <p role="status" className={!query&&!savedOnly?"directory-count-idle":undefined}>{visible.length} {visible.length === 1 ? "place" : "places"}{query && ` matching “${query}”`}</p>
    {!entries.length ? <p>Your visits and saved places will appear here.</p> : !visible.length && <p>{savedOnly && !query ? "Save a place to find it here again." : "No matching places."}</p>}
    <div className="personal-place-grid">{visible.map((place) => {const candidates=[...new Set([...place.visits.flatMap(visit=>visit.asset?[visit.asset]:[]),...place.assets])].slice(0,8);const href="/places?"+new URLSearchParams({place:place.id,...scope});return <article className="personal-place-card" key={place.id} data-place-id={place.id}>
      <Link href={href} className="personal-place-link" onNavigate={()=>rememberPlace(place.id,href)}>
        <PlaceThumbnail key={candidates.join(":")} assets={candidates}/>
        <strong>{displayName(place)}</strong>
        <small>{count(visitCount(place), "visit")} · {count(place.assets.length, "photo")} · {count(bookCount(place), "book")}</small>
        {place.regions.length > 0 && <small>{place.regions.slice(0, 2).join(", ")}</small>}
        {place.origin === "imported" && <small>From place details</small>}
        {place.origin === "previous" && place.saved && <small>Previously saved</small>}
      </Link>
      <Favorite place={place} busy={actions.busy} toggle={() => void actions.favorite(place)} />
    </article>})}</div>
    {saving && <SavePlace close={() => setSaving(false)} opener={saveButton.current} busy={actions.busy} issue={actions.issue} save={async input => {
      const saved = await actions.apply(input);
      if (saved) update("", sort, true);
      return saved;
    }} />}
  </section>;
}

export function PlaceDetail({ initial, owner, back, children }: { initial: PlaceDirectoryEntry; owner:string; back: string; children: ReactNode }) {
  const [place, setPlace] = useState<PlaceDirectoryEntry | null>(initial);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(initial.nickname ?? "");
  useEffect(() => setPlace(initial), [initial]);
  useLayoutEffect(()=>{
    let second=0;
    const first=requestAnimationFrame(()=>{second=requestAnimationFrame(()=>{
      if(consumePlaceDetailForward(owner))window.scrollTo({top:0,behavior:"instant"});
    });});
    return ()=>{cancelAnimationFrame(first);cancelAnimationFrame(second);};
  },[owner,initial.id]);
  const actions = useDirectoryAction((_previous, next) => setPlace(next));
  if (!place) return <section className="workspace-content"><Link className="back-link" href={back}>← Your places</Link><p>This place is no longer saved.</p></section>;
  return <section className="workspace-content place-directory-detail">
    <div className="section-heading place-detail-heading"><div className="place-directory-title"><Link className="back-link" href={back}><ArrowLeft size={17} aria-hidden="true" /> Back</Link><h1>{displayName(place)}</h1></div>
      <Favorite place={place} busy={actions.busy} toggle={() => void actions.favorite(place)} />
    </div>
    {place.nickname && <p className="place-original-name">{place.name}</p>}
    {place.regions.length > 0 && <p>{place.regions.join(" · ")}</p>}
    {place.origin === "imported" && <p>From place details</p>}
    <div className="photo-actions"><button type="button" className="quiet" aria-expanded={editing} onClick={() => { setName(place.nickname ?? ""); setEditing(!editing); }}>Private name</button>
      {place.point && <a className="quiet button" href={`https://www.google.com/maps/search/?api=1&query=${place.point.latitude},${place.point.longitude}`} target="_blank" rel="noreferrer"><MapPin size={17} /> View map</a>}</div>
    {editing && <form className="panel form-stack" onSubmit={async event => {
      event.preventDefault();
      if (await actions.apply({ op: "nickname", place: place.id, nickname: name.trim() || null, preference: place.preferenceId, revision: place.preferenceRevision }, place)) setEditing(false);
    }}><label>Private name<input autoFocus value={name} maxLength={100} placeholder={place.name} onChange={event => setName(event.target.value)} /></label>
      <small>Only you see this name. It does not change your photos or book pages.</small>
      <div className="photo-actions"><button type="button" className="quiet" disabled={actions.busy} onClick={() => setEditing(false)}>Cancel</button><button className="coral" disabled={actions.busy}>Save name</button></div>
    </form>}
    {actions.feedback}
    {children}
  </section>;
}
