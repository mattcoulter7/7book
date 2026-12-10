import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pool, transaction } from "./index";

async function migrate() {
  const directory = new URL("./migrations/", import.meta.url);
  await transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(71861)");
    await tx.query("CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, checksum text NOT NULL)");
    for (const name of (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort()) {
      const sql = await readFile(new URL(name, directory), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const { rows: [existing] } = await tx.query("SELECT checksum FROM schema_migration WHERE name=$1", [name]);
      if (existing) {
        if (existing.checksum !== checksum) throw new Error("Changed applied migration " + name);
        continue;
      }
      await tx.query(sql);
      await tx.query("INSERT INTO schema_migration VALUES ($1,$2)", [name, checksum]);
      console.log("Applied " + name);
    }
  });
}
migrate().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
