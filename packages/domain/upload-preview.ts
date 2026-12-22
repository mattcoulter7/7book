import { open, lstat } from "node:fs/promises";
import { Readable } from "node:stream";
import { hasPhotoExtension, maxPhotoBytes } from "@7book/contracts/photos";
import { pool } from "@7book/db";
import { storagePath } from "@7book/storage";
import { photoStaging } from "./photo-ingestion";

const maximumPreviewBytes = 256 * 1024;

async function stagedPhoto(owner: string, project: string, batch: string, upload: string) {
  const { rows: [file] } = await pool.query<{ name: string; bytes: string }>(`SELECT u.name,u.bytes FROM upload_session u
    JOIN import_batch b ON b.id=u.batch AND b.owner=u.owner AND b.project=u.project
    JOIN app_profile actor ON actor.id=u.owner AND actor.enabled AND actor.onboarded
    JOIN project source ON source.id=b.project AND source.owner=b.owner
    JOIN project target ON target.id=$2 AND target.owner=b.owner
    WHERE u.id=$4 AND u.owner=$1 AND u.batch=$3 AND u.state='staged'
      AND u.review_required AND u.approval IS NULL AND cardinality(u.photo_hashes)=1
      AND b.canceled_at IS NULL AND source.archived_at IS NULL AND NOT source.historical_archive AND NOT source.conversion_draft
      AND target.archived_at IS NULL AND NOT target.historical_archive AND NOT target.conversion_draft
      AND (b.project=target.id OR EXISTS(SELECT 1 FROM project_source_batch s
        WHERE s.project=target.id AND s.owner=b.owner AND s.batch=b.id)
        OR EXISTS(SELECT 1 FROM book_import_intent i WHERE i.owner=b.owner AND i.request_key=b.book_intent AND i.project=target.id))`,
  [owner, project, batch, upload]);
  const bytes = Number(file?.bytes);
  return file && hasPhotoExtension(file.name) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= maxPhotoBytes ? bytes : null;
}

/** A temporary owner-only picture of a completed, staged direct photo. The source
 * never leaves the existing private image service or enters the assessment queue. */
export async function stagedUploadPreview(owner: string, project: string, batch: string, upload: string, signal?: AbortSignal) {
  const expectedBytes = await stagedPhoto(owner, project, batch, upload);
  if (expectedBytes === null) return null;
  const path = storagePath(`${photoStaging}/${upload}`);
  const entry = await lstat(path).catch(() => null);
  if (!entry?.isFile() || entry.size !== expectedBytes) return null;
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== expectedBytes || stat.dev !== entry.dev || stat.ino !== entry.ino) return null;
    const body = Readable.toWeb(handle.createReadStream()) as ReadableStream;
    const deadline = AbortSignal.timeout(30_000);
    const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/staged-preview", {
      method: "POST", body, duplex: "half", headers: { "Content-Type": "application/octet-stream", "Content-Length": String(expectedBytes) },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline, cache: "no-store",
    } as RequestInit);
    const length = Number(response.headers.get("content-length"));
    if (!response.ok || response.headers.get("content-type") !== "image/jpeg" || length <= 0 || length > maximumPreviewBytes) {
      await response.body?.cancel();
      return null;
    }
    const image = await response.arrayBuffer();
    if (image.byteLength !== length || await stagedPhoto(owner, project, batch, upload) !== expectedBytes) return null;
    return image;
  } catch {
    // Approval, cancellation, missing bytes or an unavailable decoder may race
    // this optional thumbnail. The receipt and original upload remain intact.
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}
