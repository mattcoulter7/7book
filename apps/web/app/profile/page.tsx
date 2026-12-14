import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { ProfileForm } from "../ProfileForm";
import { ProfilePhoto } from "../ProfilePhoto";

export default async function ProfilePage({ searchParams }: {
  searchParams: Promise<{ profile?: string | string[] }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");

  return <>
    <section className="panel narrow">
      <Link href="/">All books</Link>
      <h1>Your profile</h1>
      <ProfilePhoto version={user.has_avatar ? user.avatar_revision : undefined} name={user.display_name} />
      <ProfileForm name={user.display_name} settings status={(await searchParams).profile} />
    </section>
  </>;
}
