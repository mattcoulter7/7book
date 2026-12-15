"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function RefreshWhilePending({ pending, timeout = 60_000 }: { pending: boolean; timeout?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => router.refresh(), 3500);
    const stop = timeout > 0 ? window.setTimeout(() => window.clearInterval(timer), timeout) : undefined;
    return () => { window.clearInterval(timer); window.clearTimeout(stop); };
  }, [pending, router, timeout]);
  return null;
}
