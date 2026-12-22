import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction } from "@7book/db";
import { bookFormats, type BookSize } from "@7book/book/formats";
import { editBook, readBook, readBookSettingsPreview, type BookSettings } from "@7book/domain/books";
import { editMemory } from "@7book/domain/memories";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos } from "@7book/domain/projects";
import { storagePath, checksum } from "@7book/storage";
import type { Scene } from "@7book/book/types";

type Evidence = { label: string; key: string; scene: Scene; pdfSha: string; archiveSha: string; imagesSha: string };

async function render(owner: string, project: string, label: string): Promise<Evidence> {
  const proof = (await readBook(owner, project))!;
  assert.ok(!proof.blocked, proof.issues.join(" "));
  const job = await editBook(owner, project, { op: "export", revision: proof.book.revision, request: randomUUID(), manualReview: true,
    acceptResolution: true, expectedCover: proof.cover?.id ?? null, expectedPreview: proof.previewHash });
  for (let index = 0; index < 240; index++) {
    const { rows: [status] } = await pool.query<{ state: string; issue: string | null; artifact: { key: string; pages: number }; scene: Scene }>(`SELECT e.state,e.issue,e.artifact,s.scene
      FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.id=$1`, [job]);
    if (status.state === "failed") throw new Error(status.issue ?? "Actual renderer failed");
    if (status.state === "done") {
      const saved = { ...proof.scene, pages: proof.scene.pages.map(page => ({ ...page, frames: page.frames.map(({ cropIntent: _intent, ...frame }) => frame) })) };
      // The durable scene is JSON; undefined optional properties and signed zero
      // have no serialized representation and cannot change the printed geometry.
      assert.deepEqual(status.scene.pages, JSON.parse(JSON.stringify(saved.pages)));
      assert.equal(status.artifact.pages, saved.pages.length);
      const key = status.artifact.key;
      return { label, key, scene: saved, pdfSha: await checksum(storagePath(key + "/book.pdf")),
        archiveSha: await checksum(storagePath(key + "/pages.zip")), imagesSha: await checksum(storagePath(key + "/page-images.zip")) };
    }
    await delay(500);
  }
  throw new Error("Actual renderer did not finish in two minutes");
}

function settings(book: NonNullable<Awaited<ReturnType<typeof readBook>>>["book"]): BookSettings {
  return { size: book.size, photo_fit: book.photo_fit, pick_count: book.pick_count, map: book.map, include_cover: book.include_cover,
    include_closing: book.include_closing, page_layout: book.page_layout, cover_color: book.cover_color, captions: book.captions,
    paper_style: book.paper_style, audience: book.audience };
}

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_programme_render", "Use the isolated actual-render fixture database.");
  const owner = randomUUID();
  const assets = Array.from({ length: 4 }, () => randomUUID());
  const place = await transaction(async tx => {
    await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'print-settings-render',$1::uuid::text,'Print fixture',true)`, [owner]);
    for (const [index, asset] of assets.entries()) {
      const key = `source/photo-${index}.jpg`;
      const bytes = await readFile(storagePath(key));
      const width = index % 2 ? 3600 : 4800, height = index % 2 ? 4800 : 3600;
      const day = index === 3 ? "2025:02:02" : "2025:02:01";
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,mime,width,height,state)
        VALUES($1,$2,$3,$4,$5,'Print fixture','image/jpeg',$6,$7,'ready')`, [asset, owner, createHash("sha256").update(bytes).digest("hex"), key, bytes.length, width, height]);
      const raw = { "ExifIFD:DateTimeOriginal": `${day} 10:0${index}:00` };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)", [asset, raw, normalizeMetadata(raw)]);
    }
    return canonicalPlace(tx, owner, { source: "manual", kind: "private", label: "Market", point: { latitude: -37.8, longitude: 145 } });
  });
  await changePhotoPlacement(owner, null, { op: "setPlace", assets, place, request: randomUUID() });
  const project = await createBookFromPhotos(owner, assets, randomUUID());
  const all: Evidence[] = [];
  const save = async (entry: Evidence) => {
    all.push(entry);
    await writeFile(storagePath("evidence.json"), JSON.stringify({ owner, project, exports: all }, null, 2));
    console.log(`${entry.label}: ${entry.scene.pages.length} real PDF and image pages; SHA256 ${entry.pdfSha}`);
  };
  const before = (await readBook(owner, project))!;
  assert.equal(before.book.paper_style, "warm");
  const original = await render(owner, project, "before-crop");
  await save(original);
  const page = before.scene.pages.find(page => page.memory && page.frames.length > 1)!;
  assert.ok(page, "A real collage must render before editing");
  const photo = page.frames[1];
  await editMemory(owner, project, page.memory!, { op: "focal", revision: before.memoryRevisions[page.memory!], bookRevision: before.book.revision,
    page: page.number, asset: photo.asset, point: { x: .75, y: .25 }, zoom: 1.85 });
  const edited = (await readBook(owner, project))!;
  const same = edited.scene.pages.find(item => item.number === page.number)!.frames[1];
  assert.ok(same.crop.w < photo.crop.w && same.ppi < photo.ppi);
  const cropped = await render(owner, project, "after-crop");
  assert.notEqual(cropped.pdfSha, original.pdfSha);
  await save(cropped);
  const formats = Object.keys(bookFormats) as BookSize[];
  for (const [index, size] of formats.entries()) {
    const book = (await readBook(owner, project))!;
    const requested = { ...settings(book.book), size, photo_fit: index % 2 ? "fit" as const : "fill" as const,
      page_layout: index % 3 ? "auto" as const : "single" as const, cover_color: index % 2 ? "plum" as const : "paper" as const,
      paper_style: "warm" as const, captions: index % 3 !== 1, map: size === "28x21", include_closing: size === "28x21" };
    const proposal = await readBookSettingsPreview(owner, project, { revision: book.book.revision, settings: requested, asset: photo.asset, role: "interior" });
    assert.equal(proposal.blocked, false, proposal.issues.join(" "));
    const receipt = await editBook(owner, project, { op: "settingsApply", revision: book.book.revision, request: randomUUID(), settings: requested, proposalHash: proposal.proposalHash });
    const result = await render(owner, project, size);
    assert.equal(result.scene.pages.length, proposal.pages);
    assert.deepEqual([result.scene.width, result.scene.height], [bookFormats[size].width, bookFormats[size].height]);
    await save(result);
    if (index === formats.length - 1 && receipt.change) {
      await editBook(owner, project, { op: "settingsUndo", revision: receipt.revision, change: receipt.change });
      const undone = await render(owner, project, "after-undo");
      const restored = { ...book.scene, pages: book.scene.pages.map(page => ({ ...page, frames: page.frames.map(({ cropIntent: _intent, ...frame }) => frame) })) };
      assert.deepEqual(undone.scene.pages, restored.pages);
      await save(undone);
    }
  }
  assert.equal(await checksum(storagePath(original.key + "/book.pdf")), original.pdfSha);
  assert.equal(await checksum(storagePath(original.key + "/pages.zip")), original.archiveSha);
  assert.equal(await checksum(storagePath(original.key + "/page-images.zip")), original.imagesSha);
  console.log("All catalogue formats exported through the real renderer. Earlier PDF and both page archives retain their exact bytes.");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
