import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { readBook, readSharedBook } from "@7book/domain/books";
import { projectRecipients, sharedPhotos } from "@7book/domain/sharing";
import { listMemories, readMemory } from "@7book/domain/memories";
import { readBoard } from "@7book/domain/board";
import { readAccountGallery } from "@7book/domain/account-gallery";
import { readBookPhotos } from "@7book/domain/photos";
import { getProject } from "@7book/domain/projects";
import { getCreditBalance, hosted } from "@7book/domain/credits";
import { googlePickerEnabled } from "@7book/domain/google-picker";
import { BookPhotos } from "./BookPhotos";
import { MemoryBoard } from "./MemoryBoard";
import { PhotoGallery } from "../../PhotoGallery";
import { MemoryEditor } from "./MemoryEditor";
import { BookPreview } from "./BookPreview";
import { BookPages } from "./BookPages";
import { ShareProject } from "./ShareProject";
import { WorkspaceRefresh } from "./WorkspaceControls";
import { ProjectPhotoCount, ProjectPhotoCounts } from "../../ProjectPhotoCount";

export default async function ProjectPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; memory?: string; page?: string; zoom?: string }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const key = id.safeParse((await params).id);
  if (!key.success) notFound();
  const query = await searchParams;
  const view = query.view === "memories" || query.view === "book" ? query.view : "photos";
  const project = await getProject(user.id, key.data);
  if (!project) {
    const shared = user.onboarded && await readSharedBook(user.id, key.data);
    if (!shared) notFound();
    const photos = await sharedPhotos(user.id, key.data);
    return <section className="workspace-content">
      <Link href="/" className="back-link">← My books</Link>
      <h1>{shared.title}</h1>
      <p>Shared with you · Can view</p>
      <BookPages pages={shared.pages} project={key.data} requested={query.page} zoom={query.zoom === "1"} shared />
      {!!photos.length && <details className="workspace-section"><summary>Project photos</summary>
        <div className="shared-photos">{photos.map(({ id }, index) => {
          const source = `/api/projects/${key.data}/shared-photo/${id}`;
          return <a key={id} href={source} target="_blank" rel="noreferrer" aria-label={`Open photo ${index + 1}`}>
            <img src={source} alt="" loading="lazy" /></a>;
        })}</div>
      </details>}
    </section>;
  }
  const path = "/projects/" + project.id;
  const [photos, collection, board, gallery, book, balance, recipients] = await Promise.all([
    view === "photos" ? readBookPhotos(user.id, project.id) : null,
    view === "memories" && query.memory ? listMemories(user.id, project.id) : null,
    view === "memories" && !query.memory ? readBoard(user.id, project.id) : null,
    view === "photos" ? readAccountGallery(user.id, project.id) : null,
    view === "book" ? readBook(user.id, project.id) : null,
    hosted && view === "photos" ? getCreditBalance(user.id) : null,
    projectRecipients(user.id, project.id),
  ]);
  const selection = id.safeParse(query.memory);
  if (query.memory && !selection.success) notFound();
  const selected = view === "memories" && selection.success ? await readMemory(user.id, project.id, selection.data) : null;
  if (view === "memories" && query.memory && !selected) notFound();
  const exporting = book?.exports.some((job) => job.state === "pending" || job.state === "running") ?? false;
  return <ProjectPhotoCounts key={project.id} initial={{ total: gallery?.total ?? project.photos, revision: gallery?.revision ?? project.revision }}>
    <section className="project-head">
      <div>
        <Link href="/" className="back-link">← My books</Link>
        <h1>{project.title}</h1>
        <p className="summary"><ProjectPhotoCount /> · {project.memories} {project.memories === 1 ? "memory" : "memories"}{project.processing > 0 && ` · ${project.processing} processing`}</p>
      </div>
      <div className="photo-actions">
        <ShareProject project={project.id} initial={recipients} />
        {view !== "photos" && <Link className="button coral" href={path + "#add-photos"}>Add photos</Link>}
      </div>
      <nav className="project-tabs" aria-label="Book workspace">
        {(["photos", "memories", "book"] as const).map((tab) => <Link key={tab} href={tab === "photos" ? path : path + "?view=" + tab}
          aria-current={view === tab ? "page" : undefined}>
          {tab === "photos" ? <ProjectPhotoCount tab /> : tab === "memories" ? `Memories · ${project.memories}` : "Book"}</Link>)}
      </nav>
    </section>
    <WorkspaceRefresh enabled={view !== "photos" || project.processing > 0 || exporting} />
    {view === "photos" && photos && <BookPhotos project={project.id} initial={photos} allowReuse credits={balance?.available} allowGoogle={googlePickerEnabled}>
      {gallery && <PhotoGallery project={project.id} initial={gallery} />}
    </BookPhotos>}
    {view === "memories" && collection && selected && <MemoryEditor key={selected.memory.id} project={project.id} initial={selected} memories={collection.memories} returnPage={query.page} />}
    {view === "memories" && board && <MemoryBoard project={project.id} initial={board} />}
    {view === "book" && book && <BookPreview project={project.id} book={book} requested={query.page}
      memory={selection.success ? selection.data : undefined} zoom={query.zoom === "1"} />}
  </ProjectPhotoCounts>;
}
