import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { id } from "@7book/contracts";
import { creditPriceCents, getCreditBalance, hosted, readCreditHistory, termsVersion } from "@7book/domain/credits";
import { checkoutOptions, checkoutProgress } from "@7book/domain/stripe-billing";
import Link from "next/link";
import { beginCheckout } from "./actions";
import { RefreshWhilePending } from "../RefreshWhilePending";
import { PublicFooter } from "../PublicFooter";

export default async function Billing({ searchParams }: { searchParams: Promise<{ checkout?: string; order?: string; before?: string }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  if (!hosted) return <section className="panel dashboard"><h1>Billing &amp; credits</h1>
    <p>You can add photos and make books without buying credits.</p></section>;
  const { checkout, order, before } = await searchParams;
  const balance = await getCreditBalance(user.id);
  const history = await readCreditHistory(user.id, before);
  const orderId = id.safeParse(order);
  const progress = checkout === "received" && orderId.success ? await checkoutProgress(user.id, orderId.data) : null;
  const options = checkoutOptions();
  const currency = (cents: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", currencyDisplay: "code" }).format(cents / 100);
  const localDate = (value: Date) => new Intl.DateTimeFormat("en-AU", {
    day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit",
    timeZone: user.timezone, timeZoneName: "short",
  }).format(value);
  const statuses: Record<string, string> = {
    received: progress === "paid" ? "Payment confirmed. Your updated credits are shown below."
      : progress === "pending" ? "We’re checking your payment. This page refreshes while we wait for confirmation."
      : progress === "refunded" ? "This payment was refunded." : "Check your recent payments below.",
    pending: "We’re still checking the previous checkout.",
    canceled: "Checkout was canceled. Your credits are shown below.",
    unavailable: "We couldn’t open billing at the moment. Try again or contact support.",
    terms: "Accept the current Terms of Service to continue.",
  };
  const status = checkout && Object.hasOwn(statuses, checkout) ? statuses[checkout] : null;
  const cap = balance.storageLimitBytes / 1024 ** 3;
  const gib = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 2 });
  return <section className="panel dashboard service-page">
    <h1>Billing &amp; credits</h1>
    <RefreshWhilePending pending={progress === "pending"} />
    {status && <p className="service-notice" role="status">{status}</p>}
    {balance.frozen && <p className="service-notice" role="status">Processing is paused for this account. <Link href="/contact">Contact support</Link>.</p>}
    <div className="service-balance">
      <div><p className="credit-total">{balance.available.toLocaleString("en-AU")}</p><p>Credits available</p></div>
      <dl><div><dt>Reserved for photos in progress</dt><dd>{balance.reserved}</dd></div>
        <div><dt>Original photo storage</dt><dd>{gib.format(balance.storageBytes / 1024 ** 3)} of {gib.format(cap)} GiB</dd></div></dl>
    </div>
    <p>One credit costs {currency(creditPriceCents)} and covers one successfully processed photo. Reusing a processed photo uses zero credits.</p>
    {options && termsVersion && <form className="service-option" action={beginCheckout}>
      <h2>Top up credits</h2><p>{options.credits} credits for {currency(options.amount)} as a one-time payment.</p>
      <label><input required type="checkbox" name="accept" value={termsVersion} /> I agree to the <Link href="/legal/terms">Terms of Service</Link>.</label>
      <button type="submit">Continue to checkout</button>
    </form>}
    {(!options || !termsVersion) && <p>Credit top-ups are currently unavailable.</p>}
    <h2 id="credit-history">Credit history</h2>
    {history.entries.length ? <ul className="service-list credit-history">{history.entries.map((entry) => {
      const label = entry.action === "consume" ? entry.photo_name ?? "Photo processing"
        : entry.action === "grant" ? entry.purchase ? "Credits purchased" : "Credits added"
        : entry.action === "reverse" ? "Credits reversed" : "Credits expired";
      return <li key={entry.id}>
        <strong>{label}</strong><span>{entry.action === "grant" ? "+" : "−"}{entry.amount} {entry.amount === 1 ? "credit" : "credits"}</span>
        <time dateTime={entry.created_at.toISOString()}>{localDate(entry.created_at)}</time>
      </li>;
    })}</ul> : <p>No credit activity yet.</p>}
    <nav className="photo-actions" aria-label="Credit history pages">
      {before && <Link className="quiet" href="/billing#credit-history">Latest activity</Link>}
      {history.next && <Link className="quiet" href={`/billing?before=${history.next}#credit-history`}>Older activity</Link>}
    </nav>
    <p><Link href="/pricing">Photo processing price</Link> · <Link href="/legal/billing-refunds">Billing and refunds</Link> · <Link href="/contact">Contact support</Link></p>
    <PublicFooter />
  </section>;
}
