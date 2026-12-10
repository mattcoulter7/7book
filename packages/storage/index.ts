import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, link, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable } from "node:stream";

export const storageRoot = resolve(process.env.STORAGE_ROOT ?? ".local/storage");

export function storagePath(key: string) {
  const path = resolve(storageRoot, key);
  if (!/^[a-z0-9_./-]+$/i.test(key) || !path.startsWith(storageRoot + sep)) throw new Error("Invalid storage key");
  return path;
}

export async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function immutableOriginal(owner: string, stagingPath: string) {
  const sha = await checksum(stagingPath);
  const key = "originals/" + owner + "/" + sha;
  const target = storagePath(key);
  await mkdir(dirname(target), { recursive: true, mode: 0o750 });
  try {
    await link(stagingPath, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return { sha, key };
}

export async function temporaryDirectory(prefix: string) {
  const id = randomUUID();
  const path = storagePath(prefix + "/tmp-" + id);
  await mkdir(path, { recursive: true, mode: 0o750 });
  return {
    path,
    publish: (key: string) => rename(path, storagePath(key)),
    remove: () => rm(path, { recursive: true, force: true }),
  };
}

export async function fileResponse(key: string, mime: string, name?: string, privateCache = false) {
  const path = storagePath(key);
  const info = await stat(path);
  const headers = new Headers({
    "content-type": mime,
    "content-length": String(info.size),
    "cache-control": privateCache ? "private, max-age=300" : "private, no-store",
    "x-content-type-options": "nosniff",
  });
  if (name) headers.set("content-disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, "%27"));
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers });
}
