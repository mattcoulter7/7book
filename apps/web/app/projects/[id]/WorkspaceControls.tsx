"use client";

import { useWorkspaceRefresh } from "./workspace-client";

export function WorkspaceRefresh({ enabled, project, revision }: { enabled: boolean; project?: string; revision?: number }) {
  useWorkspaceRefresh(enabled, project, revision);
  return null;
}
