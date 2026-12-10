import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import Link from "next/link";
import { account } from "@7book/domain/auth";
import { listProjects } from "@7book/domain/projects";
import { completeProfile, makeBook } from "./actions";
import { SignOut } from "./SignOut";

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
    <header><Link className="wordmark" href="/">7book</Link>{user && <SignOut />}</header>
    {!user ? <section className="welcome">
      <h1>Your memories.<br />Seven photos or fewer.</h1>
      {message && <p role="alert">{message}</p>}
      <a className="button" href="/api/auth/oidc/start">Sign in</a>
    </section> : !user.onboarded ? <section className="panel narrow">
      <h1>Set up your profile</h1>
      <form action={completeProfile}>
        <label>Display name<input name="displayName" required defaultValue={user.display_name} autoComplete="nickname" /></label>
        <label>Default timezone<input name="timezone" required defaultValue={user.timezone} aria-describedby="timezone-help" /></label>
        <p id="timezone-help">Use an IANA timezone such as Australia/Sydney. 7book suggests it for photos without a timezone.</p>
        {profile === "invalid" && <p role="alert">Enter a display name and a valid timezone.</p>}
        <button className="button">Save profile</button>
      </form>
    </section> : <>
      <section className="panel dashboard">
        <h1>Your books</h1>
        <form className="create" action={makeBook}>
          <input type="hidden" name="requestKey" value={randomUUID()} />
          <label>Working title<input name="title" required maxLength={200} /></label>
          <button className="button">Make a book</button>
          {project === "invalid" && <p role="alert">Enter a book title of up to 100 characters.</p>}
        </form>
      </section>
      <Projects owner={user.id} />
    </>}
  </>;
}

async function Projects({ owner }: { owner: string }) {
  const projects = await listProjects(owner);
  if (!projects.length) return <p className="empty">Your books will appear here.</p>;
  return <ul className="books">{projects.map((project, index) => <li key={project.id}>
    <Link href={"/projects/" + project.id}>
      <span className={`cover cover-${index % 4}`}><strong>{project.title}</strong></span>
      <span className="counts">{project.memories} memories · {project.photos} photos</span>
    </Link>
  </li>)}</ul>;
}
