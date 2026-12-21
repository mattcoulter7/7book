import { createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { openPromise, type Entry } from "yauzl";
import { BookError } from "@7book/contracts";
import { maxPhotoBytes } from "@7book/contracts/photos";
import { classifyTakeoutEntry, isTakeoutPath, isTakeoutProductPath, maxContextBytes, maxSmallContextBytes, type ContextProduct } from "@7book/contracts/takeout";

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

function supportedEntry(entry: Entry, name: string, segments: string[], takeout: boolean, includeContext: boolean) {
  const classification = classifyTakeoutEntry(name, takeout);
  const sidecar = classification.kind === "sidecar";
  const context = classification.kind === "context" ? classification.product : undefined;
  const limit = context === "timeline" ? maxContextBytes : context ? maxSmallContextBytes : sidecar ? 200_000 : maxPhotoBytes;
  const supported = !name.endsWith("/") && entry.uncompressedSize > 0 && entry.uncompressedSize <= limit && [0, 8].includes(entry.compressionMethod)
    && !(entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize > entry.compressedSize * 250)
    && !segments.some((part) => part === "__MACOSX" || part.startsWith(".")) && (sidecar || classification.kind === "photo" || Boolean(context && includeContext));
  return { sidecar, supported, context };
}

export async function scanPhotoArchive(path: string, onFile: (input: {
  relative: string; name: string; bytes: number; sidecar: boolean; extract: (destination: string) => Promise<void>;
  digest: () => Promise<string>; context?: ContextProduct;
}) => Promise<void>, signal: AbortSignal, onCatalog?: (photos: number, products: ContextProduct[]) => Promise<void>, includeContext = false, archiveName?: string) {
  const options = { autoClose: false, lazyEntries: true, strictFileNames: true, validateEntrySizes: true };
  // Inspect the entire directory before extracting entries. Network, disk and queue work happens in the second pass.
  const validated = await openPromise(path, options).catch(() => { throw new InvalidPhotoArchive(); });
  let photoCount = 0;
  let takeout = false;
  let wrappedTakeout = false;
  const catalog: { entry: Entry; name: string; segments: string[] }[] = [];
  const detected = new Set<ContextProduct>();
  try {
    if (validated.entryCount > maxEntries) throw new InvalidPhotoArchive();
    let expanded = 0;
    const seen = new Set<string>();
    try {
      for await (const entry of validated.eachEntry()) {
        signal.throwIfAborted();
        const { name, segments } = safePackagePath(entry);
        const wrapped = segments.some((segment) => segment.trim().toLowerCase() === "takeout");
        wrappedTakeout ||= wrapped;
        // A user-created ZIP can contain an explicit Takeout folder beside
        // ordinary photos. Strict root-product filtering still applies to a
        // named Takeout export or an unwrapped Google Photos product folder.
        takeout ||= !wrapped && isTakeoutPath(name) || Boolean(archiveName && /^takeout[-_]/iu.test(archiveName) && isTakeoutProductPath(name));
        catalog.push({ entry, name, segments });
        const key = name.replace(/\/$/u, "");
        expanded += entry.uncompressedSize;
        if (seen.has(key) || expanded > maxExpanded) throw new InvalidPhotoArchive();
        seen.add(key);
      }
      for (const { entry, name, segments } of catalog) {
        const { supported, sidecar, context } = supportedEntry(entry, name, segments, takeout || wrappedTakeout && isTakeoutProductPath(name), includeContext);
        if (context) detected.add(context);
        if (supported && !sidecar && !context) photoCount++;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      throw new InvalidPhotoArchive();
    }
  } finally { validated.close(); }
  await onCatalog?.(photoCount, [...detected].sort());

  const zip = await openPromise(path, options);
  let skipped = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted();
      const { name: relative, segments } = safePackagePath(entry);
      const name = segments.at(-1)!;
      const { sidecar, supported, context } = supportedEntry(entry, relative, segments, takeout || wrappedTakeout && isTakeoutProductPath(relative), includeContext);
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
      await onFile({ relative, name, bytes: entry.uncompressedSize, sidecar, context, extract: async (destination) => {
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
  return { skipped, products: [...detected].sort(), photos: photoCount };
}
