import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { pool } from "@7book/db";
import { storagePath } from "@7book/storage";
import { libraryImport } from "@7book/domain/account-gallery";
import { registerPhotoUpload, runIngestionTask, photoStaging } from "@7book/domain/photo-ingestion";
import { approveUploadReview, readUploadReview } from "@7book/domain/upload-review";
import { saveAssessmentPrice } from "@7book/domain/assessment-cost";
import { readBookPhotos } from "@7book/domain/photos";
import { cancelActivity } from "@7book/domain/cancel-activity";
import { hosted } from "@7book/domain/credits";
import type { IngestionTask } from "@7book/domain/task-state";

async function run() {
  assert.ok(["/seven_v2_test", "/seven_stage1_preview", "/seven_v2_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname));
  assert.equal(hosted, false);
  const owner = randomUUID();
  await pool.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
      VALUES($1::uuid,'approved-transfer',$1::uuid::text,'Transfer fixture',true)`, [owner]);
  const project = await libraryImport(owner);
  await saveAssessmentPrice(owner, { currency: "AUD", inputRate: 0.5, outputRate: 1.5 });
  const intent = randomUUID(), otherIntent = randomUUID();
  const register = async (name: string, bookIntent: string, bytes: number) => {
    const upload = randomUUID();
    await registerPhotoUpload({ upload, project, owner, batch: randomUUID(), name, bytes, review: true, bookIntent });
    return upload;
  };
  const original = Buffer.from("Completed synthetic transfer, paused before assessment");
  const approved = await register("Approved photo.jpg", intent, original.length);
  const incomplete = await register("Incomplete photo.jpg", intent, 500);
  const unrelated = await register("Other intent.jpg", otherIntent, 500);
  try {
    await mkdir(storagePath(photoStaging), { recursive: true });
    await writeFile(storagePath(`${photoStaging}/${approved}`), original);
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=$2,
      lease_until=now()+interval '2 minutes',attempt=attempt+1 WHERE kind='complete' AND input_key=$1 RETURNING *`, [approved, randomUUID()]);
    await runIngestionTask(task);
    const { rows: [staged] } = await pool.query("SELECT state,batch FROM upload_session WHERE id=$1", [approved]);
    assert.equal(staged.state, "staged");
    const review = await readUploadReview(owner, staged.batch);
    assert.ok(review.key && review.quote);
    const scoped = async () => (await readBookPhotos(owner, project, undefined, "all", intent))!;
    assert.deepEqual((await scoped()).transfers.map(item => item.id), [incomplete]);
    await approveUploadReview(owner, staged.batch, review.key);
    const pending = await scoped();
    assert.equal(pending.transferring, 1, "Durably approved complete work is background processing, not an incomplete transfer");
    assert.deepEqual(pending.transfers.map(item => item.id), [incomplete]);
    assert.ok(pending.receipts.find(receipt => receipt.id === staged.batch)?.progress?.processing?.active);
    assert.equal((await readBookPhotos(owner, project))!.transferring, 2, "A different incomplete intent remains reachable from the library");
    await pool.query(`UPDATE processing_task SET state='running',lease_token=$2,lease_until=now()+interval '2 minutes'
      WHERE kind='complete' AND input_key=$1`, [approved, randomUUID()]);
    assert.deepEqual((await scoped()).transfers.map(item => item.id), [incomplete]);
    await pool.query(`UPDATE processing_task SET state='failed',lease_token=NULL,lease_until=NULL,error='Synthetic terminal transfer failure'
      WHERE kind='complete' AND input_key=$1`, [approved]);
    const failed = await scoped();
    assert.equal(failed.transferring, 2);
    assert.deepEqual(failed.transfers.map(({ id, failed }) => ({ id, failed })), [{ id: approved, failed: true }, { id: incomplete, failed: false }]);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM asset WHERE owner=$1", [owner])).rows[0].count, 0);
  } finally {
    for (const upload of [approved, incomplete, unrelated]) await cancelActivity(owner, { project, upload });
  }
  assert.equal((await readBookPhotos(owner, project))!.transferring, 0);
  console.log("Approved receipt processing remains visible, only real incomplete or failed transfers are resumable, intent scopes and cancellation preserved.");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
