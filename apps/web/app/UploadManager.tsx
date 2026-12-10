"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Uppy from "@uppy/core";
import { RateLimitedQueue } from "@uppy/core/utils";
import Tus, { type TusBody } from "@uppy/tus";
import { maxPhotoBytes } from "@7book/contracts/photos";

type UploadMeta = { name?: string; batch?: string; relativePath?: string };
type Uploader = Uppy<UploadMeta, TusBody>;

const UploadContext = createContext<((project: string) => Uploader) | null>(null);
const UploadStatus = createContext({ count: 0, failed: 0, bytes: 0, total: 0 });

export function UploadManager({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState({ count: 0, failed: 0, bytes: 0, total: 0 });
  const [forBook] = useState(() => {
    const uploaders = new Map<string, Uploader>();
    const requests = new RateLimitedQueue(3);
    const update = () => {
      const files = [...uploaders.values()].flatMap((uploader) => uploader.getFiles()).filter((file) => !file.progress.uploadComplete);
      setStatus({ count: files.length, failed: files.filter((file) => file.error).length,
        bytes: files.reduce((sum, file) => sum + Number(file.progress.bytesUploaded || 0), 0),
        total: files.reduce((sum, file) => sum + Number(file.progress.bytesTotal || file.size || 0), 0) });
    };
    return (project: string) => {
      const existing = uploaders.get(project);
      if (existing) return existing;
      const uploader = new Uppy<UploadMeta, TusBody>({
        id: `7book-${project}`, autoProceed: true,
        restrictions: { maxFileSize: maxPhotoBytes, minFileSize: 1 },
      }).use(Tus, {
        endpoint: `/api/uploads/${project}`,
        chunkSize: 4 * 1024 * 1024,
        rateLimitedQueue: requests,
        allowedMetaFields: ["name", "batch", "relativePath"],
        removeFingerprintOnSuccess: true,
      });
      uploader.on("complete", ({ successful }) => {
        for (const file of successful ?? []) uploader.removeFile(file.id);
      });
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
