import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { account } from "@7book/domain/auth";
import { notificationSnapshot } from "@7book/domain/notifications";
import { NotificationFeed } from "./NotificationFeed";

export default async function Notifications() {
  const user = await account(await headers());
  if (!user?.onboarded) redirect("/");
  const snapshot = await notificationSnapshot(user.id);
  const latest = snapshot.latest.map((item) => ({
    ...item, createdAt: item.createdAt.toISOString(), readAt: item.readAt?.toISOString() ?? null,
  }));
  return <section className="panel dashboard service-page"><h1>Notifications</h1>
    <NotificationFeed initial={{ ...snapshot, latest }} timezone={user.timezone} />
  </section>;
}
