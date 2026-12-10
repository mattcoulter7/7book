"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Uppy from "@uppy/core";
import { RateLimitedQueue } from "@uppy/core/utils";
import Tus, { type TusBody } from "@uppy/tus";
import { maxPhotoBytes } from "@7book/contracts/photos";

type UploadMeta = { name?: string; batch?: string; relativePath?: string };
type Uploader = Uppy<UploadMeta, TusBody>;

const UploadContext = createContext<((project: string) => Uploader) | null>(null);

export function UploadManager({ children }: { children: ReactNode }) {
  const [forBook] = useState(() => {
    const uploaders = new Map<string, Uploader>();
    const requests = new RateLimitedQueue(3);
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
      return uploader;
    };
  });

  return <UploadContext.Provider value={forBook}>{children}</UploadContext.Provider>;
}

export function useBookUploads() {
  const forBook = useContext(UploadContext);
  if (!forBook) throw new Error("Missing upload manager");
  return forBook;
}
