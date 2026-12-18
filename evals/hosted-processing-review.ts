import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pool, transaction } from "../packages/db";
import { storagePath } from "../packages/storage";
import { registerPhotoUpload, runIngestionTask, photoStaging } from "../packages/domain/photo-ingestion";
import { readUploadReview, approveUploadReview } from "../packages/domain/upload-review";
import { grantCredit, hosted, reserveCredit, settleCredit } from "../packages/domain/credits";
import { readPhotoProcessing, readProcessingReport } from "../packages/domain/processing-report";
import { type IngestionTask } from "../packages/domain/task-state";
import { seed } from "./wave31-fixture";

async function main() {
  assert.equal(hosted, true);
  const fixture = await seed();
  const { rows: [record] } = await pool.query("SELECT owner FROM project WHERE id=$1", [fixture.empty]);
  const owner = record.owner;
  const upload = randomUUID();
  const photo = await readFile(".local/wave31-fixtures/scene-1.jpg");
  await registerPhotoUpload({ upload, owner, project: fixture.empty, batch: randomUUID(), bytes: photo.length,
    name: "Fixture upload.jpg", review: true });
  await mkdir(storagePath(photoStaging), { recursive: true });
  await writeFile(storagePath(photoStaging + "/" + upload), photo);
  const clientTask = async () => {
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',attempt=1,
      lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute' WHERE kind='complete' AND input_key=$1 RETURNING *`, [upload]);
    await runIngestionTask(task);
  };
  await clientTask();
  const { rows: [session] } = await pool.query("SELECT state,batch FROM upload_session WHERE id=$1", [upload]);
  assert.equal(session.state, "staged");
  const quote = await readUploadReview(owner, session.batch);
  assert.equal(quote.quote?.credits, 1);
  assert.equal(quote.quote?.rate, null);
  const { rows: [before] } = await pool.query("SELECT count(*)::int AS n FROM credit_entry WHERE owner=$1 AND action='consume'", [owner]);
  assert.equal(before.n, 0);
  await approveUploadReview(owner, session.batch, quote.key!);
  await clientTask();
  const { rows: [approved] } = await pool.query("SELECT asset,state FROM upload_session WHERE id=$1", [upload]);
  assert.equal(approved.state, "uploaded");
  assert.equal((await readPhotoProcessing(owner, approved.asset)).credits, 0);
  await transaction(async (tx) => {
    await grantCredit(tx, owner, "adjustment", "fixture-credit", 1, new Date(), null);
    const reservation = await reserveCredit(tx, owner);
    assert.ok(reservation);
    await settleCredit(tx, owner, reservation, true, new Date(), { id: approved.asset, name: "Fixture upload.jpg" });
  });
  assert.equal((await readPhotoProcessing(owner, approved.asset)).credits, 1);
  assert.equal((await readProcessingReport(owner, "week", "Australia/Sydney")).at(-1)?.credits, 1);
  console.log("Hosted approval, deferred charges and credit reporting verified");
}

main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
