import "./styles.css";
import "@fontsource/titan-one/400.css";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource/dm-sans/800.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { UploadManager } from "./UploadManager";
import { headers } from "next/headers";
import { account } from "@7book/domain/auth";
import { AppShell } from "./AppShell";
import appPackage from "../../../package.json";
import { hosted } from "@7book/domain/credits";
import { v2Owner } from "@7book/domain/photo-placement";
import { v22UxEnabled, v23UxEnabled } from "@7book/domain/ux-version";
import { pool } from "@7book/db";
import { contextEnabled } from "@7book/domain/context-types";

export const metadata: Metadata = {
  title: "7book",
  description: "Your memories. Your photo book.",
};

export default async function Layout({ children }: { children: ReactNode }) {
  const user = await account(await headers());
  const modern = Boolean(user?.onboarded && (v22UxEnabled(user.id) && await v2Owner(pool, user.id) ||
    (await pool.query<{ owner: string }>(`SELECT DISTINCT p.owner FROM project_share s JOIN project p ON p.id=s.project
      WHERE s.viewer=$1 AND p.pipeline_version=2 AND p.archived_at IS NULL AND NOT p.conversion_draft`, [user.id])).rows.some(({ owner }) => v22UxEnabled(owner))));
  const prototype = v23UxEnabled();
  const placeDetails = Boolean(user?.onboarded && contextEnabled() && await v2Owner(pool,user.id));
  return <html lang="en"><body><UploadManager><main className={prototype && user?.onboarded ? "v23-experience" : undefined}>{user?.onboarded
    ? <AppShell name={user.display_name} avatar={user.has_avatar ? user.avatar_revision : undefined}
      version={appPackage.version} hosted={hosted} modern={modern} prototype={prototype} placeDetails={placeDetails} external={process.env.AI_PRIVACY_MODE === "external"}>{children}</AppShell>
    : children}</main></UploadManager></body></html>;
}
