import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";

export default async function Billing() {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  return <section className="panel dashboard"><h1>Billing</h1><span className="pill">Free beta</span>
    <p>7book is free during the private beta. Paid plans are not available yet.</p></section>;
}
