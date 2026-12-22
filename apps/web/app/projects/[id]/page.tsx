import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { readMigrationReview } from "@7book/domain/place-day-conversion";
import { MigrationReview } from "./MigrationReview";
import { readBook, readBookOccurrences, readSharedBook } from "@7book/domain/books";
import { editableProjectOwner, projectRecipients, sharedPhotos } from "@7book/domain/sharing";
import { pool } from "@7book/db";
import { listMemories, readMemory } from "@7book/domain/memories";
import { readBoard } from "@7book/domain/board";
import { readAccountGallery } from "@7book/domain/account-gallery";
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
import { BookUndoNotice } from "./BookUndoNotice";
import { ProjectHeader } from "./ProjectHeader";
import { SharedPhotos } from "./SharedPhotos";
import { WorkspaceRefresh } from "./WorkspaceControls";
import { ProjectPhotoCounts } from "../../ProjectPhotoCount";
import { PlaceQuestions } from "./PlaceQuestions";
import { readProofOpportunity } from "@7book/domain/place-questions";
import { readUploadReviews } from "@7book/domain/upload-review";
import { galleryPageSize } from "@7book/contracts/photos";

export default async function ProjectPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; memory?: string; page?: string; zoom?: string; photo?: string; section?: string; day?: string; place?: string; unplaced?: string; memoryMissing?: string }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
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
        pool.query<{ revision: number; title: string }>("SELECT revision,title FROM project WHERE id=$1 AND owner=$2", [key.data, editor]),
      ]);
      if (!book && !memory && !board) {
        if (selection.success) redirect(path + "?view=memories&memoryMissing=1");
        notFound();
      }
      const occurrences = view === "memories"
        ? await readBookOccurrences(user.id, key.data, true) : null;
      const editorProject = version.rows[0];
      if (!editorProject) notFound();
      const editorHeader = <ProjectHeader key="editor-project-header" project={key.data} title={editorProject.title} revision={editorProject.revision}
        role="editor" view={view === "memories" ? "memories" : "book"} />;
      return <section className="workspace-content">
        {!book && <div className="proof-workspace-header">{editorHeader}</div>}
        {query.memoryMissing === "1" && <p role="status">This visit has changed. Here are the current memories in this book.</p>}
        <WorkspaceRefresh enabled project={key.data} revision={version.rows[0]?.revision} />
        {book && <><BookPreview actor={user.id} project={key.data} book={book} requested={query.page}
          memory={selection.success ? selection.data : undefined} zoom={query.zoom === "1"} collaborator
          header={editorHeader} /></>}
        {memory && collection && <MemoryEditor key={memory.memory.id} project={key.data} initial={memory}
          initialPhoto={photo.success ? photo.data : undefined} returnPage={query.page} occurrences={occurrences ?? undefined} collaborator />}
        {board && <MemoryBoard project={key.data} initial={board} occurrences={occurrences ?? undefined} collaborator />}
      </section>;
    }
    const shared = user.onboarded && await readSharedBook(user.id, key.data);
    if (!shared) notFound();
    const photos = await sharedPhotos(user.id, key.data);
    return <section className="workspace-content">
      <div className="proof-workspace-header"><ProjectHeader project={key.data} title={shared.scene.title} revision={shared.scene.revision}
        view="book" role="viewer" migrationReviewRequired={shared.migrationReviewRequired} /></div>
      <BookPages scene={shared.scene} visits={shared.visits} project={key.data} requested={query.page} zoom={query.zoom === "1"} shared />
      <SharedPhotos project={key.data} photos={photos} />
    </section>;
  }
  {
    if (!query.view) {
      const [occurrence, receipts] = await Promise.all([project.memories ? readBookOccurrences(user.id, project.id) : null,
        readUploadReviews(user.id, 0, 1, project.id)]);
      view = receipts.some((receipt) => receipt.pending > 0 || receipt.preparing > 0) ? "photos" : occurrence && Object.keys(occurrence.byMemory).length ? "book" : "photos";
    }
    if (query.view === "review") {
      if (query.section === "print" || query.section === "standouts") view = "book";
      else view = photo.success ? "photos" : "memories";
    }
  }
  if (query.section === "standouts") view = "photos";
  const migrationReview = await readMigrationReview(user.id, project.id);
  const [photos, collection, board, gallery, book, balance, recipients] = await Promise.all([
    view === "photos" ? readBookPhotos(user.id, project.id) : null,
    view === "memories" && query.memory ? listMemories(user.id, project.id) : null,
    view === "memories" && !query.memory ? readBoard(user.id, project.id) : null,
    view === "photos" ? readAccountGallery(user.id, project.id, false, undefined, { limit: galleryPageSize }) : null,
    view === "book" ? readBook(user.id, project.id) : null,
    hosted && view === "photos" ? getCreditBalance(user.id) : null,
    projectRecipients(user.id, project.id),
  ]);
  const selected = view === "memories" && selection.success ? await readMemory(user.id, project.id, selection.data) : null;
  if (view === "memories" && query.memory && !selected) {
    if (photo.success) {
      const current = (await readAccountGallery(user.id, project.id, false, [photo.data])).photos[0];
      if (current?.member && current.member !== selection.data && collection?.memories.some(({ id }) => id === current.member))
        redirect(`${path}?view=memories&memory=${current.member}&photo=${photo.data}`);
      if (current) redirect(`${path}?view=photos&photo=${photo.data}`);
    }
    redirect(path + "?view=memories&memoryMissing=1");
  }
  const exporting = book?.exports.some((job) => job.state === "pending" || job.state === "running") ?? false;
  const matchingExport = book?.previewHash && book.exports.some((job) => job.previewHash === book.previewHash);
  const opportunity = view === "book" && book && !book.blocked && !matchingExport && !project.processing ? await readProofOpportunity(user.id, project.id) : null;
  const targetPhoto = photo.success && gallery && !gallery.photos.some(({ id }) => id === photo.data)
    ? (await readAccountGallery(user.id, project.id, false, [photo.data])).photos[0] : undefined;
  const workspaceOccurrences = (gallery || board || selected) ? await readBookOccurrences(user.id, project.id) : null;
  const galleryView = gallery && <PhotoGallery project={project.id} initial={gallery}
    accountScope={user.id} receiptSurface
    initialDay={query.day && /^\d{4}-\d{2}-\d{2}$/.test(query.day) ? query.day : undefined}
    initialFilter={query.unplaced === "1" ? "unplaced" : query.section === "standouts" ? "unpicked-standouts" : undefined}
    occurrences={workspaceOccurrences?.byAsset ?? {}}
    initialPhoto={photo.success && (targetPhoto || gallery.photos.some(({ id }) => id === photo.data)) ? photo.data : undefined} />;
  const proofHeader = view === "book";
  // Browse tabs link into the real, guarded export flow. Reading a gallery
  // must not trigger the proof's pick repair or map-artwork generation.
  const browseExports = proofHeader ? [] : (await pool.query<{ state: string; revision: number }>(`SELECT e.state,s.revision
    FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot
    WHERE e.project=$1 AND e.owner=$2 AND e.expires_at>now() ORDER BY e.created_at DESC LIMIT 15`, [project.id, user.id])).rows;
  const currentBrowseExport = browseExports.find(job => job.revision === project.revision);
  const hasPrintableVisits = Boolean(workspaceOccurrences && Object.keys(workspaceOccurrences.byMemory).length);
  const browsePrimary = proofHeader ? undefined
    : currentBrowseExport?.state === "done" ? "Downloads"
    : currentBrowseExport?.state === "running" || currentBrowseExport?.state === "pending" ? "Making files"
    : currentBrowseExport?.state === "failed" ? "Export status"
    : hasPrintableVisits ? browseExports.some(job => job.state === "done") && !migrationReview?.reviewRequired ? "Export changes" : "Review & export"
    : browseExports.some(job => job.state === "done") ? "Downloads" : undefined;
  const projectHeader = <ProjectHeader key="owner-project-header" project={project.id} title={project.title} revision={project.revision} role="owner"
    view={view === "memories" ? "memories" : view === "book" ? "book" : "photos"}
    memories={project.memories} pages={book?.scene.pages.length} recipients={recipients} primary={browsePrimary} />;
  return <ProjectPhotoCounts key={project.id} initial={{ total: gallery?.total ?? project.photos, revision: gallery?.revision ?? project.revision }}>
    {!proofHeader && <div className="proof-workspace-header">{projectHeader}</div>}
    {!proofHeader && <BookUndoNotice actor={user.id} project={project.id} revision={project.revision}/>}
    {!proofHeader && migrationReview && <MigrationReview project={project.id} review={migrationReview} onProof={false} proofBlocked={false} />}
    <WorkspaceRefresh enabled project={project.id} revision={project.revision} exporting={exporting || browseExports.some(job => job.state === "pending" || job.state === "running")} />
    {query.memoryMissing === "1" && <p role="status">This visit has changed. Here are the current memories in this book.</p>}
    {view === "photos" && photos && <BookPhotos project={project.id} initial={photos} external={process.env.AI_PRIVACY_MODE === "external"} allowReuse credits={balance?.available} allowGoogle={googlePickerEnabled} drive={googleDriveConfig()}>
      {galleryView}
    </BookPhotos>}
    {view === "memories" && collection && selected && <MemoryEditor key={selected.memory.id} project={project.id} initial={selected}
      initialPhoto={photo.success ? photo.data : undefined} returnPage={query.page} occurrences={workspaceOccurrences ?? undefined} />}
    {view === "memories" && board && <>
      <MemoryBoard project={project.id} initial={board} occurrences={workspaceOccurrences ?? undefined} />
    </>}
    {view === "book" && book && <BookPreview actor={user.id} project={project.id} book={book} requested={query.page}
      memory={selection.success ? selection.data : undefined} zoom={query.zoom === "1"} migrationReviewRequired={migrationReview?.reviewRequired}
      migrationReview={migrationReview && <MigrationReview key="migration-review" project={project.id} review={migrationReview} onProof proofBlocked={book.blocked} />} header={proofHeader ? projectHeader : undefined} />}
    {view === "book" && book && <PlaceQuestions project={project.id} groups={opportunity ? [opportunity.group] : []} proofKey={opportunity?.key} />}
  </ProjectPhotoCounts>;
}
