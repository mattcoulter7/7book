import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { libraryImport } from "@7book/domain/account-gallery";
import { registerPhotoUpload } from "@7book/domain/photo-ingestion";
import { approveUploadReview, finishPartialUpload, readUploadReview, readUploadReviews } from "@7book/domain/upload-review";
import { saveAssessmentPrice } from "@7book/domain/assessment-cost";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  const owner = randomUUID(), request = randomUUID(), clientKey = randomUUID();
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v22-receipt',$1::uuid::text,'Receipt fixture',true)", [owner]);
    await tx.query(`INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
  });
  await saveAssessmentPrice(owner, { currency: "AUD", inputRate: 0.5, outputRate: 1.5 });
  const library = await libraryImport(owner);
  const uploads = Array.from({ length: 4 }, () => randomUUID());
  const register = (upload: string, index: number) => registerPhotoUpload({ upload, owner, project: library, batch: clientKey,
    name: `photo-${index}.jpg`, bytes: 1024, device: true, bookIntent: request, expectedFiles: 4 });
  await register(uploads[0], 0);
  await register(uploads[1], 1);
  const read = () => readUploadReviews(owner, 0, 10, library);
  let [receipt] = await read();
  const batch = receipt.id;
  assert.deepEqual([receipt.expectedFiles, receipt.registeredFiles, receipt.receivedFiles, receipt.missingFiles], [4, 2, 0, 2]);
  // At this boundary the staging task has verified the original bytes. Use
  // deterministic hashes to exercise receipt/approval independently of transport.
  const stage = (ids: string[]) => pool.query(`UPDATE upload_session u SET state='staged',photo_hashes=ARRAY[f.hash]
    FROM unnest($1::uuid[],$2::text[]) f(id,hash) WHERE u.id=f.id`, [ids, ids.map((id) => createHash("sha256").update(id).digest("hex"))]);
  await stage(uploads.slice(0, 2));
  assert.equal((await readUploadReview(owner, batch)).quote, null);
  await finishPartialUpload(owner, batch);
  const partial = await readUploadReview(owner, batch);
  assert.equal(partial.quote?.toProcess, 2);
  assert.ok(partial.key);
  await approveUploadReview(owner, batch, partial.key);
  await approveUploadReview(owner, batch, partial.key);
  // Completed sessions are ephemeral; simulate their ordinary cleanup.
  await pool.query("UPDATE upload_session SET state='uploaded' WHERE id=ANY($1::uuid[])", [uploads.slice(0, 2)]);
  await pool.query("DELETE FROM upload_session WHERE id=ANY($1::uuid[])", [uploads.slice(0, 2)]);
  [receipt] = await read();
  assert.deepEqual([receipt.expectedFiles, receipt.registeredFiles, receipt.receivedFiles, receipt.missingFiles], [2, 2, 2, 0]);
  await register(uploads[2], 2);
  await register(uploads[3], 3);
  [receipt] = await read();
  assert.deepEqual([receipt.expectedFiles, receipt.registeredFiles, receipt.receivedFiles, receipt.missingFiles], [4, 4, 2, 0]);
  assert.equal((await readUploadReview(owner, batch)).quote, null);
  await stage(uploads.slice(2));
  const late = await readUploadReview(owner, batch);
  assert.equal(late.quote?.toProcess, 2);
  assert.ok(late.key && late.key !== partial.key);
  await approveUploadReview(owner, batch, late.key);
  const { rows: [approved] } = await pool.query<{ count: number; photos: number }>(`SELECT count(*)::int AS count,sum((quote->>'toProcess')::int)::int AS photos FROM import_approval WHERE batch=$1`, [batch]);
  assert.deepEqual(approved, { count: 2, photos: 4 });
  const expiredBatch = randomUUID(), arrived = randomUUID(), expired = randomUUID();
  for (const upload of [arrived, expired]) await registerPhotoUpload({ upload, owner, project: library, batch: expiredBatch,
    name: `${upload}.jpg`, bytes: 1024, device: true, expectedFiles: 2 });
  const { rows: [batchRecord] } = await pool.query<{ id: string }>("SELECT id FROM import_batch WHERE owner=$1 AND client_key=$2", [owner, expiredBatch]);
  await stage([arrived]);
  await pool.query("UPDATE upload_session SET state='excluded' WHERE id=$1", [expired]);
  // Even a repeated received transition on one session cannot count the other file.
  await pool.query("UPDATE upload_session SET state='excluded',photo_hashes=NULL WHERE id=$1", [arrived]);
  await stage([arrived]);
  const incomplete = (await read()).find(({ id }) => id === batchRecord.id)!;
  assert.deepEqual([incomplete.expectedFiles, incomplete.registeredFiles, incomplete.receivedFiles, incomplete.missingFiles, incomplete.failed], [2, 2, 1, 1, 1]);
  assert.equal((await readUploadReview(owner, batchRecord.id)).quote, null);
  await finishPartialUpload(owner, batchRecord.id);
  const explicit = await readUploadReview(owner, batchRecord.id);
  assert.equal(explicit.quote?.toProcess, 1);
  assert.ok(explicit.key);
  await approveUploadReview(owner, batchRecord.id, explicit.key);
  console.log(JSON.stringify({ expected: 4, approvalReceipts: 2, approvedPhotos: 4, repeatedApproval: "idempotent", cleanup: "durable", initialReceived: 0, expiredFile: "explicit partial approval required" }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
