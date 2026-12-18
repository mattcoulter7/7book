import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { readPersonalPlaces } from "@7book/domain/personal-places";
import { readAccountGallery } from "@7book/domain/account-gallery";
import { listProjects } from "@7book/domain/projects";
import { PersonalPlaces } from "../PersonalPlaces";
import { PhotoGallery } from "../PhotoGallery";
import "./places.css";

export default async function Places({ searchParams }: { searchParams: Promise<{ place?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const places = await readPersonalPlaces(user.id);
  const { place } = await searchParams;
  const selected = places.find(({ id }) => id === place);
  if (!selected) return <PersonalPlaces places={places} />;
  const [gallery, books] = await Promise.all([readAccountGallery(user.id, undefined, false, selected.assets), listProjects(user.id)]);
  return <section className="workspace-content">
    <Link href="/places">← Your places</Link>
    <h1>{selected.name}</h1>
    {selected.regions.length > 0 && <p>{selected.regions.join(" · ")}</p>}
    <PhotoGallery key={selected.id} initial={gallery} placeScope={selected.id} books={books.map(({ id, title }) => ({ id, title }))} uploadTimezone={user.timezone} />
  </section>;
}
