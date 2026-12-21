import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pool, transaction } from "@7book/db";
import { dryRunConversion, prepareConversion, advanceConversion, activateConversion, rollbackConversion, conversionReview, acknowledgeConversion } from "@7book/domain/place-day-conversion";
import { readBoard } from "@7book/domain/board";
import { readBook, editBook } from "@7book/domain/books";
import { editLibrary } from "@7book/domain/library";
import { registerPhotoUpload } from "@7book/domain/photo-ingestion";
import { storagePath } from "@7book/storage";
import { chromium } from "playwright";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  const render = process.argv.includes("--render");
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, render ? "/seven_v2_e2e" : "/seven_v2_test", "Use the isolated v2 fixture database.");
  const owner = randomUUID(), viewer = randomUUID(), original = randomUUID(), memory = randomUUID();
  const token = randomUUID();
  const assets = [randomUUID(), randomUUID()];
  const originals = new Map<string, { key: string; digest: string; bytes: number; width: number; height: number }>();
  if (render) {
    const source = `.local/v2-ingestion-evidence/${owner}`;
    await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", source]);
    await mkdir(storagePath(`fixtures/${owner}`), { recursive: true });
    for (const [index, asset] of assets.entries()) {
      const bytes = await readFile(`${source}/photo-${index}.jpg`);
      const key = `fixtures/${owner}/${asset}.jpg`;
      await writeFile(storagePath(key), bytes);
      originals.set(asset, { key, bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex"),
        width: index === 0 ? 2400 : 1800, height: index === 0 ? 1800 : 2400 });
    }
  }
  async function finished(job: string) {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const { rows: [result] } = await pool.query<{ state: string; artifact: { key: string; pages: number; pdfBytes: number; pageImages: boolean }; issue: string }>(
        "SELECT state,artifact,issue FROM export_job WHERE id=$1", [job]);
      assert.notEqual(result.state, "failed", result.issue);
      if (result.state === "done") {
        assert.ok(result.artifact.pages && result.artifact.pageImages);
        return result.artifact;
      }
      assert.ok(Date.now() < deadline, "Conversion export did not render");
      await delay(500);
    }
  }
  await transaction(async (tx) => {
    for (const id of [owner, viewer]) await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'v2-conversion',$1::uuid::text,'Fixture',true)", [id]);
    if (render) {
      await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner,"Conversion fixture",owner + "@example.test"]);
      await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())', [owner, token]);
    }
    await tx.query("INSERT INTO project(id,owner,title) VALUES ($1,$2,'Original book')", [original, owner]);
    await tx.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,'edit')", [original, viewer]);
    await tx.query(`INSERT INTO memory(id,project,position,title,title_manual,location,location_confirmed,start_date,end_date,
      selection_accepted,automatic_picks,context_note,note_printable) VALUES ($1,$2,1,'Our museum',true,'Museum',true,'2025-02-01','2025-02-01',true,false,'Our day',true)`, [memory, original]);
    const corrections = { placeLabel: "Museum", latitude: -37.8, longitude: 145, placeEvidence: "confirmed" };
    for (const asset of assets) {
      const file = originals.get(asset);
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES ($1,$2,$3,$4,$5,'Museum photo',$6,$7,'ready')`, [asset, owner, file?.digest ?? asset.replaceAll("-",""), file?.key ?? "fixture/" + asset,
          file?.bytes ?? 100, file?.width ?? 4000, file?.height ?? 3000]);
      if (file) await tx.query(`INSERT INTO asset_derivative(asset,purpose,storage_key,width,height,checksum)
        SELECT $1,purpose,$2,$3,$4,$5 FROM (VALUES ('thumb'),('preview')) d(purpose)`, [asset,file.key,file.width,file.height,file.digest]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,corrections) VALUES ($1,2,$2,'{}',$3)",
        [asset, { "ExifIFD:DateTimeOriginal": "2025:02:01 10:00:00", "7book:Corrections": corrections }, corrections]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)", [original, owner, asset]);
      await tx.query("INSERT INTO memory_asset(memory,project,asset,stack,provenance,focal_x) VALUES ($1,$2,$3,$3,'confirmed',.7)", [memory, original, asset]);
    }
    await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$2,1,true)", [memory, assets[0]]);
    await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$2,2,false)", [memory, assets[1]]);
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, assets[1]]);
    await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [original, { kind: "manual" }]);
    await tx.query("INSERT INTO photo_metadata_change(owner,project,photos,automatic) VALUES ($1,$2,$3,false)", [owner, original, JSON.stringify(assets.map((asset) => ({ asset, before: {}, after: corrections })))]);
  });
  const before = (await readBook(owner, original))!;
  const oldExport = await editBook(owner, original, { op: "export", revision: before.book.revision, request: randomUUID(),
    expectedCover: before.cover?.id ?? null, expectedPreview: before.previewHash, manualReview: true, acceptResolution: true });
  assert.ok(oldExport);
  const oldArtifact = render ? await finished(oldExport) : null;
  const oldPdf = oldArtifact ? await readFile(storagePath(oldArtifact.key + "/book.pdf")) : null;
  const dry = await dryRunConversion(owner, original);
  assert.deepEqual(await dryRunConversion(owner, original), dry);
  assert.equal(dry.report.keys.length, 1);
  const conversion = await prepareConversion(owner, original);
  assert.ok(conversion.draft);
  assert.equal((await prepareConversion(owner, original)).draft, conversion.draft);
  const first = await advanceConversion(owner, conversion.id, 1);
  assert.equal(first.cursor, 1);
  const complete = await advanceConversion(owner, conversion.id, 1);
  assert.equal(complete.state, "preview", JSON.stringify(complete.report));
  const board = await readBoard(owner, conversion.draft);
  assert.equal(board.memories.length, 1);
  assert.equal(board.memories[0].title, "Our museum");
  assert.equal(board.memories[0].accent, (await readBoard(owner, original)).memories[0].accent);
  assert.deepEqual(board.memories[0].photos.filter((photo) => photo.pinned).map(({ id }) => id), [assets[0]]);
  assert.deepEqual(board.memories[0].photos.filter(({ position }) => position).sort((a,b) => a.position! - b.position!).map(({ id }) => id), assets);
  assert.equal(board.memories[0].hero, assets[1]);
  assert.equal(board.order.kind, "manual");
  assert.equal((await pool.query("SELECT count(*)::int AS total FROM project_share WHERE project=$1", [conversion.draft])).rows[0].total, 0);
  const preview = (await readBook(owner, conversion.draft))!;
  assert.equal(preview.book.conversion_draft, true);
  assert.equal(preview.book.title, before.book.title);
  assert.equal(preview.blocked, false);
  await assert.rejects(editLibrary(owner, conversion.draft, { op: "remove", assets: [assets[0]] }), { code: "CONVERSION_REVIEW" });
  await assert.rejects(editLibrary(owner, conversion.draft, { op: "attach", assets: [assets[0]] }), { code: "CONVERSION_REVIEW" });
  const draftUpload = randomUUID();
  await assert.rejects(registerPhotoUpload({ owner, project: conversion.draft, upload: draftUpload, batch: randomUUID(), name: "unexpected.jpg", bytes: 100 }), { code: "BOOK_NOT_FOUND" });
  assert.equal((await pool.query("SELECT 1 FROM upload_session WHERE id=$1", [draftUpload])).rowCount, 0);
  await assert.rejects(editBook(owner, conversion.draft, { op: "export", revision: preview.book.revision, request: randomUUID(),
    expectedCover: preview.cover?.id ?? null, expectedPreview: preview.previewHash, manualReview: true, acceptResolution: true }), { code: "CONVERSION_REVIEW" });
  if (render) {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
      await authenticate(context, token);
      const page = await context.newPage();
      await page.goto(`/projects/${conversion.draft}?view=book&page=2`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText("Conversion preview", { exact: true }).waitFor();
      await page.getByText("Review and activate this conversion before exporting.", { exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Manage access", exact: true }).count(), 0);
      assert.equal(await page.getByRole("link", { name: "Add photos", exact: true }).count(), 0);
      await page.locator(".book-spread svg image").first().waitFor();
      await page.evaluate(async () => {
        for (const node of document.querySelectorAll<SVGImageElement>(".book-spread svg image")) {
          const image = new Image();
          image.src = node.href.baseVal;
          await image.decode();
        }
      });
      await page.evaluate(() => document.fonts.ready);
      await mkdir(".local/v2-browser-evidence", { recursive: true });
      await page.screenshot({ path: ".local/v2-browser-evidence/conversion-preview-390.png", fullPage: true });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: ".local/v2-browser-evidence/conversion-preview-1440.png", fullPage: true });
      await context.close();
    } finally { await browser.close(); }
  }
  assert.equal(await activateConversion(owner, conversion.id), conversion.draft);
  if (render) {
    const activated = (await readBook(owner, conversion.draft))!;
    assert.equal(activated.book.title, before.book.title);
    const convertedExport = await editBook(owner, conversion.draft, { op: "export", revision: activated.book.revision, request: randomUUID(),
      expectedCover: activated.cover?.id ?? null, expectedPreview: activated.previewHash, manualReview: true, acceptResolution: true });
    assert.ok(convertedExport);
    const artifact = await finished(convertedExport);
    assert.equal(artifact.pages, preview.scene.pages.length);
    await writeFile(".local/v2-ingestion-evidence/conversion-render.json", JSON.stringify({ original, oldExport, oldArtifact, converted: conversion.draft, convertedExport, artifact }));
    console.log(JSON.stringify({ oldExport, oldArtifact, convertedExport, artifact }));
  }
  assert.equal(await rollbackConversion(owner, conversion.id), original);
  if (oldArtifact && oldPdf) {
    assert.deepEqual(await readFile(storagePath(oldArtifact.key + "/book.pdf")), oldPdf);
    for (const file of originals.values()) assert.equal(createHash("sha256").update(await readFile(storagePath(file.key))).digest("hex"), file.digest);
  }
  assert.deepEqual(await dryRunConversion(owner, original), dry);
  assert.ok((await pool.query("SELECT 1 FROM export_job WHERE id=$1 AND project=$2", [oldExport, original])).rowCount);
  // A resumed draft may not publish a stale source inventory.
  await pool.query("UPDATE project SET title='Changed source',revision=revision+1 WHERE id=$1", [original]);
  const stale = await prepareConversion(owner, original);
  await advanceConversion(owner, stale.id, 1);
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1", [original]);
  await assert.rejects(advanceConversion(owner, stale.id), { code: "CONVERSION_CHANGED" });
  // Place assignment copied from a previous suggestion is kept, but records its
  // original provenance so it cannot act as independent automatic evidence.
  await pool.query(`UPDATE asset_metadata SET raw=jsonb_set(raw,'{7book:Corrections,automaticPlaceSource}','"reference"'::jsonb,true) WHERE asset=$1`, [assets[1]]);
  const copied = await prepareConversion(owner, original);
  const copiedResult = await advanceConversion(owner, copied.id);
  assert.equal(copiedResult.state, "preview");
  const { rows: [decision] } = await pool.query<{ mode: string; source: string }>("SELECT mode,source FROM photo_place_decision WHERE project=$1 AND asset=$2", [copied.draft, assets[1]]);
  assert.equal(decision.mode, "manual");
  assert.equal(decision.source, "conversion-copied");
  await rollbackConversion(owner, copied.id);
  // Two legacy memories with distinct copies now identify one place-day. A
  // conflict report preserves both originals and requires an exact preview review.
  const secondMemory = randomUUID();
  await transaction(async (tx) => {
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, assets[0]]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1 AND asset=$2", [memory, assets[1]]);
    await tx.query(`INSERT INTO memory(id,project,position,title,title_manual,location,location_confirmed,start_date,end_date,context_note,note_printable)
      VALUES ($1,$2,2,'Second title',true,'Museum',true,'2025-02-01','2025-02-01','Second story',true)`, [secondMemory, original]);
    await tx.query("UPDATE memory_asset SET memory=$2 WHERE project=$1 AND asset=$3", [original, secondMemory, assets[1]]);
    await tx.query("UPDATE project SET revision=revision+1 WHERE id=$1", [original]);
  });
  const merged = await prepareConversion(owner, original);
  const mergedResult = await advanceConversion(owner, merged.id);
  assert.equal(mergedResult.state, "conflict");
  assert.ok(mergedResult.report.conflicts.some((conflict) => conflict.includes("Merged memories")));
  await assert.rejects(activateConversion(owner, merged.id), { code: "CONVERSION_REVIEW" });
  const review = await conversionReview(owner, merged.id);
  await assert.rejects(acknowledgeConversion(owner, merged.id, { revision: review.revision, reportHash: "0".repeat(64) }), { code: "CONVERSION_REVIEW" });
  await acknowledgeConversion(owner, merged.id, review);
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1", [merged.draft]);
  await assert.rejects(activateConversion(owner, merged.id), { code: "CONVERSION_REVIEW" });
  await acknowledgeConversion(owner, merged.id, await conversionReview(owner, merged.id));
  assert.equal(await activateConversion(owner, merged.id), merged.draft);
  await rollbackConversion(owner, merged.id);
  await transaction(async (tx) => {
    await tx.query("UPDATE project_asset SET overrides=jsonb_build_object('googlePlaceId','fixture-venue-a') WHERE project=$1 AND asset=$2", [original, assets[0]]);
    await tx.query("UPDATE project_asset SET overrides=jsonb_build_object('googlePlaceId','fixture-venue-b') WHERE project=$1 AND asset=$2", [original, assets[1]]);
    await tx.query("INSERT INTO project_venue_relation(project,first_id,second_id,relation,reviewed) VALUES($1,'fixture-venue-a','fixture-venue-b','same',true)", [original]);
    await tx.query("UPDATE project SET revision=revision+1 WHERE id=$1", [original]);
  });
  const relation = await prepareConversion(owner, original);
  const related = await advanceConversion(owner, relation.id);
  assert.equal(related.report.keys.length, 1);
  assert.match(related.report.keys[0].key, /^reviewed:/u);
  const { rows: alias } = await pool.query<{ namespace: string; external_id: string }>(`SELECT namespace,external_id FROM place_alias WHERE owner=$1
    AND external_id IN ('fixture-venue-a','fixture-venue-b','reviewed:fixture-venue-a')`, [owner]);
  assert.deepEqual(alias, [{ namespace: "conversion:" + original, external_id: "reviewed:fixture-venue-a" }]);
  assert.equal((await readBoard(owner, relation.draft!)).memories.length, 1);
  await rollbackConversion(owner, relation.id);
  console.log("Dry-run repeated, chunk checkpoint resumed, editorial copy and pin preserved, sharing unchanged, activation and rollback passed");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
