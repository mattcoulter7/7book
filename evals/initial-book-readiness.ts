import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { pool, transaction } from "@7book/db";
import { queueInitialBookCompositions, readBook, readInitialBookReady, runBookComposition } from "@7book/domain/books";
import { readActivity } from "@7book/domain/activity";
import { libraryImport } from "@7book/domain/account-gallery";
import { refreshAutomaticPicks } from "@7book/domain/memories";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { detachBookPhotos } from "@7book/domain/photo-removal";
import { createBookFromPhotos, reconcileBookImportIntents, registerBookIntent } from "@7book/domain/projects";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { hosted } from "@7book/domain/credits";
import type { IngestionTask } from "@7book/domain/task-state";

async function run() {
  assert.ok(["/seven_v2_test", "/seven_stage1_initial_ready"].includes(new URL(process.env.DATABASE_URL!).pathname));
  assert.equal(hosted, false);
  const owner = randomUUID(), intent = randomUUID(), batch = randomUUID();
  const assets = Array.from({ length: 5 }, () => randomUUID());
  const uploads = assets.map(() => randomUUID());
  const last = 3;
  await pool.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
    VALUES($1::uuid,'initial-book-readiness',$1::uuid::text,'Readiness fixture',true)`, [owner]);
  const library = await libraryImport(owner);
  const place = await transaction(async tx => {
    await registerBookIntent(tx, owner, library, intent);
    await tx.query(`INSERT INTO import_batch(id,project,owner,client_key,book_intent,expected_files)
      VALUES($1,$2,$3,$1::uuid::text,$4,$5)`, [batch, library, owner, intent, assets.length]);
    const { rows: [approval] } = await tx.query<{ id: string }>(`INSERT INTO import_approval(batch,quote,review_key)
      VALUES($1,'{}','fixture') RETURNING id`, [batch]);
    for (const [index, asset] of assets.entries()) {
      const checksum = createHash("sha256").update(asset).digest("hex");
      const raw = { "ExifIFD:DateTimeOriginal": `2026:02:0${index + 1} 12:00:00`, "ExifIFD:OffsetTimeOriginal": "+11:00" };
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$1::uuid::text,100,$1::uuid::text,4000,3000,'ready')`, [asset, owner, checksum]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES($1,$2,$3)", [library, owner, asset]);
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized)
        VALUES($1,2,$2,'{}',$3)`, [asset, raw, normalizeMetadata(raw)]);
      for (const purpose of ["analysis", "thumb", "preview"]) {
        await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
          VALUES($1,$2,$3,$4,4000,3000,$5)`, [asset, purpose, lock.preprocessingVersion, `fixtures/${asset}/${purpose}`, checksum]);
      }
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        VALUES($1,$2,$3,$4,$5,0)`, [asset, rubric, editorialVersion, checksum, { score: 84 }]);
      await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        VALUES($1,$2,$3,$4,$5::vector)`, [asset, embeddingSpace, lock.preprocessingVersion, checksum,
        JSON.stringify(Array.from({ length: 768 }, (_, n) => Number(n === index)))]);
      await tx.query(`INSERT INTO upload_session(id,project,owner,batch,name,bytes,state,approval,review_required,counted_device_file,asset)
        VALUES($1,$2,$3,$4,$5,100,$6,$7,true,true,$8)`, [uploads[index], library, owner, batch, `${asset}.jpg`,
        index === last ? "transferring" : "uploaded", approval.id, index === last ? null : asset]);
      if (index !== last) await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'',$2,$3)", [batch, `${asset}.jpg`, asset]);
    }
    return canonicalPlace(tx, owner, { source: "manual", label: "Repeated place", kind: "private" });
  });
  await changePhotoPlacement(owner, null, { op: "setPlace", assets: assets.slice(0, 4), place, request: randomUUID() });
  await changePhotoPlacement(owner, null, { op: "clearPlace", assets: [assets[4]], request: randomUUID() });

  // Reproduce the completion/link visibility race. Both transactions commit,
  // but the attaching draft cannot yet see the last recognized original and
  // the upload worker's earlier lookup cannot yet see the draft's source link.
  let recognized!: () => void, release!: () => void;
  const recognition = new Promise<void>(resolve => { recognized = resolve; });
  const finish = new Promise<void>(resolve => { release = resolve; });
  const completing = transaction(async tx => {
    await tx.query("SELECT id FROM import_batch WHERE id=$1 FOR NO KEY UPDATE", [batch]);
    await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'',$2,$3)", [batch, `${assets[last]}.jpg`, assets[last]]);
    await tx.query("UPDATE upload_session SET state='uploaded',asset=$2 WHERE id=$1", [uploads[last], assets[last]]);
    assert.equal((await tx.query("SELECT 1 FROM project_source_batch WHERE owner=$1 AND batch=$2", [owner, batch])).rowCount, 0);
    recognized();
    await finish;
    await schedulePlaceEvidence(tx, owner, [assets[last]]);
    await tx.query("UPDATE import_batch SET closed_at=now() WHERE id=$1", [batch]);
  });
  let project = "";
  try {
    await Promise.race([recognition, completing.then(() => { throw new Error("The held completion ended before the attachment race"); })]);
    assert.equal(await reconcileBookImportIntents(), true);
    project = (await pool.query<{ project: string }>("SELECT project FROM book_import_intent WHERE owner=$1 AND request_key=$2", [owner, intent])).rows[0].project;
    assert.ok(project);
    assert.equal(await readInitialBookReady(owner, project, intent, [batch]), false, "An unfinished upload must not forward");
  } finally {
    release();
    await completing;
  }
  const count = async () => (await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM project_asset WHERE project=$1 AND included", [project])).rows[0].count;
  assert.equal(await count(), 4, "The linked draft missed the last recognized original in the concurrent transaction");

  async function settle(target=project) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
        WHERE id=(SELECT id FROM processing_task WHERE owner=$1 AND kind='resolve_places' AND state='pending' ORDER BY id LIMIT 1) RETURNING *`, [owner]);
      if (!task) break;
      await runPlaceResolution(task, new AbortController().signal, { providers: [] });
      if (attempt === 49) throw new Error("The real place-resolution windows did not settle");
    }
    await refreshAutomaticPicks(target);
  }
  await settle();
  const partial = (await readBook(owner, project))!;
  assert.equal(partial.blocked, false);
  assert.equal(partial.manual, false);
  assert.equal(partial.visits.filter(visit => visit.included).length, 3);
  assert.equal(await readInitialBookReady(owner, project, intent, [batch]), false, "A fully approved source asset missing from the draft must block automatic forwarding");
  await queueInitialBookCompositions();
  assert.equal((await pool.query("SELECT 1 FROM processing_task WHERE kind='compose_book' AND input_key=$1",[project])).rowCount,0,"An incomplete source cannot start whole-book editing.");
  await pool.query("UPDATE book_import_intent SET issue='Transient attachment failure' WHERE owner=$1 AND request_key=$2", [owner, intent]);
  assert.equal(await reconcileBookImportIntents(), true, "Reconciliation must repair the linked but incomplete batch");
  assert.equal(await count(), 5);
  await settle();
  await queueInitialBookCompositions();
  const work=(await readActivity(owner,project)).find(item=>item.label==="Preparing your book");
  assert.ok(work?.link?.href===`/projects/${project}`,"New editor work appears in existing Activity with its authorised book.");
  assert.equal((await readActivity(randomUUID(),project)).length,0);
  const { rows: [composition] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
    WHERE kind='compose_book' AND input_key=$1 AND state='pending' RETURNING *`, [project]);
  assert.ok(composition,"A complete new draft queues Recommended automatically.");
  await runBookComposition(composition,new AbortController().signal);
  const complete = (await readBook(owner, project))!;
  assert.equal(complete.book.length_mode,"recommended");
  assert.equal(complete.book.editorial_pending,false);
  assert.ok((await pool.query("SELECT 1 FROM project WHERE id=$1 AND book_composition IS NOT NULL",[project])).rowCount,"Automatic composition must publish real recipes.");
  assert.equal(await readInitialBookReady(owner, project, intent, [batch]), true);
  assert.equal(complete.blocked, false);
  assert.equal(complete.manual, false);
  assert.equal(new Set(complete.scene.pages.filter(page => page.memory && page.frames.length).map(page => page.memory)).size, 4);
  assert.ok("omissions" in complete);
  assert.equal(complete.omissions, 1, "A deliberately unplaced photo remains outside the memories");
  assert.equal(await reconcileBookImportIntents(), false, "A fully reconciled intent is not queued again");
  assert.equal(await readInitialBookReady(owner, project, randomUUID(), [batch]), false);
  assert.equal(await readInitialBookReady(randomUUID(), project, intent, [batch]), false);
  await transaction(tx => detachBookPhotos(tx, [project], [assets[0]]));
  await settle();
  assert.equal(await reconcileBookImportIntents(), false, "A deliberate removal must never be attached by reconciliation");
  assert.equal(await count(), 4);
  assert.equal((await pool.query("SELECT included FROM project_asset WHERE project=$1 AND asset=$2", [project, assets[0]])).rows[0].included, false);
  assert.equal(await readInitialBookReady(owner, project, intent, [batch]), true, "Deliberate exclusion is a settled choice");
  const fallbackProject=await createBookFromPhotos(owner,assets,randomUUID());
  await settle(fallbackProject);
  await queueInitialBookCompositions();
  const {rows:[held]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
    WHERE kind='compose_book' AND input_key=$1 AND state='pending' RETURNING *`,[fallbackProject]);
  assert.ok(held,"A complete new fallback has an eligible initial task.");
  const inspected=(await readBook(owner,fallbackProject))!;
  assert.equal(inspected.blocked,false);
  assert.equal(inspected.book.editorial_pending,false,"An explicitly inspected complete fallback fences the late initial plan.");
  await runBookComposition(held,new AbortController().signal);
  const unchanged=(await readBook(owner,fallbackProject))!;
  assert.equal(unchanged.book.revision,inspected.book.revision);
  assert.deepEqual(unchanged.scene.pages,inspected.scene.pages);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].n, 0);
  console.log("Concurrent recognized upload and draft link: absent asset blocks forwarding, durable reconciliation repairs all four place-days, explicit clear/removal and no repeated assessment preserved.");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
