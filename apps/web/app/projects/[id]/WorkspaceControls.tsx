"use client";

import { useState } from "react";
import { TimezoneSelect } from "../../TimezoneSelect";
import { useWorkspace, useWorkspaceRefresh, workspaceRequest } from "./workspace-client";

export function WorkspaceRefresh({ enabled }: { enabled: boolean }) {
  useWorkspaceRefresh(enabled);
  return null;
}

export function ProjectTimezone({ project, timezone }: { project: string; timezone: string }) {
  const [selected, setSelected] = useState(timezone);
  const [preview, setPreview] = useState<{ revision: number; affected: number; confirmed: number } | null>(null);
  const [message, setMessage] = useState("");
  const { busy, error, mutate } = useWorkspace(project);
  return <details className="timezone-settings">
    <summary>Photo timezone <strong>{timezone}</strong></summary>
    <div className="form-stack">
      <TimezoneSelect value={timezone} onChange={(zone) => { setSelected(zone); setPreview(null); setMessage(""); }} />
      <p>Applies to camera timestamps without an offset.</p>
      <button type="button" className="quiet" disabled={!selected || busy} onClick={async () => {
        try { setPreview(await workspaceRequest(project, undefined, "?timezone=" + encodeURIComponent(selected))); setMessage(""); }
        catch (error) { setMessage(error instanceof Error ? error.message : "Could not preview the change."); }
      }}>Preview timezone change</button>
      {preview && <div className="form-stack">
        <p>{preview.affected} timestamps would change. {preview.affected - preview.confirmed} photos will be checked for grouping and {preview.confirmed} confirmed assignments will be kept.</p>
        <button type="button" disabled={busy} onClick={() => void mutate({ type: "library",
          input: { op: "timezone", timezone: selected, revision: preview.revision },
        }, () => { setPreview(null); setMessage("Timezone saved."); })}>Confirm timezone</button>
      </div>}
      {(error || message) && <p role={error ? "alert" : "status"}>{error || message}</p>}
    </div>
  </details>;
}
