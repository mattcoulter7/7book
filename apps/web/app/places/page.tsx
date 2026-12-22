import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { readPlaceDirectory } from "@7book/domain/personal-places";
import { PersonalPlaces, PlaceDetail, PlaceThumbnail } from "../PersonalPlaces";
import { ScopedGalleryLink } from "../ScopedGalleryLink";
import { readBookOccurrences } from "@7book/domain/books";
import { occurrenceLink } from "@7book/book/occurrences";
import "./places.css";

export default async function Places({ searchParams }: { searchParams: Promise<{ place?: string; q?: string; sort?: string;saved?:string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const places = await readPlaceDirectory(user.id);
  const { place, q, sort,saved } = await searchParams;
  const selected = places.find(item => item.id === place || place && item.aliasIds.includes(place));
  if (!selected) return <PersonalPlaces places={places} owner={user.id} canAddDetails />;
  const scenes = await Promise.all([...new Set(selected.visits.map(({ project }) => project))].map(async project => [project, await readBookOccurrences(user.id, project)] as const));
  const occurrences = new Map(scenes);
  const date = new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const scope = { ...(q ? { q } : {}), ...(sort ? { sort } : {}), ...(saved === "1" ? { saved } : {}) };
  const back = `/places?${new URLSearchParams(scope)}`;
  const path = `/places?${new URLSearchParams({ place: selected.id, ...scope })}`;
  function photoLink(asset?: string, anchor?: string) {
    return `/photos?${new URLSearchParams({ place: selected!.id, return: path + (anchor ? `#${anchor}` : ""), ...(asset ? { photo: asset } : {}) })}`;
  }
  function bookLink(href: string, anchor: string) {
    const url = new URL(href, "https://seven.invalid");
    url.searchParams.set("return", `${path}#${anchor}`);
    return url.pathname + url.search + url.hash;
  }
  return <PlaceDetail initial={selected} owner={user.id} back={back}>
    {selected.assets.length > 0 && <div className="section-heading"><h2>Visits and photos</h2><ScopedGalleryLink owner={user.id} className="button quiet" href={photoLink()}>View {selected.assets.length} {selected.assets.length === 1 ? "photo" : "photos"}</ScopedGalleryLink></div>}
    {!selected.days.length && <p>{selected.saved ? "Saved place · No book visits yet." : "No photos or visits yet."}</p>}
    {selected.days.map(day => {
      const anchor = `place-day-${day.day ?? "unknown"}`;
      const groups = Map.groupBy(day.visits, visit => visit.project);
      const thumbs = [...new Set([...day.visits.flatMap(visit => visit.asset ? [visit.asset] : []), ...day.assets])].slice(0, 6);
      return <article className="place-day-card" key={anchor} id={anchor} tabIndex={-1}>
        <div className="section-heading"><h3>{day.day ? <time dateTime={day.day}>{date.format(new Date(`${day.day}T12:00:00Z`))}</time> : "Date unknown"}</h3>
          <small>{day.assets.length} {day.assets.length === 1 ? "photo" : "photos"}</small></div>
        <div className="place-day-thumbnails">{thumbs.map((asset, index) => <ScopedGalleryLink owner={user.id} key={asset} href={photoLink(asset, anchor)} label={`View photo ${index + 1}`}><PlaceThumbnail assets={[asset]}/></ScopedGalleryLink>)}</div>
        {groups.size ? <ul className="place-day-books" aria-label="Books using these visits">
          {[...groups.entries()].map(([project, visits]) => {
            const pages = new Map(visits.flatMap(visit => occurrences.get(project)?.byMemory[visit.memory] ?? []).map(entry => [entry.page, entry]));
            return <li key={project}><strong>{visits[0].book}</strong><div className="photo-actions">
              {[...pages.values()].sort((a, b) => a.page - b.page).map(entry => <Link className="place-page-link" key={entry.page}
                href={bookLink(occurrenceLink(project, entry), anchor)} aria-label={`Page ${entry.page} in ${visits[0].book}`}>Page {entry.page}</Link>)}
              {visits.filter(visit => !(occurrences.get(project)?.byMemory[visit.memory]?.length)).map(visit => <Link key={visit.memory}
                href={`/projects/${project}?view=memories&memory=${visit.memory}`}>View memory</Link>)}
            </div></li>;
          })}
        </ul> : <small>No book visits for this day</small>}
      </article>;
    })}
  </PlaceDetail>;
}
