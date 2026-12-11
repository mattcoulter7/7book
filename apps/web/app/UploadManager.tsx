"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Uppy from "@uppy/core";
import { RateLimitedQueue } from "@uppy/core/utils";
import Tus, { type TusBody } from "@uppy/tus";
import { maxArchiveBytes } from "@7book/contracts/photos";

type UploadMeta = { name?: string; batch?: string; relativePath?: string; transfer?: string };
type Uploader = Uppy<UploadMeta, TusBody>;
type ActiveUpload = { id: string; transfer?: string; project: string; name: string; batch?: string;
  started: number | null; failed: boolean; remove: () => void; cancel: () => Promise<unknown> };
export type UploadSummary = { count: number; failed: number; bytes: number; total: number; files: ActiveUpload[] };

const UploadContext = createContext<((project: string) => Uploader) | null>(null);
const emptyUploads: UploadSummary = { count: 0, failed: 0, bytes: 0, total: 0, files: [] };
const UploadStatus = createContext(emptyUploads);

export async function stopActivity(target: { asset: string } | { project: string; upload: string } | { project: string; batch: string }) {
  const response = await fetch("/api/activity", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(target) });
  if (!response.ok) throw new Error("Could not cancel. Try again from Activity.");
  return await response.json() as { canceled: boolean };
}

export function UploadManager({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState(emptyUploads);
  const [forBook] = useState(() => {
    const uploaders = new Map<string, Uploader>();
    const serverTransfers = new WeakMap<Uploader, Map<string, string>>();
    const requests = new RateLimitedQueue(3);
    const update = () => {
      const files = [...uploaders].flatMap(([project, uploader]) => uploader.getFiles().filter((file) => !file.progress.uploadComplete).map((file) => {
        const transfer = serverTransfers.get(uploader)?.get(file.id) ?? file.meta.transfer;
        const remove = () => uploader.removeFile(file.id);
        return { ...file, transfer, project, batch: file.meta.batch, started: file.progress.uploadStarted ?? null, failed: Boolean(file.error), remove, cancel: async () => {
          const result = transfer ? await stopActivity({ project, upload: transfer }) : undefined;
          remove();
          return result;
        } };
      }));
      const transferring = files.filter((file) => !file.failed);
      setStatus({ count: files.length, failed: files.length - transferring.length,
        bytes: transferring.reduce((sum, file) => sum + Number(file.progress.bytesUploaded || 0), 0),
        total: transferring.reduce((sum, file) => sum + Number(file.progress.bytesTotal || file.size || 0), 0), files });
    };
    return (project: string) => {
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
        allowedMetaFields: ["name", "batch", "relativePath", "transfer"],
        onBeforeRequest(request, file) {
          const transfer = /\/api\/uploads\/[a-f0-9-]{36}\/([a-f0-9-]{36})$/iu.exec(request.getURL())?.[1];
          if (transfer && transfers.get(file.id) !== transfer) {
            transfers.set(file.id, transfer);
            update();
          }
        },
        removeFingerprintOnSuccess: true,
      });
      uploader.on("complete", ({ successful }) => {
        for (const file of successful ?? []) uploader.removeFile(file.id);
      });
      uploader.on("file-removed", (file) => transfers.delete(file.id));
      serverTransfers.set(uploader, transfers);
      uploaders.set(project, uploader);
      uploader.on("state-update", update);
      return uploader;
    };
  });

  return <UploadContext.Provider value={forBook}><UploadStatus.Provider value={status}>{children}</UploadStatus.Provider></UploadContext.Provider>;
}

export function useUploadStatus() { return useContext(UploadStatus); }

export function useBookUploads() {
  const forBook = useContext(UploadContext);
  if (!forBook) throw new Error("Missing upload manager");
  return forBook;
}
