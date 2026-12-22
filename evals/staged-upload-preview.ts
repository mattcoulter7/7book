import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { request } from "playwright";
import { pool, transaction } from "@7book/db";
import { storagePath } from "@7book/storage";
import { createProject } from "@7book/domain/projects";
import { registerPhotoUpload, runIngestionTask, photoStaging } from "@7book/domain/photo-ingestion";
import { readUploadReview, readProjectUploadReceipts } from "@7book/domain/upload-review";
import { stagedUploadPreview } from "@7book/domain/upload-preview";
import { cancelActivity } from "@7book/domain/cancel-activity";
import { hosted } from "@7book/domain/credits";
import type { IngestionTask } from "@7book/domain/task-state";

const execute = promisify(execFile);
const python = process.env.PYTHON_BIN ?? "python";
const origin = process.env.APP_ORIGIN ?? "http://127.0.0.1:3000";

async function main() {
  assert.ok(["/seven_stage1_preview", "/seven_v2_e2e", "/seven_v23_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname));
  assert.equal(hosted, false, "Use isolated self-hosted test mode");
  const owner = randomUUID(), collaborator = randomUUID(), ownerToken = randomUUID(), collaboratorToken = randomUUID();
  await transaction(async tx => {
    for (const [actor, token] of [[owner, ownerToken], [collaborator, collaboratorToken]]) {
      await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
        VALUES($1::uuid,'staged-preview',$1::uuid::text,'Preview fixture',true)`, [actor]);
      await tx.query('INSERT INTO "user" VALUES($1,$2,$3,false,null,now(),now())', [actor, "Preview fixture", actor + "@example.test"]);
      await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, actor]);
    }
  });
  const project = await createProject(owner, { title: "Private staged preview" });
  const unrelated = await createProject(owner, { title: "Other book" });
  await pool.query("INSERT INTO project_share(project,viewer,role) VALUES($1,$2,'edit')", [project, collaborator]);
  const evidence = `.local/staged-preview-evidence/${owner}`;
  await mkdir(evidence, { recursive: true });
  await mkdir(storagePath(photoStaging), { recursive: true });
  await execute(python, ["evals/staged-preview-image.py", "--make", evidence]);
  const direct = await readFile(`${evidence}/portrait.jpg`);
  const archive = await readFile(`${evidence}/takeout.zip`);
  const corrupt = Buffer.from("unreadable photo fixture");
  const batchKey = randomUUID();
  async function stage(name: string, bytes: Buffer, selectionOrder?: number) {
    const upload = randomUUID();
    const input={ upload, project, owner, batch: batchKey, name, bytes: bytes.length, review: true,
      device: selectionOrder!==undefined, selectionOrder };
    await registerPhotoUpload(input);
    if(selectionOrder!==undefined){
      await assert.rejects(registerPhotoUpload({...input,selectionOrder:selectionOrder+10}),/already exists/u);
      assert.equal((await pool.query("SELECT selection_order FROM upload_session WHERE id=$1",[upload])).rows[0].selection_order,selectionOrder);
    }
    await writeFile(storagePath(`${photoStaging}/${upload}`), bytes);
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=$2,
      lease_until=now()+interval '2 minutes',attempt=attempt+1 WHERE kind='complete' AND input_key=$1 RETURNING *`, [upload, randomUUID()]);
    assert.ok(task);
    await runIngestionTask(task);
    const { rows: [stored] } = await pool.query<{ batch: string; state: string }>("SELECT batch,state FROM upload_session WHERE id=$1", [upload]);
    assert.equal(stored.state, "staged");
    return { upload, batch: stored.batch };
  }
  await assert.rejects(registerPhotoUpload({upload:randomUUID(),project,owner,batch:batchKey,name:"invalid.jpg",bytes:1,device:true,selectionOrder:-1}),/smaller group/u);
  await assert.rejects(registerPhotoUpload({upload:randomUUID(),project,owner,batch:batchKey,name:"invalid.jpg",bytes:1,device:true,selectionOrder:50000}),/smaller group/u);
  await assert.rejects(registerPhotoUpload({upload:randomUUID(),project,owner,batch:batchKey,name:"invalid.jpg",bytes:1,selectionOrder:0}),/smaller group/u);
  const photo = await stage("portrait.jpg", direct,1);
  const zipped = await stage("takeout.zip", archive);
  const damaged = await stage("damaged.jpg", corrupt,0);
  const linked = await createProject(owner, { title: "Linked draft", batches: [photo.batch] });
  const initial = await readUploadReview(owner, photo.batch);
  assert.ok(initial.quote && initial.key);
  assert.deepEqual(new Set(initial.previewUploads.map(file => file.id)), new Set([photo.upload, damaged.upload]));
  assert.deepEqual(initial.previewUploads.map(file=>file.id),[damaged.upload,photo.upload]);
  const receipt = (await readProjectUploadReceipts(owner, project)).find(item => item.id === photo.batch)!;
  assert.deepEqual(receipt.previewUploads, initial.previewUploads);
  const secret = process.env.BETTER_AUTH_SECRET!;
  assert.ok(secret);
  function authorised(token: string) {
    const signed = `${token}.${createHmac("sha256", secret).update(token).digest("base64")}`;
    return request.newContext({ baseURL: origin, extraHTTPHeaders: { Cookie: `better-auth.session_token=${encodeURIComponent(signed)}` } });
  }
  const ownerRequest = await authorised(ownerToken), editorRequest = await authorised(collaboratorToken), anonymous = await request.newContext({ baseURL: origin });
  const path = (book: string, batch: string, upload: string) => `/api/projects/${book}/photos/previews?batch=${batch}&upload=${upload}`;
  const valid = path(project, photo.batch, photo.upload);
  try {
    const responses = await Promise.all(Array.from({ length: 4 }, () => ownerRequest.get(valid)));
    for (const response of responses) {
      assert.equal(response.status(), 200);
      assert.equal(response.headers()["content-type"], "image/jpeg");
      assert.equal(response.headers()["cache-control"], "private, no-store");
      assert.equal(response.headers()["x-content-type-options"], "nosniff");
    }
    const jpeg = await responses[0].body();
    assert.ok(jpeg.length < 256 * 1024);
    await writeFile(`${evidence}/preview.jpg`, jpeg);
    await execute(python, ["evals/staged-preview-image.py", "--check", `${evidence}/preview.jpg`]);
    for (const response of responses.slice(1)) assert.deepEqual(await response.body(), jpeg);
    const reused = await ownerRequest.get(path(linked, photo.batch, photo.upload));
    assert.equal(reused.status(), 200);
    assert.deepEqual(await reused.body(), jpeg);
    for (const [context, url] of [[anonymous, valid], [editorRequest, valid],
      [ownerRequest, path(unrelated, photo.batch, photo.upload)], [ownerRequest, path(project, randomUUID(), photo.upload)],
      [ownerRequest, path(project, photo.batch, zipped.upload)], [ownerRequest, path(project, photo.batch, damaged.upload)],
      [ownerRequest, path(project, photo.batch, "..%2Fportrait.jpg")]] as const) {
      const denied = await context.get(url);
      assert.equal(denied.status(), 404);
      assert.equal(denied.headers()["cache-control"], "private, no-store");
    }
    const later = await readUploadReview(owner, photo.batch);
    assert.equal(later.key, initial.key, "Previewing never changes an approval quote");
    assert.deepEqual(later.quote, initial.quote);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM asset WHERE owner=$1", [owner])).rows[0].count, 0);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM import_approval WHERE batch=$1", [photo.batch])).rows[0].count, 0);
    assert.equal(createHash("sha256").update(await readFile(storagePath(`${photoStaging}/${photo.upload}`))).digest("hex"), createHash("sha256").update(direct).digest("hex"));
    await pool.query("UPDATE app_profile SET enabled=false WHERE id=$1", [owner]);
    try { assert.equal((await ownerRequest.get(valid)).status(), 404); }
    finally { await pool.query("UPDATE app_profile SET enabled=true WHERE id=$1", [owner]); }
    // Keep the real service response and cancel immediately before the domain
    // could return it. This deterministic interleave proves the final recheck.
    const realFetch = globalThis.fetch;
    let intercepted = false;
    globalThis.fetch = async (...args) => {
      const response = await realFetch(...args);
      assert.ok(response.ok);
      intercepted = true;
      assert.equal(await cancelActivity(owner, { project, upload: photo.upload }), true);
      return response;
    };
    try { assert.equal(await stagedUploadPreview(owner, project, photo.batch, photo.upload), null); }
    finally { globalThis.fetch = realFetch; }
    assert.ok(intercepted, "Exercise cancellation after real private image decoding");
    assert.equal((await ownerRequest.get(valid)).status(), 404);
    assert.ok(!(await readUploadReview(owner, photo.batch)).previewUploads.some(file => file.id === photo.upload));
  } finally {
    await Promise.all([ownerRequest.dispose(), editorRequest.dispose(), anonymous.dispose()]);
  }
  console.log("Actual staged upload preview: EXIF-oriented 192px JPEG, four concurrent requests, private uncached owner-only linked scope, archive/corrupt/invalid/disabled denial, cancellation after real decode, unchanged quote, original and no assets or approval.");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
