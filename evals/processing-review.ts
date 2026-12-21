import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import archiver from "archiver";
import { chromium, firefox, webkit, type Page } from "playwright";
import { pool } from "@7book/db";
import { storagePath } from "@7book/storage";
import { lock } from "@7book/ai";
import { rubric, editorialVersion } from "@7book/ai/editorial";
import { recordAssessment } from "@7book/domain/assessment-cost";
import { runIngestionTask, photoStaging } from "@7book/domain/photo-ingestion";
import { runPhotoAnalysis } from "@7book/domain/photo-analysis";
import { type IngestionTask } from "@7book/domain/task-state";
import { readUploadReview, approveUploadReview } from "@7book/domain/upload-review";
import { transaction } from "@7book/db";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/processing-review-evidence";
const hash = (input: Buffer) => createHash("sha256").update(input).digest("hex");

async function complete(upload: string) {
  const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',attempt=1,
    lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute' WHERE kind='complete' AND input_key=$1
    RETURNING id,kind,input_key,attempt,max_attempts,lease_token,payload`, [upload]);
  await runIngestionTask(task);
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1", [task.id])).rows[0].state, "done");
}

async function screenshot(page: Page, label: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), label + " overflow");
  await page.screenshot({ path: evidence + "/" + label + ".png", animations: "disabled", style: "nextjs-portal { display:none }" });
}

async function main() {
  await mkdir(evidence, { recursive: true });
  const fixture = await seed();
  const { rows: [record] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  const { owner } = record;
  const known = await readFile(".local/wave31-fixtures/scene-1.jpg");
  const next = await readFile(".local/wave31-fixtures/scene-2.jpg");
  await pool.query("UPDATE asset SET sha256=$2 WHERE id=$1", [fixture.assets[0], hash(known)]);
  // Real ZIP stream. Padding slows the network enough to observe live speed without creating displayable photos.
  const zip = archiver("zip");
  const chunks: Buffer[] = [];
  zip.on("data", (chunk: Buffer) => chunks.push(chunk));
  zip.append(known, { name: "known.jpg" });
  zip.append(next, { name: "Takeout/Google Photos/Europe: Rome/new.jpg" });
  zip.append(next, { name: "repeat.jpg" });
  zip.append(randomBytes(8_000_000), { name: "padding.bin" });
  zip.append(Buffer.alloc(2_000_000), { name: "Takeout/Google Photos/movie.mp4" });
  await zip.finalize();
  const archive = Buffer.concat(chunks);
  const name = "December coastal photos.zip";
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    page.setDefaultTimeout(45_000);
    page.setDefaultNavigationTimeout(90_000);
    const hydrated = page.waitForResponse((response) => response.url().includes("/api/photo-search"));
    await page.goto(origin + "/photos");
    await hydrated;
    await page.getByRole("button", { name: "Add photos" }).click();
    await page.getByRole("button", { name: "Photos", exact: true }).waitFor();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 25,
      downloadThroughput: -1, uploadThroughput: 650_000 });
    const done = page.waitForResponse((response) => response.request().method() === "PATCH" &&
      Number(response.headers()["upload-offset"]) === archive.length, { timeout: 50_000 });
    await page.locator("input[aria-label='Choose photos or ZIP']").setInputFiles({ name, mimeType: "application/zip", buffer: archive });
    await page.getByRole("button", { name: /^Activity/ }).click();
    await page.getByText(/Uploading 1 file.+[KM]B\/s/u).waitFor();
    await screenshot(page, "upload-speed-1440");
    assert.equal((await done).status(), 204);
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    const { rows: [transfer] } = await pool.query<{ id: string; batch: string }>("SELECT id,batch FROM upload_session WHERE owner=$1 AND name=$2", [owner, name]);
    const tablet = await browser.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true });
    await authenticate(tablet, fixture.token);
    const library = await tablet.newPage();
    await library.goto(origin + "/photos");
    await library.locator(".gallery-review-upload").getByRole("link", { name: "View progress", exact: true }).waitFor();
    await library.getByLabel("Group photos").selectOption("date");
    await complete(transfer.id);
    await library.locator(".gallery-review-upload").getByRole("link", { name: "Review processing", exact: true }).waitFor();
    await screenshot(library, "review-from-second-device-820");
    await tablet.close();
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM archive_import_entry WHERE archive=$1", [transfer.id])).rows[0].n, 0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM asset WHERE owner=$1 AND sha256=$2", [owner, hash(next)])).rows[0].n, 0);
    await stat(storagePath(photoStaging + "/" + transfer.id));
    await page.reload();
    await page.getByRole("link", { name: "Review processing", exact: true }).click();
    await page.getByText("3 photos across 1 file · 2 exact duplicates").waitFor();
    assert.equal(await page.getByRole("button", { name: "Approve processing" }).count(), 0);
    await page.getByLabel("Input price").fill("10");
    await page.getByLabel("Output price").fill("20");
    await page.getByRole("button", { name: "Save prices" }).click();
    await page.getByRole("button", { name: "Approve processing" }).waitFor();
    await screenshot(page, "upload-estimate-1440");
    await page.getByRole("link", { name: "Review later" }).click();
    await page.waitForURL("**/photos");
    const deferred = page.locator(".gallery-review-upload").getByRole("link", { name: "Review processing", exact: true });
    await deferred.waitFor();
    await screenshot(page, "library-deferred-1440");
    await deferred.click();
    await page.waitForURL("**/reports?batch=" + transfer.batch);
    await page.reload();
    await page.getByRole("button", { name: "Approve processing" }).click();
    await page.getByRole("heading", { name: "Approved estimates" }).waitFor();
    const approved = await readUploadReview(owner, transfer.batch);
    assert.equal(approved.history[0].quote.toProcess, 1);
    assert.equal(approved.history[0].quote.duplicates, 2);
    await approveUploadReview(owner, transfer.batch, (await pool.query("SELECT review_key FROM import_approval WHERE batch=$1", [transfer.batch])).rows[0].review_key);
    await complete(transfer.id);
    const { rows: children } = await pool.query<{ upload: string }>("SELECT upload FROM archive_import_entry WHERE archive=$1", [transfer.id]);
    assert.equal(children.length, 3);
    for (const child of children) await complete(child.upload);
    const { rows: [added] } = await pool.query<{ id: string; assessment_approval: string }>("SELECT id,assessment_approval FROM asset WHERE owner=$1 AND sha256=$2", [owner, hash(next)]);
    assert.ok(added?.assessment_approval);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM asset WHERE owner=$1", [owner])).rows[0].n, fixture.assets.length + 1);
    // Simulate an upload approved on the previous deployment. The current worker must stop before calling the provider.
    await pool.query("UPDATE import_approval SET quote=jsonb_set(quote,'{model}',to_jsonb('previous-fixture-model'::text)) WHERE id=$1",
      [added.assessment_approval]);
    const checksum = hash(next);
    await pool.query("UPDATE asset SET state='ready' WHERE id=$1", [added.id]);
    await pool.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      VALUES ($1,'analysis',$2,'fixture/no-provider-call.jpg',400,300,$3)`, [added.id, lock.preprocessingVersion, checksum]);
    const { rows: [assessment] } = await pool.query<IngestionTask>(`INSERT INTO processing_task(kind,input_key,payload,state,lease_token,lease_until)
      VALUES ('vision',$1,$2,'running',gen_random_uuid(),now()+interval '1 minute') RETURNING *`,
    [`${added.id}:${editorialVersion}:${checksum}`, { asset: added.id, checksum }]);
    await runPhotoAnalysis(assessment, "vision");
    assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1", [assessment.id])).rows[0].state, "canceled");
    const revised = await readUploadReview(owner, transfer.batch);
    assert.equal(revised.quote?.paused, 1);
    await approveUploadReview(owner, transfer.batch, revised.key!);
    assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1", [assessment.id])).rows[0].state, "pending");

    const knownAsset = fixture.assets[0];
    await pool.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'print',preprocess_version,storage_key,width,height,checksum FROM asset_derivative
      WHERE asset=$1 AND purpose='preview'`, [knownAsset]);
    await pool.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      VALUES ($1,$2,$3,$4,$5,1),($6,$2,$3,$4,$7,1)`, [knownAsset, rubric, editorialVersion, "a".repeat(64),
      { score: 95, peopleCount: 5, tags: ["coffee"] }, fixture.assets[1], { score: 45, peopleCount: 1, tags: ["coffee"] }]);
    // Store synthetic provider usage through the same accounting function as the worker.
    await transaction(async (tx) => {
      await recordAssessment(tx, knownAsset, owner, false, { prompt_tokens: 2000, completion_tokens: 500 });
      await recordAssessment(tx, knownAsset, owner, true, { prompt_tokens: 1000, completion_tokens: 300 });
    });
    await page.goto(origin + "/reports");
    await page.getByRole("heading", { name: "Photo processing" }).waitFor();
    assert.match(await page.locator(".report-uploads").innerText(), /December coastal photos/u);
    await screenshot(page, "report-1440");

    await page.goto(origin + "/photos");
    await page.getByRole("button", { name: "Filter photos", exact: true }).click();
    await page.getByLabel("Filter by photo details").selectOption("assessed");
    await page.getByLabel("Sort photos").selectOption("most-people");
    assert.deepEqual(await page.locator("[data-gallery-photo]").evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute("data-gallery-photo"))),
      [knownAsset, fixture.assets[1]]);
    await page.getByLabel("Sort photos").selectOption("fewest-people");
    assert.equal(await page.locator("[data-gallery-photo]").first().getAttribute("data-gallery-photo"), fixture.assets[1]);
    await page.getByLabel("Sort photos").selectOption("highest-score");
    assert.equal(await page.locator("[data-gallery-photo]").first().getAttribute("data-gallery-photo"), knownAsset);
    const search = page.getByRole("combobox", { name: "Search photos" });
    await search.fill("coffee");
    const suggestions = page.getByRole("listbox", { name: "Search suggestions" });
    await suggestions.waitFor();
    const [input, list] = await Promise.all([search.boundingBox(), suggestions.boundingBox()]);
    assert.ok(input && list && Math.abs(input.x - list.x) < 2 && list.y >= input.y + input.height && list.y < input.y + input.height + 8);
    await search.press("ArrowDown");
    await screenshot(page, "search-suggestions-1440");
    await search.press("Enter");
    await page.getByRole("button", { name: /Remove tag coffee/i }).waitFor();
    await page.locator(`[data-gallery-photo="${knownAsset}"] .tile-image`).click();
    const viewer = page.getByRole("dialog", { name: "Photo viewer" });
    await viewer.getByRole("button", { name: "Photo information" }).click();
    await viewer.getByText("Processing history", { exact: true }).click();
    await viewer.getByText(/Assessment cost to date.+AUD.*0\.046/u).waitFor();
    assert.equal(await viewer.getByRole("button", { name: "Remove photo from One photo" }).count(), 0);
    assert.equal(await viewer.getByRole("button", { name: "Delete from library" }).count(), 0);
    await viewer.getByRole("button", { name: "Remove photo", exact: true }).click();
    await viewer.getByRole("button", { name: "Remove photo from One photo" }).click();
    await viewer.getByRole("button", { name: "Confirm removal" }).click();
    await viewer.getByText("Photo removed from the book.", { exact: true }).waitFor();
    assert.equal((await pool.query("SELECT included FROM project_asset WHERE project=$1 AND asset=$2", [fixture.one, knownAsset])).rows[0].included, false);
    await viewer.getByRole("button", { name: "Delete from library" }).click();
    await screenshot(page, "viewer-removal-1440");
    await viewer.getByRole("button", { name: "Keep photo" }).click();
    await viewer.getByRole("button", { name: "Delete from library" }).click();
    await page.route("**/api/library", async (route) => {
      if (route.request().method() === "POST" && route.request().postDataJSON().op === "trash") {
        await route.fulfill({ status: 409, json: { message: "Photo changed. Please try again." } });
      } else await route.continue();
    });
    await viewer.getByRole("button", { name: "Confirm deletion" }).click();
    await viewer.getByText("Photo changed. Please try again.").waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === "Delete from library");
    assert.equal(await viewer.getByRole("button", { name: "Confirm deletion" }).count(), 0, "A rejected impact must be refreshed before another confirmation");
    assert.equal((await pool.query("SELECT deleted_at FROM asset WHERE id=$1", [knownAsset])).rows[0].deleted_at, null);
    await screenshot(page, "viewer-removal-rejected-1440");
    await page.unroute("**/api/library");
    await viewer.getByRole("button", { name: "Delete from library" }).click();
    await viewer.getByRole("button", { name: "Confirm deletion" }).click();
    await page.getByRole("button", { name: "Restore to library" }).click();
    await page.getByText("Photos restored to your library.", { exact: true }).waitFor();

    await page.goto(origin + "/projects/" + fixture.project + "?view=book");
    const limit = page.getByRole("spinbutton", { name: "Maximum PDF size (MB)" });
    await limit.fill("300");
    await limit.press("Tab");
    await page.waitForFunction(() => !document.querySelector<HTMLInputElement>("#export input[type=number]")?.disabled);
    await page.reload();
    assert.equal(await limit.inputValue(), "300");
    await page.locator("#export h2").evaluate((title) => window.scrollBy(0, title.getBoundingClientRect().top - 218));
    await screenshot(page, "pdf-settings-1440");

    for (const [type, width, height, touch] of [[chromium, 320, 800, true], [chromium, 390, 844, true], [chromium, 768, 1024, false],
      [chromium, 1024, 768, false], [chromium, 1920, 1080, false], [firefox, 1440, 900, false], [webkit, 390, 844, true]] as const) {
      const otherBrowser = type === chromium ? browser : await type.launch();
      const device = await otherBrowser.newContext({ viewport: { width, height }, hasTouch: touch, reducedMotion: "reduce" });
      try {
        await authenticate(device, fixture.token);
        const other = await device.newPage();
        other.setDefaultTimeout(45_000);
        other.setDefaultNavigationTimeout(90_000);
        await other.goto(origin + "/reports?batch=" + transfer.batch);
        await other.getByRole("heading", { name: "Approved estimates" }).waitFor();
        await other.getByText("Daily figures", { exact: true }).click();
        await other.getByRole("table").waitFor();
        await screenshot(other, `report-${type.name()}-${width}`);
        if (touch) {
          const hydrated = other.waitForResponse((response) => response.url().includes("/api/photo-search"));
          await other.goto(origin + "/photos");
          await hydrated;
          const input = other.getByRole("combobox", { name: "Search photos" });
          await input.tap();
          await input.fill("coffee");
          const option = other.getByRole("option", { name: "Tag coffee" });
          await option.waitFor();
          await screenshot(other, `search-${type.name()}-${width}`);
          await option.tap();
          await other.getByRole("button", { name: /Remove tag coffee/i }).waitFor();
        }
      } finally {
        await device.close();
        if (otherBrowser !== browser) await otherBrowser.close();
      }
    }
    await writeFile(evidence + "/result.txt", "Approval, SHA dedupe, reports, viewer removal, photo sorting and browser checks passed.");
  } finally { await browser.close(); }
}

main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
