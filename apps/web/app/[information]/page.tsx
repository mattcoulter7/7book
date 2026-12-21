import Link from "next/link";
import { notFound } from "next/navigation";
import { pool } from "@7book/db";
import { hosted, originalPhotoLimit } from "@7book/domain/credits";
import { PublicFooter } from "../PublicFooter";
import { HowItWorks } from "../HowItWorks";
import { contextEnabled } from "@7book/domain/context-types";

async function ServiceStatus() {
  let available = false;
  try { await pool.query("SELECT 1"); available = true; } catch {}
  return <><p>{available ? "Account database responding." : "The account database is currently unreachable."}</p>
    <p>Checked {new Intl.DateTimeFormat("en-AU", { dateStyle: "medium", timeStyle: "short", timeZone: "Australia/Sydney" }).format(new Date())} Sydney time.</p>
    <p>Photo processing, exports and third-party service health are not reported on this page.</p></>;
}

export const dynamic = "force-dynamic";

export default async function Information({ params }: { params: Promise<{ information: string }> }) {
  const { information } = await params;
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
    help: { title: "Help", body: <>
      <h2>Adding photos</h2><p>Choose individual photos, a folder or a ZIP from your book. If a transfer is interrupted, reselect the original files in the same browser to resume.</p>
      {contextEnabled()&&<><h2>Google Takeout and place details</h2><p>From All photos, choose Google Takeout for a ZIP with photos or Add place details for exported Calendar, Timeline, reservations and saved places. Choose which details 7book may use. You can allow them across your library, including photos you add later, or keep a grant within an eligible book.</p>
        <p>Place details use 0 credits. New photos have their usual processing estimate. See changes and receipts in Reports. Add a newer export, or remove a grant in <Link href="/place-details?return=%2Fprivacy">Your place details</Link>. Your explicit place choices and previous print files stay saved.</p></>}
      <h2>Apple Photos and iCloud</h2><p>On iPhone or iPad, select Photo Library in the device picker. On Mac, export selected originals from Photos and choose that folder.
        On Windows, choose downloaded originals from iCloud Photos.</p>
      <h2>Credits and payments</h2><p>See your balance, top up and review your credit history in <Link href="/billing">Billing &amp; credits</Link>.</p>
      <p><Link href="/contact">Contact support</Link></p>
    </> },
    contact: { title: "Contact", body: <>
      {operator && <p>{operator}{abn ? ` · ABN ${abn}` : ""}</p>}
      {support ? <p>Email <a href={`mailto:${support}`}>{support}</a> for help with your books, billing or refunds.</p> : <p>Contact the operator of this 7book installation for support.</p>}
      {process.env.HOSTED_LEGAL_EMAIL && <p>Privacy enquiries <a href={`mailto:${process.env.HOSTED_LEGAL_EMAIL}`}>{process.env.HOSTED_LEGAL_EMAIL}</a>.</p>}
    </> },
    status: { title: "Service status", body: <ServiceStatus /> },
  };
  if (!Object.hasOwn(pages, information)) notFound();
  const page = pages[information as keyof typeof pages];
  return <><section className="panel dashboard service-page public-service-page"><Link className="wordmark" href="/">7book</Link>
    <h1>{page.title}</h1>{page.body}</section><PublicFooter /></>;
}
