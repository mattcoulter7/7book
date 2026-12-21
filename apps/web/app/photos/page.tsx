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
import { googleDriveConfig } from "@7book/domain/google-drive";
import { googlePickerEnabled } from "@7book/domain/google-picker";
import { readReceivedPhotos } from "@7book/domain/photo-access";
import { PhotoAccessTabs, ReceivedPhotos } from "../ReceivedPhotos";
import { galleryPageSize } from "@7book/contracts/photos";
import { v2Owner } from "@7book/domain/photo-placement";
import { v22UxEnabled } from "@7book/domain/ux-version";
import { pool } from "@7book/db";

export default async function Photos({ searchParams }: { searchParams: Promise<{ photo?: string; view?: string; day?: string; location?: string; book?: string; make?: string; intent?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  if (query.view === "shared") return <section className="workspace-content">
    <PhotoAccessTabs shared />
    <ReceivedPhotos initial={await readReceivedPhotos(user.id)} />
  </section>;
  const modern = v22UxEnabled(user.id) && await v2Owner(pool, user.id);
  const [upload, data, books, balance] = await Promise.all([
    libraryImport(user.id), readAccountGallery(user.id, undefined, false, undefined, modern ? { limit: galleryPageSize } : undefined), listProjects(user.id), hosted ? getCreditBalance(user.id) : null,
  ]);
  const intent = query.make === "1" ? id.safeParse(query.intent).data : undefined;
  const transfers = await readBookPhotos(user.id, upload, undefined, "all", intent);
  const requested = id.safeParse(query.photo);
  const photo = requested.success && (data.photos.some(({ id }) => id === requested.data)
    || await inspectAsset(user.id, requested.data).catch(() => null)) ? requested.data : undefined;
  const date = query.day && /^\d{4}-\d{2}-\d{2}$/u.test(query.day) && Number.isFinite(Date.parse(query.day)) ? query.day : undefined;
  const location = id.safeParse(query.location);
  const book = books.find(({ id }) => id === query.book)?.id;
  const detail = location.success ? await inspectAsset(user.id, location.data, book).catch(() => null) : null;
  const map = detail ? { name: detail.metadata.label ?? undefined, point: detail.metadata.place ?? undefined,
    placeId: detail.metadata.googlePlaceId ?? undefined, context: book } : undefined;
  return <section className="workspace-content">
    <PhotoAccessTabs shared={false} />
    {transfers && <BookPhotos heading={query.make === "1" ? "Make a book" : "All photos"} project={upload} initial={transfers} uploadOnly modern={data.batchBooks && v22UxEnabled(user.id)} external={process.env.AI_PRIVACY_MODE === "external"}
      bookIntent={intent} credits={balance?.available} allowGoogle={googlePickerEnabled} drive={googleDriveConfig()} />}
    <PhotoGallery key={`${date ?? ""}:${location.data ?? ""}:${book ?? ""}`} initial={data} initialPhoto={photo}
      initialDay={date} initialMap={map} accountScope={user.id} receiptSurface={data.batchBooks && v22UxEnabled(user.id)} uploadTimezone={user.timezone} books={books.map(({ id, title, pipeline_version }) => ({ id, title, pipeline_version }))} />
  </section>;
}
