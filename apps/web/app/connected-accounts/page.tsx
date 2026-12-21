import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { hosted } from "@7book/domain/credits";
import { googleCalendarStatus } from "@7book/domain/google-calendar";

export default async function ConnectedAccounts({ searchParams }: { searchParams: Promise<{ calendar?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const [calendar, query] = await Promise.all([googleCalendarStatus(user.id), searchParams]);
  return <section className="panel dashboard service-page"><h1>Connected accounts</h1>
    <h2>Sign-in</h2><p>{hosted ? "Your sign-in is managed by the provider you used to create your 7book account."
      : "Your sign-in is managed by the identity service for this installation."}</p>
    <h2>Photo imports</h2><p>Photo selections are authorized one import at a time. You can start an import from <Link href="/photos">All photos</Link>.</p>
    <h2>Google Calendar</h2>
    {calendar.imports ? <p>Add a Calendar export (.ics) from <Link href="/photos">All photos</Link> when it could help find places. To include changes to your calendar, add a newer export. {calendar.connected && (calendar.fileOnly ? "Your previous connection is no longer used." : "Your previous connection is retained during the transition.")}</p> : <>
    <p>Connect your Google calendars to help 7book find places for your photos. 7book checks timed events for a possible venue, then compares the expected setting with what’s visible in the photo.</p>
    <details><summary>How 7book uses Calendar data</summary>
      <p>Access is read-only and optional. 7book reads event times and locations around your photos and uses event names to identify the type of venue. Matching can run after you close 7book.</p>
      <p>By connecting, you allow 7book to send event location text to its configured place lookup service and send the photo, public venue name and type of setting to its photo analysis service. Suspicious or uncertain matches stay available for you to review. Corroborated venues may appear in memories and the book map.</p>
      <p>Disconnecting stops new lookups and removes matching results. Names and locations already saved in a book stay there. 7book’s use of Calendar data follows <a href="https://developers.google.com/workspace/workspace-api-user-data-developer-policy">Google’s Workspace user data policy</a>, including its Limited Use requirements.</p>
      {calendar.sharedProject && <p>Disconnecting removes 7book’s copy of the connection. You can also change access in your <a href="https://myaccount.google.com/connections">Google Account</a>. Removing the Google app there can affect other services that use the same connection.</p>}
    </details>
    {query.calendar === "connected" && <p role="status">Google Calendar connected. 7book will look for places as it reviews your photos.</p>}
    {query.calendar === "disconnected" && <p role="status">Calendar disconnected.</p>}
    {query.calendar === "unavailable" && <p role="alert">Couldn’t connect Calendar. You can try again.</p>}
    {calendar.connected && !calendar.needsReconnect && <p>Connected · read-only access</p>}
    {calendar.needsReconnect && <p>Reconnect to let 7book check all your readable calendars.</p>}
    {calendar.enabled && (!calendar.connected || calendar.needsReconnect) && <form method="post" action="/api/calendar/google/connection">
      <button type="submit" name="action" value="connect">{calendar.needsReconnect ? "Reconnect Google Calendar" : "Connect Google Calendar"}</button>
    </form>}
    {!calendar.enabled && !calendar.connected && <p>Calendar connections are currently unavailable.</p>}
    </>}
    {calendar.connected && <form method="post" action="/api/calendar/google/connection">
      <button className="quiet" type="submit" name="action" value="disconnect">Disconnect Google Calendar</button>
    </form>}
    <p><Link href="/contact">Contact support</Link> for account connection or recovery help.</p>
  </section>;
}
