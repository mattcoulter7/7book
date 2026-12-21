import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { readPlaceDirectory } from "@7book/domain/personal-places";
import { readAccountGallery } from "@7book/domain/account-gallery";
import { listProjects } from "@7book/domain/projects";
import { PersonalPlaces,PlaceThumbnail } from "../PersonalPlaces";
import { PhotoGallery } from "../PhotoGallery";
import { readBookOccurrences } from "@7book/domain/books";
import { occurrenceLink } from "@7book/book/occurrences";
import { galleryPageSize } from "@7book/contracts/photos";
import { v22UxEnabled, v23UxEnabled } from "@7book/domain/ux-version";
import {accountContextEnabled} from "@7book/domain/account-context-import";
import {v2Owner} from "@7book/domain/photo-placement";
import {pool} from "@7book/db";
import "./places.css";

export default async function Places({ searchParams }: { searchParams: Promise<{ place?: string; q?: string; sort?: string;saved?:string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const places = await readPlaceDirectory(user.id);
  const { place, q, sort,saved } = await searchParams;
  const v2=await v2Owner(pool,user.id);
  const prototype=v2&&v22UxEnabled(user.id)&&v23UxEnabled();
  const selected = places.find(({ id }) => id === place);
  if (!selected) return <PersonalPlaces places={places} prototype={prototype} canAddDetails={prototype&&accountContextEnabled()} />;
  const [gallery, books, scenes] = await Promise.all([readAccountGallery(user.id, undefined, false, selected.assets, v22UxEnabled(user.id) ? { limit: galleryPageSize } : undefined), listProjects(user.id),
    Promise.all([...new Set(selected.visits?.map(({ project }) => project))].map(async (project) => [project, await readBookOccurrences(user.id, project)] as const))]);
  const occurrences = new Map(scenes);
  const date = new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeZone: "UTC" });
  return <section className="workspace-content">
    <Link href={"/places?" + new URLSearchParams({ ...(q ? { q } : {}), ...(sort ? { sort } : {}),...(saved==="1"?{saved}:{}) })}>← Your places</Link>
    <h1>{selected.name}</h1>
    {selected.regions.length > 0 && <p>{selected.regions.join(" · ")}</p>}
    {selected.visits?.length ? <section className="workspace-section"><h2>Visits in your books</h2>
      {selected.visits.map((visit) => { const printed = occurrences.get(visit.project)?.byMemory[visit.memory]?.[0]; return <div className="book-visit" key={visit.memory}>
        {visit.asset && <PlaceThumbnail assets={[visit.asset]}/>}
        <div><strong>{visit.day ? <time dateTime={visit.day}>{date.format(new Date(visit.day + "T12:00:00Z"))}</time> : "Date unknown"}</strong><p>{visit.photos} {visit.photos === 1 ? "photo" : "photos"} · {visit.book}</p>
          <Link href={printed ? occurrenceLink(visit.project, printed) : `/projects/${visit.project}?view=memories&memory=${visit.memory}`}>{printed ? `Page ${printed.page} in ${visit.book}` : `Open visit in ${visit.book}`}</Link></div>
      </div>; })}
    </section> : selected.saved && <p>Saved place · No book visits yet.</p>}
    <PhotoGallery key={selected.id} initial={gallery} placeScope={selected.id} accountScope={user.id} prototype={prototype} books={books.map(({ id, title, pipeline_version }) => ({ id, title, pipeline_version }))} uploadTimezone={user.timezone} />
  </section>;
}
