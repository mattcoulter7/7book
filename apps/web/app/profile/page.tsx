import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { ProfileForm } from "../ProfileForm";
import { ProfilePhoto } from "../ProfilePhoto";
import { PhotoAccessControls } from "../PhotoAccessControls";
import { photoAccessSettings } from "@7book/domain/photo-access";
import { ServicePage, ServiceSection } from "../ServicePage";
import { serviceReturn } from "../service-return";
import styles from "../ServicePage.module.css";

export default async function ProfilePage({ searchParams }: {
  searchParams: Promise<{ profile?: string | string[]; return?: string | string[] }>;
}) {
  const user = await account(await headers());
  if (!user) redirect("/?signin=expired");
  if (!user.onboarded) redirect("/");
  const sharing = await photoAccessSettings(user.id);
  const query = await searchParams;
  const returnPath = serviceReturn(query.return);

  return <ServicePage title="Your profile" returnPath={returnPath}>
    <ServiceSection title="Name and photo">
      <ProfilePhoto version={user.has_avatar ? user.avatar_revision : undefined} name={user.display_name} />
      <ProfileForm name={user.display_name} settings status={query.profile} returnPath={returnPath} />
    </ServiceSection>
    <ServiceSection title="Sharing">
      <p>Manage the people linked to your photos and the access you have granted.</p>
      <details className={`profile-sharing ${styles.access}`}>
        <summary>Photo sharing and linked people</summary>
        <PhotoAccessControls initial={sharing} profile={{ id: user.id, name: user.display_name }} />
      </details>
    </ServiceSection>
  </ServicePage>;
}
