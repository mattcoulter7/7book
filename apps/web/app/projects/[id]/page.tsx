import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { getProject } from "@7book/domain/projects";
import { SignOut } from "../../SignOut";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  const key = id.safeParse((await params).id);
  if (!key.success) notFound();
  const project = await getProject(user.id, key.data);
  if (!project) notFound();

  return <>
    <header><Link href="/" className="wordmark">7book</Link><SignOut /></header>
    <section className="panel">
      <Link href="/">All books</Link>
      <h1>{project.title}</h1>
      <p>{project.memories} memories · {project.photos} photos</p>
      <p>Photo timezone assumption <strong>{project.timezone}</strong></p>
    </section>
  </>;
}
