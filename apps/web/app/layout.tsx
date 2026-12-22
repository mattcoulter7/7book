import "./styles.css";
import "@fontsource/titan-one/400.css";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/dm-sans/800.css";
import "@fontsource/fraunces/700.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { UploadManager } from "./UploadManager";
import { headers } from "next/headers";
import { account } from "@7book/domain/auth";
import { AppShell } from "./AppShell";
import appPackage from "../../../package.json";
import { hosted } from "@7book/domain/credits";

export const metadata: Metadata = {
  description: "Your memories. Your photo book.",
};

export default async function Layout({ children }: { children: ReactNode }) {
  const user = await account(await headers());
  // The application has one title. Keep it in the retained layout so route
  // refreshes cannot temporarily remove it while Next streams metadata.
  return <html lang="en"><head><title>7book</title></head><body><UploadManager><main className={user?.onboarded ? "book-workspace" : undefined}>{user?.onboarded
    ? <AppShell name={user.display_name} avatar={user.has_avatar ? user.avatar_revision : undefined}
      version={appPackage.version} hosted={hosted} external={process.env.AI_PRIVACY_MODE === "external"}>{children}</AppShell>
    : children}</main></UploadManager></body></html>;
}
