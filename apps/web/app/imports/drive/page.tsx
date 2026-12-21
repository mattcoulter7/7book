import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { id } from "@7book/contracts";
import { account } from "@7book/domain/auth";
import { googleDriveConfig } from "@7book/domain/google-drive";
import { GoogleDriveImport } from "../../GoogleDriveImport";
import { pool } from "@7book/db";

export default async function DriveImport({ searchParams }: { searchParams: Promise<{ project?: string; ticket?: string; intent?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const query = await searchParams;
  const project = id.safeParse(query.project).data;
  const ticket = id.safeParse(query.ticket).data;
  const authorization = project && ticket ? (await pool.query<{ library: boolean; book_intent: string | null }>(`SELECT p.library_import AS library,a.book_intent
    FROM google_drive_authorization a JOIN project p ON p.id=a.project AND p.owner=a.owner WHERE a.id=$1 AND a.owner=$2 AND a.project=$3 AND a.expires_at>now()`, [ticket, user.id, project])).rows[0] : undefined;
  const config = googleDriveConfig();
  return <section className="panel service-page">
    <h1>Google Drive</h1>
    {project && ticket && config && authorization ? <GoogleDriveImport project={project} config={config} ticket={ticket} library={authorization.library} bookIntent={authorization.book_intent ?? undefined} />
      : <p role="status">Google Drive couldn’t connect. You can try again from Add photos.</p>}
    <p><Link href="/photos">Back to photos</Link></p>
  </section>;
}
