import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction } from "@7book/db";
import { bookSettingsSchema, editBook, queueInitialBookCompositions, readBook, readBookSettingsPreview, runBookComposition } from "@7book/domain/books";
import { editMemory, readMemory, refreshAutomaticPicks } from "@7book/domain/memories";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { sealBookProposal } from "@7book/domain/book-proposal";
import type { IngestionTask } from "@7book/domain/task-state";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import { createBookFromPhotos, renameBook } from "@7book/domain/projects";

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_programme_editorial", "Use the isolated editorial fixture database");
  const owner = randomUUID(), editor = randomUUID(), viewer = randomUUID();
  const assets = Array.from({ length: 9 }, () => randomUUID());
  const days = [1,1,1,1,2,2,3,3,4];
  const place = await transaction(async tx => {
    for (const account of [owner, editor, viewer]) await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
      VALUES($1::uuid,'editorial-fixture',$1::uuid::text,'Editorial fixture',true)`, [account]);
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$4,100,'Editorial fixture',4000,3000,'ready')`, [asset, owner, createHash("sha256").update(asset).digest("hex"), "fixture/" + asset]);
      const raw = { "ExifIFD:DateTimeOriginal": `2025:02:0${days[index]} 10:0${index}:00` };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)", [asset, raw, normalizeMetadata(raw)]);
    }
    return canonicalPlace(tx, owner, { source: "manual", label: "Market", kind: "private", point:{latitude:-37.8,longitude:145} });
  });
  await changePhotoPlacement(owner, null, { op: "setPlace", assets, place, request: randomUUID() });
  const project = await createBookFromPhotos(owner, assets, randomUUID());
  await pool.query("INSERT INTO project_share(project,viewer,role) VALUES($1,$2,'edit'),($1,$3,'view')", [project, editor, viewer]);
  let book = (await readBook(owner, project))!;
  assert.equal(book.visits.length,4);
  for (const [index, visit] of book.visits.entries()) {
    const data = (await readMemory(owner, project, visit.id))!;
    const picks = data.picks.slice(0, [3,1,2,1][index]);
    assert.equal(picks.length,[3,1,2,1][index]);
    await editMemory(owner,project,visit.id,{op:"selection",fields:{revision:data.memory.revision,picks,hero:picks[0].asset}});
  }
  book = (await readBook(owner,project))!;
  const settings = bookSettingsSchema.parse({...book.book,size:"21x21",map:false,include_cover:true,include_closing:false,page_layout:"auto",photo_fit:"fill",length_mode:"current"});
  const initial = await readBookSettingsPreview(owner,project,{revision:book.book.revision,settings});
  await editBook(owner,project,{op:"settingsApply",revision:book.book.revision,request:randomUUID(),settings,proposalHash:initial.proposalHash});
  book = (await readBook(owner,project))!;
  const originalPages = book.scene.pages;
  assert.equal(book.photos.length,7);
  assert.equal(originalPages.length,5,"Baseline compact geometry should be four interior pages and cover");
  const desired = {...settings,length_mode:"custom" as const,custom_inside_pages:5};
  const requested = {revision:book.book.revision,settings:desired,asset:book.photos[1].id,role:"interior" as const};
  const before = JSON.stringify((await pool.query("SELECT to_jsonb(p) AS project,(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM memory m WHERE m.project=p.id) AS memories,(SELECT count(*) FROM board_change WHERE project=p.id) AS history FROM project p WHERE id=$1",[project])).rows[0]);
  const proposed = await readBookSettingsPreview(owner,project,requested);
  assert.equal(proposed.insidePages,5,"Custom 5 must use actual legal recipes");
  assert.equal(proposed.pages,6);
  assert.equal(proposed.blocked,false,proposed.issues.join(" "));
  assert.equal(proposed.removedPhotos,0);
  const now = JSON.stringify((await pool.query("SELECT to_jsonb(p) AS project,(SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM memory m WHERE m.project=p.id) AS memories,(SELECT count(*) FROM board_change WHERE project=p.id) AS history FROM project p WHERE id=$1",[project])).rows[0]);
  assert.equal(now,before,"Preview and Cancel perform no writes");
  const impossible = await readBookSettingsPreview(owner,project,{...requested,settings:{...desired,custom_inside_pages:3}});
  assert.equal(impossible.blocked,true);
  await assert.rejects(readBookSettingsPreview(viewer,project,requested),/not found/i);
  const apply = {op:"settingsApply" as const,revision:book.book.revision,request:randomUUID(),settings:desired,proposalHash:proposed.proposalHash};
  const expired = sealBookProposal(proposed.proposalHash.split(".")[1],Date.now()-20*60_000);
  await assert.rejects(editBook(owner,project,{...apply,request:randomUUID(),proposalHash:expired}),/expired/i);
  const receipt = await editBook(owner,project,apply);
  assert.ok(receipt.change);
  assert.deepEqual(await editBook(owner,project,apply),receipt);
  const approved = (await readBook(owner,project))!;
  assert.equal(approved.scene.pages.length,6);
  assert.equal(new Set(approved.scene.pages.filter(page=>page.memory).map(page=>page.memory)).size,4);
  assert.deepEqual(approved.photos.map(p=>p.id),book.photos.map(p=>p.id));
  assert.equal(approved.blocked,false,approved.issues.join(" "));
  await assert.rejects(editBook(owner,project,{op:"size",revision:approved.book.revision,size:"28x21"}),/preview/i);
  assert.equal((await readBook(owner,project))!.book.revision,approved.book.revision);
  await editBook(owner,project,{op:"settingsUndo",revision:receipt.revision,change:receipt.change});
  book = (await readBook(owner,project))!;
  assert.deepEqual(book.scene.pages,originalPages);
  const stale = await readBookSettingsPreview(owner,project,{...requested,revision:book.book.revision});
  await renameBook(owner,project,book.book.title,"Edited title");
  await assert.rejects(editBook(owner,project,{...apply,request:randomUUID(),revision:book.book.revision,proposalHash:stale.proposalHash}),/book changed/i);
  book = (await readBook(owner, project))!;
  const retry = await readBookSettingsPreview(owner, project, {...requested, revision:book.book.revision});
  const accepted = await editBook(owner,project,{...apply,request:randomUUID(),revision:book.book.revision,proposalHash:retry.proposalHash});
  assert.ok(accepted.change);
  const five = (await readBook(owner,project))!;
  const extra = assets.find(asset => !five.photos.some(photo => photo.id === asset))!;
  const another = await transaction(tx => canonicalPlace(tx,owner,{source:"manual",kind:"private",label:"Other market"}));
  const pending = await readBookSettingsPreview(owner,project,{...requested,revision:five.book.revision,settings:{...desired,custom_inside_pages:7}});
  await changePhotoPlacement(owner,project,{op:"setPlace",revision:five.book.revision,assets:[extra],place:another,request:randomUUID()});
  const changed = (await readBook(owner,project))!;
  assert.equal(changed.book.custom_inside_pages,5,"Keep the actual requested Custom setting after new membership.");
  assert.equal(changed.visits.length,5);
  assert.equal(new Set(changed.scene.pages.filter(page=>page.memory&&page.frames.length).map(page=>page.memory)).size,5);
  assert.equal(changed.blocked,true,"A changed requested length cannot export silently.");
  assert.ok(changed.issues.some(issue=>issue.includes("5 requested")));
  await assert.rejects(editBook(owner,project,{...apply,request:randomUUID(),revision:five.book.revision,settings:{...desired,custom_inside_pages:7},proposalHash:pending.proposalHash}),/book changed/i);
  await assert.rejects(editBook(owner,project,{op:"export",revision:changed.book.revision,request:randomUUID(),manualReview:true,acceptResolution:true,expectedCover:changed.cover?.id??null,expectedPreview:changed.previewHash}),/requested|review/i);
  for (let attempt=0;attempt<50;attempt++) {
    const {rows:[placeTask]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
      WHERE id=(SELECT id FROM processing_task WHERE owner=$1 AND kind='resolve_places' AND state='pending' ORDER BY id LIMIT 1) RETURNING *`,[owner]);
    if (!placeTask) break;
    await runPlaceResolution(placeTask,new AbortController().signal,{providers:[]});
    if (attempt===49) throw new Error("Place windows did not settle");
  }
  await refreshAutomaticPicks(project);
  await queueInitialBookCompositions();
  const {rows:[repair]}=await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
    WHERE kind='compose_book' AND input_key=$1 AND state='pending' RETURNING *`,[project]);
  assert.ok(repair,"The existing outbox must schedule repair for changed membership.");
  const {rows:[renewed]}=await pool.query<IngestionTask>("UPDATE processing_task SET lease_token=gen_random_uuid() WHERE id=$1 RETURNING *",[repair.id]);
  const revisionBeforeRepair=(await readBook(owner,project))!.book.revision;
  await runBookComposition(repair,new AbortController().signal);
  assert.equal((await readBook(owner,project))!.book.revision,revisionBeforeRepair,"Expired lease must not publish.");
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1 AND lease_token=$2",[renewed.id,renewed.lease_token])).rows[0].state,"running");
  await runBookComposition(renewed,new AbortController().signal);
  const repaired=(await readBook(owner,project))!;
  assert.equal(repaired.book.custom_inside_pages,5);
  assert.equal(repaired.blocked,true,"Repair cannot silently change an unaffected prior spread.");
  assert.equal(repaired.book.editorial_pending,false);
  const next=await readBookSettingsPreview(owner,project,{...requested,revision:repaired.book.revision});
  assert.equal(next.blocked,false,next.issues.join(" "));
  assert.equal(next.insidePages,5);
  assert.equal(next.pages,6);
  await editBook(owner,project,{...apply,request:randomUUID(),revision:repaired.book.revision,proposalHash:next.proposalHash});
  const corrected=(await readBook(owner,project))!;
  assert.equal(corrected.blocked,false);
  assert.equal(corrected.photos.length,8);
  assert.ok(corrected.photos.some(photo=>photo.id===extra));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,0);
  console.log("Four visits, all seven reviewed picks, five inside plus cover, no-write preview, infeasible target, atomic Apply/replay/Undo, stale/role denial, new membership and safe Custom repair passed.");
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
