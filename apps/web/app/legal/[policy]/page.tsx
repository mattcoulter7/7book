import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicFooter } from "../../PublicFooter";
import { termsVersion } from "@7book/domain/credits";
import { approvedPolicy, policyNames as pages } from "@7book/domain/hosted-policy";

export const dynamic = "force-dynamic";

export default async function Legal({ params }: { params: Promise<{ policy: string }> }) {
  const { policy } = await params;
  if (!Object.hasOwn(pages, policy)) notFound();
  const published = approvedPolicy(policy as keyof typeof pages);
  return <><section className="panel dashboard service-page public-service-page">
    <Link className="wordmark" href="/">7book</Link><h1>{pages[policy as keyof typeof pages]}</h1>
    {published ? <><p>Version {termsVersion}</p><div className="policy-body">{published}</div></>
      : <><p>This policy is awaiting publication.</p><p><Link href="/contact">Contact the operator</Link> with questions about this installation.</p></>}
    <nav aria-label="Policies" className="policy-links">{Object.entries(pages).map(([slug, title]) => <Link key={slug} href={"/legal/" + slug}
      aria-current={slug === policy ? "page" : undefined}>{title}</Link>)}</nav>
  </section><PublicFooter /></>;
}
