import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { createProject } from "@7book/domain/projects";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { effectivePhotoPlacement, syncPlaceDayMemories } from "@7book/domain/place-day";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import { personalPlaceProvider, type PlaceProvider } from "@7book/domain/place-providers";
import { decidePlaceGroup, readPlaceQuestions } from "@7book/domain/place-questions";
import type { IngestionTask } from "@7book/domain/task-state";
import { mkdir, writeFile } from "node:fs/promises";
import { parseContextFile } from "@7book/domain/context-parsers";
import { activateContextFiles } from "@7book/domain/context-source";

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  const owner = randomUUID(), batch = randomUUID(), library = randomUUID();
  const assets = Array.from({ length: 8 }, () => randomUUID());
  const derivativeChecksum = (asset: string) => createHash("sha256").update(asset + ":analysis").digest("hex");
  const point = { latitude: -37.8, longitude: 145 };
  const raw = assets.map((_, index) => ({ "ExifIFD:DateTimeOriginal": `2025:02:01 ${index < 3 ? "09" : index < 5 ? "13" : index === 7 ? "15" : "16"}:0${index}:00`,
    "ExifIFD:OffsetTimeOriginal": "+11:00", ...(index < 2 ? { "Composite:GPSLatitude": point.latitude, "Composite:GPSLongitude": point.longitude } : {}),
    ...(index === 1 || index === 2 ? { "7book:Sidecars": { fixture: { source: "Google Photos", variantKey: "verified-capture" } } } : {}) }));
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'fixture',$1::uuid::text,'Resolver fixture',true)", [owner]);
    await tx.query("INSERT INTO project(id,owner,title,library_import) VALUES ($1,$2,'Fixture library',true)", [library, owner]);
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES ($1,$2,$3,'resolver',now())", [batch, library, owner]);
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES ($1,$2,$4,$1::uuid::text,100,$3,4000,3000,'ready')`, [asset, owner, "Photo " + index, createHash("sha256").update(asset).digest("hex")]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES ($1,2,$2,'{}',$3)", [asset, raw[index], normalizeMetadata(raw[index])]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        VALUES($1,'analysis',$2,$1::uuid::text,4000,3000,$3)`, [asset, lock.preprocessingVersion, derivativeChecksum(asset)]);
      await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,'',$2,$3)", [batch, "Photo " + index, asset]);
      if (index !== 2 && index !== 7) await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        VALUES ($1,$2,$3,$4,'{"venueText":"Museum"}',0)`, [asset, rubric, editorialVersion, derivativeChecksum(asset)]);
      if ([0, 1, 2, 3, 7].includes(index)) await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        VALUES($1,$2,$3,$4,$5::vector)`, [asset, embeddingSpace, lock.preprocessingVersion, derivativeChecksum(asset),
        JSON.stringify(Array.from({ length: 768 }, (_, dimension) => Number(dimension === 0)))]);
      if (index === 7) {
        await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
          VALUES ($1,$2,$3,'old-image','{"venueText":"Museum"}',0)`, [asset, rubric, editorialVersion]);
        await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
          VALUES($1,'obsolete-model',$2,$3,$4::vector)`, [asset, lock.preprocessingVersion, derivativeChecksum(asset),
          JSON.stringify(Array.from({ length: 768 }, (_, dimension) => Number(dimension === 1)))]);
      }
    }
  });
  const reference = await changePhotoPlacement(owner, null, { op: "namePlace", assets: [assets[0]], place: { label: "Museum", point }, request: randomUUID() });
  const museum = reference.placement[0].place_id!;
  const project = await createProject(owner, { title: "Resolver weekend", batches: [batch] });
  const other = await createProject(owner, { title: "Other copy", batches: [batch] });
  // Calendar is a local imported plan, not proof of physical presence.
  // An active event can supply a candidate; a cancelled event supplies none.
  const calendar = [
    "BEGIN:VCALENDAR","VERSION:2.0",
    "BEGIN:VEVENT","UID:resolver-active","DTSTART:20250201T020000Z","DTEND:20250201T030000Z","LOCATION:Museum","END:VEVENT",
    "BEGIN:VEVENT","UID:resolver-cancelled","DTSTART:20250201T050000Z","DTEND:20250201T060000Z","LOCATION:Museum","STATUS:CANCELLED","END:VEVENT",
    "END:VCALENDAR"
  ].join("\r\n");
  const calendarPath = ".local/resolver-fixture/" + owner + "/Calendar.ics";
  await mkdir(".local/resolver-fixture/" + owner,{recursive:true});
  await writeFile(calendarPath,calendar);
  const fingerprint = createHash("sha256").update(calendar).digest("hex");
  const parsed = await parseContextFile("calendar",calendarPath,"Calendar.ics",fingerprint);
  assert.equal(parsed.observations.length,2);
  await transaction(tx=>activateContextFiles(tx,owner,null,null,{scope:"library",activity:false},
    [{...parsed,path:"Calendar.ics",fingerprint}]));
  let calls = 0;
  const provider: PlaceProvider = { async lookup(query, signal) {
    calls++;
    if (query.context) return query.sign?.toLowerCase()==="museum" ? [{
      id:"overture:resolver-museum",externalId:"resolver-museum",source:"overture",label:"Museum",kind:"venue",point
    }] : [];
    return personalPlaceProvider.lookup(query, signal);
  } };
  const rules = new Set(["gps-sign", "context-sign", "variant", "bracket"] as const);
  async function claim(scope: string | null) {
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task t SET state='running',attempt=attempt+1,
      lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes' WHERE t.id=(SELECT t.id FROM processing_task t
      JOIN place_resolution_window w ON w.id::text=t.input_key WHERE w.owner=$1 AND w.project IS NOT DISTINCT FROM $2::uuid
      AND t.kind='resolve_places' AND t.state='pending' ORDER BY w.local_day,w.hour_bucket LIMIT 1) RETURNING t.*`, [owner, scope]);
    return task;
  }
  async function drain(scope: string | null, shadow = false) {
    for (let run = 0; run < 20; run++) {
      const task = await claim(scope);
      if (!task) return;
      await runPlaceResolution(task, new AbortController().signal, { providers: [provider], rules, shadow });
    }
    throw new Error("Resolution failed to converge");
  }
  async function current(scope: string | null, asset: string) {
    return (await effectivePhotoPlacement(pool, owner, scope, [asset]))[0];
  }
  const original = await effectivePhotoPlacement(pool, owner, project, assets);
  await drain(null, true);
  assert.deepEqual(await effectivePhotoPlacement(pool, owner, project, assets), original);
  await transaction((tx) => schedulePlaceEvidence(tx, owner, assets, true));
  await drain(null);
  for (const index of [0, 1, 2]) assert.equal((await current(project, assets[index])).place_id, museum, `Expected photo ${index} to resolve`);
  // An imported reservation or calendar plan alone does not locate a photo.
  for (const index of [3,4]) assert.equal((await current(project, assets[index])).place_id,null);
  assert.ok((await pool.query("SELECT count(*)::int AS n FROM context_candidate_dependency WHERE asset=ANY($1::uuid[])",[[assets[3],assets[4]]])).rows[0].n>0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_candidate_dependency WHERE asset=ANY($1::uuid[])",[[assets[5],assets[6]]])).rows[0].n,0);
  assert.equal((await current(project, assets[5])).place_id, null);
  assert.equal((await current(project, assets[6])).place_id, null);
  assert.equal((await current(project, assets[7])).place_id, null);
  assert.equal((await pool.query("SELECT decision->>'outcome' AS outcome FROM place_resolution_candidate WHERE asset=$1", [assets[7]])).rows[0].outcome, "unknown");
  const before = calls;
  const settled = await effectivePhotoPlacement(pool, owner, project, assets);
  await transaction((tx) => schedulePlaceEvidence(tx, owner, assets));
  await drain(null);
  assert.equal(calls, before);
  assert.deepEqual(await effectivePhotoPlacement(pool, owner, project, assets), settled);
  const group = (await readPlaceQuestions(owner, project)).find(({ assets: members }) => members.includes(assets[5]))!;
  assert.ok(group);
  assert.deepEqual(new Set(group.assets), new Set([assets[5], assets[6]]));
  const choice = { group: group.id, request: randomUUID(), excluded: [], decision: "skip" as const };
  await decidePlaceGroup(owner, project, choice);
  await decidePlaceGroup(owner, project, choice);
  assert.equal((await readPlaceQuestions(owner, project)).some(({ id }) => id === group.id), false);
  const otherGroup = (await readPlaceQuestions(owner, other)).find(({ assets: members }) => members.includes(assets[5]))!;
  assert.ok(otherGroup);
  const personalChoice = otherGroup.options.find(option => option.id === museum);
  assert.ok(personalChoice, "The known private place is available alongside imported candidates");
  const use = { group: otherGroup.id, request: randomUUID(), excluded: [assets[6]], decision: "use" as const, candidate: personalChoice.id };
  assert.deepEqual(await decidePlaceGroup(owner, other, use), await decidePlaceGroup(owner, other, use));
  assert.equal((await current(other, assets[5])).place_id, museum);
  assert.equal((await current(other, assets[6])).place_id, null);
  await assert.rejects(decidePlaceGroup(owner, other, { ...use, request: randomUUID() }), { code: "PLACE_CHANGED" });
  // A group remains useful until all of its distinct candidates have been rejected.
  let remaining = (await readPlaceQuestions(owner, other)).find(({ assets: members }) => members.includes(assets[6]));
  assert.ok(remaining);
  const offered = remaining.options.length;
  assert.ok(offered > 0);
  for (let option = 0; option < offered && remaining; option++) {
    const rejected = remaining.options[0].id;
    await decidePlaceGroup(owner, other, { group: remaining.id, request: randomUUID(), excluded: [], decision: "reject", candidate: rejected });
    remaining = (await readPlaceQuestions(owner, other)).find(({ assets: members }) => members.includes(assets[6]));
    assert.ok(!remaining?.options.some(candidate => candidate.id === rejected));
  }
  assert.equal((await readPlaceQuestions(owner, other)).some(({ assets: members }) => members.includes(assets[6])), false);
  const correction = await changePhotoPlacement(owner, project, { op: "correctCapture", day: "2025-02-02", assets: [assets[1]], request: randomUUID() });
  assert.equal((await current(project, assets[1])).place_id, museum);
  assert.equal((await current(project, assets[1])).local_day, "2025-02-02");
  await drain(project);
  assert.equal((await current(other, assets[1])).local_day, "2025-02-01");
  await changePhotoPlacement(owner, project, { op: "undoPlacement", change: correction.change, request: randomUUID() });
  await changePhotoPlacement(owner, project, { op: "clearPlace", assets: [assets[1]], request: randomUUID() });
  await drain(project);
  assert.equal((await current(project, assets[1])).mode, "clear");
  assert.equal((await current(project, assets[1])).place_id, null);
  await changePhotoPlacement(owner, project, { op: "resumePlace", assets: [assets[1]], request: randomUUID() });
  assert.equal((await current(project, assets[1])).place_id, museum);

  // A provider is deliberately held while an explicit edit invalidates its leased window.
  await transaction((tx) => schedulePlaceEvidence(tx, owner, assets, true));
  const task = await claim(null);
  let entered!: () => void, release!: () => void;
  const gathering = new Promise<void>((resolve) => { entered = resolve; });
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const slow: PlaceProvider = { async lookup(query, signal) { entered(); await waiting; return provider.lookup(query, signal); } };
  const running = runPlaceResolution(task, new AbortController().signal, { providers: [slow], rules, shadow: false });
  await gathering;
  await changePhotoPlacement(owner, null, { op: "namePlace", assets: [assets[1]], place: { label: "Other venue" }, request: randomUUID() });
  release();
  await running;
  assert.equal((await current(null, assets[1])).label, "Other venue");
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1", [task.id])).rows[0].state, "pending");
  await drain(null);
  assert.equal((await current(null, assets[1])).label, "Other venue");
  assert.equal((await current(null, assets[2])).place_id, null);

  // The late metadata is processed for the affected capture only, with the old window dirtied too.
  const newRaw = { ...raw[0], "ExifIFD:DateTimeOriginal": "2025:02:03 09:00:00" };
  await transaction(async (tx) => {
    await tx.query("UPDATE asset_metadata SET raw=$2,normalized=$3 WHERE asset=$1", [assets[0], newRaw, normalizeMetadata(newRaw)]);
    await schedulePlaceEvidence(tx, owner, [assets[0]]);
    await syncPlaceDayMemories(tx, project, [assets[0]]);
  });
  await drain(null);
  assert.equal((await current(project, assets[0])).local_day, "2025-02-03");
  // A released or expired lease is not enough to write an automatic placement.
  const delayed = { ...raw[7], "Composite:GPSLatitude": point.latitude, "Composite:GPSLongitude": point.longitude };
  await transaction(async (tx) => {
    await tx.query("UPDATE asset_metadata SET raw=$2,normalized=$3 WHERE asset=$1", [assets[7], delayed, normalizeMetadata(delayed)]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      VALUES ($1,$2,$3,$4,'{"venueText":"Museum"}',0)`, [assets[7], rubric, editorialVersion, derivativeChecksum(assets[7])]);
    await schedulePlaceEvidence(tx, owner, [assets[7]]);
  });
  const expired = await claim(null);
  await pool.query("UPDATE processing_task SET lease_until=now()-interval '1 second' WHERE id=$1", [expired.id]);
  await runPlaceResolution(expired, new AbortController().signal, { providers: [provider], rules, shadow: false });
  assert.equal((await current(null, assets[7])).place_id, null);
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1", [expired.id])).rows[0].state, "pending");
  const prior = (await pool.query("SELECT value FROM service_setting WHERE key='place_automatic_disabled'")).rows[0];
  try {
    await pool.query("INSERT INTO service_setting(key,value) VALUES('place_automatic_disabled','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    await drain(null);
    assert.equal((await current(null, assets[7])).place_id, null);
  } finally {
    if (prior) await pool.query("UPDATE service_setting SET value=$1 WHERE key='place_automatic_disabled'", [JSON.stringify(prior.value)]);
    else await pool.query("DELETE FROM service_setting WHERE key='place_automatic_disabled'");
  }
  await transaction((tx) => schedulePlaceEvidence(tx, owner, [assets[7]], true));
  await drain(null);
  assert.equal((await current(null, assets[7])).place_id, museum);
  console.log(JSON.stringify({ scenario: "scope, shadow, replay, imported plan, stale worker, late metadata", assets: assets.length, initialPlaced: 3, unchangedCalls: 0, adapterCalls: calls }));
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
