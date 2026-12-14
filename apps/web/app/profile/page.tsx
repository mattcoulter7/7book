import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { ProfileForm } from "../ProfileForm";
import { ProfilePhoto } from "../ProfilePhoto";
import { PhotoAccessControls } from "../PhotoAccessControls";
import { photoAccessSettings } from "@7book/domain/photo-access";

export default async function ProfilePage({ searchParams }: {
  searchParams: Promise<{ profile?: string | string[] }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");
  const sharing = await photoAccessSettings(user.id);

  return <>
    <section className="panel narrow">
      <Link href="/">All books</Link>
      <h1>Your profile</h1>
      <ProfilePhoto version={user.has_avatar ? user.avatar_revision : undefined} name={user.display_name} />
      <ProfileForm name={user.display_name} settings status={(await searchParams).profile} />
      <details className="profile-sharing">
        <summary>Photo sharing and linked people</summary>
        <PhotoAccessControls initial={sharing} profile={{ id: user.id, name: user.display_name }} />
      </details>
    </section>
  </>;
}
