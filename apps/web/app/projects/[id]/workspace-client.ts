"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

export class WorkspaceError extends Error {
  constructor(message: string, public code?: string) { super(message); }
}

export const bookRevisionEvent = "7book-book-revision";
export type BookRevisionNotice = { project: string; revision: number; actor?: string } | { project: string; titleSaving: boolean };
export function publishBookRevision(notice: BookRevisionNotice) {
  window.dispatchEvent(new CustomEvent(bookRevisionEvent, { detail: notice }));
}

export async function workspaceRequest(project: string, data?: unknown, query = "", signal?: AbortSignal) {
  const response = await fetch(`/api/projects/${project}/workspace${query}`, data === undefined
    ? { cache: "no-store", signal }
    : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data), signal });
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

export function useWorkspaceRefresh(enabled: boolean, project?: string, revision?: number, exporting = false) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    if (!enabled) return;
    if (!project) {
      const interval = window.setInterval(() => { if (!document.hidden) router.refresh(); }, 4500);
      return () => window.clearInterval(interval);
    }
    let stopped = false, busy = false, leaving = false, activeAt = 0, lastExporting = exporting;
    const touch = () => { activeAt = performance.now(); };
    const hide = () => { leaving = true; };
    const show = () => { leaving = false; };
    function interacting() {
      return Boolean(leaving || performance.now() - activeAt < 1000 || document.querySelector("[data-incoming-photo],.board-memory.lifted,[data-photo-drag-preview],[data-proof-editing]") ||
        document.activeElement?.matches("input,textarea,[contenteditable=true]"));
    }
    const refresh = async () => {
      if (document.hidden || busy || stopped || leaving) return;
      busy = true;
      try {
        const result = await workspaceRequest(project, undefined, "?status=1");
        // Keep polling permissions while editing; defer only ordinary content updates.
        if (!stopped && !interacting() && (Number(result.revision) > (revision ?? 0) || result.exporting || lastExporting === true && !result.exporting)) {
          lastExporting = Boolean(result.exporting); router.refresh();
        } else if (result.exporting) lastExporting = true;
      } catch (error) {
        if (!stopped && !leaving && error instanceof WorkspaceError && (error.code === "BOOK_NOT_FOUND" || error.code === "SIGN_IN_REQUIRED")) router.refresh();
      }
      finally { busy = false; }
    };
    const interval = window.setInterval(() => void refresh(), 4000);
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    window.addEventListener("online", focus);
    document.addEventListener("visibilitychange", focus);
    document.addEventListener("pointerdown", touch, true);
    document.addEventListener("keydown", touch, true);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      stopped = true; window.clearInterval(interval);
      window.removeEventListener("focus", focus); window.removeEventListener("online", focus);
      document.removeEventListener("visibilitychange", focus);
      document.removeEventListener("pointerdown", touch, true);
      document.removeEventListener("keydown", touch, true);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [enabled, router, project, revision, pathname, search, exporting]);
}
