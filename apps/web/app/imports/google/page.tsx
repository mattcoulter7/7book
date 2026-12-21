import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { cancelGoogleImport, googlePickerEnabled, readGoogleImport } from "@7book/domain/google-picker";
import { RefreshWhilePending } from "../../RefreshWhilePending";

export default async function ImportGooglePhotos({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  if (!googlePickerEnabled) notFound();
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const key = id.safeParse((await searchParams).id);
  const ticket = key.success ? await readGoogleImport(user.id, key.data) : null;
  if (key.success && !ticket) notFound();
  async function cancel(form: FormData) {
    "use server";
    const owner = await account(await headers());
    if (!owner?.onboarded || !googlePickerEnabled) redirect("/");
    const key = id.safeParse(form.get("import"));
    if (!key.success) notFound();
    await cancelGoogleImport(owner.id, key.data);
    redirect("/imports/google?id=" + key.data);
  }
  const selecting = ticket?.state === "picking";
  const importing = ticket?.state === "importing";
  return <section className="panel dashboard service-page"><h1>Import from Google Photos</h1>
    <RefreshWhilePending pending={selecting || importing} timeout={15 * 60_000} />
    {selecting && ticket.picker_uri && <><p>Choose the photos to add in Google Photos, then return here.</p>
      <a className="button" href={ticket.picker_uri} target="_blank" rel="noreferrer">Choose photos in Google Photos</a></>}
    {importing && <p role="status">Adding your selected photos. You can leave this page while the files are transferred.</p>}
    {ticket?.state === "done" && <p role="status">Transfer complete. {ticket.queued} {ticket.queued === 1 ? "photo received" : "photos received"}. {ticket.skipped} skipped. Review any processing estimate at your destination.</p>}
    {ticket?.state === "canceled" && <p role="status">Import canceled. Any photos already added are still in your library.</p>}
    {(!ticket || ticket.state === "failed") && <p role="status">Couldn’t finish connecting to Google Photos. Return to your photos to start a new selection.</p>}
    {(selecting || importing) && <form action={cancel}><input type="hidden" name="import" value={key.data ?? ""} />
      <button type="submit" className="quiet">Cancel import</button></form>}
    <p>{ticket ? <Link className="button" href={ticket.book_intent ? `/photos?make=1&intent=${ticket.book_intent}` : ticket.library ? "/photos" : `/projects/${ticket.project}?view=photos`}>Return to upload</Link> : <Link href="/photos">All photos</Link>}
      {ticket?.draft && <Link href={`/projects/${ticket.draft}`}>View book</Link>}</p>
  </section>;
}
