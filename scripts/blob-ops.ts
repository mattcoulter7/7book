import { pool } from "../packages/db";
import { migrateBlob } from "../packages/storage";

export async function copyBlobs(apply: boolean) {
  const { rows } = await pool.query<{ key: string }>(`SELECT original_key AS key FROM asset
    UNION SELECT storage_key FROM asset_derivative
    UNION SELECT (artifact->>'key') || '/' || names.name FROM export_job
      CROSS JOIN LATERAL (
        SELECT 'book.pdf' AS name UNION ALL SELECT 'pages.zip'
        UNION ALL SELECT 'page-' || index || '.pdf' FROM generate_series(1,(artifact->>'pages')::int) index
        UNION ALL SELECT 'page-' || index || '.png' FROM generate_series(1,(artifact->>'pages')::int) index
      ) names WHERE state='done' AND expires_at>now() AND artifact ? 'key'`);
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
