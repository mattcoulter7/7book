import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction } from "@7book/db";
import { editBook, readBook, readBookSettingsPreview, type BookSettings } from "@7book/domain/books";
import { editMemory, readMemory } from "@7book/domain/memories";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos, renameBook } from "@7book/domain/projects";

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_programme_crop", "Use the isolated print-edit fixture database.");
  const owner = randomUUID(), editor = randomUUID(), viewer = randomUUID();
  const assets = Array.from({ length: 5 }, () => randomUUID());
  const place = await transaction(async tx => {
    for (const account of [owner, editor, viewer]) await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
      VALUES($1::uuid,'settings-fixture',$1::uuid::text,'Settings fixture',true)`, [account]);
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$4,100,'Settings fixture',4000,3000,'ready')`, [asset, owner, createHash("sha256").update(asset).digest("hex"), "fixture/" + asset]);
      const raw = { "ExifIFD:DateTimeOriginal": `2025:02:01 10:0${index}:00` };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)", [asset, raw, normalizeMetadata(raw)]);
    }
    return canonicalPlace(tx, owner, { source: "manual", label: "Market", kind: "private" });
  });
  await changePhotoPlacement(owner, null, { op: "setPlace", assets, place, request: randomUUID() });
  const project = await createBookFromPhotos(owner, assets, randomUUID());
  await pool.query("INSERT INTO project_share(project,viewer,role) VALUES($1,$2,'edit'),($1,$3,'view')", [project, editor, viewer]);
  const initial = (await readBook(owner, project))!;
  assert.equal(initial.book.paper_style, "warm");
  assert.equal(initial.book.cover_color, "paper");
  assert.equal(initial.photoSequence.length, assets.length);
  const memory = initial.visits[0].id;
  const firstMemory = (await readMemory(owner, project, memory))!;
  await editMemory(owner, project, memory, { op: "pickCount", revision: firstMemory.memory.revision, count: 4 });
  const first = (await readBook(owner, project))!;
  const collage = first.scene.pages.find(page => page.memory && page.frames.length > 1)!;
  const picked = collage.frames[0], cropped = collage.frames[1];
  assert.ok(cropped && picked.asset !== cropped.asset);
  await editMemory(owner, project, memory, { op: "pinPick", revision: first.memoryRevisions[memory], bookRevision: first.book.revision,
    page: collage.number, asset: picked.asset, pinned: true });
  const pinned = (await readBook(owner, project))!;
  await editMemory(owner, project, memory, { op: "focal", revision: pinned.memoryRevisions[memory], bookRevision: pinned.book.revision,
    page: collage.number, asset: cropped.asset, point: { x: .81, y: .18 }, zoom: 1.7 });
  let before = (await readBook(owner, project))!;
  const oldSettings: BookSettings = { size: before.book.size, photo_fit: before.book.photo_fit, pick_count: before.book.pick_count, map: before.book.map,
    include_cover: before.book.include_cover, include_closing: before.book.include_closing, page_layout: before.book.page_layout,
    cover_color: before.book.cover_color, captions: before.book.captions, paper_style: before.book.paper_style, audience: before.book.audience };
  const desired: BookSettings = { ...oldSettings, size: "28x21", photo_fit: "fit", pick_count: 3, page_layout: "single", cover_color: "plum", captions: false, map: false, include_closing: false };
  const counts = async () => (await pool.query(`SELECT p.revision,to_jsonb(p) AS project,
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM memory m WHERE m.project=p.id) AS memories,
    (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.memory,s.position) FROM selection_item s JOIN memory m ON m.id=s.memory WHERE m.project=p.id) AS picks,
    (SELECT count(*)::int FROM board_change WHERE project=p.id) AS history,
    (SELECT count(*)::int FROM processing_task t WHERE t.owner=p.owner) AS tasks,
    (SELECT count(*)::int FROM idempotency i WHERE i.owner=p.owner) AS requests
    FROM project p WHERE p.id=$1`, [project])).rows[0];
  const original = await counts();
  const request = { revision: before.book.revision, settings: desired, asset: cropped.asset, page: collage.number, role: "interior" as const };
  const proposal = await readBookSettingsPreview(owner, project, request);
  assert.equal(proposal.blocked, false, proposal.issues.join(" "));
  assert.equal(proposal.selected?.asset, cropped.asset);
  assert.equal(proposal.collages, 0);
  assert.equal(proposal.width > proposal.height, true);
  assert.equal(proposal.pages, proposal.insidePages + Number(desired.include_cover));
  assert.deepEqual(await counts(), original, "Preview, abandoning the settings and another read create no writes.");
  const impossible = await readBookSettingsPreview(owner, project, { ...request, settings: { ...desired, pick_count: 1 } });
  assert.ok(impossible.blocked && impossible.issues.some(issue => /photos you kept/i.test(issue)));
  await assert.rejects(editBook(owner, project, { op: "settingsApply", revision: before.book.revision, request: randomUUID(), settings: { ...desired, pick_count: 1 }, proposalHash: impossible.proposalHash }), /photos you kept/i);
  assert.deepEqual(await counts(), original);
  await assert.rejects(readBookSettingsPreview(viewer, project, request), /not found/i);
  const { audience: _audience, ...editorSettings } = desired;
  const shared = await readBookSettingsPreview(editor, project, { ...request, settings: editorSettings });
  assert.equal(shared.settings.audience, undefined);
  assert.equal(shared.blocked, false);
  await assert.rejects(readBookSettingsPreview(editor, project, request), /not found/i);
  const earlierExport = await editBook(owner, project, { op: "export", revision: before.book.revision, request: randomUUID(), manualReview: true,
    acceptResolution: true, expectedCover: before.cover?.id ?? null, expectedPreview: before.previewHash });
  const oldSnapshot = (await pool.query(`SELECT s.scene,s.content_hash FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1`, [earlierExport])).rows[0];
  await renameBook(owner, project, before.book.title, before.book.title + " edited");
  await assert.rejects(editBook(owner, project, { op: "settingsApply", revision: request.revision, request: randomUUID(), settings: desired, proposalHash: proposal.proposalHash }), /book changed/i);
  before = (await readBook(owner, project))!;
  const revised = await readBookSettingsPreview(owner, project, { ...request, revision: before.book.revision });
  assert.equal(revised.blocked, false);
  const body = { op: "settingsApply" as const, revision: before.book.revision, request: randomUUID(), settings: desired, proposalHash: revised.proposalHash };
  await assert.rejects(editBook(owner, project, { ...body, proposalHash: "0".repeat(64) }), /book changed/i);
  const receipt = await editBook(owner, project, body);
  assert.ok(receipt.change);
  assert.equal(receipt.revision, before.book.revision + 1);
  const applied = (await readBook(owner, project))!;
  assert.equal(applied.book.revision, receipt.revision);
  assert.equal(applied.book.size, desired.size);
  assert.equal(applied.book.cover_color, desired.cover_color);
  assert.equal(applied.book.page_layout, desired.page_layout);
  assert.equal(applied.scene.pages.length, revised.pages);
  assert.equal(applied.scene.pages.filter(page => page.memory && page.frames.length > 1).length, 0);
  assert.deepEqual(applied.scene.pages.find(page => page.number === revised.selected?.page), revised.page);
  assert.deepEqual(await editBook(owner, project, body), receipt, "Duplicate Apply returns the original receipt without writes.");
  assert.equal((await readBook(owner, project))!.book.revision, receipt.revision);
  const saved = (await readMemory(owner, project, memory))!;
  assert.equal(saved.memory.pick_count, 3);
  assert.equal(saved.memory.pick_limit_override, 4);
  assert.ok(saved.picks.some(pick => pick.asset === picked.asset && pick.pinned));
  assert.ok(saved.picks.some(pick => pick.asset === cropped.asset));
  assert.equal(saved.photos.find(photo => photo.id === cropped.asset)?.crop_zoom, 1.7);
  await editBook(owner, project, { op: "settingsUndo", revision: receipt.revision, change: receipt.change });
  const undone = (await readBook(owner, project))!;
  assert.deepEqual(undone.scene.pages, before.scene.pages, "One Undo restores the exact prior pages, picks, framing and cover.");
  assert.deepEqual((await pool.query(`SELECT s.scene,s.content_hash FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1`, [earlierExport])).rows[0], oldSnapshot);
  const editorProposal = await readBookSettingsPreview(editor, project, { ...request, revision: undone.book.revision, settings: editorSettings });
  await pool.query("UPDATE project_share SET role='view' WHERE project=$1 AND viewer=$2", [project, editor]);
  await assert.rejects(editBook(editor, project, { op: "settingsApply", revision: undone.book.revision, request: randomUUID(), settings: editorSettings,
    proposalHash: editorProposal.proposalHash }), /not found/i);
  assert.equal((await readBook(owner, project))!.book.revision, undone.book.revision);
  console.log("Book settings: read-only preview, protected max conflict, role denial, stale/tampered Apply, idempotent atomic save, exact Undo, preserved visit limit and immutable earlier snapshot passed.");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
