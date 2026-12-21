"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

export class WorkspaceError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}

export async function workspaceRequest(project: string, data?: unknown, query = "") {
  const response = await fetch(`/api/projects/${project}/workspace${query}`, data === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new WorkspaceError(result?.message ?? "Could not save. Try again.", result?.code);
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

export function useWorkspaceRefresh(enabled: boolean, project?: string, revision?: number) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    if (!project) {
      const interval = window.setInterval(() => { if (!document.hidden) router.refresh(); }, 4500);
      return () => window.clearInterval(interval);
    }
    let stopped = false, busy = false;
    function interacting() {
      return Boolean(document.querySelector("[data-incoming-photo],.board-memory.lifted,[data-photo-drag-preview]") ||
        document.activeElement?.matches("input,textarea,[contenteditable=true]"));
    }
    const refresh = async () => {
      if (document.hidden || busy || stopped) return;
      busy = true;
      try {
        const result = await workspaceRequest(project, undefined, "?status=1");
        // Keep polling permissions while editing; defer only ordinary content updates.
        if (!stopped && !interacting() && (result.revision !== revision || result.exporting)) router.refresh();
      } catch (error) {
        if (!stopped && error instanceof WorkspaceError && (error.code === "BOOK_NOT_FOUND" || error.code === "SIGN_IN_REQUIRED")) router.refresh();
      }
      finally { busy = false; }
    };
    const interval = window.setInterval(() => void refresh(), 4000);
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    window.addEventListener("online", focus);
    document.addEventListener("visibilitychange", focus);
    return () => {
      stopped = true; window.clearInterval(interval);
      window.removeEventListener("focus", focus); window.removeEventListener("online", focus);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [enabled, router, project, revision]);
}
