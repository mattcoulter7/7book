import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { readBook, readBookOccurrences, readSharedBook } from "@7book/domain/books";
import { editableProjectOwner, projectRecipients, sharedPhotos } from "@7book/domain/sharing";
import { pool } from "@7book/db";
import { listMemories, readMemory } from "@7book/domain/memories";
import { readBoard } from "@7book/domain/board";
import { libraryImport, readAccountGallery } from "@7book/domain/account-gallery";
import { readBookPhotos } from "@7book/domain/photos";
import { getProject } from "@7book/domain/projects";
import { getCreditBalance, hosted } from "@7book/domain/credits";
import { googleDriveConfig } from "@7book/domain/google-drive";
import { googlePickerEnabled } from "@7book/domain/google-picker";
import { BookPhotos } from "./BookPhotos";
import { MemoryBoard } from "./MemoryBoard";
import { PhotoGallery } from "../../PhotoGallery";
import { MemoryEditor } from "./MemoryEditor";
import { BookPreview } from "./BookPreview";
import { BookPages } from "./BookPages";
import { ShareProject } from "./ShareProject";
import { SharedPhotos } from "./SharedPhotos";
import { WorkspaceRefresh } from "./WorkspaceControls";
import { ProjectPhotoCount, ProjectPhotoCounts } from "../../ProjectPhotoCount";
import { photoReview } from "@7book/domain/photo-review";
import { PhotoReview } from "./PhotoReview";
import { StandoutPhotos } from "./StandoutPhotos";
import { InlineBookTitle } from "./InlineMemory";
import { VenueReview } from "./VenueReview";
import { PlaceQuestions } from "./PlaceQuestions";
import { readPlaceQuestions, readProofOpportunity } from "@7book/domain/place-questions";
import { readUploadReviews } from "@7book/domain/upload-review";
import { galleryPageSize } from "@7book/contracts/photos";
import { v22UxEnabled, v23UxEnabled } from "@7book/domain/ux-version";
import { accountContextEnabled } from "@7book/domain/account-context-import";

export default async function ProjectPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; memory?: string; page?: string; zoom?: string; photo?: string; section?: string; day?: string; place?: string; unplaced?: string; memoryMissing?: string }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const prototype = v23UxEnabled();
  const key = id.safeParse((await params).id);
  if (!key.success) notFound();
  const query = await searchParams;
  let view = query.view === "memories" || query.view === "book" || query.view === "review" ? query.view : "photos";
  const path = "/projects/" + key.data;
  const photo = id.safeParse(query.photo);
  const selection = id.safeParse(query.memory);
  if (query.memory && !selection.success) notFound();
  const project = await getProject(user.id, key.data);
  if (!project) {
    const editor = user.onboarded && await editableProjectOwner(pool, user.id, key.data);
    if (editor) {
      const [book, collection, memory, board, version] = await Promise.all([
        view !== "memories" ? readBook(user.id, key.data, false, true) : null,
        view === "memories" && selection.success ? listMemories(user.id, key.data, true) : null,
        view === "memories" && selection.success ? readMemory(user.id, key.data, selection.data, true) : null,
        view === "memories" && !selection.success ? readBoard(user.id, key.data, true) : null,
        pool.query<{ pipeline_version: number; revision: number }>("SELECT pipeline_version,revision FROM project WHERE id=$1 AND owner=$2", [key.data, editor]),
      ]);
      if (!book && !memory && !board) {
        if (selection.success && version.rows[0]?.pipeline_version === 2) redirect(path + "?view=memories&memoryMissing=1");
        notFound();
      }
      const editorModern = version.rows[0]?.pipeline_version === 2 && v22UxEnabled(editor);
      const occurrences = editorModern && view === "memories"
        ? await readBookOccurrences(user.id, key.data, true) : null;
      const editorProof=prototype&&editorModern&&book;
      const editorTabs=<nav className="project-tabs" aria-label="Book workspace">
        <Link href={path + "?view=memories"} scroll={false} aria-current={view === "memories" ? "page" : undefined}>Memories</Link>
        <Link href={path + "?view=book"} aria-current={view !== "memories" ? "page" : undefined}>Book</Link>
      </nav>;
      return <section className="workspace-content">
        {!editorProof&&<><Link href="/" className="back-link">← My books</Link><p>Shared with you · Can edit</p>{editorTabs}</>}
        {query.memoryMissing === "1" && <p role="status">This visit has changed. Here are the current memories in this book.</p>}
        <WorkspaceRefresh enabled project={version.rows[0]?.pipeline_version === 2 ? key.data : undefined} revision={version.rows[0]?.revision} />
        {book && <>{!editorProof&&<h1>{book.book.title}</h1>}<BookPreview project={key.data} book={book} requested={query.page}
          memory={selection.success ? selection.data : undefined} zoom={query.zoom === "1"} collaborator modern={editorModern} prototype={prototype}
          header={editorProof?<section className="project-head"><div><h1>{book.book.title}</h1><div className="project-summary-row"><p className="summary">Shared with you · Can edit</p></div></div>{editorTabs}</section>:undefined} /></>}
        {memory && collection && <MemoryEditor key={memory.memory.id} project={key.data} initial={memory} memories={collection.memories}
          initialPhoto={photo.success ? photo.data : undefined} returnPage={query.page} occurrences={occurrences ?? undefined} collaborator />}
        {board && <MemoryBoard project={key.data} initial={board} occurrences={occurrences ?? undefined} collaborator prototype={prototype&&editorModern} />}
      </section>;
    }
    const shared = user.onboarded && await readSharedBook(user.id, key.data);
    if (!shared) notFound();
    const photos = await sharedPhotos(user.id, key.data);
    return <section className="workspace-content">
      {prototype&&shared.modern?<section className="project-head"><div><h1>{shared.scene.title}</h1><p className="summary">Shared with you · Can view</p></div></section>:<><Link href="/" className="back-link">← My books</Link><h1>{shared.scene.title}</h1><p>Shared with you · Can view</p></>}
      <BookPages scene={shared.scene} visits={shared.modern ? shared.visits : undefined} prototype={prototype && shared.modern} project={key.data} requested={query.page} zoom={query.zoom === "1"} shared />
      <SharedPhotos project={key.data} photos={photos} />
    </section>;
  }
  const v2 = project.pipeline_version === 2;
  const modern = v2 && v22UxEnabled(user.id);
  if (v2) {
    if (!query.view && modern) {
      const [occurrence, receipts] = await Promise.all([project.memories ? readBookOccurrences(user.id, project.id) : null,
        readUploadReviews(user.id, 0, 1, project.id)]);
      view = receipts.some((receipt) => receipt.pending > 0 || receipt.preparing > 0) ? "photos" : occurrence && Object.keys(occurrence.byMemory).length ? "book" : "photos";
    } else if (!query.view) view = "memories";
    if (query.view === "review") {
      if (query.section === "print" || query.section === "standouts") view = "book";
      else view = photo.success ? "photos" : "memories";
    }
  }
  const standouts = view === "review" && query.section === "standouts" || v2 && view === "book" && query.section === "standouts";
  const printReview = !v2 && view === "review" && query.section === "print";
  const [photos, collection, board, gallery, book, balance, recipients, review] = await Promise.all([
    view === "photos" ? readBookPhotos(user.id, project.id) : null,
    view === "memories" && query.memory ? listMemories(user.id, project.id) : null,
    view === "memories" && !query.memory ? readBoard(user.id, project.id) : null,
    view === "photos" || standouts ? readAccountGallery(user.id, project.id, false, undefined, modern && !standouts ? { limit: galleryPageSize } : undefined) : null,
    view === "book" || standouts ? readBook(user.id, project.id) : null,
    hosted && view === "photos" ? getCreditBalance(user.id) : null,
    projectRecipients(user.id, project.id),
    view === "review" && !standouts ? photoReview(user.id, project.id, undefined, undefined, undefined, photo.data, false, false, printReview) : null,
  ]);
  const selected = view === "memories" && selection.success ? await readMemory(user.id, project.id, selection.data) : null;
  if (view === "memories" && query.memory && !selected) {
    if (!modern) notFound();
    if (photo.success) {
      const current = (await readAccountGallery(user.id, project.id, false, [photo.data])).photos[0];
      if (current?.member && current.member !== selection.data && collection?.memories.some(({ id }) => id === current.member))
        redirect(`${path}?view=memories&memory=${current.member}&photo=${photo.data}`);
      if (current) redirect(`${path}?view=photos&photo=${photo.data}`);
    }
    redirect(path + "?view=memories&memoryMissing=1");
  }
  const picked = standouts && book ? new Set([...book.photos.map(({ id }) => id), book.cover?.id]) : null;
  const exporting = book?.exports.some((job) => job.state === "pending" || job.state === "running") ?? false;
  const matchingExport = book?.previewHash && book.exports.some((job) => job.previewHash === book.previewHash);
  const opportunity = modern && view === "book" && book && !book.blocked && !matchingExport && !project.processing ? await readProofOpportunity(user.id, project.id) : null;
  const targetPhoto = photo.success && gallery && !gallery.photos.some(({ id }) => id === photo.data)
    ? (await readAccountGallery(user.id, project.id, false, [photo.data])).photos[0] : undefined;
  const workspaceOccurrences = modern && (gallery || board || selected) ? await readBookOccurrences(user.id, project.id) : null;
  const galleryView = gallery && <PhotoGallery project={project.id} initial={gallery} prototype={prototype&&modern} conversionDraft={project.conversion_draft}
    accountScope={user.id} receiptSurface={modern && !project.conversion_draft}
    initialDay={query.day && /^\d{4}-\d{2}-\d{2}$/.test(query.day) ? query.day : undefined}
    initialFilter={query.unplaced === "1" ? "unplaced" : undefined}
    occurrences={workspaceOccurrences?.byAsset}
    initialPhoto={photo.success && (targetPhoto || gallery.photos.some(({ id }) => id === photo.data)) ? photo.data : undefined} />;
  const proofHeader = prototype && modern && view === "book";
  const projectActions = <div key="project-actions" className="photo-actions project-actions">
    {!project.conversion_draft && <ShareProject project={project.id} initial={recipients} />}
    {view !== "photos" && !project.conversion_draft && <Link className={proofHeader ? "quiet button" : "button coral"} href={path + (v2 ? "?view=photos" : "") + "#add-photos"}>Add photos</Link>}
  </div>;
  const projectHeader = <section key="project-header" className="project-head">
      <div>
        {!proofHeader && <Link href="/" className="back-link">← My books</Link>}
        <InlineBookTitle project={project.id} title={project.title} revision={project.revision} />
        {project.conversion_draft && <p className="summary">Conversion preview</p>}
        <div className="project-summary-row"><p className="summary">{proofHeader && book ? <>{project.memories} {project.memories === 1 ? "memory" : "memories"} · {book.scene.pages.length} {book.scene.pages.length === 1 ? "page" : "pages"}{project.processing > 0 && ` · ${project.processing} processing`}</> : <><ProjectPhotoCount />{v2 && ` · ${project.placed} placed`} · {project.memories} {project.memories === 1 ? "memory" : "memories"}{project.processing > 0 && ` · ${project.processing} processing`}</>}</p>
          {proofHeader && !project.conversion_draft && <details className="book-action-menu"><summary>Book actions</summary>{projectActions}</details>}</div>
      </div>
      {!proofHeader && projectActions}
      <nav className="project-tabs" aria-label="Book workspace">
        {(["photos", "memories", "book", "review"] as const).filter((tab) => !v2 || tab !== "review").map((tab) => <Link key={tab} href={tab === "photos" && !v2 ? path : path + "?view=" + tab} scroll={tab !== "memories"}
          aria-current={view === tab ? "page" : undefined}>
          {tab === "photos" ? proofHeader ? "Photos" : <ProjectPhotoCount tab /> : tab === "memories" ? proofHeader ? "Memories" : `Memories · ${project.memories}` : tab === "review" ? "Action required" : "Book"}</Link>)}
      </nav>
    </section>;
  return <ProjectPhotoCounts key={project.id} initial={{ total: gallery?.total ?? project.photos, revision: gallery?.revision ?? project.revision }}>
    {!proofHeader && projectHeader}
    <WorkspaceRefresh enabled={v2 || view !== "review" && (view !== "photos" || project.processing > 0 || exporting)} project={v2 ? project.id : undefined} revision={project.revision} exporting={exporting} />
    {query.memoryMissing === "1" && <p role="status">This visit has changed. Here are the current memories in this book.</p>}
    {!v2 && <VenueReview project={project.id} revision={project.revision} />}
    {view === "photos" && photos && (project.conversion_draft ? galleryView : <BookPhotos project={project.id} initial={photos} accountContext={v2 && accountContextEnabled()} modern={modern} prototype={prototype&&modern} external={process.env.AI_PRIVACY_MODE === "external"} allowReuse credits={balance?.available} allowGoogle={googlePickerEnabled} drive={googleDriveConfig()}>
      {galleryView}
    </BookPhotos>)}
    {view === "memories" && collection && selected && <MemoryEditor key={selected.memory.id} project={project.id} initial={selected}
      memories={collection.memories} initialPhoto={photo.success ? photo.data : undefined} returnPage={query.page} occurrences={workspaceOccurrences ?? undefined} />}
    {view === "memories" && board && <>
      {v2 && !modern && <PlaceQuestions project={project.id} groups={await readPlaceQuestions(user.id, project.id)} />}
      <MemoryBoard project={project.id} initial={board} conversionDraft={project.conversion_draft} occurrences={workspaceOccurrences ?? undefined} prototype={prototype&&modern} />
    </>}
    {view === "book" && book && <BookPreview project={project.id} book={book} requested={query.page}
      memory={selection.success ? selection.data : undefined} zoom={query.zoom === "1"} modern={modern} prototype={prototype} header={proofHeader ? projectHeader : undefined} />}
    {modern && view === "book" && book && <PlaceQuestions project={project.id} groups={opportunity ? [opportunity.group] : []} proofKey={opportunity?.key} />}
    {review && <PhotoReview key={printReview ? "print" : photo.data ?? "all"} project={project.id} library={await libraryImport(user.id)} initial={review} focus={photo.data} printOnly={printReview} />}
    {standouts && gallery && book && <StandoutPhotos project={project.id} data={book}
      photos={gallery.photos.filter(({ id, score, thumbnail }) => !picked?.has(id) && thumbnail && score != null)
        .sort((left, right) => (right.score ?? 0) - (left.score ?? 0))} />}
  </ProjectPhotoCounts>;
}
