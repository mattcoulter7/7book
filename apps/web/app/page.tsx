import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { account } from "@7book/domain/auth";
import { listArchivedProjects, listProjects } from "@7book/domain/projects";
import { readBook } from "@7book/domain/books";
import { changeBookArchive, makeBook } from "./actions";
import { AccountHeader } from "./AccountHeader";
import { ProfileForm } from "./ProfileForm";
import { hosted } from "@7book/domain/credits";
import { PublicFooter } from "./PublicFooter";
import { BookCollection } from "./BookCollection";
import { sharedProjects } from "@7book/domain/sharing";
import { newBookPipelineVersion } from "@7book/domain/photo-placement";
import { v22UxEnabled, v23UxEnabled } from "@7book/domain/ux-version";
import Image from "next/image";
import { accountContextEnabled } from "@7book/domain/account-context-import";
import { pendingBookIntents } from "@7book/domain/projects";
import { pool } from "@7book/db";
import Link from "next/link";

const signInMessages: Record<string, string> = {
  expired: "Your sign-in expired. Sign in again.",
  invalid: "We couldn’t verify your sign-in. Try again.",
  denied: "Your account needs an invitation to use 7book.",
};
const bookErrors: Record<string, string> = {
  invalid: "Enter a book title of up to 100 characters.",
  TITLE_TOO_LONG: "Choose a shorter book title.",
  ACCOUNT_RESTRICTED: "New processing is paused for this account.",
  DAILY_LIMIT: "Today’s book limit has been reached. Try again tomorrow.",
  PROFILE_REQUIRED: "Finish setting up your profile first.",
  PROJECT_REQUEST_CONFLICT: "Start a new request to make another book.",
};

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await account(await headers());
  const v2 = user?.onboarded && v22UxEnabled(user.id) && await newBookPipelineVersion(pool, user.id) === 2;
  const { signin, profile, project, books: bookFilter } = await searchParams;
  const message = typeof signin === "string" && Object.hasOwn(signInMessages, signin) ? signInMessages[signin] : null;
  const firstRun=Boolean(user&&v2&&v23UxEnabled()&&!bookFilter&&!(await pool.query(`SELECT 1 FROM project p WHERE NOT p.library_import AND p.archived_at IS NULL
    AND (p.owner=$1 OR EXISTS(SELECT 1 FROM project_share s WHERE s.project=p.id AND s.viewer=$1)) LIMIT 1`,[user.id])).rowCount);
  const makePath=`/photos?make=1&intent=${randomUUID()}`;
  return <>
    {!user?.onboarded && <AccountHeader signedIn={Boolean(user)} showProfile={false} />}
    {!user ? <section className="welcome">
      <h1>Your memories.<br />Your photo book.</h1>
      {hosted && <p>Make a photo book with AI-assisted curation, then download a print-ready PDF.</p>}
      {message && <p role="alert">{hosted && signin === "denied" ? "Sign in with a verified email address to use 7book." : message}</p>}
      <a className="button" href="/api/auth/oidc/start">Sign in</a>
    </section> : !user.onboarded ? <section className="panel narrow">
      <h1>Set up your profile</h1>
      <ProfileForm name={user.display_name} status={profile} />
    </section> : <>
      {firstRun?<section className="welcome-hero">
        <div><h1>From photos<br/> to pages.</h1><p>Add your photos. We’ll find the places, choose the highlights and make your book.</p>
          <div className="photo-actions"><Link className="button coral" href={makePath+"#add-photos"}>Add my photos</Link>
            <Link className="quiet button" href="/photos">Choose from All photos</Link></div>
          {accountContextEnabled()&&<Link className="back-link" href="/place-details?mixed=1&return=%2Fphotos">Add from Google Takeout</Link>}
          <ResumeImports owner={user.id}/>
        </div>
        <Image src="/welcome-prints.png" alt="" width={1254} height={1254} sizes="(max-width:760px) 90vw, 500px" priority/>
      </section>:<section className="panel dashboard">
        <h1>My books</h1>
        {project === "archived" && <p role="status">Book archived. Its photos are still in your library.</p>}
        {v2 ? <Link className="button coral" href={makePath+"#add-photos"}>Make a book</Link> : <form className="create" action={makeBook}>
          <input type="hidden" name="requestKey" value={randomUUID()} />
          <label>Book title<input name="title" required maxLength={100} placeholder="Give your book a name" /></label>
          <button className="button">Make a book</button>
          {typeof project === "string" && project !== "archived" && <p role="alert">{Object.hasOwn(bookErrors, project) ? bookErrors[project] : "Could not make the book. Try again."}</p>}
        </form>}
        {v2 && <ResumeImports owner={user.id} />}
      </section>}
      {v2 && <nav className="project-tabs" aria-label="My books filters">
        <Link href="/" aria-current={!bookFilter ? "page" : undefined}>All</Link>
        <Link href="/?books=owned" aria-current={bookFilter === "owned" ? "page" : undefined}>Owned</Link>
        <Link href="/?books=shared" aria-current={bookFilter === "shared" ? "page" : undefined}>Shared</Link>
        <Link href="/archive">Archived</Link>
      </nav>}
      {!firstRun&&(!v2 || bookFilter !== "shared") && <Projects owner={user.id} />}
      {(!v2 || bookFilter !== "owned") && <SharedProjects viewer={user.id} showEmpty={v2 && bookFilter === "shared"} />}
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
  return books.length ? <section className="workspace-section"><h2>Shared with you</h2>
    <ul className="activity-list">{books.map(({ id, title, role }) => <li key={id}><Link href={`/projects/${id}?view=book`}>{title}</Link>
      <small>{role === "edit" ? "Can edit" : "Can view"}</small></li>)}</ul>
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
      const scene = (await readBook(owner, project.id, true))?.scene;
      return { project, cover: scene?.pages[0] && { page: scene.pages[0], dimensions: { width: scene.width, height: scene.height } } };
    })));
  }
  return <BookCollection cards={cards} />;
}
