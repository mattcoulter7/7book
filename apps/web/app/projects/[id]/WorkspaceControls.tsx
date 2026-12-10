"use client";

import { useWorkspaceRefresh } from "./workspace-client";

export function WorkspaceRefresh({ enabled }: { enabled: boolean }) {
  useWorkspaceRefresh(enabled);
  return null;
}
