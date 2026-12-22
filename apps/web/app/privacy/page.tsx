import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { cancelAccountClosure, pendingAccountClosure, requestAccountClosure } from "@7book/domain/account-lifecycle";
import { hosted } from "@7book/domain/credits";
import { PublicFooter } from "../PublicFooter";
import { ServicePage, ServiceSection } from "../ServicePage";
import { serviceReturn } from "../service-return";
import styles from "../ServicePage.module.css";

async function submit(form: FormData) {
  "use server";
  const user = await account(await headers());
  if (!user?.onboarded || !hosted) redirect("/");
  if (form.get("op") === "cancel") await cancelAccountClosure(user.id);
  else if (form.get("confirm") === "close") await requestAccountClosure(user.id, "close");
  const value = form.get("return");
  const returnPath = serviceReturn(typeof value === "string" ? value : undefined);
  redirect(`/privacy?${new URLSearchParams({ return: returnPath })}`);
}

export default async function Privacy({ searchParams }: { searchParams: Promise<{ return?: string | string[] }> }) {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const pending = hosted && await pendingAccountClosure(user.id);
  const returnPath = serviceReturn((await searchParams).return);
  const detailsReturn = `/privacy?${new URLSearchParams({ return: returnPath })}`;
  return <ServicePage title="Privacy & data" returnPath={returnPath}>
    <ServiceSection title="Place details">
      <p>Manage exported Calendar, Timeline, reservation and saved-place details 7book can use for your photos and owned books.</p>
      <p>7book checks these files in its processing service. Only allowed place results appear in a shared book. You choose the scope and can remove it later.</p>
      <Link className="quiet button" href={`/place-details?${new URLSearchParams({ return: detailsReturn })}`}>Manage place details</Link>
    </ServiceSection>
    <ServiceSection title="Download your data">
      <p>Your account information includes profile, book and photo details, and recorded terms acceptance in a JSON file. For a copy of your originals as well, choose the ZIP.</p>
      <div className={styles.actions}>
        <a className="button quiet" href="/api/account/data">Download account information (JSON)</a>
        <a className="button quiet" href="/api/account/data?photos=1">Download information and original photos (ZIP)</a>
      </div>
      <p>You can download your finished PDFs from <Link href="/">My books</Link>.</p>
    </ServiceSection>
    {hosted && <ServiceSection title="Close your account">
      {pending ? <><p role="status">Your closure request is recorded. New processing is paused while support reviews your stored photos and any unused credits.</p>
        <form action={submit}><input type="hidden" name="return" value={returnPath} /><input type="hidden" name="op" value="cancel" /><button className="quiet" type="submit">Withdraw request</button></form></>
        : <details><summary>Request account closure</summary><p>Download anything you want to keep and review your credit balance before submitting your request.</p>
          <form className="service-option" action={submit}>
            <input type="hidden" name="return" value={returnPath} />
            <label><input type="checkbox" name="confirm" value="close" required /> I want to request closure of this account.</label>
            <button type="submit">Request closure</button>
          </form></details>}</ServiceSection>}
    <p><Link href="/legal/privacy">Privacy policy</Link> · <Link href="/contact">Contact support</Link></p>
    <PublicFooter />
  </ServicePage>;
}
