import Link from "next/link";
import { notFound } from "next/navigation";
import { pool } from "@7book/db";
import { hosted, originalPhotoLimit } from "@7book/domain/credits";
import { PublicFooter } from "../PublicFooter";
import { HowItWorks } from "../HowItWorks";
import { ServicePage, ServiceSection } from "../ServicePage";
import { serviceReturn } from "../service-return";
import styles from "../ServicePage.module.css";
import appPackage from "../../../../package.json";

async function ServiceStatus() {
  let available = false;
  try { await pool.query("SELECT 1"); available = true; } catch {}
  return <><p>{available ? "Account database responding." : "The account database is currently unreachable."}</p>
    <p>Checked {new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Sydney" }).format(new Date())} Sydney time.</p>
    <p>Photo processing, exports and third-party service health are not reported on this page.</p></>;
}

export const dynamic = "force-dynamic";

export default async function Information({ params, searchParams }: { params: Promise<{ information: string }>; searchParams: Promise<{ return?: string | string[]; topic?: string | string[] }> }) {
  const { information } = await params;
  const query = await searchParams;
  const returnPath = serviceReturn(query.return);
  const support = process.env.HOSTED_SUPPORT_EMAIL;
  const operator = process.env.HOSTED_OPERATOR_NAME;
  const abn = process.env.HOSTED_OPERATOR_ABN;
  const pages = {
    pricing: { title: "Pricing", body: !hosted ? <p>This installation is self-hosted.</p> : <>
      <h2>A$0.15 per photo processed</h2>
      <p>Buy credits with a one-time payment when you’re ready to make a book. One credit covers a successfully processed photo. Reusing a processed photo is free.</p>
      <p>Purchased credits carry forward while your account is open. Your original photo storage limit is {originalPhotoLimit() / 1024 ** 3} GiB.</p>
      <Link className="button" href="/billing">Billing &amp; credits</Link>
    </> },
    "how-it-works": { title: "How it works", body: <HowItWorks /> },
    contact: { title: "Contact", body: <>
      {operator && <p>{operator}{abn ? ` · ABN ${abn}` : ""}</p>}
      {support ? <p>Email <a href={`mailto:${support}`}>{support}</a> for help with your books, billing or refunds.</p> : <p>Contact the operator of this 7book installation for support.</p>}
      {process.env.HOSTED_LEGAL_EMAIL && <p>Privacy enquiries <a href={`mailto:${process.env.HOSTED_LEGAL_EMAIL}`}>{process.env.HOSTED_LEGAL_EMAIL}</a>.</p>}
    </> },
    status: { title: "Service status", body: <ServiceStatus /> },
  };
  if (information === "help") {
    const helpReturn = (topic: string) => `/help?${new URLSearchParams({ topic, return: returnPath })}#help-${topic}`;
    const places = `/place-details?${new URLSearchParams({ return: helpReturn("places") })}`;
    const reports = `/reports?${new URLSearchParams({ return: helpReturn("receipts") })}`;
    const contact = `/contact?${new URLSearchParams({ return: helpReturn("support") })}`;
    return <ServicePage title="Help" returnPath={returnPath}>
      <ServiceSection title="What would you like to do?">
        <div className={styles.quickLinks}>
          <Link className="quiet button" href="/photos?add=1#add-photos">Resume or add photos</Link>
          <Link className="quiet button" href={places}>Add place details</Link>
          <Link className="quiet button" href={reports}>Find a receipt</Link>
          <Link className="quiet button" href={contact}>Contact support</Link>
        </div>
      </ServiceSection>
      <ServiceSection title="Common questions">
        <details className={styles.topic} id="help-upload" open={query.topic === "upload"}>
          <summary>Adding and resuming photos</summary>
          <p>Choose individual photos, a folder or a ZIP from your book. If a transfer is interrupted, reselect the original files in the same browser to resume.</p>
          <p>Open <Link href="/">My books</Link> to resume a paused new book, or <Link href="/photos?add=1#add-photos">choose files in All photos</Link>.</p>
        </details>
        <details className={styles.topic} id="help-places" open={query.topic === "places"}>
          <summary>Google Takeout and place details</summary>
          <p>From All photos, choose Google Takeout for a ZIP with photos or Add place details for exported Calendar, Timeline, reservations and saved places. Choose which details 7book may use. You can allow them across your library, including photos you add later, or keep a grant within an eligible book.</p>
          <p>Place details use 0 credits. New photos have their usual processing estimate. Add a newer export or remove a grant in <Link href={places}>Your place details</Link>. Your explicit place choices and previous print files stay saved.</p>
        </details>
        <details className={styles.topic} id="help-apple" open={query.topic === "apple"}>
          <summary>Apple Photos and iCloud</summary>
          <p>On iPhone or iPad, select Photo Library in the device picker. On Mac, export selected originals from Photos and choose that folder. On Windows, choose downloaded originals from iCloud Photos.</p>
        </details>
        <details className={styles.topic} id="help-receipts" open={query.topic === "receipts"}>
          <summary>Receipts and downloads</summary>
          <p>See upload and place-details receipts, processing costs and previous downloads in <Link href={reports}>Reports</Link>.</p>
        </details>
        <details className={styles.topic} id="help-payment" open={query.topic === "payment"}>
          <summary>Credits and payments</summary>
          {hosted ? <p>See your balance, top up and review your credit history in <Link href="/billing">Billing &amp; credits</Link>.</p> : <p>This installation is self-hosted. See processing estimates and receipts in <Link href={reports}>Reports</Link> or contact the operator for help.</p>}
        </details>
        <details className={styles.topic} id="help-support" open={query.topic === "support"}>
          <summary>Get more help</summary><p><Link href={contact}>Contact support</Link> for help with your books or account.</p>
        </details>
      </ServiceSection>
      <p className={styles.version}>7book v{appPackage.version}</p>
      <PublicFooter />
    </ServicePage>;
  }
  if (!Object.hasOwn(pages, information)) notFound();
  const page = pages[information as keyof typeof pages];
  return <ServicePage title={page.title} returnPath={returnPath}><ServiceSection title={information === "how-it-works" ? "Your first book" : undefined}>{page.body}</ServiceSection><PublicFooter /></ServicePage>;
}
