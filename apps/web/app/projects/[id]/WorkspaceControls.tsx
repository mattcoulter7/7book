"use client";

import { useWorkspaceRefresh } from "./workspace-client";
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function WorkspaceRefresh({ enabled, project, revision, exporting }: { enabled: boolean; project?: string; revision?: number; exporting?: boolean }) {
  useWorkspaceRefresh(enabled, project, revision, exporting);
  useEffect(() => { if (project) void fetch(`/api/projects/${project}/opened`, { method: "POST" }).catch(() => {}); }, [project]);
  const path = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    if (!project || path !== `/projects/${project}` || !search.get("view")) return;
    const query = new URLSearchParams();
    for (const key of ["view", "page", "memory", "photo", "place", "day", "role", "side", "zoom"]) {
      const value = search.get(key); if (value) query.set(key, value);
    }
    try { localStorage.setItem(`7book-resume:${project}`, `${path}?${query}`); } catch {}
  }, [project, path, search]);
  return null;
}
