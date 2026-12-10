import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { pool } from "../packages/db";
import { checkpointObject, checksum, migrateBlob, restoreCheckpointObject } from "../packages/storage";

async function referencedObjects() {
  const { rows } = await pool.query<{ key: string }>(`SELECT original_key AS key FROM asset
    UNION SELECT storage_key FROM asset_derivative
    UNION SELECT (artifact->>'key') || '/' || names.name FROM export_job
      CROSS JOIN LATERAL (
        SELECT 'book.pdf' AS name UNION ALL SELECT 'pages.zip'
        UNION ALL SELECT 'page-' || index || '.pdf' FROM generate_series(1,(artifact->>'pages')::int) index
        UNION ALL SELECT 'page-' || index || '.png' FROM generate_series(1,(artifact->>'pages')::int) index
      ) names WHERE state='done' AND expires_at>now() AND artifact ? 'key' ORDER BY key`);
  return rows;
}

export async function copyBlobs(apply: boolean) {
  const rows = await referencedObjects();
  let copied = 0;
  let missing = 0;
  for (const { key } of rows) {
    const result = await migrateBlob(key, !apply);
    if (!result.present) missing++;
    if (result.copied) copied++;
  }
  console.log(JSON.stringify({ mode: apply ? "copy" : "inventory", referenced: rows.length, copied, missing }));
  if (missing) process.exitCode = 1;
}

const checkpoint = z.object({ version: z.literal(1), objects: z.array(z.object({ key: z.string().min(1),
  bytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/u), version: z.string().nullable() })) });

export async function checkpointBlobs(restore: boolean) {
  const name = process.env.SEVEN_BACKUP_NAME;
  if (!name || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/u.test(name)) throw new Error("Provide a valid backup name.");
  const dir = resolve(process.env.SEVEN_BACKUP_ROOT ?? "/backup", name, "objects");
  const manifest = join(dir, "manifest.json");
  if (process.env.BLOB_BACKEND !== "s3") {
    if (restore && await stat(manifest).catch(() => null)) throw new Error("This backup includes S3 data. Select a private S3 bucket before restoring.");
    return;
  }
  if (restore) {
    const { objects } = checkpoint.parse(JSON.parse(await readFile(manifest, "utf8")));
    if (new Set(objects.map(({ key }) => key)).size !== objects.length) throw new Error("The object checkpoint contains duplicate keys.");
    for (const [index, object] of objects.entries()) {
      const path = join(dir, String(index));
      if ((await stat(path)).size !== object.bytes || await checksum(path) !== object.sha256) throw new Error("An object checkpoint checksum failed.");
    }
    for (const [index, object] of objects.entries()) await restoreCheckpointObject(object.key, join(dir, String(index)), object);
    console.log(`Restored and verified ${objects.length} private objects.`);
    return;
  }
  await mkdir(dir, { mode: 0o700 });
  const objects = [];
  for (const [index, { key }] of (await referencedObjects()).entries()) {
    objects.push({ key, ...await checkpointObject(key, join(dir, String(index))) });
  }
  await writeFile(manifest + ".partial", JSON.stringify({ version: 1, objects }), { mode: 0o600, flag: "wx" });
  await rename(manifest + ".partial", manifest);
  console.log(`Saved ${objects.length} private objects with checksums and source versions.`);
}
