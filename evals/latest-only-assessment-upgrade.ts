import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pool, transaction } from "@7book/db";
import { assessmentModel } from "@7book/domain/assessment-cost";
import { editorialVersion, legacyEditorialVersion, legacyRubric } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { migrateHistoricalAssessments } from "../packages/db/historical-assessments";

const evidence = ".local/latest-only-assessment-fixture.json";
async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_programme_assessment_upgrade");
  assert.equal(process.env.SEVEN_DEPLOYMENT_MODE, "self-hosted");
  const mode = process.argv[2];
  if (mode === "seed") {
    const owner = randomUUID(), project = randomUUID(), batch = randomUUID(), approval = randomUUID();
    const assets = [randomUUID(), randomUUID(), randomUUID()];
    const tasks = [randomUUID(), randomUUID(), randomUUID()];
    const checksums = assets.map(asset => createHash("sha256").update(asset).digest("hex"));
    await transaction(async tx => {
      assert.equal((await tx.query("SELECT 1 FROM schema_migration WHERE name LIKE '099_%'")).rowCount, 0);
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'legacy-assessment-fixture',$1::uuid::text,'Fixture',true)", [owner]);
      await tx.query("INSERT INTO project(id,owner,title,library_import) VALUES($1,$2,'Fixture library',true)", [project, owner]);
      await tx.query("INSERT INTO import_batch(id,project,owner,client_key) VALUES($1,$2,$3,'legacy-assessment')", [batch, project, owner]);
      await tx.query("INSERT INTO import_approval(id,batch,quote,review_key) VALUES($1,$2,$3,'fixture')", [approval, batch, {model: assessmentModel}]);
      for (const [index, asset] of assets.entries()) {
        await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state,assessment_approval) VALUES($1,$2,$3,$1::uuid::text,100,'Fixture',4000,3000,'ready',$4)", [asset, owner, checksums[index], index===1?null:approval]);
        await tx.query("INSERT INTO asset_derivative(asset,purpose,storage_key,width,height,checksum,preprocess_version) VALUES($1,'analysis',$1::uuid::text,4000,3000,$2,$3)", [asset, checksums[index], lock.preprocessingVersion]);
        await tx.query("INSERT INTO processing_task(id,kind,input_key,payload,owner,state,lease_token,lease_until) VALUES($1,'vision',$2,$3,$4,'running',gen_random_uuid(),now()+interval '5 minutes')", [tasks[index], `${asset}:${legacyEditorialVersion}:${checksums[index]}`, {asset,checksum:checksums[index]},owner]);
      }
      await tx.query("INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES($1,$2,$3,$4,$5,20)", [assets[2], legacyRubric, legacyEditorialVersion, checksums[2], {score:85}]);
    });
    await writeFile(evidence, JSON.stringify({owner,assets,tasks,checksums}));
  } else {
    const {owner,assets,tasks,checksums} = JSON.parse(await readFile(evidence,"utf8"));
    for (const [index, outcome] of ["queued-approved","approval-required","existing-assessment-retained"].entries()) {
      const {rows:[result]} = await pool.query("SELECT h.outcome,t.state,t.lease_token FROM historical_assessment_upgrade h JOIN processing_task t ON t.id=h.task WHERE h.task=$1", [tasks[index]]);
      assert.deepEqual(result, {outcome,state:"canceled",lease_token:null});
      const current = await pool.query("SELECT state FROM processing_task WHERE kind='vision' AND input_key=$1", [`${assets[index]}:${editorialVersion}:${checksums[index]}`]);
      assert.deepEqual(current.rows, index===0?[{state:"pending"}]:[]);
    }
    assert.equal((await pool.query("SELECT awaiting_assessment_approval FROM asset WHERE id=$1", [assets[1]])).rows[0].awaiting_assessment_approval,true);
    assert.equal((await pool.query("SELECT result FROM asset_analysis WHERE asset=$1", [assets[2]])).rows[0].result.score,85);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].count,0);
    await migrateHistoricalAssessments();
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM processing_task WHERE kind='vision' AND owner=$1 AND state='pending'", [owner])).rows[0].count,1);
    console.log("Historical assessment retirement preserved results and eligible approval, fenced old leases, and created no assessment charges. Idempotent replay passed.");
  }
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
