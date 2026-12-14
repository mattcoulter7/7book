import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicFooter } from "../../PublicFooter";
import { termsVersion } from "@7book/domain/credits";
import { approvedPolicy, policyNames as pages } from "@7book/domain/hosted-policy";
import { googleCalendarEnabled } from "@7book/domain/google-calendar";

export const dynamic = "force-dynamic";

export default async function Legal({ params }: { params: Promise<{ policy: string }> }) {
  const { policy } = await params;
  if (!Object.hasOwn(pages, policy)) notFound();
  const published = approvedPolicy(policy as keyof typeof pages);
  const maps = Boolean(process.env.GOOGLE_MAPS_BROWSER_KEY?.trim());
  const calendar = googleCalendarEnabled();
  const googleTerms = maps && policy === "terms";
  const googlePrivacy = (maps || calendar) && policy === "privacy";
  return <><section className="panel dashboard service-page public-service-page">
    <Link className="wordmark" href="/">7book</Link><h1>{pages[policy as keyof typeof pages]}</h1>
    {published ? <><p>Version {termsVersion}</p><div className="policy-body">{published}</div></>
      : !googleTerms && !googlePrivacy && <p>This policy is awaiting publication.</p>}
    {googleTerms && <>
      <h2>Google Maps</h2>
      <p>When you choose to open Google Maps in 7book, your use of it is subject to the <a href="https://policies.google.com/terms">Google Terms of Service</a> and the <a href="https://maps.google.com/help/terms_maps/">Google Maps Additional Terms</a>.</p>
    </>}
    {googlePrivacy && <>
      {!published && <p>7book stores photos and related information to organise them into memories and make books. Your account’s identity service manages sign-in. Sharing a book allows the people you select to access it.</p>}
      {maps && <><h2>Google Maps</h2>
        <p>The place picker and photo map load Google Maps in your browser. Google receives the map area you view, the pins you look up and your place searches. When 7book looks up a photo’s place, Google may receive its camera coordinates, a place name read from the image, or an approximate area based on other photos taken that day. The photo map uses the locations saved on your photos to frame the map. When you choose a Google place for a photo, 7book saves its place ID and asks Google for its current name when you view the photo again. Google handles this information under the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>.</p></>}
      {calendar && <><h2>Google Calendar</h2>
        <p>If you connect Calendar, 7book uses read-only access to check event times and locations around your photos. It uses event names to identify the expected setting. To help resolve a venue it can send event location text to its place lookup service, and the photo, possible public venue name and type of setting to its photo analysis service.</p>
        <p>Disconnect from Connected accounts to remove the connection and its matching results. Places you saved in a book stay there. Use of this data follows the Limited Use requirements of the <a href="https://developers.google.com/workspace/workspace-api-user-data-developer-policy">Google Workspace API User Data and Developer Policy</a>.</p></>}
    </>}
    {!published && <p><Link href="/contact">Contact the operator</Link> with questions about this installation.</p>}
    <nav aria-label="Policies" className="policy-links">{Object.entries(pages).map(([slug, title]) => <Link key={slug} href={"/legal/" + slug}
      aria-current={slug === policy ? "page" : undefined}>{title}</Link>)}</nav>
  </section><PublicFooter /></>;
}
