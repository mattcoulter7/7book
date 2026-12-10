import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import Link from "next/link";
import { account } from "@7book/domain/auth";
import { listArchivedProjects, listProjects } from "@7book/domain/projects";
import { readBook } from "@7book/domain/books";
import { PrintPage } from "../../../packages/book/PrintPage";
import { changeBookArchive, makeBook } from "./actions";
import { AccountHeader } from "./AccountHeader";
import { ProfileForm } from "./ProfileForm";
import { TimezoneSelect } from "./TimezoneSelect";

const signInMessages: Record<string, string> = {
  expired: "Your sign-in expired. Sign in again.",
  invalid: "We couldn’t verify your sign-in. Try again.",
  denied: "Your account needs an invitation to use 7book.",
};

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await account(await headers());
  const { signin, profile, project } = await searchParams;
  const message = typeof signin === "string" && Object.hasOwn(signInMessages, signin) ? signInMessages[signin] : null;
  return <>
    {!user?.onboarded && <AccountHeader signedIn={Boolean(user)} showProfile={false} />}
    {!user ? <section className="welcome">
      <h1>Your memories.<br />Seven photos or fewer.</h1>
      {message && <p role="alert">{message}</p>}
      <a className="button" href="/api/auth/oidc/start">Sign in</a>
    </section> : !user.onboarded ? <section className="panel narrow">
      <h1>Set up your profile</h1>
      <ProfileForm name={user.display_name} timezone={user.timezone} status={profile} />
    </section> : <>
      <section className="panel dashboard">
        <h1>My books</h1>
        {project === "archived" && <p role="status">Book archived. Its photos are still in your library.</p>}
        <form className="create" action={makeBook}>
          <input type="hidden" name="requestKey" value={randomUUID()} />
          <label>Book title<input name="title" required maxLength={200} placeholder="Give your book a name" /></label>
          <fieldset><legend>Photo timezone</legend><TimezoneSelect value={user.timezone} /></fieldset>
          <button className="button">Make a book</button>
          {project === "invalid" && <p role="alert">Enter a book title of up to 100 characters.</p>}
        </form>
      </section>
      <Projects owner={user.id} />
      <ArchivedBooks owner={user.id} />
    </>}
  </>;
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
  if (!projects.length) return <div className="empty-block"><h2>Make your first book</h2><p>Start with a title, then add the photos you want to remember.</p></div>;
  const cards = [];
  for (let start = 0; start < projects.length; start += 8) {
    cards.push(...await Promise.all(projects.slice(start, start + 8).map(async (project) => ({
      project, cover: (await readBook(owner, project.id, true))?.scene.pages[0],
    }))));
  }
  return <ul className="books">{cards.map(({ project, cover }) => <li key={project.id}>
    <Link href={"/projects/" + project.id}>
      {cover && <span className="cover"><PrintPage page={cover} source={(asset) => `/api/photos/${asset}/thumbnail`} /></span>}
      <strong>{project.title}</strong>
      <span className="counts">{project.memories} memories · {project.photos} photos</span>
      <span className="pill">{project.processing ? `${project.processing} processing` : !project.photos ? "Add photos" : "Open workspace"}</span>
    </Link>
  </li>)}</ul>;
}
