import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { googleDriveConfig } from "@7book/domain/google-drive";
import { GoogleDriveImport } from "../../GoogleDriveImport";

export default async function DriveImport({ searchParams }: { searchParams: Promise<{ project?: string; ticket?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  const project = id.safeParse(query.project).data;
  const ticket = id.safeParse(query.ticket).data;
  const config = googleDriveConfig();
  return <section className="panel service-page">
    <h1>Google Drive</h1>
    {project && ticket && config ? <GoogleDriveImport project={project} config={config} ticket={ticket} />
      : <p role="status">Google Drive couldn’t connect. You can try again from Add photos.</p>}
    <p><Link href="/photos">Back to photos</Link></p>
  </section>;
}
