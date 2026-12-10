import "./styles.css";
import "@fontsource/titan-one/400.css";
import "@fontsource/dm-sans/400.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { UploadManager } from "./UploadManager";

export const metadata: Metadata = {
  title: "7book",
  description: "Your memories. Seven photos or fewer.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><UploadManager><main>{children}</main></UploadManager></body></html>;
}
