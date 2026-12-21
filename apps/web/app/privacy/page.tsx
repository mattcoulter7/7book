import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { cancelAccountClosure, pendingAccountClosure, requestAccountClosure } from "@7book/domain/account-lifecycle";
import { hosted } from "@7book/domain/credits";
import { PublicFooter } from "../PublicFooter";
import { contextEnabled } from "@7book/domain/context-types";
import { v2Owner } from "@7book/domain/photo-placement";
import { pool } from "@7book/db";

async function submit(form: FormData) {
  "use server";
  const user = await account(await headers());
  if (!user?.onboarded || !hosted) redirect("/");
  if (form.get("op") === "cancel") await cancelAccountClosure(user.id);
  else if (form.get("confirm") === "close") await requestAccountClosure(user.id, "close");
  redirect("/privacy");
}

export default async function Privacy() {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const pending = hosted && await pendingAccountClosure(user.id);
  return <section className="panel dashboard service-page"><h1>Privacy &amp; data</h1>
    {contextEnabled() && await v2Owner(pool,user.id) && <div className="form-stack"><h2>Place details</h2><p>Manage exported Calendar, Timeline, reservation and saved-place details 7book can use for your photos and owned books. The files are inspected locally. Only allowed place results appear in a shared book. You choose the scope and can remove it later.</p><Link className="quiet button" href="/place-details?return=%2Fprivacy">Manage place details</Link></div>}
    <h2>Download account information</h2>
    <p>Your download includes profile details, book and photo information, and recorded terms acceptance as a JSON file.
      You can download finished PDFs from your books.</p>
    <div className="photo-actions">
      <a className="button quiet" href="/api/account/data">Download account information</a>
      <a className="button quiet" href="/api/account/data?photos=1">Download information and original photos (ZIP)</a>
    </div>
    {hosted && <><h2>Close your account</h2>
      {pending ? <><p role="status">Your closure request is recorded. New processing is paused while support reviews your stored photos and any unused credits.</p>
        <form action={submit}><input type="hidden" name="op" value="cancel" /><button className="quiet" type="submit">Withdraw request</button></form></>
        : <details><summary>Request account closure</summary><p>Download anything you want to keep and review your credit balance before submitting your request.</p>
          <form className="service-option" action={submit}>
            <label><input type="checkbox" name="confirm" value="close" required /> I want to request closure of this account.</label>
            <button type="submit">Request closure</button>
          </form></details>}</>}
    <p><Link href="/legal/privacy">Privacy policy</Link> · <Link href="/contact">Contact support</Link></p>
    <PublicFooter />
  </section>;
}
