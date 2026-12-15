import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import type { Page } from "playwright";
import { pool, transaction } from "../packages/db";
import { editBook, readBook } from "../packages/domain/books";
import { boardAction, editBoard, readBoard } from "../packages/domain/board";
import { googleMapsFixture, googleMapsScript } from "./google-maps-fixture";
import { authenticate, seed } from "./wave31-fixture";

const evidencePath = ".local/wave31-evidence/release-020";

export async function verifyRelease020(page: Page) {
  await mkdir(evidencePath, { recursive: true });
  const fixture = await seed();
  await authenticate(page.context(), fixture.token);
  const owner = (await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project])).rows[0].owner;
  const project = randomUUID();
  const [near, far, unknown] = Array.from({ length: 3 }, () => randomUUID());
  const [nearPhoto, farPhoto, unknownPhoto, untagged] = fixture.assets.slice(6, 10);
  const [quick, slow, other] = fixture.assets.slice(450, 453);
  const uploadBatch = randomUUID();
  const clientKey = randomUUID();
  await transaction(async (tx) => {
    await tx.query("INSERT INTO project(id,owner,title,timezone) VALUES ($1,$2,'Time and place','Australia/Melbourne')", [project, owner]);
    await tx.query(`INSERT INTO project_asset(project,owner,asset) SELECT $1,$2,id FROM unnest($3::uuid[]) AS a(id)`,
      [project, owner, [nearPhoto, farPhoto, unknownPhoto, untagged]]);
    await tx.query(`INSERT INTO memory(id,project,position,title,description,selection_accepted)
      VALUES ($2,$1,1,'Near Melbourne','Walking around Melbourne.',true),($3,$1,3,'Far from Melbourne','A trip up the coast.',true),
      ($4,$1,2,'Unknown place','A day without a geotag.',true)`, [project, near, far, unknown]);
    for (const [memory, photo] of [[near, nearPhoto], [far, farPhoto], [unknown, unknownPhoto]]) {
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,stack,provenance) VALUES ($1,$2,$3,$3,'confirmed')`, [memory, project, photo]);
      await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$2,1,true)", [memory, photo]);
      await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, photo]);
    }
    await tx.query("UPDATE project SET cover_asset=$2 WHERE id=$1", [project, nearPhoto]);
    await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2",
      [project, farPhoto, { placeLabel: "Sydney Opera House" }]);
    await tx.query(`INSERT INTO memory_asset(memory,project,asset,stack,provenance) VALUES ($1,$2,$3,$3,'confirmed')`, [near, project, untagged]);
    await tx.query("UPDATE asset_metadata SET raw='{}' WHERE asset=ANY($1::uuid[])", [[unknownPhoto, untagged]]);
    for (const [photo, date, latitude, longitude] of [[nearPhoto, "2026:09:25 09:00:00", -37.8136, 144.9631],
      [farPhoto, "2026:09:12 09:00:00", -33.8688, 151.2093]] as const) {
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1",
        [photo, { "ExifIFD:DateTimeOriginal": date, "Composite:GPSLatitude": latitude, "Composite:GPSLongitude": longitude }]);
    }

    await tx.query("INSERT INTO import_batch(id,project,owner,client_key) VALUES ($1,$2,$3,$4)", [uploadBatch, project, owner, clientKey]);
    await tx.query(`INSERT INTO upload_session(id,owner,project,batch,name,bytes,state,asset,started_processing)
      SELECT gen_random_uuid(),a.owner,$2,$3,a.name,a.bytes,'uploaded',a.id,true FROM asset a WHERE a.id=ANY($1::uuid[])`,
    [[quick, slow], project, uploadBatch]);
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,created_at,available_at,accepted_generation)
      SELECT 'vision','release-pending:' || id,jsonb_build_object('asset',id),now()-idx*interval '1 second',
      now()-(4-idx)*interval '20 minutes',1 FROM unnest($1::text[]) WITH ORDINALITY AS a(id,idx)`, [[quick, other, slow]]);
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,state,finished_at)
      SELECT kind,'release-finished:' || kind || ':' || id,jsonb_build_object('asset',id),'done',now()
      FROM unnest($1::text[]) AS a(id) CROSS JOIN unnest(ARRAY['vision','embedding']) AS t(kind)`, [fixture.assets.slice(460, 466)]);
  });

  const base = "/projects/" + project;
  const cards = page.locator("[data-board-list] > [data-memory-card]");
  const order = (expected: string[]) => page.waitForFunction((ids) =>
    Array.from(document.querySelectorAll<HTMLElement>("[data-board-list] > [data-memory-card]"), (node) => node.dataset.memoryCard).join() === ids.join(), expected);
  const sort = page.getByRole("button", { name: /^Sort memories/ });
  const example = (id: string) => page.locator(`[data-memory-card="${id}"]`);
  await page.goto(base + "?view=memories", { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.locator("[data-board-view]").waitFor();
  await sort.waitFor();
  await order([far, near, unknown]);
  await page.screenshot({ path: evidencePath + "/oldest-first.png", animations: "disabled" });
  await sort.press("Enter");
  await page.route((url) => url.pathname === "/api/map" && url.searchParams.has("picker"), (route) => route.fulfill({ json: {
    centre: [144.9631, -37.8136], googleMapsBrowserKey: "browser-sdk-fixture",
  } }));
  await page.route(googleMapsScript, (route) => route.fulfill({ contentType: "text/javascript", body:
    googleMapsFixture({ place: "Melbourne", latitude: -37.8136, longitude: 144.9631 }) }));
  await page.route("**/api/map?q=Melbourne", (route) => route.fulfill({ json: [
    { placeLabel: "Melbourne", latitude: -37.8136, longitude: 144.9631 },
  ] }));
  await page.getByRole("button", { name: "Distance from a place" }).press("Enter");
  const apply = page.getByRole("button", { name: "Sort by distance", exact: true });
  assert.ok(await apply.isDisabled());
  const find = page.getByRole("combobox", { name: "Find a place" });
  await find.fill("Melbourne");
  await page.getByRole("option", { name: /^Melbourne/ }).waitFor();
  await find.press("Enter");
  await page.getByText(/^Melbourne ·/).waitFor();
  await apply.click({ trial: true });
  await page.screenshot({ path: evidencePath + "/distance-picker.png", animations: "disabled" });
  await apply.press("Enter");
  await order([near, far, unknown]);
  await page.setViewportSize({ width: 390, height: 844 });
  const notice = await page.getByRole("button", { name: "Undo", exact: true }).boundingBox();
  const dock = await page.locator(".activity-dock").boundingBox();
  assert.ok(notice && dock && notice.y + notice.height <= dock.y, "Sort undo must remain above the Activity dock");
  await page.reload();
  await order([near, far, unknown]);
  assert.match(await example(near).innerText(), /\b\d+(?:\.\d+)? km\b/);
  assert.match(await example(unknown).innerText(), /Distance unknown/);
  assert.match(await example(far).innerText(), /Sydney Opera House/);
  assert.doesNotMatch(await example(near).innerText(), /Place from photos/);
  for (const [width, height] of [[390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const rects = await cards.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    for (const [index, a] of rects.entries()) for (const b of rects.slice(index + 1)) {
      assert.ok(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1);
    }
    await page.screenshot({ path: evidencePath + "/distance-" + width + ".png", animations: "disabled" });
  }

  const book = await readBook(owner, project);
  assert.ok(book);
  assert.deepEqual(book.stories.map(({ id }) => id), [near, far, unknown]);
  assert.deepEqual(book.stories[0].coordinates, { latitude: -37.8136, longitude: 144.9631 });
  const exportInput = { op: "export" as const, request: randomUUID(), revision: book.book.revision,
    manualReview: true, acceptResolution: true, expectedCover: book.cover?.id ?? null, expectedPreview: book.previewHash };
  const before = await readBoard(owner, project);
  assert.ok(before.memories[0].distance !== null && before.memories[0].distance < 5);
  const { rows: [original] } = await pool.query("SELECT raw FROM asset_metadata WHERE asset=$1", [nearPhoto]);
  await pool.query("UPDATE asset_metadata SET raw=raw || $2::jsonb WHERE asset=$1",
    [nearPhoto, { "Composite:GPSLatitude": -31.9505, "Composite:GPSLongitude": 115.8605 }]);
  await assert.rejects(editBoard(owner, project, boardAction.parse({ op: "order", request: randomUUID(), revision: before.revision,
    orderKey: before.orderKey, memory: far, before: near })), { code: "BOARD_CHANGED" });
  await assert.rejects(editBook(owner, project, exportInput), { code: "PREVIEW_CHANGED" });
  await pool.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [nearPhoto, original.raw]);
  const job = await editBook(owner, project, exportInput);
  const { rows: [frozen] } = await pool.query(`SELECT s.scene FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1`, [job]);
  assert.deepEqual([...new Set(frozen.scene.pages.flatMap((entry: { memory?: string }) => entry.memory ? [entry.memory] : []))], [near, far, unknown]);
  const create = await editBoard(owner, project, boardAction.parse({ op: "move", request: randomUUID(), revision: before.revision,
    assets: [untagged], target: { kind: "new", before: null, keepPosition: false } }));
  assert.equal((await readBoard(owner, project)).order.kind, "distance");
  assert.ok("change" in create && typeof create.change === "string");
  await editBoard(owner, project, { op: "undo", change: create.change });
  await page.reload();
  await page.locator("[data-board-view]").waitFor();
  const grip = example(near).getByRole("button", { name: /^Reorder / });
  await grip.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await order([far, near, unknown]);
  await page.screenshot({ path: evidencePath + "/reorder-held.png" });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /Sort memories.*Manual order/ }).waitFor();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await order([near, far, unknown]);
  await page.reload();
  await order([near, far, unknown]);

  await example(near).getByRole("link", { name: /2026-09-25/ }).click();
  const hero = page.locator(".memory-hero-photo img");
  await hero.waitFor();
  await hero.evaluate((node: HTMLImageElement) => node.decode());
  assert.match((await hero.getAttribute("src"))!, /\/preview$/u);
  assert.ok(await hero.evaluate((node: HTMLImageElement) => node.naturalWidth > 320));
  await page.screenshot({ path: evidencePath + "/memory-preview.png", animations: "disabled" });

  await page.getByRole("button", { name: /^Activity/ }).click();
  const activity = page.getByRole("complementary", { name: "Activity", exact: true });
  await activity.getByText(/^About /).first().waitFor();
  const estimates = (await activity.getByText(/^About /).allTextContents()).map((value) => Number(/About (\d+)/u.exec(value)?.[1]));
  assert.ok(estimates.length >= 3 && estimates.every(Number.isFinite));
  assert.deepEqual(estimates, [...estimates].sort((a, b) => a - b));
  const quickName = "Coast photo 450.jpg";
  const stop = activity.getByRole("button", { name: "Cancel processing for " + quickName, exact: true });
  assert.equal(await stop.innerText(), "");
  await activity.getByText("Manage uploads", { exact: true }).click();
  const cancelBatch = activity.getByRole("button", { name: /^Cancel entire upload containing / });
  assert.equal(await cancelBatch.count(), 1);
  await cancelBatch.press("Enter");
  const confirm = activity.getByRole("group", { name: "Confirm upload cancellation" });
  await confirm.getByRole("button", { name: "Keep upload" }).press("Escape");
  assert.ok(await cancelBatch.evaluate((node) => document.activeElement === node));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await activity.getByRole("button", { name: "Close activity" }).evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }));
  await page.screenshot({ path: evidencePath + "/activity.png", animations: "disabled" });
  await stop.click();
  await activity.getByText("Cancellation requested.", { exact: true }).waitFor();
  await cancelBatch.click();
  await confirm.getByRole("button", { name: "Cancel upload", exact: true }).click();
  await confirm.waitFor({ state: "hidden" });
  const { rows } = await pool.query(`SELECT payload->>'asset' AS asset,state FROM processing_task WHERE input_key=ANY($1::text[])`,
    [[quick, slow, other].map((asset) => "release-pending:" + asset)]);
  const states = new Map(rows.map(({ asset, state }) => [asset, state]));
  assert.equal(states.get(quick), "canceled");
  assert.equal(states.get(slow), "canceled");
  assert.equal(states.get(other), "pending");
  console.log("0.2.0 chronology, distance, preview and export order, hero resolution, ETA and cancellation passed");
}
