import "./styles.css";
import "@fontsource/fraunces/600.css";
import "@fontsource/dm-sans/400.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "7book",
  description: "Your memories. Seven photos or fewer.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><main>{children}</main></body></html>;
}
