import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, link, rename, rm, stat, readdir, open } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DeleteObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, ListObjectVersionsCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export const storageRoot = resolve(process.env.STORAGE_ROOT ?? ".local/storage");
export function storagePath(key: string) {
  const path = resolve(storageRoot, key);
  if (!/^[a-z0-9_./-]+$/i.test(key) || key.split("/").some((part) => part === ".." || part === ".") ||
      !path.startsWith(storageRoot + sep)) throw new Error("Invalid storage key");
  return path;
}

type Range = { start: number; end: number };
type ObjectInfo = { bytes: number; sha256?: string };
interface BlobStore {
  head(key: string): Promise<ObjectInfo | null>;
  read(key: string, range?: Range): Promise<Readable>;
  put(key: string, path: string, info: ObjectInfo, immutable?: boolean): Promise<void>;
  deletePrefix(key: string): Promise<void>;
}

const missing = (error: unknown) => Boolean(error && typeof error === "object" &&
  (("code" in error && error.code === "ENOENT") ||
   ("$metadata" in error && (error.$metadata as { httpStatusCode?: number })?.httpStatusCode === 404)));

const local: BlobStore = {
  async head(key) { try { return { bytes: (await stat(storagePath(key))).size }; } catch (error) { if (missing(error)) return null; throw error; } },
  async read(key, range) {
    const path = storagePath(key);
    const handle = await open(path, "r");
    return handle.createReadStream(range);
  },
  async put(key, path, info, immutable) {
    const target = storagePath(key);
    await mkdir(dirname(target), { recursive: true, mode: 0o750 });
    if (immutable) {
      try { await link(path, target); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if ((await stat(target)).size !== info.bytes || (info.sha256 && await checksum(target) !== info.sha256)) throw new Error("Original checksum mismatch");
      }
      return;
    }
    const partial = target + "." + randomUUID();
    try {
      await pipeline(createReadStream(path), createWriteStream(partial, { flags: "wx", mode: 0o640 }));
      await rename(partial, target);
    } finally { await rm(partial, { force: true }); }
  },
  async deletePrefix(key) { await rm(storagePath(key), { recursive: true, force: true }); },
};

const remoteMode = process.env.BLOB_BACKEND === "s3";
const bucket = process.env.BLOB_BUCKET ?? "7book";
const client = remoteMode ? new S3Client({ region: process.env.AWS_REGION ?? "us-east-1",
  endpoint: process.env.BLOB_ENDPOINT || undefined, forcePathStyle: process.env.BLOB_PATH_STYLE !== "0",
}) : null;

const remote: BlobStore = {
  async head(key) {
    storagePath(key);
    try {
      const result = await client!.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return { bytes: result.ContentLength ?? 0, sha256: result.Metadata?.sha256 };
    } catch (error) { if (missing(error)) return null; throw error; }
  },
  async read(key, range) {
    storagePath(key);
    const result = await client!.send(new GetObjectCommand({ Bucket: bucket, Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }));
    if (!(result.Body instanceof Readable)) throw new Error("Blob stream was unavailable");
    return result.Body;
  },
  async put(key, path, info, immutable) {
    storagePath(key);
    const expected = info.sha256 ?? await checksum(path);
    try {
      await client!.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: createReadStream(path), ContentLength: info.bytes,
        Metadata: { sha256: expected }, ChecksumSHA256: Buffer.from(expected, "hex").toString("base64"),
        IfNoneMatch: immutable ? "*" : undefined }));
    } catch (error) {
      const code = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      if (!immutable || code !== 412) throw error;
    }
    const saved = await remote.head(key);
    if (!saved || saved.sha256 !== expected || saved.bytes !== info.bytes) throw new Error("S3 object verification failed");
  },
  async deletePrefix(key) {
    storagePath(key);
    let token: string | undefined;
    do {
      const result = await client!.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: key + "/", ContinuationToken: token }));
      const objects = (result.Contents ?? []).map(({ Key }) => ({ Key }));
      if (objects.length) await client!.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects } }));
      token = result.NextContinuationToken;
    } while (token);
  },
};

const target = remoteMode ? remote : local;
async function locate(key: string) {
  const info = await target.head(key);
  if (info) return { store: target, info };
  if (remoteMode && process.env.BLOB_LEGACY_READ !== "0") {
    const old = await local.head(key);
    if (old) return { store: local, info: old };
  }
  return null;
}

export async function checksum(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function immutableOriginal(owner: string, stagingPath: string, knownChecksum?: string) {
  const sha = knownChecksum ?? await checksum(stagingPath);
  const key = "originals/" + owner + "/" + sha;
  await target.put(key, stagingPath, { bytes: (await stat(stagingPath)).size, sha256: sha }, true);
  return { sha, key };
}

export async function purgePrivateObject(key: string) {
  const path = storagePath(key);
  if (client) {
    const versions: { Key: string; VersionId?: string }[] = [];
    let keyMarker: string | undefined;
    let versionMarker: string | undefined;
    do {
      const page = await client.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: key,
        KeyMarker: keyMarker, VersionIdMarker: versionMarker }));
      for (const item of [...page.Versions ?? [], ...page.DeleteMarkers ?? []]) {
        if (item.Key === key) versions.push({ Key: key, VersionId: item.VersionId });
      }
      keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      versionMarker = page.NextVersionIdMarker;
    } while (keyMarker);
    for (let index = 0; index < versions.length; index += 1000) {
      const result = await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: versions.slice(index, index + 1000) } }));
      if (result.Errors?.length) throw new Error("A private object version could not be deleted.");
    }
    if (!versions.length && await remote.head(key)) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
  await rm(path, { force: true });
}

export async function headBlob(key: string) { return (await locate(key))?.info ?? null; }
export async function readBlob(key: string) {
  const object = await locate(key);
  if (!object) throw Object.assign(new Error("File missing"), { code: "ENOENT" });
  return object.store.read(key);
}
export async function deleteBlobPrefix(key: string) { await target.deletePrefix(key); }

export async function checkpointObject(key: string, path: string) {
  storagePath(key);
  if (!client) throw new Error("Select S3 before creating an object checkpoint.");
  let version: string | null = null;
  let source: Readable;
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!(result.Body instanceof Readable)) throw new Error("Object stream was unavailable.");
    source = result.Body;
    version = result.VersionId ?? null;
  } catch (error) {
    if (!missing(error) || process.env.BLOB_LEGACY_READ === "0") throw error;
    source = await local.read(key);
  }
  await pipeline(source, createWriteStream(path, { mode: 0o600, flags: "wx" }));
  return { bytes: (await stat(path)).size, sha256: await checksum(path), version };
}

export async function restoreCheckpointObject(key: string, path: string, info: ObjectInfo) {
  if (!client) throw new Error("Select S3 before restoring an object checkpoint.");
  await remote.put(key, path, info, true);
}

export async function migrateBlob(key: string, dryRun = true) {
  if (!remoteMode) throw new Error("Select S3 before copying stored objects.");
  const info = await local.head(key);
  if (!info) return { key, present: Boolean(await remote.head(key)), copied: false };
  if (!dryRun) await remote.put(key, storagePath(key), info, true);
  return { key, present: true, copied: !dryRun };
}

export async function temporaryDirectory(prefix: string) {
  const path = storagePath(prefix + "/tmp-" + randomUUID());
  await mkdir(path, { recursive: true, mode: 0o750 });
  return {
    path,
    async publish(key: string) {
      if (!remoteMode) { await rename(path, storagePath(key)); return; }
      for (const name of await readdir(path)) {
        const file = join(path, name);
        await remote.put(key + "/" + name, file, { bytes: (await stat(file)).size });
      }
      await rm(path, { recursive: true, force: true });
    },
    remove: () => rm(path, { recursive: true, force: true }),
  };
}

export function parseRange(header: string, bytes: number): Range | null {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header);
  if (!match || (!match[1] && !match[2]) || bytes < 1) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, bytes - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(bytes - 1, Number(match[2])) : bytes - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end ? { start, end } : null;
}

export async function fileResponse(key: string, mime: string, name?: string, privateCache = false, request?: Request) {
  const object = await locate(key);
  if (!object) return new Response(null, { status: 404 });
  const { store, info } = object;
  const requestRange = request?.headers.get("range");
  const range = requestRange ? parseRange(requestRange, info.bytes) : null;
  const headers = new Headers({ "content-type": mime, "accept-ranges": "bytes",
    "cache-control": privateCache ? "private, max-age=300" : "private, no-store",
    "x-content-type-options": "nosniff" });
  if (requestRange && !range) { headers.set("content-range", "bytes */" + info.bytes); return new Response(null, { status: 416, headers }); }
  if (range) headers.set("content-range", `bytes ${range.start}-${range.end}/${info.bytes}`);
  headers.set("content-length", String(range ? range.end - range.start + 1 : info.bytes));
  if (name) headers.set("content-disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/'/g, "%27"));
  const stream = request?.method === "HEAD" ? null : Readable.toWeb(await store.read(key, range ?? undefined)) as ReadableStream;
  return new Response(stream, { headers, status: range ? 206 : 200 });
}
