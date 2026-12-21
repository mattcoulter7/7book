import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { hosted } from "@7book/domain/credits";

export default async function ConnectedAccounts() {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  return <section className="panel dashboard service-page"><h1>Connected accounts</h1>
    <h2>Sign-in</h2><p>{hosted ? "Your sign-in is managed by the provider you used to create your 7book account."
      : "Your sign-in is managed by the identity service for this installation."}</p>
    <h2>Photo imports</h2><p>Photo selections are authorized one import at a time. You can start an import from <Link href="/photos">All photos</Link>.</p>
    <h2>Google Calendar</h2>
    <p>Add a Calendar export (.ics) from <Link href="/place-details?return=%2Fconnected-accounts">Place details</Link> when it could help find places. Add a newer export to include changes to your calendar.</p>
    <p><Link href="/contact">Contact support</Link> for account connection or recovery help.</p>
  </section>;
}
