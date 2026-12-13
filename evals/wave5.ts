import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { chromium, firefox, webkit, type Browser, type Locator, type Page } from "playwright";
import { embeddingSpace, lock } from "../packages/ai";
import { editorialVersion, rubric } from "../packages/ai/editorial";
import { pool, transaction } from "../packages/db";
import { readActivity } from "../packages/domain/activity";
import { readBook } from "../packages/domain/books";
import { cancelActivity } from "../packages/domain/cancel-activity";
import { grantCredit, lockBilling } from "../packages/domain/credits";
import { admitPhotoAnalysis, failHostedAnalysis, finishHostedAnalysis } from "../packages/domain/hosted-processing";
import { runIngestionTask } from "../packages/domain/photo-ingestion";
import { recoverPhotoProcessing } from "../packages/domain/photo-recovery";
import { storagePath } from "../packages/storage";
import { authenticate, origin } from "./wave31-fixture";

const evidence = ".local/wave5-evidence";
const dimensions = [[4032, 3024], [3024, 4032], [4032, 2268], [3200, 3200], [3600, 2700], [2600, 3900], [4032, 1320]];

async function seed() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/wave4_ux", "Use the isolated Wave 4/5 fixture database.");
  const owner = randomUUID(), token = randomUUID(), other = randomUUID(), otherToken = randomUUID();
  const projects = Array.from({ length: 4 }, () => randomUUID());
  const memories = Array.from({ length: 2 }, () => randomUUID());
  const assets = Array.from({ length: 10 }, () => randomUUID());
  const directory = "wave5/" + owner;
  await mkdir(storagePath(directory), { recursive: true });
  for (const [i] of dimensions.entries()) {
    for (const [kind, suffix] of [["original", ""], ["thumb", "-thumb"], ["analysis", "-preview"]]) {
      await copyFile(`.local/wave31-fixtures/scene-${i + 1}${suffix}.jpg`, storagePath(`${directory}/${i}-${kind}.jpg`));
    }
  }
  await transaction(async (tx) => {
    for (const [id, session] of [[owner, token], [other, otherToken]]) {
      await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,verified_email,onboarded)
        VALUES ($1::uuid,'wave5-fixture',$1::uuid::text,'Wave 5 fixture',$2,true)`, [id, id + "@example.test"]);
      await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,true,NULL,now(),now())', [id, "Wave 5 fixture", id + "@example.test"]);
      await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt")
        VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [id, session]);
    }
    await tx.query(`INSERT INTO project(id,owner,title,updated_at) SELECT id,$1,title,now()-ord*interval '1 second'
      FROM unnest($2::uuid[],$3::text[]) WITH ORDINALITY AS p(id,title,ord)`,
    [owner, projects, ["Mornington mornings", "An empty book", "Marmalade days", "A week in December"]]);
    await tx.query(`UPDATE project SET map=false WHERE id=$1`, [projects[0]]);
    for (const [i, asset] of assets.entries()) {
      const [width, height] = dimensions[i % dimensions.length];
      const file = `${directory}/${i % dimensions.length}`;
      const reason = i === 8 ? "This file could not be opened as a supported still photo." : i === 9 ? "Photo processing canceled." : null;
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,mime,state,issue,processing_canceled_at)
        VALUES ($1::uuid,$2,replace($1::uuid::text,'-','')||replace($1::uuid::text,'-',''),$3,1000,$4,$5,$6,'image/jpeg',$7,$8,
          CASE WHEN $9 THEN now() END)`, [asset, owner, file + "-original.jpg", "Coastal photo " + (i + 1) + ".jpg",
        width, height, i < 7 ? "ready" : "failed", reason, i === 9]);
      if (i >= 7) {
        await tx.query(`INSERT INTO processing_task(kind,input_key,payload,state,error) VALUES ('prepare',$1,$2,'failed',$3)`,
        [asset + ":" + lock.preprocessingVersion, { asset }, i === 8 ? reason : "7book could not prepare this photo. Try again."]);
        continue;
      }
      const checksum = String(i).repeat(64);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum) VALUES
        ($1,'thumb',$2,$3,$4,$5,$6),($1,'analysis',$2,$7,$4,$5,$6)`,
      [asset, lock.preprocessingVersion, file + "-thumb.jpg", width, height, checksum, file + "-analysis.jpg"]);
      const angle = i * .38;
      const glyph = new Array<number>(768).fill(0);
      glyph[0] = Math.cos(angle); glyph[1] = Math.sin(angle);
      if (i < 6) await tx.query(`INSERT INTO asset_embedding VALUES ($1,$2,$3,$4,$5::vector)`,
        [asset, embeddingSpace, lock.preprocessingVersion, checksum, JSON.stringify(glyph)]);
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES ($1,2,$2,'{}')`,
      [asset, { "ExifIFD:DateTimeOriginal": `2025:11:${24 - i} 12:00:00`, "7book:Corrections": { placeLabel: "Mornington Peninsula" } }]);
      if (i === 0) await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        VALUES ($1,$2,$3,$4,$5,50)`, [asset, rubric, editorialVersion, checksum, {
        score: 92, positive: "Warm light across the water.", axes: { impact: { grade: 4, evidence: "The clear horizon anchors the image." } },
      }]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)", [projects[0], owner, asset]);
    }
    for (const [i, memory] of memories.entries()) {
      const photos = assets.slice(i * 4, i * 4 + 3);
      await tx.query(`INSERT INTO memory(id,project,position,title,description,start_date,location,accent,protected,selection_accepted,automatic_picks)
        VALUES ($1,$2,$3::int,$4,$5,'2025-11-24','Mornington Peninsula',$3::int::smallint,true,true,false)`, [memory, projects[0], i + 1,
        i === 0 ? "Stroll by the bay" : "Sunset over the dunes", i === 0 ? "We stopped for a swim and watched the tide change." : ""]);
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack) SELECT $1,$2,id,'confirmed',id
        FROM unnest($3::uuid[]) id`, [memory, projects[0], photos]);
      await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned) SELECT $1,id,id,idx,idx=1
        FROM unnest($2::uuid[]) WITH ORDINALITY a(id,idx)`, [memory, photos]);
      await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, photos[0]]);
    }
    await lockBilling(tx, owner);
    await grantCredit(tx, owner, "pack", "wave5-" + owner, 8, new Date(), null);
    await admitPhotoAnalysis(tx, owner, assets[6], "6".repeat(64));
    await failHostedAnalysis(tx, assets[6], "6".repeat(64));
    await tx.query(`UPDATE processing_task SET state='failed',error='This work needs attention.'
      WHERE payload->>'asset'=$1 AND kind IN ('vision','embedding')`, [assets[6]]);
  });
  return { owner, token, other, otherToken, projects, memories, assets };
}

type Fixture = Awaited<ReturnType<typeof seed>>;

async function verifyRecovery({ owner, assets }: Fixture) {
  await recoverPhotoProcessing();
  await recoverPhotoProcessing();
  const { rows: [row] } = await pool.query(`SELECT id,lease_token FROM processing_task WHERE kind='prepare' AND payload->>'asset'=$1 AND state='pending'`, [assets[7]]);
  assert.ok(row, "Transient historical preparation must recover automatically");
  const lease = randomUUID();
  await pool.query("UPDATE processing_task SET state='running',lease_token=$2,lease_until=now()+interval '90 seconds' WHERE id=$1", [row.id, lease]);
  await runIngestionTask({ id: row.id, kind: "prepare", attempt: 1, max_attempts: 5, input_key: assets[7] + ":" + lock.preprocessingVersion,
    lease_token: lease, payload: { asset: assets[7] } });
  const { rows } = await pool.query(`SELECT id,state FROM asset WHERE id=ANY($1::uuid[])`, [assets.slice(7)]);
  const states = new Map(rows.map(({ id, state }) => [id, state]));
  assert.equal(states.get(assets[7]), "ready");
  assert.equal(states.get(assets[8]), "failed");
  assert.equal(states.get(assets[9]), "failed");
  const { rows: [reservation] } = await pool.query(`SELECT state FROM photo_processing_request WHERE owner=$1 AND asset=$2`, [owner, assets[6]]);
  assert.equal(reservation.state, "reserved");
  assert.ok((await readActivity(owner)).filter(({ asset }) => asset === assets[6]).every(({ status }) => status === "Waiting"));
  assert.ok(await cancelActivity(owner, { asset: assets[6] }));
  await recoverPhotoProcessing();
  const { rows: [canceled] } = await pool.query(`SELECT r.state,c.state AS credit FROM photo_processing_request r
    JOIN credit_reservation c ON c.id=r.reservation WHERE r.owner=$1 AND r.asset=$2`, [owner, assets[6]]);
  assert.deepEqual(canceled, { state: "failed", credit: "released" });
  const { rows: [prepared] } = await pool.query("SELECT checksum FROM asset_derivative WHERE asset=$1 AND purpose='analysis'", [assets[7]]);
  await transaction(async (tx) => {
    for (const stage of ["vision", "embedding", "vision", "embedding"] as const) {
      await finishHostedAnalysis(tx, assets[7], prepared.checksum, stage);
    }
  });
  const { rows: [ledger] } = await pool.query("SELECT count(*)::int AS spent FROM credit_entry WHERE owner=$1 AND action='consume'", [owner]);
  assert.equal(ledger.spent, 1);
  console.log("Automatic recovery prepared a real original, kept invalid and canceled work out, and settled credits once.");
}

async function viewport(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1));
}

async function gallery(page: Page, fixture: Fixture, width: number, browser: string) {
  const { assets } = fixture;
  const tag = `${browser}-${width}`;
  const activate = (element: Locator) => width <= 390 ? element.tap() : element.click();
  await page.goto(origin + "/photos");
  await page.getByRole("heading", { name: "All photos" }).waitFor();
  const add = page.getByRole("button", { name: "Add photos" });
  assert.equal(await add.count(), 1);
  await activate(add);
  await page.getByRole("button", { name: "Photos", exact: true }).waitFor();
  await page.getByRole("button", { name: "Folder", exact: true }).waitFor();
  assert.equal(await page.getByText("From Apple Photos or iCloud").count(), 0);
  await activate(page.getByRole("button", { name: "Google Photos", exact: true }));
  await page.getByText("Google Photos isn’t available here yet.").waitFor();
  await viewport(page);
  const menu = (await page.locator(".source-options").boundingBox())!;
  assert.ok(menu.x >= 0 && menu.x + menu.width <= width);
  await page.screenshot({ path: `${evidence}/add-${tag}.png` });
  await page.keyboard.press("Escape");
  assert.equal(await add.getAttribute("aria-expanded"), "false");
  assert.equal(await add.evaluate((button) => document.activeElement === button), true);
  await activate(page.getByRole("button", { name: "Similar photos", exact: true }));
  const map = page.getByRole("region", { name: "Photo similarity map" });
  await map.getByText("6 photos on the map", { exact: false }).waitFor();
  await viewport(page);
  await page.screenshot({ path: `${evidence}/similarity-${tag}.png` });
  const selected = map.locator(".similarity-bin[tabindex='0']");
  await selected.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await map.locator(".similarity-bin:focus").count(), 1);
  await map.getByRole("slider", { name: "Selection radius" }).press("Home");
  const nearest = await map.locator('.similarity-bin[data-nearby="true"]').count();
  assert.ok(nearest > 0 && nearest < 6);
  await activate(map.getByRole("button", { name: "Filter gallery" }));
  await page.waitForFunction((count) => document.querySelectorAll("[data-gallery-photo]").length === count, nearest);
  const thumbnail = map.locator(".similarity-bin[tabindex='0']");
  await activate(thumbnail);
  const comparisonViewer = page.getByRole("dialog", { name: "Photo viewer" });
  await comparisonViewer.waitFor();
  await page.keyboard.press("Escape");
  await comparisonViewer.waitFor({ state: "hidden" });
  assert.equal(await thumbnail.evaluate((button) => document.activeElement === button), true);
  await activate(map.getByRole("button", { name: "Clear gallery filter" }));
  await page.waitForFunction((count) => document.querySelectorAll("[data-gallery-photo]").length === count, assets.length);
  const tile = page.locator(`[data-gallery-photo="${assets[0]}"] .tile-image`);
  await activate(tile);
  const dialog = page.getByRole("dialog", { name: "Photo viewer" });
  const full = dialog.locator(".full-photo:not(.loading)");
  await full.waitFor();
  assert.equal(await full.evaluate((img: HTMLImageElement) => img.naturalWidth), 4032);
  await dialog.getByText("24 November 2025 · Mornington Peninsula").waitFor();
  await activate(dialog.getByRole("button", { name: "Photo information" }));
  await dialog.getByText("Warm light across the water.", { exact: false }).waitFor();
  assert.ok(await dialog.getByText("4032 × 3024 pixels").isVisible());
  await page.screenshot({ path: `${evidence}/photo-info-${tag}.png` });
  const infoTrigger = dialog.getByRole("button", { name: "Photo information" });
  await infoTrigger.press("Escape");
  assert.equal(await infoTrigger.getAttribute("aria-expanded"), "false");
  await activate(dialog.getByRole("button", { name: "What do you remember about this photo?" }));
  await dialog.locator(".photo-note").waitFor();
  await page.screenshot({ path: `${evidence}/note-${tag}.png` });
  await dialog.getByRole("textbox", { name: "What do you remember?" }).focus();
  await page.keyboard.press("Escape");
  await dialog.locator(".photo-note").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await tile.evaluate((button) => document.activeElement === button), true);
}

async function preview(page: Page, fixture: Fixture, width: number, browser: string, drag: boolean) {
  const project = "/projects/" + fixture.projects[0];
  await page.goto(origin + project + "?view=memories&memory=" + fixture.memories[0]);
  await page.getByRole("button", { name: "Similar photos", exact: true }).waitFor();
  await page.getByRole("link", { name: "Preview this memory" }).click();
  const dialog = page.getByRole("dialog", { name: "Enlarged book preview" });
  await dialog.getByRole("heading", { name: "Stroll by the bay" }).waitFor();
  const spread = dialog.locator(".book-spread");
  await page.waitForFunction(() => [...document.querySelectorAll(".book-spread .book-leaf image[href$='/full']")].every((image) => {
    const href = image.getAttribute("href");
    return href && performance.getEntriesByName(new URL(href, location.href).href).length > 0;
  }));
  await viewport(page);
  await page.screenshot({ path: `${evidence}/preview-${browser}-${width}.png` });
  assert.ok(await spread.locator('image[href$="/full"]').count() > 0);
  if (drag) {
    const box = (await spread.boundingBox())!;
    assert.ok(box.width > 150 && box.height > 50);
    await page.mouse.move(box.x + box.width * .92, box.y + box.height * .8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .60, box.y + box.height * .78, { steps: 10 });
    const curl = spread.locator("[data-page-turn]");
    await curl.waitFor();
    const initial = await curl.locator(".book-turn-strip").last().getAttribute("style");
    await page.mouse.move(box.x + box.width * .60, box.y + box.height * .49, { steps: 10 });
    assert.notEqual(await curl.locator(".book-turn-strip").last().getAttribute("style"), initial);
    assert.ok(await spread.locator(".book-curl-shadow").evaluate((element) => Number(getComputedStyle(element).opacity)) > .35);
    assert.deepEqual(await spread.boundingBox(), box);
    await page.screenshot({ path: `${evidence}/curl-${browser}-${width}.png` });
    await page.mouse.up();
    await dialog.getByRole("heading", { name: "Sunset over the dunes" }).waitFor();
  }
  const bounds = (await dialog.boundingBox())!;
  await page.mouse.click(bounds.x / 2, bounds.y / 2);
  await dialog.waitFor({ state: "hidden" });
  const enlarge = page.getByRole("link", { name: "Enlarge preview" });
  await enlarge.waitFor();
  assert.equal(await enlarge.evaluate((link) => document.activeElement === link), true);
}

async function durable(browser: Browser, fixture: Fixture) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  await authenticate(context, fixture.token);
  const page = await context.newPage();
  await page.goto(origin);
  const first = page.getByRole("button", { name: "Select Mornington mornings" });
  const last = page.getByRole("button", { name: "Select Marmalade days" });
  await first.focus();
  await first.press("Enter");
  await last.click({ modifiers: ["Shift"] });
  await page.getByText("3 selected", { exact: true }).waitFor();
  await page.screenshot({ path: evidence + "/books-selected.png" });
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.getByText("3 books archived.").waitFor();
  const archived = await pool.query("SELECT id FROM project WHERE id=ANY($1::uuid[]) AND archived_at IS NOT NULL", [fixture.projects]);
  assert.equal(archived.rowCount, 3);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("3 books restored.").waitFor();
  await page.reload();
  await page.getByRole("link", { name: /Mornington mornings/ }).waitFor();
  const project = "/projects/" + fixture.projects[0];
  await page.goto(origin + project + "?view=book&memory=" + fixture.memories[0]);
  await page.getByRole("button", { name: "Next →", exact: true }).press("Enter");
  await page.getByRole("heading", { name: "Sunset over the dunes" }).waitFor();
  assert.equal(await page.locator("[data-page-turn]").count(), 0);
  const exportButton = page.getByRole("button", { name: "Export book & pages" });
  assert.ok(await exportButton.isDisabled());
  await page.getByRole("checkbox", { name: "I’ve reviewed the preview and want to export it as shown." }).check();
  await exportButton.click();
  const snapshot = await readBook(fixture.owner, fixture.projects[0]);
  assert.ok(snapshot?.issues.length);
  await page.getByRole("link", { name: "Book PDF", exact: true }).waitFor({ timeout: 90_000 });
  const link = await page.getByRole("link", { name: "Book PDF", exact: true }).getAttribute("href");
  const pdf = await context.request.get(origin + link);
  assert.equal(pdf.status(), 200);
  assert.equal((await pdf.body()).subarray(0, 4).toString(), "%PDF");
  const { rows: [frozen] } = await pool.query(`SELECT b.scene FROM book_snapshot b JOIN export_job e ON e.snapshot=b.id
    WHERE e.project=$1 AND e.state='done' ORDER BY e.created_at DESC LIMIT 1`, [fixture.projects[0]]);
  assert.deepEqual(frozen.scene.pages, snapshot.scene.pages);
  const fullPath = `/api/photos/${fixture.assets[0]}/full`;
  const photo = await context.request.get(origin + fullPath);
  assert.equal(photo.status(), 200);
  assert.match(photo.headers()["cache-control"], /no-store/);
  const other = await browser.newContext();
  await authenticate(other, fixture.otherToken);
  assert.equal((await other.request.get(origin + fullPath)).status(), 404);
  const peer = await other.request.post(origin + "/api/photos/similarity", { headers: { origin }, data: { assets: fixture.assets } });
  assert.deepEqual(await peer.json(), { points: [], comparable: 0 });
  await other.close();
  await context.close();
  console.log("Bulk archive and undo persisted. A real renderer produced the reviewed PDF. Cross-account media access was denied.");
}

async function main() {
  await mkdir(evidence, { recursive: true });
  const fixture = await seed();
  await verifyRecovery(fixture);
  const browser = await chromium.launch();
  try {
    for (const [width, height] of [[320, 760], [390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: width <= 390, recordVideo: width === 1440 ? { dir: evidence } : undefined });
      await authenticate(context, fixture.token);
      const page = await context.newPage();
      await gallery(page, fixture, width, "chromium");
      await preview(page, fixture, width, "chromium", width === 390 || width === 1440);
      if (width === 390 || width === 1440) {
        await page.addScriptTag({ path: ".local/wave4-axe.js" });
        const results = await page.evaluate(() => (window as unknown as { axe: { run: () => Promise<{ violations: unknown[] }> } }).axe.run());
        assert.deepEqual(results.violations, []);
      }
      await context.close();
      console.log(`Chromium ${width}px passed gallery and preview checks.`);
    }
    await durable(browser, fixture);
  } finally { await browser.close(); }
  for (const engine of [firefox, webkit]) {
    const secondary = await engine.launch();
    try {
      const context = await secondary.newContext({ viewport: { width: 1024, height: 768 } });
      await authenticate(context, fixture.token);
      const page = await context.newPage();
      await gallery(page, fixture, 1024, engine.name());
      await preview(page, fixture, 1024, engine.name(), true);
      await context.close();
      console.log(engine.name() + " passed gallery and preview checks.");
    } finally { await secondary.close(); }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
