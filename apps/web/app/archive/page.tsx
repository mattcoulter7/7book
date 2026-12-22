import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { listArchivedProjects } from "@7book/domain/projects";
import { listLibraryRemovals } from "@7book/domain/asset-lifecycle";
import { changeBookArchive } from "../actions";
import { RestoreArchivePhotos } from "./RestoreArchivePhotos";
import { ServicePage, ServiceSection } from "../ServicePage";
import { serviceReturn } from "../service-return";

export default async function Archive({ searchParams }: { searchParams: Promise<{ return?: string | string[] }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const [books, removals] = await Promise.all([listArchivedProjects(user.id), listLibraryRemovals(user.id)]);
  const date = (value: Date) => new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeZone: user.timezone }).format(value);
  return <ServicePage title="Archive" returnPath={serviceReturn((await searchParams).return)}>
    <ServiceSection title="Archived books">
    {books.length ? <ul className="service-list">{books.map((book) => <li key={book.id}>
      <span><strong>{book.title}</strong><small>Archived {date(book.archived_at)}</small></span>
      <form action={changeBookArchive.bind(null, book.id, false)}><button type="submit" className="quiet">Restore<span className="sr-only"> {book.title}</span></button></form>
    </li>)}</ul> : <p>No archived books.</p>}
    </ServiceSection>
    <ServiceSection title="Recently removed photos">
    <RestoreArchivePhotos groups={removals.map(({ id, count, removed_at }) => ({
      id, count, removed: date(removed_at), expires: date(new Date(removed_at.getTime() + 30 * 86_400_000)),
    }))} />
    </ServiceSection>
  </ServicePage>;
}
