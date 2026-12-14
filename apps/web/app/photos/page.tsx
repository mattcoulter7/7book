import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { id } from "@7book/contracts";
import { inspectAsset, libraryImport, readAccountGallery } from "@7book/domain/account-gallery";
import { readBookPhotos } from "@7book/domain/photos";
import { listProjects } from "@7book/domain/projects";
import { BookPhotos } from "../projects/[id]/BookPhotos";
import { PhotoGallery } from "../PhotoGallery";
import { getCreditBalance, hosted } from "@7book/domain/credits";
import { googlePickerEnabled } from "@7book/domain/google-picker";
import { readReceivedPhotos } from "@7book/domain/photo-access";
import { PhotoAccessTabs, ReceivedPhotos } from "../ReceivedPhotos";

export default async function Photos({ searchParams }: { searchParams: Promise<{ photo?: string; view?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  if (query.view === "shared") return <section className="workspace-content">
    <PhotoAccessTabs shared />
    <ReceivedPhotos initial={await readReceivedPhotos(user.id)} />
  </section>;
  const [upload, data, books, balance] = await Promise.all([
    libraryImport(user.id), readAccountGallery(user.id), listProjects(user.id), hosted ? getCreditBalance(user.id) : null,
  ]);
  const transfers = await readBookPhotos(user.id, upload);
  const requested = id.safeParse(query.photo);
  const photo = requested.success && (data.photos.some(({ id }) => id === requested.data)
    || await inspectAsset(user.id, requested.data).catch(() => null)) ? requested.data : undefined;
  return <section className="workspace-content">
    <PhotoAccessTabs shared={false} />
    {transfers && <BookPhotos heading="All photos" project={upload} initial={transfers} uploadOnly credits={balance?.available} allowGoogle={googlePickerEnabled} />}
    <PhotoGallery initial={data} initialPhoto={photo} books={books.map(({ id, title }) => ({ id, title }))} />
  </section>;
}
