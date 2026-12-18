import { createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { openPromise, type Entry } from "yauzl";
import { BookError } from "@7book/contracts";
import { hasPhotoExtension, maxPhotoBytes } from "@7book/contracts/photos";

const maxExpanded = 20 * 1024 ** 3;
const maxEntries = 10_000;

export class InvalidPhotoArchive extends BookError {
  constructor() { super("INVALID_ARCHIVE", "This ZIP could not be opened safely. Try adding the photos or folder directly.", 422); }
}

function safePackagePath(entry: Entry) {
  const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
  const name = entry.fileName.normalize("NFC");
  const segments = name.replace(/\/$/u, "").split("/");
  if ((entry.generalPurposeBitFlag & 1) || ![0, 0x4000, 0x8000].includes(mode) || /[\\\p{Cc}]/u.test(name)
    || name.length > 1024 || segments.length > 24 || segments.some((segment) => !segment || segment === "." || segment === ".." || segment.length > 255))
    throw new InvalidPhotoArchive();
  return { name, segments };
}

function supportedEntry(entry: Entry, name: string, segments: string[]) {
  const basename = segments.at(-1)!;
  const sidecar = /\.(json|xmp)$/iu.test(basename) && entry.uncompressedSize <= 200_000;
  const supported = !name.endsWith("/") && entry.uncompressedSize > 0 && entry.uncompressedSize <= maxPhotoBytes && [0, 8].includes(entry.compressionMethod)
    && !(entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize > entry.compressedSize * 250)
    && !segments.some((part) => part === "__MACOSX" || part.startsWith(".")) && (sidecar || hasPhotoExtension(basename));
  return { sidecar, supported };
}

export async function scanPhotoArchive(path: string, onFile: (input: {
  relative: string; name: string; bytes: number; sidecar: boolean; extract: (destination: string) => Promise<void>;
  digest: () => Promise<string>;
}) => Promise<void>, signal: AbortSignal, onCatalog?: (photos: number) => Promise<void>) {
  const options = { autoClose: false, lazyEntries: true, strictFileNames: true, validateEntrySizes: true };
  // Inspect the entire directory before extracting entries. Network, disk and queue work happens in the second pass.
  const validated = await openPromise(path, options).catch(() => { throw new InvalidPhotoArchive(); });
  let photoCount = 0;
  try {
    if (validated.entryCount > maxEntries) throw new InvalidPhotoArchive();
    let expanded = 0;
    const seen = new Set<string>();
    try {
      for await (const entry of validated.eachEntry()) {
        signal.throwIfAborted();
        const { name, segments } = safePackagePath(entry);
        const { supported, sidecar } = supportedEntry(entry, name, segments);
        if (supported && !sidecar) photoCount++;
        const key = name.replace(/\/$/u, "");
        expanded += entry.uncompressedSize;
        if (seen.has(key) || expanded > maxExpanded) throw new InvalidPhotoArchive();
        seen.add(key);
      }
    } catch (error) {
      if (signal.aborted) throw error;
      throw new InvalidPhotoArchive();
    }
  } finally { validated.close(); }
  await onCatalog?.(photoCount);

  const zip = await openPromise(path, options);
  let skipped = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      const { name: relative, segments } = safePackagePath(entry);
      const name = segments.at(-1)!;
      const { sidecar, supported } = supportedEntry(entry, relative, segments);
      if (relative.endsWith("/")) continue;
      if (!supported) {
        skipped++;
        continue;
      }
      async function readEntry(output: () => Writable) {
        let checksum = 0;
        const input = await zip.openReadStreamPromise(entry).catch(() => { throw new InvalidPhotoArchive(); });
        const check = new Transform({ transform(chunk: Buffer, _encoding, done) {
          checksum = crc32(chunk, checksum);
          done(null, chunk);
        } });
        try {
          await pipeline(input, check, output(), { signal });
          if (checksum !== entry.crc32) throw new InvalidPhotoArchive();
        } catch (error) {
          if (signal.aborted || error instanceof Error && ["ENOSPC", "EACCES", "EROFS", "EIO"].includes(String((error as NodeJS.ErrnoException).code)))
            throw error;
          throw new InvalidPhotoArchive();
        }
      }
      await onFile({ relative, name, bytes: entry.uncompressedSize, sidecar, extract: async (destination) => {
        try {
          await readEntry(() => createWriteStream(destination, { flags: "wx", mode: 0o600 }));
        } catch (error) {
          await rm(destination, { force: true });
          throw error;
        }
      }, digest: async () => {
        const hash = createHash("sha256");
        await readEntry(() => new Writable({ write(chunk: Buffer, _encoding, done) { hash.update(chunk); done(); } }));
        return hash.digest("hex");
      } });
    }
  } finally { zip.close(); }
  return { skipped };
}
