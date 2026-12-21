import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { pool, transaction } from "@7book/db";
import { activateContextFiles } from "@7book/domain/context-source";
import { parseContextFile } from "@7book/domain/context-parsers";
import { contextHash } from "@7book/domain/context-types";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT = "1";
  const owner = randomUUID();
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'v23-fixture',$1::uuid::text,'Empty source fixture',true)", [owner]);
    await tx.query(`INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true))
      ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
  });
  const folder = ".local/v23-context-evidence";
  await mkdir(folder, { recursive: true });
  const calendar = ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:v23-empty-library", "DTSTART:20250201T010000Z", "DTEND:20250201T020000Z", "LOCATION:Market Bakery", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  const path = `${folder}/Calendar-${owner}.ics`;
  await writeFile(path, calendar);
  const parsed = await parseContextFile("calendar", path, "Calendar.ics", contextHash([owner, "calendar"]));
  assert.equal(parsed.observations.length, 1);
  // New account import must require neither a visible book nor a hidden upload project.
  const result = await transaction((tx) => activateContextFiles(tx, owner, null, null,
    { scope: "library", activity: false }, [{ ...parsed, path: "Calendar.ics", fingerprint: contextHash(calendar) }]));
  assert.equal(result[0].records, 1);
  const { rows: [counts] } = await pool.query(`SELECT
    (SELECT count(*)::int FROM project WHERE owner=$1) AS projects,
    (SELECT count(*)::int FROM asset WHERE owner=$1) AS photos,
    (SELECT count(*)::int FROM import_batch WHERE owner=$1) AS batches,
    (SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1) AS assessments,
    (SELECT count(*)::int FROM context_import WHERE owner=$1 AND state='active' AND scope='library') AS sources`, [owner]);
  assert.deepEqual(counts, { projects: 0, photos: 0, batches: 0, assessments: 0, sources: 1 });
  console.log(JSON.stringify({ owner, ...counts }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
