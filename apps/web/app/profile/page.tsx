import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { AccountHeader } from "../AccountHeader";
import { ProfileForm } from "../ProfileForm";

export default async function ProfilePage({ searchParams }: {
  searchParams: Promise<{ profile?: string | string[] }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");

  return <>
    <AccountHeader signedIn showProfile={false} />
    <section className="panel narrow">
      <Link href="/">All books</Link>
      <h1>Your profile</h1>
      <ProfileForm name={user.display_name} timezone={user.timezone} settings status={(await searchParams).profile} />
    </section>
  </>;
}
