import "./styles.css";
import "maplibre-gl/dist/maplibre-gl.css";
import "@fontsource/titan-one/400.css";
import "@fontsource/dm-sans/400.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { UploadManager } from "./UploadManager";
import { headers } from "next/headers";
import { account } from "@7book/domain/auth";
import { AppShell } from "./AppShell";
import { hosted } from "@7book/domain/credits";

export const metadata: Metadata = {
  title: "7book",
  description: "Your memories. Seven photos or fewer.",
};

export default async function Layout({ children }: { children: ReactNode }) {
  const user = await account(await headers());
  return <html lang="en"><body><UploadManager><main>{user?.onboarded
    ? <AppShell name={user.display_name} hosted={hosted} external={process.env.AI_PRIVACY_MODE === "external"}>{children}</AppShell>
    : children}</main></UploadManager></body></html>;
}
