import Link from "next/link";

export function PublicFooter() {
  return <footer className="service-footer"><nav aria-label="7book information">
    <Link href="/pricing">Pricing</Link><Link href="/how-it-works">How it works</Link><Link href="/help">Help</Link>
    <Link href="/contact">Contact</Link><Link href="/status">Status</Link><Link href="/legal/terms">Terms</Link>
    <Link href="/legal/privacy">Privacy</Link>
  </nav></footer>;
}
