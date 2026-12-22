import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { account } from "@7book/domain/auth";
import { listArchivedProjects, listProjects } from "@7book/domain/projects";
import { readBookShelfCard, readSharedBook } from "@7book/domain/books";
import { PrintPage } from "@7book/book/PrintPage";
import { Plus, Upload } from "lucide-react";
import { changeBookArchive } from "./actions";
import { AccountHeader } from "./AccountHeader";
import { ProfileForm } from "./ProfileForm";
import { hosted } from "@7book/domain/credits";
import { PublicFooter } from "./PublicFooter";
import { BookCollection } from "./BookCollection";
import { sharedProjects } from "@7book/domain/sharing";
import Image from "next/image";
import { pendingBookIntents } from "@7book/domain/projects";
import { pool } from "@7book/db";
import Link from "next/link";
import { HowItWorksButton } from "./HowItWorksDialog";
import styles from "./Bookshelf.module.css";

const signInMessages: Record<string, string> = {
  expired: "Your sign-in expired. Sign in again.",
  invalid: "We couldn’t verify your sign-in. Try again.",
  denied: "Your account needs an invitation to use 7book.",
};
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await account(await headers());
  const { signin, profile, project, books: bookFilter } = await searchParams;
  const message = typeof signin === "string" && Object.hasOwn(signInMessages, signin) ? signInMessages[signin] : null;
  const firstRun=Boolean(user?.onboarded&&!bookFilter&&!(await pool.query(`SELECT 1 FROM project p WHERE NOT p.library_import AND NOT p.historical_archive AND NOT p.conversion_draft AND p.archived_at IS NULL
    AND (p.owner=$1 OR EXISTS(SELECT 1 FROM project_share s WHERE s.project=p.id AND s.viewer=$1)) LIMIT 1`,[user.id])).rowCount);
  const makeIntent = randomUUID();
  const makePath=`/photos?make=1&intent=${makeIntent}`;
  return <>
    {!user?.onboarded && <AccountHeader signedIn={Boolean(user)} showProfile={false} />}
    {!user ? <section className="welcome">
      <h1>Your memories.<br />Your photo book.</h1>
      {hosted && <p>Make a photo book with AI-assisted curation, then download a print-ready PDF.</p>}
      {message && <p role="alert">{hosted && signin === "denied" ? "Sign in with a verified email address to use 7book." : message}</p>}
      <a className="button" href="/api/auth/oidc/start">Sign in</a>
      <HowItWorksButton />
    </section> : !user.onboarded ? <section className="panel narrow">
      <h1>Set up your profile</h1>
      <ProfileForm name={user.display_name} status={profile} />
    </section> : <>
      {firstRun?<section className={`welcome-hero ${styles.hero}`}>
        <div><p className={styles.eyebrow}>A photobook in a few clicks</p><h1>From photos<br/> to pages.</h1><p>Add your photos. We’ll find the places, choose the highlights and make your book.</p>
          <div className="photo-actions"><Link className="button coral" href={makePath+"#add-photos"}><Upload size={19} />Add my photos</Link>
            <Link className="quiet button" href="/photos">Choose from All photos</Link></div>
          <HowItWorksButton />
          <Link className="back-link" href={`/place-details?${new URLSearchParams({ mixed:"1", intent:makeIntent, return:makePath })}`}>Add from Google Takeout</Link>
          <ResumeImports owner={user.id}/>
        </div>
        <Image src="/welcome-prints.png" alt="" width={1254} height={1254} sizes="(max-width:760px) 90vw, 500px" priority/>
      </section>:<section className={`panel dashboard ${styles.shelfHeading}`}>
        <h1>My books</h1>
        {project === "archived" && <p role="status">Book archived. Its photos are still in your library.</p>}
        <div className={styles.shelfActions}><HowItWorksButton />
          <Link className="button coral" href={makePath+"#add-photos"}><Plus size={19} />Make a book</Link>
        </div>
        {<ResumeImports owner={user.id} />}
      </section>}
      {!firstRun && <nav className={`project-tabs ${styles.shelfScope}`} aria-label="My books filters">
        <Link href="/" aria-current={!bookFilter ? "page" : undefined}>All</Link>
        <Link href="/?books=owned" aria-current={bookFilter === "owned" ? "page" : undefined}>Owned</Link>
        <Link href="/?books=shared" aria-current={bookFilter === "shared" ? "page" : undefined}>Shared</Link>
        <Link href="/archive">Archived</Link>
      </nav>}
      {!firstRun&&(bookFilter !== "shared") && <Projects owner={user.id} />}
      {(bookFilter !== "owned") && <SharedProjects viewer={user.id} showEmpty={bookFilter === "shared"} />}
      {hosted && <section className="workspace-section local-story">
        <h2>Made in Melbourne</h2>
        <p>7book is a small, independent Melbourne business. I built it to help keep family photos safe and turn forgotten folders into books worth passing around. Thanks for supporting the project.</p>
      </section>}
      {!hosted && <ArchivedBooks owner={user.id} />}
    </>}
    {hosted && !user?.onboarded && <PublicFooter />}
  </>;
}

async function ResumeImports({ owner }: { owner: string }) {
  const intents = await pendingBookIntents(owner);
  return intents.length > 0 ? <div className="photo-actions">{intents.map(({ request, created_at }) => <Link className="quiet button" key={request}
    href={`/photos?make=1&intent=${request}#add-photos`}>Resume upload · {new Intl.DateTimeFormat("en-AU", { dateStyle: "medium" }).format(created_at)}</Link>)}</div> : null;
}

async function SharedProjects({ viewer, showEmpty }: { viewer: string; showEmpty?: boolean }) {
  const books = await sharedProjects(viewer);
  const cards = [];
  for (let start = 0; start < books.length; start += 8) cards.push(...await Promise.all(books.slice(start, start+8).map(async book => ({ ...book, proof: await readSharedBook(viewer, book.id, false) }))));
  return books.length ? <section className={styles.sharedShelf}><h2>Shared with you</h2>
    <ul className={`books ${styles.shelf}`}>{cards.map(({ id, title, role, proof }) => {
      const page = proof?.scene.pages.find(page => page.label === "Title") ?? proof?.scene.pages.find(page => page.memory && page.frames.length);
      return <li key={id} className="book-card"><Link href={`/projects/${id}?view=book`}>
        {page && proof ? <span className="cover"><PrintPage page={page} dimensions={{ width: proof.scene.width, height: proof.scene.height }} source={asset=>`/api/projects/${id}/shared-photo/${asset}`} /></span>
          : <span className="cover empty-book-cover" aria-hidden="true">{title}</span>}
        <strong>{title}</strong><small>{role === "edit" ? "Can edit" : "Can view"}{proof && ` · ${proof.scene.pages.length} pages`}</small><span className="pill">View book</span>
      </Link></li>;
    })}</ul>
  </section> : showEmpty ? <section className="workspace-section"><h2>Shared with you</h2><p>No shared books yet.</p></section> : null;
}

async function ArchivedBooks({ owner }: { owner: string }) {
  const archived = await listArchivedProjects(owner);
  return archived.length ? <details className="panel"><summary>Archived books</summary>
    <ul className="activity-list">{archived.map((project) => <li key={project.id}>
      <form className="photo-actions" action={changeBookArchive.bind(null, project.id, false)}>
        <strong>{project.title}</strong><button className="quiet">Restore</button>
      </form>
    </li>)}</ul>
  </details> : null;
}

async function Projects({ owner }: { owner: string }) {
  const projects = await listProjects(owner);
  const cards = [];
  for (let start = 0; start < projects.length; start += 8) {
    cards.push(...await Promise.all(projects.slice(start, start + 8).map(async (project) => {
      const shelf = await readBookShelfCard(owner, project.id);
      return { project, ...shelf };
    })));
  }
  return <BookCollection cards={cards} />;
}
