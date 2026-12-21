import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { addBatchToBook, createProject } from "@7book/domain/projects";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { auditPlaceDayMemories } from "@7book/domain/place-day";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import { personalPlaceProvider } from "@7book/domain/place-providers";
import type { IngestionTask } from "@7book/domain/task-state";
import { readBoard } from "@7book/domain/board";
import { galleryPhotoLimit } from "@7book/contracts/photos";
import { createGallerySelection, applyGallerySelection, browseGalleryResults, toggleGalleryDays } from "@7book/domain/gallery-selection";
import { readAccountGallery } from "@7book/domain/account-gallery";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  const owner = randomUUID(), library = randomUUID(), batch = randomUUID(), large = randomUUID();
  const photos = Array.from({ length: 523 }, (_, index) => ({ id: randomUUID(), index, day: index % 13 + 1, place: index % 7, known: index % 11 !== 0 }));
  const started = performance.now();
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'fixture',$1::uuid::text,'Scale fixture',true)", [owner]);
    await tx.query(`INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true))
      ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
    await tx.query("INSERT INTO project(id,owner,title,library_import) VALUES ($1,$2,'Fixture library',true)", [library, owner]);
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES ($1,$3,$4,'noisy',now()),($2,$3,$4,'large',now())", [batch, large, library, owner]);
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
      SELECT id,$1,replace(id::text,'-',''),id::text,100,'Fixture '||index,4000,3000,'ready'
      FROM jsonb_to_recordset($2::jsonb) x(id uuid,index int)`, [owner, JSON.stringify(photos)]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical)
      SELECT id,2,jsonb_build_object('ExifIFD:DateTimeOriginal','2025:02:'||lpad(day::text,2,'0')||' 10:00:00'), '{}'
      FROM jsonb_to_recordset($1::jsonb) x(id uuid,day int)`, [JSON.stringify(photos)]);
    await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset)
      SELECT $1,'','Fixture '||index,id FROM jsonb_to_recordset($2::jsonb) x(id uuid,index int)`, [batch, JSON.stringify(photos)]);
    // A batch beyond the browser gallery cap contains queued transfers, which must be
    // attached on the server without asking the browser to enumerate thumbnails.
    await tx.query(`WITH inserted AS (INSERT INTO asset(owner,sha256,original_key,bytes,name,state)
      SELECT $1,md5($2::text||':'||i),$2::text||'/'||i,100,'Queued '||i,'queued' FROM generate_series(1,$3::int) i RETURNING id,name)
      INSERT INTO imported_photo_name(batch,directory,filename,asset) SELECT $2::uuid,'',name,id FROM inserted`, [owner, large, galleryPhotoLimit + 1]);
  });
  let manualActions = 0;
  for (let place = 0; place < 7; place++) {
    const ids = photos.filter((photo) => photo.known && photo.place === place).map(({ id }) => id);
    await changePhotoPlacement(owner, null, { op: "namePlace", place: { label: "Place " + place }, assets: ids, request: randomUUID() });
    manualActions++;
  }
  const project = await createProject(owner, { title: "Noisy batch", batches: [batch] });
  const board = await readBoard(owner, project);
  const expected = new Set(photos.filter(({ known }) => known).map(({ day, place }) => `${day}/${place}`));
  assert.equal(board.memories.length, expected.size);
  assert.equal(board.tray.length, photos.filter(({ known }) => !known).length);
  assert.deepEqual(await transaction((tx) => auditPlaceDayMemories(tx, project)), []);
  const taskCounts = async () => (await pool.query<{ kind: string; count: number }>("SELECT kind,count(*)::int FROM processing_task WHERE owner=$1 GROUP BY kind ORDER BY kind", [owner])).rows;
  const before = await taskCounts();
  await transaction((tx) => schedulePlaceEvidence(tx, owner, photos.map(({ id }) => id)));
  assert.deepEqual(await taskCounts(), before);
  assert.equal(before.some(({ kind }) => kind === "group"), false);
  const resolutionStart = performance.now();
  let runs = 0;
  for (;;) {
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',attempt=attempt+1,
      lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes' WHERE id=(SELECT id FROM processing_task
      WHERE owner=$1 AND kind='resolve_places' AND state='pending' ORDER BY id LIMIT 1) RETURNING *`, [owner]);
    if (!task) break;
    assert.ok(++runs <= 30, "The dirty windows should converge");
    await runPlaceResolution(task, new AbortController().signal, { providers: [personalPlaceProvider], shadow: false, rules: new Set(), calendar: [] });
  }
  const { rows: [metrics] } = await pool.query<{ assets: number; calls: number; assignments: number }>(`SELECT coalesce(sum(r.asset_count),0)::int AS assets,
    coalesce(sum(r.provider_calls),0)::int AS calls,coalesce(sum(r.assignment_count),0)::int AS assignments
    FROM place_resolution_run r JOIN place_resolution_window w ON w.id=r.window_id WHERE w.owner=$1`, [owner]);
  assert.equal(metrics.assets, photos.length);
  assert.equal(metrics.assignments, 0);
  assert.equal((await readBoard(owner, project)).tray.length, 48);
  await transaction((tx) => schedulePlaceEvidence(tx, owner, photos.map(({ id }) => id)));
  assert.equal((await pool.query("SELECT count(*)::int FROM processing_task WHERE owner=$1 AND kind='resolve_places' AND state='pending'", [owner])).rows[0].count, 0);
  const resolutionElapsedMs = Math.round(performance.now() - resolutionStart);
  const big = await createProject(owner, { title: "Beyond gallery limit" });
  const request = randomUUID();
  const attached = await addBatchToBook(owner, big, large, request);
  assert.equal(attached.assets.length, galleryPhotoLimit + 1);
  assert.deepEqual(await addBatchToBook(owner, big, large, request), attached);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM project_asset WHERE project=$1 AND included", [big])).rows[0].n, galleryPhotoLimit + 1);
  const first = await readAccountGallery(owner, big);
  assert.equal(first.total, galleryPhotoLimit + 1);
  assert.ok(first.next);
  const last = await readAccountGallery(owner, big, false, undefined, { after: first.next! });
  assert.equal(last.photos.length, 1);
  assert.equal(last.total, first.total);
  const snapshotStarted = performance.now();
  const fixed = await createGallerySelection(owner, { project: big, filter: "all", day: "", membership: "" }, new AbortController().signal);
  assert.equal(fixed.count, galleryPhotoLimit + 1);
  const browse = { project: big, filter: "all" as const, day: "" as const, membership: "" as const, sort: "latest" as const };
  const firstResults = await browseGalleryResults(owner, browse, new AbortController().signal);
  assert.equal(firstResults.total, galleryPhotoLimit + 1);
  assert.ok(firstResults.next);
  const nextResults = await browseGalleryResults(owner, { ...browse, after: firstResults.next!, signature: firstResults.signature }, new AbortController().signal);
  assert.equal(nextResults.total, firstResults.total);
  assert.equal(new Set([...firstResults.photos, ...nextResults.photos].map(({ id }) => id)).size, firstResults.photos.length + nextResults.photos.length);
  const except = [first.photos[0].id, last.photos[0].id];
  const newcomer = randomUUID();
  await pool.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,state) VALUES($1,$2,$3,$4,100,'New arrival','queued')`,
    [newcomer, owner, newcomer.replaceAll("-", ""), newcomer]);
  await pool.query("INSERT INTO project_asset(project,owner,asset) VALUES($1,$2,$3)", [big, owner, newcomer]);
  const selectedView = await browseGalleryResults(owner, { ...browse, selected: { token: fixed.token, except } }, new AbortController().signal);
  assert.equal(selectedView.total, galleryPhotoLimit - 1);
  assert.ok(!selectedView.photos.some(({ id }) => [newcomer, ...except].includes(id)));
  const dayScope = { project: big, filter: "all" as const, day: "" as const, membership: "" as const, groupDays: [null], current: [], loaded: [newcomer, ...except] };
  const entireDay = await toggleGalleryDays(owner, { ...dayScope, prior: { token: fixed.token, except } }, new AbortController().signal);
  assert.equal(entireDay.count, galleryPhotoLimit + 2);
  assert.deepEqual([...entireDay.selected].sort(), [newcomer, ...except].sort());
  assert.ok(entireDay.token);
  const clearedDay = await toggleGalleryDays(owner, { ...dayScope, prior: { token: entireDay.token, except: [] } }, new AbortController().signal);
  assert.equal(clearedDay.count, 0);
  const outsider = randomUUID();
  await assert.rejects(applyGallerySelection(outsider, { op: "snapshotImpact", token: fixed.token, except, target: big }), { code: "SELECTION_CHANGED" });
  const impact = await applyGallerySelection(owner, { op: "snapshotImpact", token: fixed.token, except, target: big }) as { key: string };
  await applyGallerySelection(owner, { op: "snapshotRemove", token: fixed.token, except, target: big, impactKey: impact.key });
  const { rows: remaining } = await pool.query<{ asset: string }>("SELECT asset FROM project_asset WHERE project=$1 AND included ORDER BY asset", [big]);
  assert.deepEqual(remaining.map(({ asset }) => asset), [...except, newcomer].sort());
  const selectionElapsedMs = Math.round(performance.now() - snapshotStarted);
  console.log(JSON.stringify({ photos: photos.length, placeDays: expected.size, unknown: board.tray.length, manualActions, taskCounts: before,
    resolverRuns: runs, resolverMetrics: metrics, resolutionElapsedMs, beyondGalleryLimit: attached.assets.length, fixedSelection: fixed.count, selectionElapsedMs, elapsedMs: Math.round(performance.now() - started) }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
