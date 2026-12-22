"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import Uppy from "@uppy/core";
import { RateLimitedQueue } from "@uppy/core/utils";
import Tus, { type TusBody } from "@uppy/tus";
import { maxArchiveBytes } from "@7book/contracts/photos";

type UploadMeta = { name?: string; batch?: string; relativePath?: string; transfer?: string; contextScope?: string; contextTarget?: string; contextActivity?: string; bookIntent?: string; expectedFiles?: string; selectionOrder?: string };
type Uploader = Uppy<UploadMeta, TusBody>;
type ActiveUpload = { id: string; transfer?: string; project: string; name: string; batch?: string;
  started: number | null; failed: boolean; remove: () => void; cancel: () => Promise<unknown> };
export type UploadSummary = { count: number; failed: number; bytes: number; total: number; files: ActiveUpload[]; bytesPerSecond: number };

const UploadContext = createContext<((project: string) => Uploader) | null>(null);
const emptyUploads: UploadSummary = { count: 0, failed: 0, bytes: 0, total: 0, files: [], bytesPerSecond: 0 };
const UploadStatus = createContext(emptyUploads);

export async function stopActivity(target: import("@7book/domain/cancel-activity").ActivityTarget) {
  const response = await fetch("/api/activity", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(target) });
  if (!response.ok) throw new Error("Could not cancel. Try again from Activity.");
  return await response.json() as { canceled: boolean };
}

export function UploadManager({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState(emptyUploads);
  const [{ forBook, update }] = useState(() => {
    const uploaders = new Map<string, Uploader>();
    const serverTransfers = new WeakMap<Uploader, Map<string, string>>();
    const requests = new RateLimitedQueue(3);
    const samples = new Map<string, { bytes: number; time: number }[]>();
    const update = () => {
      const files = [...uploaders].flatMap(([project, uploader]) => uploader.getFiles().filter((file) => !file.progress.uploadComplete).map((file) => {
        const transfer = serverTransfers.get(uploader)?.get(file.id) ?? file.meta.transfer;
        const remove = () => uploader.removeFile(file.id);
        return { ...file, transfer, project, batch: file.meta.batch, started: file.progress.uploadStarted ?? null, failed: Boolean(file.error), remove, cancel: async () => {
          if (project === "context" && file.meta.batch) {
            const response = await fetch("/api/place-details", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "cancel", receipt: file.meta.batch }) });
            if (!response.ok) throw new Error("Could not cancel these place details.");
            for (const item of uploader.getFiles()) if (item.meta.batch === file.meta.batch) uploader.removeFile(item.id);
            return response.json();
          }
          const result = transfer ? await stopActivity({ project, upload: transfer }) : undefined;
          remove();
          return result;
        } };
      }));
      const transferring = files.filter((file) => !file.failed);
      const now = performance.now();
      const active = new Set<string>();
      let bytesPerSecond = 0;
      for (const file of transferring) {
        if (!file.started) continue;
        const key = file.project + ":" + file.id;
        active.add(key);
        const history = samples.get(key)?.filter((sample) => now - sample.time <= 5000) ?? [];
        const first = history[0], last = history.at(-1);
        if (first && last && last.time - first.time >= 250 && now - last.time < 2500) {
          bytesPerSecond += Math.max(0, (last.bytes - first.bytes) * 1000 / (last.time - first.time));
        }
        samples.set(key, history);
      }
      for (const key of samples.keys()) if (!active.has(key)) samples.delete(key);
      setStatus({ count: files.length, failed: files.length - transferring.length,
        bytes: transferring.reduce((sum, file) => sum + Number(file.progress.bytesUploaded || 0), 0),
        total: transferring.reduce((sum, file) => sum + Number(file.progress.bytesTotal || file.size || 0), 0), files, bytesPerSecond });
    };
    const forBook = (project: string) => {
      const existing = uploaders.get(project);
      if (existing) return existing;
      const transfers = new Map<string, string>();
      const uploader = new Uppy<UploadMeta, TusBody>({
        id: `7book-${project}`, autoProceed: true,
        restrictions: { maxFileSize: maxArchiveBytes, minFileSize: 1 },
      }).use(Tus, {
        endpoint: `/api/uploads/${project}`,
        chunkSize: 4 * 1024 * 1024,
        rateLimitedQueue: requests,
        allowedMetaFields: ["name", "batch", "relativePath", "transfer", "contextScope", "contextTarget", "contextActivity", "bookIntent", "expectedFiles", "selectionOrder"],
        onBeforeRequest(request, file) {
          const transfer = /\/api\/uploads\/(?:context|[a-f0-9-]{36})\/([a-f0-9-]{36})$/iu.exec(request.getURL())?.[1];
          if (transfer && transfers.get(file.id) !== transfer) {
            transfers.set(file.id, transfer);
            update();
          }
        },
        removeFingerprintOnSuccess: true,
      });
      uploader.on("complete", ({ successful }) => {
        for (const file of successful ?? []) uploader.removeFile(file.id);
        if (successful?.length) window.dispatchEvent(new Event("7book-transfer-finished"));
      });
      uploader.on("upload-progress", (file, progress) => {
        if (!file) return;
        const key = project + ":" + file.id;
        const time = performance.now();
        const bytes = Number(progress.bytesUploaded);
        const previous = samples.get(key) ?? [];
        const last = previous.at(-1);
        const recent = last && bytes >= last.bytes ? previous.filter((sample) => time - sample.time <= 5000) : [];
        if (recent.at(-1)?.bytes !== bytes) recent.push({ bytes, time });
        samples.set(key, recent);
        update();
      });
      uploader.on("file-removed", (file) => transfers.delete(file.id));
      serverTransfers.set(uploader, transfers);
      uploaders.set(project, uploader);
      uploader.on("state-update", update);
      return uploader;
    };
    return { forBook, update };
  });
  useEffect(() => {
    if (!status.count) return;
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [status.count, update]);

  return <UploadContext.Provider value={forBook}><UploadStatus.Provider value={status}>{children}</UploadStatus.Provider></UploadContext.Provider>;
}

export function useUploadStatus() { return useContext(UploadStatus); }

export function useBookUploads() {
  const forBook = useContext(UploadContext);
  if (!forBook) throw new Error("Missing upload manager");
  return forBook;
}
