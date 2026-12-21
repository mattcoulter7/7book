import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { createProject } from "@7book/domain/projects";
import { v2Owner } from "@7book/domain/photo-placement";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  assert.notEqual(process.env.SEVEN_V2_NEW_BOOKS, "1");
  const owner = randomUUID();
  await pool.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'rollout-fixture',$1::uuid::text,'Rollout fixture',true)", [owner]);
  const version = async (id: string) => (await pool.query("SELECT pipeline_version FROM project WHERE id=$1", [id])).rows[0].pipeline_version;
  const v1 = await createProject(owner, { title: "Legacy default" });
  assert.equal(await version(v1), 1);
  await pool.query(`INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true))
    ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
  const v2 = await createProject(owner, { title: "Cohort" });
  assert.equal(await version(v2), 2);
  const key = "v2_new_books_disabled";
  const prior = (await pool.query("SELECT value FROM service_setting WHERE key=$1", [key])).rows[0];
  try {
    await pool.query("INSERT INTO service_setting(key,value) VALUES($1,'true') ON CONFLICT(key) DO UPDATE SET value=excluded.value", [key]);
    assert.equal(await version(await createProject(owner, { title: "New-book rollback" })), 1);
    assert.equal(await version(v2), 2);
    assert.equal(await transaction((tx) => v2Owner(tx, owner)), true);
  } finally {
    if (prior) await pool.query("UPDATE service_setting SET value=$2 WHERE key=$1", [key, JSON.stringify(prior.value)]);
    else await pool.query("DELETE FROM service_setting WHERE key=$1", [key]);
  }
  await pool.query("UPDATE service_setting SET value=value-$1::text WHERE key='v2_enabled_owners'", [owner]);
  assert.equal(await version(await createProject(owner, { title: "Unenrolled" })), 1);
  assert.equal(await version(v1), 1);
  assert.equal(await version(v2), 2);
  console.log("Legacy default, cohort enrolment, new-book rollback, unenrolment and existing v2 availability passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
