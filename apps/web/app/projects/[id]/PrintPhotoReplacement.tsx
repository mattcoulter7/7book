"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { readReplacement } from "@7book/domain/memories";
import { useBookUploads, useUploadStatus } from "../../UploadManager";
import { workspaceRequest } from "./workspace-client";

export function PrintPhotoReplacement({ asset, project, revision }: { asset: string; project: string; revision: number }) {
  const router = useRouter();
  const uploader = useBookUploads();
  const uploads = useUploadStatus();
  const key = "7book-print-replacement-" + project + "-" + asset;
  const [transfer, setTransfer] = useState("");
  const [candidate, setCandidate] = useState<Awaited<ReturnType<typeof readReplacement>>>();
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState("");
  const upload = uploads.files.find(file => file.transfer === transfer);

  useEffect(() => { setTransfer(sessionStorage.getItem(key) ?? ""); }, [key]);
  useEffect(() => {
    if (!transfer || candidate?.state === "failed") return;
    let canceled = false;
    const check = async () => {
      try {
        const value = await workspaceRequest(project, undefined, "?replacement=" + transfer);
        if (!canceled) setCandidate(value);
      } catch {}
    };
    void check();
    const timer = window.setInterval(check, 3000);
    return () => { canceled = true; window.clearInterval(timer); };
  }, [project, transfer, candidate?.state]);

  async function choose(file: File) {
    if (saving) return;
    setSaving(true);
    setIssue("");
    try {
      const { library } = await workspaceRequest(project, { type: "preparePrintReplacement" });
      const next = crypto.randomUUID();
      uploader(library).addFile({ name: file.name, data: file, type: file.type, source: "Print review",
        meta: { transfer: next, batch: next } });
      sessionStorage.setItem(key, next);
      setCandidate(undefined);
      setTransfer(next);
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not start the photo upload.");
    } finally { setSaving(false); }
  }

  async function replace() {
    setIssue("");
    setSaving(true);
    try {
      await workspaceRequest(project, { type: "replacePhoto", input: { revision, transfer, asset } });
      sessionStorage.removeItem(key);
      setTransfer("");
      setCandidate(undefined);
      router.refresh();
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "Could not replace the photo.");
    } finally { setSaving(false); }
  }

  return <details className="print-replacement">
    <summary>Upload a higher-resolution version</summary>
    <input type="file" aria-label="Upload a higher-resolution version" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
      disabled={saving || Boolean(upload && !upload.failed)} onChange={event => {
        const file = event.target.files?.[0];
        if (file) void choose(file);
      }} />
    {transfer && candidate?.state !== "ready" && <small role="status">{upload?.failed || candidate?.state === "failed"
      ? "This upload could not finish. Choose a photo and try again."
      : candidate?.batch ? <Link href={"/reports?batch=" + candidate.batch}>Review processing for the new photo</Link>
      : upload ? "Uploading the new photo..." : "Preparing the new photo..."}</small>}
    {candidate?.state === "ready" && <div className="photo-actions">
      <img className="replacement-thumbnail" src={`/api/photos/${candidate.id}/thumbnail`} alt="New photo" />
      <button type="button" disabled={saving} onClick={() => void replace()}>Replace photo in book</button>
      <Link href={`/photos?photo=${candidate.id}`}>Check its place and day</Link>
    </div>}
    {issue && <p role="alert">{issue}</p>}
  </details>;
}
