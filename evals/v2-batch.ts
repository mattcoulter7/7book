import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { archiveProject, createProject } from "@7book/domain/projects";
import { requirePlacementVersion } from "@7book/domain/photo-placement";
import { correctPhotos, readAccountGallery } from "@7book/domain/account-gallery";
import { changePhotoPlacement, canonicalPlace } from "@7book/domain/photo-placement";
import { readBoard, editBoard } from "@7book/domain/board";
import { readBook, editBook } from "@7book/domain/books";
import { editMemory, readMemory, substituteStandout } from "@7book/domain/memories";
import { auditPlaceDayMemories, syncPlaceDayMemories } from "@7book/domain/place-day";
import { queueGrouping, groupPhoto } from "@7book/domain/memory-grouping";
import { editLibrary, undoBookRemoval } from "@7book/domain/library";
import { photoRemovalImpact } from "@7book/domain/photo-removal";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { storagePath } from "@7book/storage";
import { lock } from "@7book/ai";
import { createGallerySelection, toggleGalleryDays, narrowGallerySelection, applyGallerySelection } from "@7book/domain/gallery-selection";

async function run() {
  const render = process.argv.includes("--render");
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, render ? "/seven_v2_e2e" : "/seven_v2_test", "Use the isolated v2 fixture database.");
  const started = performance.now();
  const owner = randomUUID();
  const library = randomUUID();
  const batches = [randomUUID(), randomUUID()];
  const captures = [
    ...Array.from({ length: 16 }, (_, i) => ({ place: "museum", at: `2025:02:01 09:${String(i).padStart(2,"0")}:00` })),
    ...Array.from({ length: 3 }, (_, i) => ({ place: null, at: `2025:02:01 09:45:0${i}` })),
    ...Array.from({ length: 11 }, (_, i) => ({ place: "cafe", at: `2025:02:01 10:${String(i * 4).padStart(2,"0")}:00` })),
    ...Array.from({ length: 5 }, (_, i) => ({ place: "museum", at: `2025:02:01 14:00:0${i}` })),
    ...Array.from({ length: 4 }, (_, i) => ({ place: "museum", at: `2025:02:02 09:00:0${i}` })),
  ].map((capture) => ({ ...capture, id: randomUUID() }));
  const originals = new Map<string, { digest: string; bytes: number; key: string;
    derivatives: Record<string, { key: string; width: number; height: number; checksum: string }> }>();
  if (render) {
    const source = ".local/v2-ingestion-evidence/" + owner;
    await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", source, "39"]);
    await mkdir(storagePath("fixtures/" + owner), { recursive: true });
    for (const [index, capture] of captures.entries()) {
      const buffer = await readFile(source + "/photo-" + index + ".jpg");
      const key = `fixtures/${owner}/${capture.id}.jpg`;
      await writeFile(storagePath(key), buffer);
      // The browser fixture must have the same real thumbnail and preview files
      // as a prepared photo; an original alone only supplies the full-size path.
      const prefix = `derivatives/${owner}/${capture.id}/v${lock.preprocessingVersion}`;
      const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ original: key, prefix, operation: "prepare" }), signal: AbortSignal.timeout(90_000),
      });
      assert.ok(response.ok, `Image fixture preparation failed (${response.status})`);
      const prepared = await response.json() as { derivatives: { [purpose: string]: { key: string; width: number; height: number; checksum: string } } };
      for (const purpose of ["thumb", "preview", "analysis"]) {
        const file = prepared.derivatives[purpose];
        assert.equal(file.key, `${prefix}/${purpose}.jpg`);
        assert.ok(file.width > 0 && file.height > 0);
        assert.equal(createHash("sha256").update(await readFile(storagePath(file.key))).digest("hex"), file.checksum);
      }
      originals.set(capture.id, { digest: createHash("sha256").update(buffer).digest("hex"), bytes: buffer.length, key, derivatives: prepared.derivatives });
    }
  }
  const places = await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'fixture',$1::uuid::text,'V2 batch fixture',true)", [owner]);
    await tx.query(`INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true))
      ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
    await tx.query("INSERT INTO project(id,owner,title,library_import) VALUES ($1,$2,'Fixture library',true)", [library, owner]);
    for (const [index, batch] of batches.entries()) await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES ($1,$2,$3,$4,now())", [batch, library, owner, "zip-" + index]);
    for (const [index, capture] of captures.entries()) {
      const digest = createHash("sha256").update(capture.id).digest("hex");
      const original = originals.get(capture.id);
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES ($1,$2,$3,$4,$6,$5,$7,$8,'ready')`, [capture.id, owner, original?.digest ?? digest, original?.key ?? "fixtures/" + digest, "Photo " + index,
          original?.bytes ?? 100, render ? index % 2 ? 1800 : 2400 : 4000, render ? index % 2 ? 2400 : 1800 : 3000]);
      for (const [purpose, file] of Object.entries(original?.derivatives ?? {})) {
        await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`, [capture.id,purpose,lock.preprocessingVersion,file.key,file.width,file.height,file.checksum]);
      }
      const raw = { "ExifIFD:DateTimeOriginal": capture.at };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES ($1,2,$2,'{}',$3)",
        [capture.id, raw, normalizeMetadata(raw)]);
      await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,'',$2,$3)", [batches[index < 20 ? 0 : 1], "Photo " + index, capture.id]);
    }
    await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,'','Photo 0 reused',$2)", [batches[1], captures[0].id]);
    return {
      museum: await canonicalPlace(tx, owner, { source: "manual", label: "Museum", kind: "private" }),
      cafe: await canonicalPlace(tx, owner, { source: "manual", label: "Café", kind: "private" }),
    };
  });
  for (const key of ["museum", "cafe"] as const) await changePhotoPlacement(owner, null, {
    op: "setPlace", assets: captures.filter((capture) => capture.place === key).map(({ id }) => id), place: places[key], request: randomUUID(),
  });
  const input = { title: "Weekend", batches, requestKey: randomUUID() };
  const project = await createProject(owner, input);
  assert.equal(await createProject(owner, input), project);
  const other = await createProject(owner, { title: "Other weekend", batches });
  let board = await readBoard(owner, project);
  assert.equal(board.memories.length, 3);
  assert.equal(board.tray.length, 3);
  assert.equal(board.memories.reduce((sum, card) => sum + card.photos.length, 0), 36);
  await assert.rejects(pool.query("UPDATE memory_asset SET memory=$3 WHERE project=$1 AND asset=$2", [project, captures[0].id, board.memories.find((memory) => memory.location === "Café")!.id]), /v2 membership is derived/u);
  await assert.rejects(pool.query("UPDATE memory SET location='Old writer' WHERE id=$1", [board.memories[0].id]), /v2 memory locations/u);
  await assert.rejects(editBoard(owner, project, { op: "regroupPreview", revision: board.revision }), { code: "BOOK_VERSION" });
  await transaction((tx) => queueGrouping(tx, project, [captures[0].id]));
  assert.equal((await pool.query("SELECT count(*)::int FROM processing_task WHERE kind='group' AND payload->>'project'=$1", [project])).rows[0].count, 0);
  assert.equal(await transaction((tx) => groupPhoto(tx, { id: project, timezone: "Australia/Sydney", timezone_confirmed: false },
    { asset: captures[0].id, raw: {}, overrides: {} })), false);
  await transaction(async (tx) => {
    await tx.query("SELECT set_config('seven.place_projection','on',true)");
    await tx.query("UPDATE memory SET hero=NULL WHERE project=$1 AND hero=$2", [other, captures[0].id]);
    await tx.query("DELETE FROM memory_asset WHERE project=$1 AND asset=$2", [other, captures[0].id]);
    await tx.query("SELECT set_config('seven.place_projection','off',true)");
    assert.deepEqual(await auditPlaceDayMemories(tx, other), [captures[0].id]);
    await syncPlaceDayMemories(tx, other, [captures[0].id]);
    assert.deepEqual(await auditPlaceDayMemories(tx, other), []);
  });
  // Expanding or narrowing a prior selection may not silently refresh the
  // placement version of a photo that was corrected in another session.
  const selectedAsset = captures[0].id;
  const selectedPhoto = (await readAccountGallery(owner, other, false, [selectedAsset])).photos[0];
  const selectionScope = { project: other, filter: "all" as const, day: "" as const, membership: "" as const };
  const earlierSelection = await createGallerySelection(owner, { ...selectionScope, only: [selectedAsset, captures[1].id] }, new AbortController().signal);
  const laterCorrection = await changePhotoPlacement(owner, other, { op: "clearPlace", assets: [selectedAsset], request: randomUUID() });
  await assert.rejects(toggleGalleryDays(owner, { ...selectionScope, groupDays: [selectedPhoto.day], current: [selectedAsset],
    currentVersions: { [selectedAsset]: selectedPhoto.placementRevision ?? null } }, new AbortController().signal), { code: "PLACEMENT_CHANGED" });
  const narrowed = await narrowGallerySelection(owner, { token: earlierSelection.token, except: [], project: other, keep: [selectedAsset] });
  await assert.rejects(applyGallerySelection(owner, { op: "snapshotPlacement", token: narrowed.token, except: [], target: other,
    placement: { op: "setPlace", place: places.museum, request: randomUUID() } }), { code: "PLACEMENT_CHANGED" });
  await changePhotoPlacement(owner, other, { op: "undoPlacement", change: laterCorrection.change, request: randomUUID() });
  const cafe = board.memories.find((card) => card.location === "Café")!;
  const sunday = board.memories.find((card) => card.day === "2025-02-02")!;
  const walking = board.tray.map(({ id }) => id);
  const moved = await editBoard(owner, project, { op: "move", revision: board.revision, request: randomUUID(), assets: walking, from: null, target: { kind: "memory", memory: cafe.id } }) as { change: string };
  board = await readBoard(owner, project);
  assert.equal(board.tray.length, 0);
  assert.equal(board.memories.find((card) => card.id === cafe.id)?.photos.length, 14);
  await editBoard(owner, project, { op: "undo", change: moved.change });
  board = await readBoard(owner, project);
  assert.equal(board.tray.length, 3);
  const crossDayAction = { op: "move" as const, revision: board.revision, request: randomUUID(), assets: [sunday.photos[0].id], from: sunday.id, target: { kind: "memory" as const, memory: cafe.id } };
  const movedDay = await editBoard(owner, project, crossDayAction) as { change: string };
  assert.deepEqual(await editBoard(owner, project, crossDayAction), movedDay);
  board = await readBoard(owner, project);
  assert.equal(board.memories.length, 4);
  assert.equal(board.memories.find((card) => card.location === "Café" && card.day === "2025-02-02")?.photos.length, 1);
  assert.equal((await readBoard(owner, other)).memories.length, 3);
  assert.deepEqual(await transaction((tx) => auditPlaceDayMemories(tx, project)), []);
  const book = (await readBook(owner, project))!;
  assert.equal(book.blocked, false);
  assert.equal(new Set(book.scene.pages.filter((page) => page.memory && page.frames.length).map((page) => page.memory)).size, 4);
  assert.ok(book.scene.pages.every((page) => page.frames.every((frame) => !walking.includes(frame.asset))));
  const collage = book.scene.pages.find((page) => page.memory && page.frames.length > 1)!;
  assert.ok(collage, "The 39-photo fixture must produce a real collage");
  const memoryId = collage.memory!;
  const originalPicks = (await readMemory(owner, project, memoryId))!;
  const [left, right] = collage.frames.map(({ asset }) => asset);
  const ordered = await editMemory(owner, project, memoryId, { op: "frameSwitch", asset: left, other: right, revision: originalPicks.memory.revision,
    page: collage.number, bookRevision: book.book.revision });
  const switched = (await readMemory(owner, project, memoryId))!;
  assert.equal(switched.memory.automatic_picks, originalPicks.memory.automatic_picks);
  assert.deepEqual(new Set(switched.picks.map(({ asset }) => asset)), new Set(originalPicks.picks.map(({ asset }) => asset)));
  assert.equal(switched.picks.findIndex(({ asset }) => asset === left), originalPicks.picks.findIndex(({ asset }) => asset === right));
  assert.deepEqual(switched.photos.map(({ id, focal_x, focal_y }) => ({ id, focal_x, focal_y })), originalPicks.photos.map(({ id, focal_x, focal_y }) => ({ id, focal_x, focal_y })));
  const changedBook = (await readBook(owner, project))!;
  await editBook(owner, project, { op: "size", revision: changedBook.book.revision, size: "21x21" });
  await assert.rejects(editMemory(owner, project, memoryId, { op: "frameSwitch", asset: left, other: right, revision: switched.memory.revision,
    page: collage.number, bookRevision: changedBook.book.revision }), { code: "PREVIEW_CHANGED" });
  await editBoard(owner, project, { op: "undo", change: ordered.change! });
  assert.deepEqual((await readMemory(owner, project, memoryId))!.picks, originalPicks.picks);
  let currentBook = (await readBook(owner, project))!;
  await editBook(owner, project, { op: "size", revision: currentBook.book.revision, size: book.book.size });
  const available = originalPicks.photos.find((photo) => !photo.excluded && !originalPicks.picks.some(({ asset }) => asset === photo.id) &&
    !originalPicks.photos.some((other) => other.id !== left && other.stack === photo.stack && originalPicks.picks.some(({ asset }) => asset === other.id)));
  if (available) {
    const prior = (await readMemory(owner, project, memoryId))!;
    const proof = (await readBook(owner, project))!;
    const page = proof.scene.pages.find((page) => page.memory === memoryId && page.frames.some((frame) => frame.asset === left))!.number;
    const swapped = await editMemory(owner, project, memoryId, { op: "frameSwap", asset: available.id, replace: left, revision: prior.memory.revision,
      page, bookRevision: proof.book.revision });
    const result = (await readMemory(owner, project, memoryId))!;
    assert.equal(result.memory.automatic_picks, prior.memory.automatic_picks);
    assert.ok(result.picks.some(({ asset, pinned }) => asset === available.id && pinned));
    assert.ok(result.photos.find(({ id }) => id === left)?.excluded);
    await editBoard(owner, project, { op: "undo", change: swapped.change! });
    assert.deepEqual((await readMemory(owner, project, memoryId))!.picks, prior.picks);
  }
  const outside = (await readBoard(owner, project)).memories.find((memory) => memory.id !== memoryId && memory.photos.some((photo) => photo.position === null))!.photos.find((photo) => photo.position === null)!;
  currentBook = (await readBook(owner, project))!;
  await assert.rejects(substituteStandout(owner, project, { revision: currentBook.book.revision, asset: outside.id, memory: memoryId, replace: left }), { code: "PLACE_DAY_MISMATCH" });
  await assert.rejects(editBook(owner, project, { op: "export", revision: currentBook.book.revision, request: randomUUID(), expectedCover: currentBook.cover?.id ?? null,
    manualReview: true, acceptResolution: true }), { code: "PREVIEW_CHANGED" });
  const exportInput = { op: "export" as const, revision: currentBook.book.revision, request: randomUUID(), expectedCover: currentBook.cover?.id ?? null,
    expectedPreview: currentBook.previewHash, manualReview: true, acceptResolution: true };
  const exportId = await editBook(owner, project, exportInput);
  assert.ok(exportId);
  assert.equal(await editBook(owner, project, { ...exportInput, request: randomUUID() }), exportId);
  const snapshot = (await pool.query("SELECT s.scene FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1", [exportId])).rows[0];
  await editBoard(owner, project, { op: "undo", change: movedDay.change });
  assert.equal((await readBoard(owner, project)).memories.length, 3);
  assert.deepEqual((await pool.query("SELECT s.scene FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1", [exportId])).rows[0], snapshot);
  // A move that combines more than seven reviewed picks must keep the new membership
  // and preserve all editorial choices until the owner explicitly resolves the conflict.
  const beforeConflict = await readBoard(owner, project);
  const museum = beforeConflict.memories.find((card) => card.location === "Museum" && card.day === "2025-02-01")!;
  const cafeNow = beforeConflict.memories.find((card) => card.id === cafe.id)!;
  for (const [memory, count] of [[museum, 5], [cafeNow, 4]] as const) {
    const picked = memory.photos.slice(0, count).map(({ id }) => ({ asset: id, pinned: true }));
    await editMemory(owner, project, memory.id, { op: "selection", fields: { revision: memory.revision, picks: picked, hero: picked[0].asset } });
  }
  const moveReviewed = async () => {
    const fresh = await readBoard(owner, project);
    return await editBoard(owner, project, { op: "move", revision: fresh.revision, request: randomUUID(), assets: cafeNow.photos.slice(0, 4).map(({ id }) => id),
      from: cafe.id, target: { kind: "memory", memory: museum.id } }) as { change: string };
  };
  const conflictMove = await moveReviewed();
  const conflict = (await readMemory(owner, project, museum.id))!;
  assert.equal(conflict.savedPlacePicks.length, 9);
  assert.match(conflict.memory.place_pick_conflict!, /seven/u);
  assert.equal((await readBook(owner, project))!.blocked, true);
  await editBoard(owner, project, { op: "undo", change: conflictMove.change });
  assert.equal((await readMemory(owner, project, museum.id))!.picks.length, 5);
  assert.equal((await readMemory(owner, project, cafe.id))!.picks.length, 4);
  await moveReviewed();
  const review = (await readMemory(owner, project, museum.id))!;
  const chosen = review.savedPlacePicks.slice(0, 7).map(({ asset, pinned }) => ({ asset, pinned }));
  await editMemory(owner, project, museum.id, { op: "resolvePlacePicks", fields: { revision: review.memory.revision, picks: chosen, hero: chosen[0].asset } });
  const resolved = (await readMemory(owner, project, museum.id))!;
  assert.equal(resolved.memory.place_pick_conflict, null);
  assert.deepEqual(resolved.picks, chosen);
  assert.equal((await readBook(owner, project))!.blocked, false);
  await archiveProject(owner, other, true);
  const cleared = await changePhotoPlacement(owner, null, { op: "clearPlace", assets: [captures[0].id], request: randomUUID() });
  await archiveProject(owner, other, false);
  assert.ok((await readBoard(owner, other)).tray.some(({ id }) => id === captures[0].id));
  await changePhotoPlacement(owner, null, { op: "undoPlacement", change: cleared.change, request: randomUUID() });
  assert.equal((await readBoard(owner, other)).tray.length, 3);
  const beforeRemoval = await readBoard(owner, other);
  const otherSunday = beforeRemoval.memories.find((card) => card.day === "2025-02-02")!;
  const sundayAssets = otherSunday.photos.map(({ id }) => id);
  const impact = await photoRemovalImpact(owner, sundayAssets, other);
  assert.deepEqual(impact.books.map(({ pipelineVersion, empty }) => ({ pipelineVersion, empty })), [
    { pipelineVersion: 2, empty: [otherSunday.title] },
  ]);
  await assert.rejects(editLibrary(owner, other, { op: "remove", assets: sundayAssets }), { code: "REMOVAL_CHANGED" });
  await editLibrary(owner, other, { op: "remove", assets: sundayAssets, impactKey: impact.key });
  assert.ok(!(await readBoard(owner, other)).memories.some(({ id }) => id === otherSunday.id));
  assert.equal((await pool.query("SELECT id FROM memory WHERE id=$1", [otherSunday.id])).rowCount, 1);
  assert.equal((await pool.query("SELECT id FROM asset WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL", [sundayAssets])).rowCount, sundayAssets.length);
  await editLibrary(owner, other, { op: "attach", assets: sundayAssets });
  const reattached = await readBoard(owner, other);
  assert.equal(reattached.memories.find(({ id }) => id === otherSunday.id)?.photos.length, sundayAssets.length);
  const freshImpact = await photoRemovalImpact(owner, sundayAssets, other);
  const removed = await editLibrary(owner, other, { op: "remove", assets: sundayAssets, impactKey: freshImpact.key });
  assert.ok(removed && typeof removed === "object" && removed.change);
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1", [other]);
  await undoBookRemoval(owner, other, removed.change);
  assert.equal((await readBoard(owner, other)).memories.find(({ id }) => id === otherSunday.id)?.photos.length, sundayAssets.length);
  const afterRestore = await readBoard(owner, other);
  const otherCafe = afterRestore.memories.find((card) => card.location === "Café")!;
  const otherMuseum = afterRestore.memories.find((card) => card.location === "Museum" && card.day === "2025-02-01")!;
  const mixedDayMove = await editBoard(owner, other, { op: "move", revision: afterRestore.revision, request: randomUUID(),
    assets: [otherMuseum.photos[0].id, sundayAssets[0]], target: { kind: "memory", memory: otherCafe.id } }) as { change: string };
  const mixedDay = await readBoard(owner, other);
  assert.ok(mixedDay.memories.find((card) => card.location === "Café" && card.day === "2025-02-01")?.photos.some(({ id }) => id === otherMuseum.photos[0].id));
  assert.ok(mixedDay.memories.find((card) => card.location === "Café" && card.day === "2025-02-02")?.photos.some(({ id }) => id === sundayAssets[0]));
  await editBoard(owner, other, { op: "undo", change: mixedDayMove.change });
  assert.equal((await readBoard(owner, other)).memories.length, 3);
  const branch = await transaction(async (tx) => {
    const point = { latitude: -37.8, longitude: 145 };
    const first = await canonicalPlace(tx, owner, { source: "manual", kind: "private", label: "Same name", point });
    assert.equal(await canonicalPlace(tx, owner, { source: "manual", kind: "private", label: "Same name", point }), first);
    const second = await canonicalPlace(tx, owner, { source: "manual", kind: "private", label: "Same name", point: { ...point, longitude: 145.001 } });
    assert.notEqual(first, second);
    return first;
  });
  assert.ok(branch);
  const editor = randomUUID();
  await pool.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'fixture',$1::uuid::text,'Editor fixture',true)", [editor]);
  const foreign = await transaction((tx) => canonicalPlace(tx, editor, { label: "Another owner's place", source: "manual", kind: "private" }));
  await assert.rejects(changePhotoPlacement(owner, project, { op: "setPlace", assets: [captures[0].id], place: foreign, request: randomUUID() }), { code: "PLACE_UNAVAILABLE" });
  await assert.rejects(pool.query(`INSERT INTO photo_place_decision(owner,project,asset,place_id,mode,source,confidence)
    VALUES($1,$2,$3,$4,'manual','fixture','verified')`, [owner, other, walking[0], foreign]), { code: "23503" });
  await pool.query("INSERT INTO project_share(project,viewer,role) VALUES($1,$2,'edit')", [project, editor]);
  await assert.rejects(changePhotoPlacement(editor, project, { op: "setPlace", assets: [captures[0].id], place: branch, request: randomUUID() }), { code: "PLACE_UNAVAILABLE" });
  await assert.rejects(changePhotoPlacement(editor, project, { op: "namePlace", assets: [captures[0].id], place: { label: "Private new place" }, request: randomUUID() }), { code: "PLACE_UNAVAILABLE" });
  const shared = await changePhotoPlacement(editor, project, { op: "setPlace", assets: [captures[0].id], place: places.cafe, request: randomUUID() });
  assert.deepEqual(shared.placement, []);
  await pool.query("DELETE FROM project_share WHERE project=$1 AND viewer=$2", [project, editor]);
  await assert.rejects(changePhotoPlacement(editor, project, { op: "undoPlacement", change: shared.change, request: randomUUID() }), { code: "BOOK_NOT_FOUND" });
  assert.throws(() => requirePlacementVersion(project, { op: "clearPlace", assets: [captures[0].id], request: randomUUID() }), { code: "PLACEMENT_CHANGED" });
  await assert.rejects(transaction((tx) => correctPhotos(tx, owner, { op: "correct", project, assets: [captures[0].id], fields: { placeLabel: "Legacy edit" } })), { code: "BOOK_VERSION" });
  if (render) {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const { rows: [job] } = await pool.query<{ state: string; artifact: Record<string, unknown>; issue: string }>("SELECT state,artifact,issue FROM export_job WHERE id=$1", [exportId]);
      assert.notEqual(job.state, "failed", job.issue);
      if (job.state === "done") {
        assert.ok(job.artifact.pageImages);
        console.log(JSON.stringify({ rendered39: exportId, artifact: job.artifact }));
        await writeFile(".local/v2-ingestion-evidence/rendered-39.json", JSON.stringify({ owner, project, assets: captures.map(({ id }) => id), exportId }));
        break;
      }
      assert.ok(Date.now() < deadline, "The 39-photo render did not finish");
      await delay(500);
    }
  }
  console.log(JSON.stringify({ owner, project, photos: captures.length, placed: 36, unplaced: 3, placeDays: 3, crossDay: 4, snapshot: exportId, elapsedMs: Math.round(performance.now() - started) }));
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
