"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export async function workspaceRequest(project: string, data?: unknown, query = "") {
  const response = await fetch(`/api/projects/${project}/workspace${query}`, data === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message ?? "Could not save. Try again.");
  return result;
}

export function useWorkspace(project: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function mutate(data: unknown, after?: (result: Record<string, string>) => void | Promise<void>) {
    setBusy(true);
    setError("");
    try {
      const result = await workspaceRequest(project, data);
      await after?.(result);
      router.refresh();
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save. Try again.");
      return false;
    } finally { setBusy(false); }
  }
  return { busy, error, mutate };
}

export function useWorkspaceRefresh(enabled: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const interval = window.setInterval(() => { if (!document.hidden) router.refresh(); }, 4500);
    return () => window.clearInterval(interval);
  }, [enabled, router]);
}
