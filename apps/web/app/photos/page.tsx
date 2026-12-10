import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { libraryImport, readAccountGallery } from "@7book/domain/account-gallery";
import { readBookPhotos } from "@7book/domain/photos";
import { listProjects } from "@7book/domain/projects";
import { BookPhotos } from "../projects/[id]/BookPhotos";
import { PhotoGallery } from "../PhotoGallery";

export default async function Photos() {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const [upload, data, books] = await Promise.all([libraryImport(user.id), readAccountGallery(user.id), listProjects(user.id)]);
  const transfers = await readBookPhotos(user.id, upload);
  return <section className="workspace-content">
    <div className="section-heading"><h1>All photos</h1><a className="button coral" href="#add-photos">Add photos</a></div>
    {transfers && <BookPhotos project={upload} initial={transfers} uploadOnly />}
    <PhotoGallery initial={data} books={books.map(({ id, title }) => ({ id, title }))} />
  </section>;
}
