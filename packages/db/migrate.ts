import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pool, transaction } from "./index";
import { migrateHistoricalAssessments } from "./historical-assessments";
import { migrateHistoricalBooks } from "./historical-books";

async function migrate() {
  const directory = new URL("./migrations/", import.meta.url);
  await transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(71861)");
    await tx.query("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, checksum text NOT NULL)");
    for (const name of (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort()) {
      const sql = (await readFile(new URL(name, directory), "utf8")).replace(/\r\n/g, "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const { rows: [existing] } = await tx.query("SELECT checksum FROM schema_migration WHERE name=$1", [name]);
      if (existing) {
        if (existing.checksum !== checksum) {
          const windowsChecksum = createHash("sha256").update(sql.replace(/\n/g, "\r\n")).digest("hex");
          // An early Wave 3 build shipped this migration with one additional trailing newline.
          const earlyWaveThree = name === "007_wave_three_blocked_processing.sql"
            && existing.checksum === createHash("sha256").update(sql + "\n").digest("hex");
          if (existing.checksum !== windowsChecksum && !earlyWaveThree) throw new Error("Changed applied migration " + name);
          await tx.query("UPDATE schema_migration SET checksum=$2 WHERE name=$1", [name, checksum]);
        }
        continue;
      }
      await tx.query(sql);
      await tx.query("INSERT INTO schema_migration VALUES ($1,$2)", [name, checksum]);
      console.log("Applied " + name);
    }
  });
  await migrateHistoricalBooks();
  await migrateHistoricalAssessments();
}
migrate().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
