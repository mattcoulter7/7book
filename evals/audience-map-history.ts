import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { fullCrop } from "@7book/contracts/photo-edit";
import { ACCENTS } from "@7book/book/types";
import { pool, transaction } from "@7book/db";
import { editPhoto, runAutomaticRotation } from "@7book/domain/photo-edit";
import type { IngestionTask } from "@7book/domain/task-state";
import { editBook, readBook } from "@7book/domain/books";
import { applyPlacement } from "@7book/domain/photo-placement";
import { effectivePhotoPlacement, syncPlaceDayMemories, refreshCaptureFacts } from "@7book/domain/place-day";
import { authenticate, origin, seed } from "./wave31-fixture";
import { googleMapsFixture, googleMapsScript, waitForPhotoImage } from "./google-maps-fixture";

const evidence = ".local/audience-map-history-evidence";
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: `${evidence}/${name}.png`, style: "nextjs-portal { display: none }" });
}

async function main() {
  await mkdir(evidence, { recursive: true });
  const { project, token, assets, memories } = await seed();
  const [cover, northern, subject, standout] = [assets[2], assets[3], assets[7], assets[0]];
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  await transaction(async (tx) => {
    await tx.query("UPDATE project_asset SET included=false WHERE project=$1 AND NOT asset=ANY($2::uuid[])", [project, assets.slice(0, 45)]);
    await syncPlaceDayMemories(tx,project);
    await tx.query("UPDATE project SET map=true WHERE id=$1", [project]);
    await applyPlacement(tx, owner, project, { op: "namePlace", assets: [cover], request: randomUUID(),
      place: { label: "Fixture Google Café", point: { latitude: -37.83, longitude: 144.98 } } });
    await tx.query("UPDATE memory SET accent=0 WHERE id=(SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2)",[project,cover]);
    await applyPlacement(tx, owner, project, { op: "namePlace", assets: [northern], request: randomUUID(),
      place: { label: "Northern coast", point: { latitude: -37.48, longitude: 144.98 } } });
    for (const [asset, people, latitude] of [[cover, ["Matt Sample", "Kate Sample"], -37.83], [northern, ["Kate Sample"], -37.48]] as const) {
      await tx.query("UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset=$1", [asset, {
        "7book:Sidecars": { fixture: { source: "Google Photos", people } },
        "Composite:GPSLatitude": latitude, "Composite:GPSLongitude": 144.98,
      }]);
    }
    await refreshCaptureFacts(tx,owner,[cover,northern]);
    await tx.query("INSERT INTO photo_person_profile(owner,person,profile) VALUES ($1,'Matt Sample',$1)", [owner]);
    for (const [asset, score] of [[cover, 91], [standout, 84]] as const) {
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`, [asset, rubric, editorialVersion, { score }]);
    }
    // Retain at least one explicitly picked, attached photo for every eligible visit.
    // This synthetic fixture has no running assessment worker; the export uses real frames.
    await tx.query(`UPDATE memory m SET hero=NULL WHERE m.project=$1 AND m.hero IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=m.project AND pa.asset=m.hero AND pa.included)`,[project]);
    await tx.query(`DELETE FROM selection_item i USING memory m WHERE i.memory=m.id AND m.project=$1
      AND NOT EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=m.project AND pa.asset=i.asset AND pa.included)`,[project]);
    const {rows:missing}=await tx.query<{memory:string;asset:string;stack:string}>(`SELECT DISTINCT ON (m.id) m.id AS memory,ma.asset,ma.stack
      FROM memory m JOIN memory_asset ma ON ma.memory=m.id JOIN project_asset pa ON pa.project=m.project AND pa.asset=ma.asset AND pa.included
      WHERE m.project=$1 AND m.included AND NOT EXISTS(SELECT 1 FROM selection_item i WHERE i.memory=m.id) ORDER BY m.id,ma.asset`,[project]);
    for(const item of missing){
      await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES($1,$2,$3,1,true)",[item.memory,item.asset,item.stack]);
      await tx.query("UPDATE memory SET hero=$2 WHERE id=$1",[item.memory,item.asset]);
    }
    await tx.query(`UPDATE memory m SET automatic_picks=false,selection_accepted=true WHERE m.project=$1
      AND EXISTS(SELECT 1 FROM selection_item i WHERE i.memory=m.id)`,[project]);
  });
  const path = origin + "/projects/" + project;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    await context.route(googleMapsScript, (route) => route.fulfill({ contentType: "text/javascript", body: googleMapsFixture({ place: "Melbourne", overlays: true }) }));
    const page = await context.newPage();
    await page.goto(path + "?view=book");
    await page.getByRole("button", { name: /^Edit book title/ }).click();
    await page.getByRole("textbox", { name: "Book title" }).fill("Coast and country with Kate");
    await page.getByRole("textbox", { name: "Book title" }).press("Enter");
    await page.getByRole("heading", { name: /Coast and country with Kate/ }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: /Coast and country with Kate/ }).waitFor();
    await page.locator("#book-settings").click();
    const settings = page.getByRole("dialog", { name: "Book settings", exact: true });
    await settings.getByText("Audience", { exact: true }).click();
    await settings.getByRole("checkbox", { name: "Me", exact: true }).check();
    await settings.getByRole("checkbox", { name: "Kate Sample", exact: true }).check();
    await settings.getByText("Preview ready", { exact: true }).waitFor({ state: "attached" });
    await capture(page, "audience-settings-1440");
    const refreshPath = (url: URL) => url.pathname === `/projects/${project}` && url.searchParams.has("_rsc");
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
    await page.route(refreshPath, async route => { await refreshGate; await route.continue(); });
    const refreshing = page.waitForRequest(request => refreshPath(new URL(request.url())));
    const changeCover = page.getByRole("button", { name: "Change cover", exact: true });
    try {
      await settings.getByRole("button", { name: "Apply changes", exact: true }).click();
      await settings.waitFor({ state: "hidden" });
      await refreshing;
      // The guarded settings command has committed, while the browser still
      // holds its earlier candidate list. The cover action must await that refresh.
      assert.equal(await changeCover.isDisabled(), true);
      const saved = await readBook(owner, project);
      assert.ok(saved);
      assert.deepEqual(new Set(saved.book.audience), new Set([`profile:${owner}`, "person:kate sample"]));
      assert.deepEqual(saved.coverPhotos.map(photo => photo.id), [cover]);
      await capture(page, "audience-refresh-pending-1440");
    } finally {
      releaseRefresh();
    }
    await changeCover.click();
    const candidates = page.locator(".cover-option img");
    await candidates.first().waitFor();
    assert.equal(await candidates.count(), 1);
    assert.equal(await candidates.first().getAttribute("src"), "/api/photos/" + cover + "/thumbnail");
    assert.equal((await readBook(owner, project))?.cover?.id, cover);
    await candidates.first().scrollIntoViewIfNeeded();
    await capture(page, "audience-cover-1440");
    await page.getByRole("dialog", { name: "Change cover", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
    const selected = await readBook(owner, project);
    assert.ok(selected);
    assert.deepEqual(new Set(selected.book.audience), new Set([`profile:${owner}`, "person:kate sample"]));
    const maps = selected.scene.pages.filter(({ label }) => label === "Memory map");
    const mapPage = maps[0];
    const directory = selected.scene.pages.filter(({ label }) => label === "Places in this book");
    assert.ok(mapPage?.mapSource && maps.some((page) => page.paths?.some(({ fill }) => fill === ACCENTS[0])));
    assert.ok(maps.some((page) => page.text.some(({ text }) => text === "1")));
    assert.ok(directory.some((page) => page.frames.length && page.text.some(({ text }) => text === "Fixture Google Café")));
    await page.goto(path + "?view=book&page=" + mapPage.number + "#book-pages");
    await page.getByRole("button", { name: "Explore on Google Maps" }).waitFor();
    await capture(page, "print-map-1440");
    const job = await editBook(owner, project, { op: "export", revision: selected!.book.revision, request: randomUUID(),
      acceptResolution: true, manualReview: true, expectedCover: cover, expectedPreview: selected!.previewHash });
    assert.equal((await pool.query(`SELECT 1 FROM snapshot_asset sa JOIN export_job e ON e.snapshot=sa.snapshot
      WHERE e.id=$1 AND sa.asset=$2`, [job, cover])).rowCount, 1);

    await page.goto(path + "?view=photos&section=standouts");
    await page.getByLabel("Filter by photo details").selectOption("unpicked-standouts");
    await page.locator(`[data-gallery-photo="${standout}"]`).waitFor();
    assert.equal(await page.locator(`[data-gallery-photo="${cover}"]`).count(), 0);
    await capture(page, "standouts-1440");

    const priorPlace = (await effectivePhotoPlacement(pool, owner, project, [subject]))[0];
    await transaction(tx => applyPlacement(tx, owner, project, { op: "namePlace", assets: [subject], request: randomUUID(),
      place: { label: "Fixture Google Café", point: { latitude: -37.83, longitude: 144.98 } } }));
    const corrected = (await effectivePhotoPlacement(pool, owner, project, [subject]))[0];
    assert.notEqual(corrected.place_id, priorPlace.place_id);
    assert.equal(corrected.local_day, priorPlace.local_day);
    await page.goto(path + "?view=photos&photo=" + subject);
    const viewer = page.getByRole("dialog", { name: "Photo viewer" });
    await viewer.getByRole("button", { name: "Photo information" }).click();
    await viewer.getByText(/Edit history/).click();
    await viewer.getByText(/Capture place corrected/).first().waitFor();
    await waitForPhotoImage(page, ".lightbox-frame img");
    await capture(page, "history-1440");
    await viewer.getByRole("button", { name: "Undo capture place corrected", exact: true }).first().click();
    await viewer.getByText("Change undone.", { exact: true }).waitFor();
    assert.equal((await effectivePhotoPlacement(pool, owner, project, [subject]))[0].place_id, priorPlace.place_id);

    if (process.env.GOOGLE_MAPS_BROWSER_KEY) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path + "?view=photos");
      await page.locator('button[aria-label="Filter photos"]:not([disabled])').waitFor();
      const filters = page.getByRole("button", { name: "Filter photos", exact: true });
      if (await filters.getAttribute("aria-expanded") !== "true") await filters.click();
      await page.locator('button[aria-label="Filter photos"][aria-expanded="true"]').waitFor();
      await page.locator("details.gallery-extra-tools > summary").click();
      await page.getByRole("button", { name: "Photo map with Google Maps", exact: true }).click();
      const map = page.getByRole("region", { name: "Photos on Google Maps" });
      const place = map.getByRole("searchbox", { name: "Find a place" });
      await place.fill("Melbourne");
      await place.press("Enter");
      await page.getByText("1 photo in this map area", { exact: true }).waitFor();
      await page.locator(`[data-gallery-photo="${cover}"]`).waitFor();
      await waitForPhotoImage(page, `.map-photo-pin img[src="/api/photos/${cover}/thumbnail"]`);
      assert.equal(await page.locator(`[data-gallery-photo="${northern}"]`).count(), 0);
      await map.getByRole("button", { name: "Pan map north" }).click();
      await page.locator(`[data-gallery-photo="${northern}"]`).waitFor();
      assert.equal(await page.locator(`[data-gallery-photo="${cover}"]`).count(), 0);
      await page.evaluate(() => window.dispatchEvent(new Event("7book-photo-activity")));
      await page.locator(`[data-gallery-photo="${northern}"]`).waitFor();
      await capture(page, "map-viewport-390");
    }
    await page.goto(path + "?view=photos&photo=" + cover);
    await viewer.getByRole("button", { name: "30 May 2025", exact: true }).click();
    await page.waitForURL(url=>url.pathname===`/projects/${project}`&&url.searchParams.get("day")==="2025-05-30");
    await page.getByRole("button", { name: /Remove date/ }).waitFor();
  } finally { await browser.close(); }

  if (process.argv.includes("--image-service")) {
    // Prepare an untouched fixture with the real image service before processing its orientation.
    await editPhoto(owner, cover, { op: "edit", revision: 1, turn: 0, crop: fullCrop });
    await pool.query("UPDATE asset SET visual_revision=1,visual_transform=NULL WHERE id=$1", [cover]);
    await pool.query("DELETE FROM photo_visual_change WHERE asset=$1", [cover]);
    const { rows: [analysis] } = await pool.query<{ checksum: string }>(`SELECT checksum FROM asset_derivative
      WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$2`, [cover, lock.preprocessingVersion]);
    await pool.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      VALUES ($1,$2,$3,$4,$5,0)`, [cover, rubric, editorialVersion, analysis.checksum,
      { score: 91, rotation: { turn: 90, confidence: .97, evidence: "The horizon is sideways." } }]);
    const { rows: [job] } = await pool.query<IngestionTask>(`INSERT INTO processing_task(kind,input_key,payload)
      VALUES ('orientation',$1,$2) RETURNING *`, [`${cover}:${analysis.checksum}`, { asset: cover, checksum: analysis.checksum }]);
    assert.equal((await pool.query("SELECT 1 FROM workflow_outbox WHERE stage=$1 AND event_type='stage.requested'", [job.id])).rowCount, 1);
    const lease = randomUUID();
    await pool.query("UPDATE processing_task SET accepted_generation=generation,state='running',lease_token=$2 WHERE id=$1", [job.id, lease]);
    await runAutomaticRotation({ ...job, lease_token: lease });
    const { rows: [history] } = await pool.query("SELECT id,kind FROM photo_visual_change WHERE asset=$1 ORDER BY revision DESC LIMIT 1", [cover]);
    assert.equal(history.kind, "automatic_rotation");
    await editPhoto(owner, cover, { op: "undoEdit", change: history.id });
    assert.equal((await pool.query("SELECT visual_transform FROM asset WHERE id=$1", [cover])).rows[0].visual_transform, null);
  }
  console.log("Renaming, audience covers, standout scores, focused suggestions, history and photo links passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
