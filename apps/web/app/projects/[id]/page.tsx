import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { readBookPhotos } from "@7book/domain/photos";
import { getProject } from "@7book/domain/projects";
import { AccountHeader } from "../../AccountHeader";
import { changeProjectTimezone } from "../../actions";
import { TimezoneSelect } from "../../TimezoneSelect";
import { BookPhotos } from "./BookPhotos";

export default async function ProjectPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ timezone?: string | string[] }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const key = id.safeParse((await params).id);
  if (!key.success) notFound();
  const [project, photos] = await Promise.all([getProject(user.id, key.data), readBookPhotos(user.id, key.data)]);
  if (!project || !photos) notFound();
  const timezoneStatus = (await searchParams).timezone;

  return <>
    <AccountHeader signedIn />
    <section className="panel book-intro">
      <Link href="/">All books</Link>
      <h1>{project.title}</h1>
      <p>{project.memories} {project.memories === 1 ? "memory" : "memories"}</p>
      <details open={timezoneStatus === "saved" || timezoneStatus === "invalid"}>
        <summary>Photo timezone <strong>{project.timezone}</strong></summary>
        <form className="timezone-form" action={changeProjectTimezone.bind(null, project.id)}>
          <label>Timezone for this book<TimezoneSelect value={project.timezone} description="book-timezone-help" /></label>
          <p id="book-timezone-help" className="field-help">Use the timezone your camera was set to for photos without a camera offset.</p>
          <button className="quiet">Save timezone</button>
          {timezoneStatus === "saved" && <p role="status">Timezone saved.</p>}
          {timezoneStatus === "invalid" && <p role="alert">Select a timezone.</p>}
        </form>
      </details>
    </section>
    <BookPhotos project={project.id} initial={photos} />
  </>;
}
