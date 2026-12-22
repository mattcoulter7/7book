"use client";

import { createAuthClient } from "better-auth/react";
import { useState } from "react";

const auth = createAuthClient();

export function SignOut() {
  const [status, setStatus] = useState<"ready" | "pending" | "failed">("ready");
  return <div className="signout">
    <button className="quiet" disabled={status === "pending"} onClick={async () => {
      setStatus("pending");
      try {
        const { error } = await auth.signOut();
        if (error) throw error;
        for (const key of Object.keys(sessionStorage)) {
          if (key.startsWith("7book-gallery-return:") || key.startsWith("7book-crop:") || key.startsWith("7book-proof-tab:") || key === "7book-account-return") sessionStorage.removeItem(key);
        }
        for (const key of Object.keys(localStorage)) if (key.startsWith("7book-resume:")) localStorage.removeItem(key);
        window.location.assign("/");
      } catch {
        setStatus("failed");
      }
    }}>{status === "pending" ? "Signing out…" : "Sign out"}</button>
    {status === "failed" && <p role="alert">Couldn’t sign out. Try again.</p>}
  </div>;
}
