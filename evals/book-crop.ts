import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction } from "@7book/db";
import { editBoard } from "@7book/domain/board";
import { editBook, readBook } from "@7book/domain/books";
import { editMemory, editMemorySchema, readMemory } from "@7book/domain/memories";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos } from "@7book/domain/projects";
import { cropRegion, projectCropTransform } from "@7book/book/occurrences";

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_programme_crop", "Use the isolated crop fixture database.");
  const owner = randomUUID(), outsider = randomUUID();
  const assets = Array.from({ length: 3 }, () => randomUUID());
  const [place, otherPlace] = await transaction(async tx => {
    for (const id of [owner, outsider]) await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
      VALUES($1::uuid,'crop-fixture',$1::uuid::text,'Crop fixture',true)`, [id]);
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$4,100,'Crop fixture',4000,3000,'ready')`, [asset, owner, createHash("sha256").update(asset).digest("hex"), "fixture/" + asset]);
      const raw = { "ExifIFD:DateTimeOriginal": `2025:02:01 10:0${index}:00` };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",
        [asset, raw, normalizeMetadata(raw)]);
    }
    return [await canonicalPlace(tx, owner, { source: "manual", label: "Market", kind: "private" }),
      await canonicalPlace(tx, owner, { source: "manual", label: "Station", kind: "private" })];
  });
  await changePhotoPlacement(owner, null, { op: "setPlace", assets, place, request: randomUUID() });
  const project = await createBookFromPhotos(owner, assets, randomUUID());
  const reuse = await createBookFromPhotos(owner, assets, randomUUID());
  const before = (await readBook(owner, project))!;
  const reusedBefore = (await readBook(owner, reuse))!;
  const page = before.scene.pages.find(page => page.memory && page.frames.length > 1)!;
  assert.ok(page, "A real non-first collage frame must be present");
  const chosen = page.frames[1];
  const memory = page.memory!;
  assert.deepEqual(chosen.cropIntent, { x: .5, y: .5, zoom: 1 });
  const base = (await readMemory(owner, project, memory))!;
  const rawScene = { ...before.scene, pages: before.scene.pages.map(page => ({
    ...page, frames: page.frames.map(({ cropIntent: _intent, ...frame }) => frame),
  })) };
  assert.equal(before.previewHash, createHash("sha256").update(JSON.stringify(rawScene)).digest("hex"), "Default zoom must preserve the prior scene's print identity");
  const input = { op: "focal" as const, revision: base.memory.revision, bookRevision: before.book.revision,
    page: page.number, asset: chosen.asset, point: { x: .95, y: .02 }, zoom: 2.15 };
  assert.equal(editMemorySchema.safeParse({ ...input, zoom: 2.41 }).success, false);
  assert.equal(editMemorySchema.safeParse({ ...input, zoom: 0 }).success, false);
  await assert.rejects(editMemory(outsider, project, memory, input), /not found/i);
  await assert.rejects(editMemory(owner, project, memory, { ...input, bookRevision: input.bookRevision - 1 }), /book changed/i);
  const result = await editMemory(owner, project, memory, input);
  assert.ok(result.change);
  const edited = (await readBook(owner, project))!;
  const nextPage = edited.scene.pages.find(item => item.number === page.number)!;
  const next = nextPage.frames[1];
  const projected = projectCropTransform(chosen, cropRegion(before.scene.pages, page, chosen), { ...input.point, zoom: input.zoom });
  assert.deepEqual({ crop: next.crop, ppi: next.ppi }, projected);
  assert.deepEqual(next.cropIntent, { ...input.point, zoom: input.zoom });
  assert.equal(next.asset, chosen.asset);
  assert.deepEqual(nextPage.frames.filter(frame => frame.asset !== chosen.asset), page.frames.filter(frame => frame.asset !== chosen.asset));
  assert.ok(edited.warnings.some(warning => warning.asset === chosen.asset && warning.ppi === next.ppi) || next.ppi >= 300);
  assert.deepEqual((await readBook(owner, reuse))!.scene, reusedBefore.scene, "Cropping one book must preserve a second book's use of the asset");
  const state = async () => (await pool.query("SELECT focal_x,focal_y,crop_zoom FROM photo_editorial_intent WHERE project=$1 AND asset=$2", [project, chosen.asset])).rows[0];
  assert.deepEqual(await state(), { focal_x: input.point.x, focal_y: input.point.y, crop_zoom: input.zoom });
  await editBoard(owner, project, { op: "undo", change: result.change });
  assert.deepEqual((await readBook(owner, project))!.scene.pages, before.scene.pages, "Undo must restore physical crop, layout and neighbours exactly");
  assert.deepEqual(await state(), { focal_x: .5, focal_y: .5, crop_zoom: 1 });
  const current = (await readBook(owner, project))!;
  const restoredMemory = (await readMemory(owner, project, memory))!;
  const again = await editMemory(owner, project, memory, { ...input, revision: restoredMemory.memory.revision, bookRevision: current.book.revision });
  assert.ok(again.change);
  await changePhotoPlacement(owner, project, { op: "setPlace", assets: [chosen.asset], place: otherPlace, request: randomUUID() });
  const moved = (await pool.query("SELECT memory,crop_zoom FROM memory_asset WHERE project=$1 AND asset=$2", [project, chosen.asset])).rows[0];
  assert.notEqual(moved.memory, memory);
  assert.equal(moved.crop_zoom, input.zoom);
  await assert.rejects(editBoard(owner, project, { op: "undo", change: again.change }), /cannot be undone|changed/i);
  await changePhotoPlacement(owner, project, { op: "clearPlace", assets: [chosen.asset], request: randomUUID() });
  assert.equal((await pool.query("SELECT 1 FROM memory_asset WHERE project=$1 AND asset=$2", [project, chosen.asset])).rowCount, 0);
  assert.equal((await state()).crop_zoom, input.zoom);
  await changePhotoPlacement(owner, project, { op: "setPlace", assets: [chosen.asset], place, request: randomUUID() });
  const rejoined = (await readBook(owner, project))!;
  assert.ok(rejoined.scene.pages.flatMap(page => page.frames).some(frame => frame.asset === chosen.asset && frame.cropIntent?.zoom === input.zoom));
  await editBook(owner, project, { op: "photo_fit", revision: rejoined.book.revision, fit: "fit" });
  const fit = (await readBook(owner, project))!;
  const fitPage = fit.scene.pages.find(item => item.memory && item.frames.some(frame => frame.asset === chosen.asset))!;
  const fitFrame = fitPage.frames.find(frame => frame.asset === chosen.asset)!;
  assert.deepEqual(fitFrame.crop, { x: 0, y: 0, w: fitFrame.width, h: fitFrame.height });
  assert.equal(fitFrame.cropIntent, undefined);
  const fitMemory = (await readMemory(owner, project, fitPage.memory!))!;
  await assert.rejects(editMemory(owner, project, fitPage.memory!, { ...input, revision: fitMemory.memory.revision, bookRevision: fit.book.revision, page: fitPage.number }), /switch photo framing/i);
  assert.equal((await state()).crop_zoom, input.zoom, "Fit retains deliberate Fill zoom for a future reflow");
  await editBook(owner, project, { op: "photo_fit", revision: fit.book.revision, fit: "fill" });
  const restoredFill = (await readBook(owner, project))!;
  assert.ok(restoredFill.scene.pages.flatMap(page => page.frames).some(frame => frame.asset === chosen.asset && frame.cropIntent?.zoom === input.zoom));

  // The smallest identifier is deliberately last. Compacted positions from a
  // temporary destination used to tie with the original first pick on Undo.
  const order = [...assets].sort().reverse();
  const reviewed = await readMemory(owner, project, memory);
  assert.ok(reviewed);
  await editMemory(owner, project, memory, { op: "selection", fields: { revision: reviewed.memory.revision,
    picks: order.map((asset, index) => ({ asset, pinned: index === 1 })), hero: order[0] } });
  const reviewedScene = (await readBook(owner, project))!;
  const movedAsset = order[2];
  const cropPage = reviewedScene.scene.pages.find(page => page.memory === memory && page.frames.some(frame => frame.asset === movedAsset))!;
  const reviewedMemory = (await readMemory(owner, project, memory))!;
  await editMemory(owner, project, memory, { op: "focal", revision: reviewedMemory.memory.revision,
    bookRevision: reviewedScene.book.revision, page: cropPage.number, asset: movedAsset, point: { x: .6, y: .4 }, zoom: 1.2 });
  const savedReview = (await readBook(owner, project))!;
  const projectionState = async () => ({
    picks: (await pool.query("SELECT asset,position,pinned FROM selection_item WHERE memory=$1 ORDER BY position", [memory])).rows,
    flags: (await pool.query("SELECT hero,automatic_picks,selection_accepted,protected,frame_order FROM memory WHERE id=$1", [memory])).rows[0],
    crops: (await pool.query("SELECT asset,focal_x,focal_y,crop_zoom,excluded FROM memory_asset WHERE memory=$1 ORDER BY asset", [memory])).rows,
  });
  const protectedBefore = await projectionState();
  const movedPick = await changePhotoPlacement(owner, project, { op: "setPlace", revision: savedReview.book.revision,
    assets: [movedAsset], place: otherPlace, request: randomUUID() });
  assert.equal(movedPick.placement[0].local_day, "2025-02-01");
  const reverted = await changePhotoPlacement(owner, project, { op: "undoPlacement", change: movedPick.change, request: randomUUID() });
  assert.deepEqual(await projectionState(), protectedBefore, "Placement Undo restores reviewed ordering, hero, partial pins and crops");
  assert.deepEqual((await readBook(owner, project))!.scene.pages, savedReview.scene.pages, "Placement Undo restores the actual printed frames");
  await assert.rejects(changePhotoPlacement(owner, project, { op: "undoPlacement", change: movedPick.change, request: randomUUID() }), { code: "PLACEMENT_CHANGED" });

  const secondMove = await changePhotoPlacement(owner, project, { op: "setPlace", revision: reverted.revision!,
    assets: [movedAsset], place: otherPlace, request: randomUUID() });
  const remaining = (await readMemory(owner, project, memory))!;
  await editMemory(owner, project, memory, { op: "pickOrder", revision: remaining.memory.revision, asset: order[0], other: order[1] });
  await changePhotoPlacement(owner, project, { op: "undoPlacement", change: secondMove.change, request: randomUUID() });
  const afterEdit = await projectionState();
  assert.deepEqual(afterEdit.picks.map(pick => pick.asset), [order[1], order[0], movedAsset], "A newer explicit order on the source visit survives the return");
  assert.deepEqual(afterEdit.picks.map(pick => pick.pinned), [true, false, false]);
  assert.deepEqual(afterEdit.crops, protectedBefore.crops);
  assert.equal(afterEdit.flags.hero, protectedBefore.flags.hero);

  const reuseBefore = (await readBook(owner, reuse))!;
  const automaticMove = await changePhotoPlacement(owner, reuse, { op: "setPlace", revision: reuseBefore.book.revision,
    assets: [movedAsset], place: otherPlace, request: randomUUID() });
  const automatic = await pool.query("SELECT automatic_picks FROM memory m WHERE project=$1 AND EXISTS(SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id)", [reuse]);
  assert.equal(automatic.rows.length, 2);
  assert.ok(automatic.rows.every(row => row.automatic_picks));
  await changePhotoPlacement(owner, reuse, { op: "undoPlacement", change: automaticMove.change, request: randomUUID() });
  assert.deepEqual(new Set((await readBook(owner, reuse))!.scene.pages.filter(page => page.memory).flatMap(page => page.frames.map(frame => frame.asset))), new Set(assets));
  console.log("Book crop: real domain preview projection, guarded save, permissions, exact Undo, cross-book isolation, place move/clear/rejoin and Fit preservation passed.");
}

run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
