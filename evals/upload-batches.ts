import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import archiver from "archiver";
import { chromium, firefox, webkit, type Browser, type Page, type Response } from "playwright";
import { pool, transaction } from "@7book/db";
import { cleanFinishedUploads, photoStaging, registerPhotoUpload, runIngestionTask } from "@7book/domain/photo-ingestion";
import { readAccountGallery } from "@7book/domain/account-gallery";
import { createProject } from "@7book/domain/projects";
import { auditPlaceDayMemories } from "@7book/domain/place-day";
import type { IngestionTask } from "@7book/domain/task-state";
import { storagePath } from "@7book/storage";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/upload-batch-evidence";
const archiveName = "Coast and country – original photos from the summer road trip.zip";

function milestone(message: string) {
  console.log(`[upload batches] ${message}`);
}

// Playwright's selector timeout does not bound a promise returned by page.evaluate.
async function withinBrowserDeadline<T>(operation: Promise<T>, description: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), 30_000);
    })]);
  } finally { clearTimeout(timer); }
}

async function finishBrowserWork(operation: Promise<unknown>, description: string, failed: boolean) {
  try { await withinBrowserDeadline(operation, description); }
  catch (error) {
    if (!failed) throw error;
    console.error(`[upload batches] ${description} failed during cleanup`, error);
  }
}

async function withBrowser(browser: Browser, name: string, run: () => Promise<void>) {
  let failed = false;
  try { await run(); }
  catch (error) { failed = true; throw error; }
  finally { await finishBrowserWork(browser.close(), `${name} browser close`, failed); }
}

async function withTrace(page: Page, name: string, run: () => Promise<void>) {
  const context = page.context();
  await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
  let failed = false;
  try { await run(); }
  catch (error) {
    failed = true;
    try { await page.screenshot({ path: `${evidence}/${name}-failure.png`, timeout: 10_000 }); }
    catch (captureError) { console.error(`[upload batches] ${name} failure screenshot unavailable`, captureError); }
    throw error;
  } finally {
    try { await finishBrowserWork(context.tracing.stop({ path: `${evidence}/${name}.zip` }), `${name} trace export`, failed); }
    catch (error) { failed = true; throw error; }
    finally { await finishBrowserWork(context.close(), `${name} context close`, failed); }
  }
}

async function complete(upload: string) {
  const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',attempt=1,
    lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute' WHERE kind='complete' AND input_key=$1
    RETURNING id,kind,input_key,attempt,max_attempts,lease_token,payload`, [upload]);
  assert.ok(task);
  await runIngestionTask(task);
  const { rows: [result] } = await pool.query<{ state: string }>("SELECT state FROM processing_task WHERE id=$1", [task.id]);
  assert.equal(result.state, "done");
}

async function verifyGeometry(page: Page) {
  const issues = await page.locator(".gallery-photos").evaluate((grid) => {
    const issues: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width + 1) issues.push("Document has horizontal overflow");
    const title = grid.closest(".wave-gallery")!.querySelector(".section-heading :is(h1,h2)")!;
    if (title.getBoundingClientRect().height > 54) issues.push("Gallery title breaks across too many lines");
    for (const group of grid.querySelectorAll("[data-gallery-group]")) {
      const bounds = group.getBoundingClientRect();
      const heading = group.querySelector(".gallery-day")!.getBoundingClientRect();
      const first = group.querySelector("[data-gallery-photo]")!.getBoundingClientRect();
      if (heading.bottom > first.top + 1) issues.push("Heading overlaps a photo");
      if (heading.right > bounds.right + 1) issues.push("Heading extends beyond its group");
      if (bounds.right > grid.getBoundingClientRect().right + 1) issues.push("Photo group extends beyond the gallery");
    }
    return issues;
  });
  assert.deepEqual(issues, []);
}

async function decodeUploadPhotos(page: Page, batch: string, description: string) {
  const group = page.locator(`[data-gallery-group="${batch}"]`);
  await group.locator("[data-gallery-photo]").first().scrollIntoViewIfNeeded();
  await group.locator("[data-gallery-photo]").last().scrollIntoViewIfNeeded();
  // A recovery may replace an interrupted src. Wait for the current DOM's
  // actual complete photos before decoding them, never an obsolete request.
  await page.waitForFunction(id => {
    const photos = [...document.querySelectorAll<HTMLImageElement>(`[data-gallery-group="${id}"] img`)];
    return photos.length === 2 && photos.every(photo => photo.isConnected && photo.complete && photo.naturalWidth > 0 && photo.naturalHeight > 0);
  }, batch);
  const decoded = await withinBrowserDeadline(group.locator("img").evaluateAll(async images => {
    const photos = images as HTMLImageElement[];
    await Promise.all(photos.map(photo => photo.decode()));
    return photos.map(photo => ({ complete: photo.complete, width: photo.naturalWidth, height: photo.naturalHeight }));
  }), description);
  assert.equal(decoded.length, 2);
  assert.ok(decoded.every(photo => photo.complete && photo.width > 0 && photo.height > 0), "Both uploaded photo previews must decode");
}

async function verifyThumbnailRecovery(browser: Browser, token: string, batch: string, asset: string, offscreenAsset: string) {
  const path = `/api/photos/${asset}/thumbnail`;
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 900 }, hasTouch: true });
  await authenticate(context, token);
  const page = await context.newPage();
  await withTrace(page, "thumbnail-recovery", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let held = 0, offscreenRetries = 0, failed = false;
    const successfulRetries: { url: string; cache: string | undefined }[] = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === `/api/photos/${offscreenAsset}/thumbnail` && url.searchParams.has("previewRetry")) offscreenRetries++;
    });
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.pathname === path && url.searchParams.has("previewRetry") && response.ok()) {
        successfulRetries.push({ url: response.url(), cache: response.headers()["cache-control"] });
      }
    });
    // The initial actual thumbnail request never completes during this
    // visible gallery check. The recovery must use the real endpoint.
    await page.route(url => url.pathname === path && !url.searchParams.has("previewRetry"), async route => {
      held++;
      await gate;
      await route.abort("aborted");
    });
    try {
      await page.goto("/photos", { waitUntil: "domcontentloaded" });
      await page.getByRole("combobox", { name: "Group photos by" }).selectOption("upload");
      const tile = page.locator(`[data-gallery-group="${batch}"] [data-gallery-photo="${asset}"]`);
      await tile.scrollIntoViewIfNeeded();
      await decodeUploadPhotos(page, batch, "recovered visible thumbnail to decode");
      const current = await tile.locator("img").evaluate(node => (node as HTMLImageElement).currentSrc);
      assert.ok(held > 0, "The original thumbnail request must actually remain in flight");
      assert.ok(successfulRetries.some(response => response.url === current && response.cache === "private, no-store"), "The current decoded image must come from an actual authorised retry");
      assert.equal(offscreenRetries, 0, "Offscreen photos must not start visible-preview retries");
      await page.screenshot({ path: `${evidence}/thumbnail-recovered.png` });
    } catch (error) { failed = true; throw error; }
    finally {
      release();
      await finishBrowserWork(page.unrouteAll({ behavior: "wait" }), "held original thumbnail request to finish", failed);
    }
  });

  const signedOut = await browser.newContext({ baseURL: origin });
  try {
    const response = await signedOut.request.get(`${path}?previewRetry=${randomUUID()}`);
    assert.equal(response.status(), 401);
    assert.equal((await response.body()).byteLength, 0);
    assert.equal(response.headers()["cache-control"], "private, no-store");
  } finally { await withinBrowserDeadline(signedOut.close(), "signed-out thumbnail context close"); }

  // A real unavailable asset still has its fixture derivative, but the
  // authenticated thumb route must deny serving its bytes while failed.
  await pool.query("UPDATE asset SET state='failed' WHERE id=$1", [asset]);
  try {
    const deniedContext = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 900 }, hasTouch: true });
    await authenticate(deniedContext, token);
    const deniedPage = await deniedContext.newPage();
    await withTrace(deniedPage, "thumbnail-denied", async () => {
      const responses: Response[] = [];
      deniedPage.on("response", response => {
        if (new URL(response.url()).pathname === path && new URL(response.url()).searchParams.has("previewRetry")) responses.push(response);
      });
      await deniedPage.goto("/photos", { waitUntil: "domcontentloaded" });
      const tile = deniedPage.locator(`[data-gallery-photo="${asset}"]`).first();
      await tile.scrollIntoViewIfNeeded();
      const photo = tile.locator(".tile-image");
      await deniedPage.waitForFunction(id => {
        const tile = document.querySelector(`[data-gallery-photo="${id}"] .tile-image`);
        const description = tile?.getAttribute("aria-describedby");
        return description && document.getElementById(description)?.textContent === "Photo preview unavailable";
      }, asset);
      assert.equal(await photo.locator("img").count(), 0, "An unavailable preview must reveal no image");
      assert.equal(responses.length, 2, "Only two authorised retries may be attempted");
      for (const response of responses) {
        assert.equal(response.status(), 404);
        assert.equal((await response.body()).byteLength, 0, "A denied thumbnail must disclose no image bytes");
      }
      await deniedPage.screenshot({ path: `${evidence}/thumbnail-unavailable.png` });
    });
  } finally { await pool.query("UPDATE asset SET state='ready' WHERE id=$1", [asset]); }
}

async function verifyLargeReuse(page: Page, owner: string, project: string, assets: string[]) {
  const batch = randomUUID();
  const target = await createProject(owner, { title: "Batch reuse fixture" });
  await transaction(async (tx) => {
    await tx.query(`INSERT INTO import_batch(id,project,owner,client_key,archive_names)
      VALUES ($1,$2,$3,'large-batch',ARRAY['Large original.zip'])`, [batch, project, owner]);
    await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset)
      SELECT $1,'',asset::text || '.jpg',asset FROM unnest($2::uuid[]) AS asset`, [batch, assets]);
  });
  await page.goto("/photos");
  const gallery = page.getByRole("region", { name: "Photos", exact: true });
  await gallery.getByRole("combobox", { name: "Group photos by" }).selectOption("upload");
  const group = gallery.locator(`[data-gallery-group="${batch}"]`);
  await group.waitFor({ state: "attached" });
  await group.scrollIntoViewIfNeeded();
  await group.getByRole("checkbox").press("Space");
  await gallery.getByText(`${assets.length} selected`, { exact: true }).waitFor();
  await gallery.getByRole("button", { name: "Use in book", exact: true }).click();
  const action = gallery.getByRole("dialog", { name: `Use ${assets.length} photos`, exact: true });
  const destination = action.getByRole("button", { name: /^Batch reuse fixture/ });
  await destination.waitFor();

  async function add() {
    const result = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/library"
      && response.request().method() === "POST");
    await destination.click();
    return result;
  }

  const unavailable = assets.at(-1)!;
  await pool.query("UPDATE asset SET state='failed' WHERE id=$1", [unavailable]);
  assert.equal((await add()).status(), 404);
  await action.getByRole("alert").getByText("Some photos are unavailable in your library.").waitFor();
  assert.equal((await readAccountGallery(owner, target)).total, 0, "A failed batch must leave the book empty");
  await pool.query("UPDATE asset SET state='ready' WHERE id=$1", [unavailable]);

  const response = await add();
  const attached = await response.json();
  assert.ok(response.ok(), JSON.stringify(attached));
  assert.deepEqual([...attached.assets].sort(), [...assets].sort());
  const { rows: [inputs] } = await pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM place_resolution_input
    WHERE owner=$1 AND asset=ANY($2::uuid[])`, [owner, assets]);
  assert.equal(inputs.total, assets.length, "Every attached photo has a current place-resolution input");
  assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,target)),[],"Reusing photos cannot create invalid place-day memories");
  await gallery.getByText("Photos added to the book.", { exact: false }).waitFor();
  await gallery.getByRole("button", { name: "Undo", exact: true }).click();
  await gallery.getByText("Added photos removed from the book.", { exact: true }).waitFor();
  assert.equal((await readAccountGallery(owner, target)).total, 0);
}

async function check() {
  await mkdir(evidence, { recursive: true });
  milestone("Seeding fixture");
  const fixture = await seed();
  const { project, empty, assets, token } = fixture;
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  const upload = randomUUID(), batch = randomUUID(), secondBatch = randomUUID();
  const files = await Promise.all([1, 2].map((index) => readFile(`.local/wave31-fixtures/scene-${index}-thumb.jpg`)));
  for (const [index, bytes] of files.entries()) {
    await pool.query("UPDATE asset SET sha256=$2 WHERE id=$1", [assets[index], createHash("sha256").update(bytes).digest("hex")]);
  }
  await mkdir(storagePath(photoStaging), { recursive: true });
  const path = storagePath(`${photoStaging}/${upload}`);
  const archive = archiver("zip", { store: true });
  const written = pipeline(archive, createWriteStream(path));
  files.forEach((bytes, index) => archive.append(bytes, { name: `Folder ${index}/photo.jpg` }));
  await archive.finalize();
  await written;
  milestone("ZIP staged; completing archive ingest");
  await registerPhotoUpload({ upload, owner, project, batch, name: archiveName, bytes: (await stat(path)).size });
  await complete(upload);
  const { rows: [first] } = await pool.query<{ id: string; archive_names: string[] }>(
    "SELECT id,archive_names FROM import_batch WHERE project=$1 AND client_key=$2", [project, batch]);
  assert.deepEqual(first.archive_names, [archiveName]);
  const { rows: entries } = await pool.query<{ id: string }>("SELECT id FROM upload_session WHERE batch=$1 AND id<>$2", [first.id, upload]);
  assert.equal(entries.length, 2);
  for (const entry of entries) await complete(entry.id);
  milestone("ZIP entries complete; verifying upload provenance");
  await transaction(async (tx) => {
    await tx.query("UPDATE import_batch SET created_at='2025-05-01T09:30:00Z' WHERE id=$1", [first.id]);
    await tx.query(`INSERT INTO import_batch(id,project,owner,client_key,created_at) VALUES
      ($1,$2,$3,'other','2025-05-02T09:30:00Z')`, [secondBatch, project, owner]);
    await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES
      ($1,'','duplicate.jpg',$2),($1,'','other.jpg',$3)`, [secondBatch, assets[0], assets[2]]);
    await tx.query("UPDATE upload_session SET updated_at=now()-interval '2 days' WHERE batch=$1", [first.id]);
  });
  await cleanFinishedUploads();
  assert.equal((await pool.query("SELECT id FROM upload_session WHERE batch=$1", [first.id])).rowCount, 0);
  const gallery = await readAccountGallery(owner);
  assert.equal(gallery.photos.length, assets.length);
  assert.deepEqual(gallery.photos.filter((photo) => photo.upload?.id === first.id).map(({ id }) => id), assets.slice(0, 2));
  assert.deepEqual(gallery.photos.filter((photo) => photo.upload?.id === secondBatch).map(({ id }) => id), [assets[2]]);
  assert.equal(gallery.photos.find(({ id }) => id === assets[3])?.upload, null);

  milestone("Upload provenance verified");
  for (const engine of [chromium, firefox, webkit]) {
    milestone(`${engine.name()} launch`);
    const browser = await engine.launch();
    await withBrowser(browser, engine.name(), async () => {
      const touch = engine.name() === "webkit";
      const context = await browser.newContext({ baseURL: origin, timezoneId: "UTC", hasTouch: touch,
        reducedMotion: "reduce", viewport: { width: touch ? 390 : 1440, height: 900 } });
      await authenticate(context, token);
      const page = await context.newPage();
      await withTrace(page, engine.name(), async () => {
        const chooser = page.getByRole("combobox", { name: "Group photos by" });
        if (engine.name() === "chromium") {
          // Reproduce the cold-load race on the real page. Delay only hydration
          // scripts; the server-rendered gallery and native selects are real.
          let release!: () => void;
          const gate = new Promise<void>(resolve => { release = resolve; });
          let scripts = 0;
          const pattern = "**/_next/static/**/*.js*";
          let hydrationFailed = false;
          await page.route(pattern, async route => { scripts++; await gate; await route.continue(); });
          try {
            milestone("Chromium awaiting real server-rendered gallery with hydration held");
            await page.goto("/photos", { waitUntil: "commit" });
            await chooser.waitFor({ state: "visible" });
            assert.ok(scripts > 0, "The browser must be waiting for real hydration scripts");
            for (const name of ["Group photos by", "Filter by book", "Filter by photo details", "Sort photos"]) {
              assert.equal(await page.getByRole("combobox", { name, exact: true }).isDisabled(), true, `${name} must not accept a lost pre-hydration choice`);
            }
            const hydrated = page.waitForResponse(response => response.url().includes("/api/activity?snapshot=1"));
            release();
            assert.ok((await hydrated).ok());
            milestone("Chromium hydration completed; draining held script handlers");
          } catch (error) {
            hydrationFailed = true;
            throw error;
          } finally {
            release();
            await finishBrowserWork(page.unrouteAll({ behavior: "wait" }), "held hydration handlers to finish", hydrationFailed);
          }
        } else await page.goto("/photos");
        milestone(`${engine.name()} grouped upload controls ready`);
        await chooser.selectOption("upload");
        const group = page.locator(`[data-gallery-group="${first.id}"]`);
        await group.waitFor({ state: "attached" });
        await group.scrollIntoViewIfNeeded();
        await group.getByRole("heading", { name: archiveName, exact: true }).waitFor();
        assert.equal(await chooser.inputValue(), "upload");
        assert.equal(await group.locator("[data-gallery-photo]").count(), 2);
        for (const width of engine.name() === "chromium" ? [390, 768, 1024, 1440, 1920, 320] : [touch ? 390 : 1440]) {
          milestone(`${engine.name()} ${width}px: layout and fonts`);
          await page.setViewportSize({ width, height: 900 });
          await withinBrowserDeadline(page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); }), `${engine.name()} ${width}px browser fonts and paint`);
          await page.waitForFunction(() => {
            const grid = document.querySelector(".gallery-photos")!;
            const largeGroup = grid.querySelector('[data-gallery-group="unknown-upload"]')!;
            return Math.abs(grid.clientWidth - largeGroup.clientWidth) <= 1;
          });
          await group.scrollIntoViewIfNeeded();
          await verifyGeometry(page);
          milestone(`${engine.name()} ${width}px: decoding actual upload images`);
          await decodeUploadPhotos(page, first.id, `${engine.name()} ${width}px upload images to decode`);
          await page.locator("nextjs-portal").evaluateAll((nodes) => nodes.forEach((node) => { (node as HTMLElement).style.display = "none"; }));
          await page.screenshot({ path: `${evidence}/${engine.name()}-${width}.png` });
        }
        milestone(`${engine.name()} viewport geometry passed; exercising selected batch`);
        const select = group.getByRole("checkbox");
        if (touch) {
          await page.getByRole("button", { name: "Select", exact: true }).tap();
          await page.getByRole("toolbar", { name: "Selected photo actions", exact: true }).waitFor();
          await group.scrollIntoViewIfNeeded();
          assert.equal(await select.evaluate(node => getComputedStyle(node).pointerEvents), "auto");
          await select.tap();
        } else await select.press("Space");
        await page.getByText("2 selected", { exact: true }).waitFor();
        if (engine.name() === "chromium") await page.screenshot({ path: `${evidence}/chromium-selected.png` });
        await chooser.selectOption("date");
        await group.waitFor({ state: "detached" });
        assert.equal(await page.locator(".wave-tile.chosen").count(), 2);
        await chooser.selectOption("upload");
        await group.waitFor();
        assert.equal(await select.getAttribute("aria-checked"), "true");
        if (engine.name() === "chromium") {
          if (process.env.WAVE31_AXE_SOURCE) {
            await page.addScriptTag({ path: process.env.WAVE31_AXE_SOURCE });
            const violations = await withinBrowserDeadline(page.evaluate(async (batchId) => {
              const { axe } = window as unknown as { axe: { run: (context: string[], config: unknown) => Promise<{
                violations: { id: string }[];
              }> } };
              const result = await axe.run([".gallery-grouping", `[data-gallery-group="${batchId}"]`],
                { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
              return result.violations.map(({ id }) => id);
            }, first.id),"Chromium batch accessibility scan");
            assert.deepEqual(violations, []);
          }
          await page.getByRole("button", { name: "Use in book", exact: true }).click();
          const action = page.getByRole("dialog", { name: "Use 2 photos", exact: true });
          await action.getByRole("button", { name: /^Empty book/ }).waitFor();
          const attaching = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/library"
            && response.request().method() === "POST");
          await action.getByRole("button", { name: /^Empty book/ }).click();
          const response = await attaching;
          const attached = await response.json();
          assert.ok(response.ok(), JSON.stringify(attached));
          assert.deepEqual([...attached.assets].sort(), assets.slice(0, 2).sort());
          await page.getByText("Photos added to the book.", { exact: false }).waitFor();
          await page.reload();
          await chooser.selectOption("upload");
          await group.waitFor();
          const target = await readAccountGallery(owner, empty);
          assert.deepEqual(target.photos.map(({ id }) => id), assets.slice(0, 2));
        }
      });
      if (engine.name() === "chromium") {
        milestone("Visible interrupted thumbnail recovery and denied response");
        await verifyThumbnailRecovery(browser, token, first.id, assets[0], assets.at(-1)!);
      }
      milestone(`${engine.name()} complete`);
    });
  }
  milestone("Large batch reuse and failed attachment recovery");
  const browser = await chromium.launch();
  await withBrowser(browser, "large-reuse", async () => {
    const context = await browser.newContext({ baseURL: origin });
    await authenticate(context, token);
    const page = await context.newPage();
    await withTrace(page, "large-reuse", () => verifyLargeReuse(page, owner, project, assets.slice(3, 508)));
  });
  console.log("Upload grouping, duplicate provenance, batch selection and atomic book reuse passed.");
}

check().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
