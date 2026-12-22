import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { pool, transaction } from "../packages/db";
import { collectTrash } from "../packages/domain/asset-lifecycle";
import { headBlob } from "../packages/storage";

const origin = process.env.APP_ORIGIN;
const key = process.env.BETTER_AUTH_SECRET;
const output = resolve(process.env.WAVE3_EVIDENCE_DIR ?? ".local/wave3-e2e");
assert.ok(origin && key && process.env.DATABASE_URL, "Use the isolated test stack.");
async function until<T>(name: string, run: () => Promise<T>, ready: (value: T) => boolean, time = 65_000) {
  const end = Date.now() + time;
  while (Date.now() < end) {
    const result = await run();
    if (ready(result)) return result;
    await delay(750);
  }
  throw new Error("Timed out waiting for " + name);
}
async function test() {
  await mkdir(output, { recursive: true });
  const owner = randomUUID();
  const token = randomUUID();
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES ($1::uuid,'wave3-fixture',$1::text,'Wave 3 tester',true,'Australia/Melbourne')", [owner]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner, "Wave 3 tester", owner + "@example.test"]);
    await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [owner, token]);
  });
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 }, timezoneId: "Australia/Melbourne" });
    const signature = createHmac("sha256", key!).update(token).digest("base64");
    await context.addCookies([{ name: "better-auth.session_token", value: encodeURIComponent(token + "." + signature), url: origin }]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/");
    await page.getByRole("button", { name: /Wave 3 tester/ }).click();
    await page.getByRole("link", { name: "Billing · Free beta" }).click();
    await page.getByRole("heading", { name: "Billing" }).waitFor();
    await page.getByRole("link", { name: "All photos" }).click();
    await page.getByRole("heading", { name: "All photos" }).waitFor();
    const fixtures = resolve(".local/fixtures");
    await page.locator('input[aria-label="Choose photo files"]').setInputFiles([
      { name: "Library lookout.jpg", mimeType: "image/jpeg", buffer: await readFile(resolve(fixtures, "rotated-location-only.jpg")) },
      { name: "Library lookout.jpg.supplemental-metadata.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify({ title: "Library lookout.jpg", photoTakenTime: { timestamp: "1737000000" },
          geoDataExif: { latitude: 0, longitude: 0 } })) },
      { name: "Unsorted coast.jpg", mimeType: "image/jpeg", buffer: await readFile(resolve(fixtures, "scene-2.jpg")) },
    ]);
    await page.getByRole("button", { name: /^Activity/ }).click();
    await page.getByRole("heading", { name: "Activity" }).waitFor();
    const results = await until("account preparation and sidecar", async () => (await pool.query<{
      id: string; name: string; state: string; normalized: { dateSource?: string }; acknowledged: boolean;
    }>(`SELECT a.id,a.name,a.state,m.normalized,EXISTS(SELECT 1 FROM processing_task t WHERE t.kind='prepare'
          AND t.payload->>'asset'=a.id::text AND t.state='done' AND t.generation=t.accepted_generation) AS acknowledged
       FROM asset a JOIN asset_metadata m ON m.asset=a.id WHERE a.owner=$1 ORDER BY a.name`, [owner])).rows,
    (rows) => rows.length === 2 && rows.every((photo) => photo.state === "ready" && photo.acknowledged)
      && rows.some((photo) => photo.normalized.dateSource === "Google Photos"));
    const picked = results.find((photo) => photo.name === "Unsorted coast.jpg")!;
    assert.ok(picked);
    await page.getByRole("button", { name: "Close activity", exact: true }).click();
    await page.getByRole("link", { name: "My books" }).click();
    await page.getByLabel("Book title").fill("Melbourne weekend");
    await page.getByRole("button", { name: "Make a book" }).click();
    await page.getByRole("heading", { name: "Melbourne weekend" }).waitFor();
    const project = new URL(page.url()).pathname.split("/").at(-1)!;
    const request = async (body: unknown, api = "/api/library") => context.request.post(api, { data: body, headers: { origin: origin! } });
    const attach = await request({ op: "attach", project, assets: [picked.id] });
    assert.ok(attach.ok(), await attach.text());
    await until("book grouping", async () => (await pool.query<{ state: string }>(
      "SELECT state FROM processing_task WHERE kind='group' AND input_key=$1", [project + ":" + picked.id])).rows[0]?.state,
    (state) => state === "done");
    await page.getByRole("link", { name: "Memories", exact: true }).click();
    await page.getByRole("button", { name: picked.name, exact: true }).waitFor({ timeout: 60_000 });
    const trayPhoto = page.getByRole("button", { name: picked.name, exact: true });
    await trayPhoto.scrollIntoViewIfNeeded();
    const source = await trayPhoto.boundingBox();
    const list = await page.locator("[data-board-list]").boundingBox();
    assert.ok(source && list);
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2 + 14, source.y + source.height / 2, { steps: 4 });
    await page.locator("[data-photo-drag-preview]").waitFor();
    await page.mouse.move(list.x + 64, list.y + list.height + 8, { steps: 14 });
    await page.locator(".new-memory-preview").waitFor();
    const drop = page.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST");
    await page.mouse.up();
    const change = await drop;
    assert.ok(change.ok(), await change.text());
    const memory = await until("dragged membership", async () => (await pool.query<{ memory: string }>(
      "SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [project, picked.id])).rows[0]?.memory, Boolean);
    assert.ok(memory);
    await page.locator(`#memory-${memory}`).getByRole("heading", { name: "Untitled memory" }).waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: resolve(output, "memory-board.png") });
    await page.getByRole("link", { name: "Open memory" }).click();
    await page.getByRole("button", { name: "Edit memory title, Untitled memory", exact: true }).click();
    const title = page.getByRole("textbox", { name: "Memory title" });
    await title.fill("The coast in December");
    await title.press("Enter");
    await until("persisted inline title", async () => (await pool.query("SELECT title FROM memory WHERE id=$1", [memory])).rows[0]?.title,
      (value) => value === "The coast in December");
    await page.getByRole("button", { name: "What do you remember?" }).click();
    await page.getByRole("textbox", { name: "What do you remember?" }).fill("We stopped for chips on the way to the bay.");
    await until("private note autosave", async () => (await pool.query("SELECT context_note FROM memory WHERE id=$1", [memory])).rows[0]?.context_note,
      (value) => value === "We stopped for chips on the way to the bay.");
    await page.getByRole("button", { name: "Pick a place" }).click();
    await page.getByRole("searchbox", { name: "Find a place" }).fill("St Kilda");
    await page.getByRole("button", { name: "St Kilda", exact: true }).click();
    await page.getByRole("button", { name: "Save place" }).click();
    await until("persisted picked location", async () => (await pool.query("SELECT location FROM memory WHERE id=$1", [memory])).rows[0]?.location,
      (value) => value === "St Kilda");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: resolve(output, "memory-editor.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("button", { name: "What do you remember?" }).click();
    await page.locator("#private-memory-note").getByRole("textbox").fill("We stopped for chips on the way to the bay.");
    await until("persisted memory note", async () => (await pool.query("SELECT context_note FROM memory WHERE id=$1", [memory])).rows[0]?.context_note,
      (value) => value === "We stopped for chips on the way to the bay.");
    await page.reload();
    await page.getByRole("button", { name: "What do you remember?" }).click();
    assert.equal(await page.locator("#private-memory-note").getByRole("textbox").inputValue(), "We stopped for chips on the way to the bay.");
    await page.keyboard.press("Escape");
    const picksResponse = page.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST"
      && response.request().postDataJSON()?.input?.op === "selection");
    await page.getByRole("button", { name: "Keep suggested picks" }).click();
    const saved = await picksResponse;
    assert.ok(saved.ok(), await saved.text());
    await until("saved photo selection", async () => (await pool.query("SELECT hero FROM memory WHERE id=$1", [memory])).rows[0]?.hero,
      (value) => value === picked.id);
    await page.getByRole("link", { name: "Preview & export" }).click();
    await page.getByLabel("Include the two-page memory map").click();
    await page.getByText("Page 1 of 6").waitFor();
    const { rows: [book] } = await pool.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1", [project]);
    const job = await request({ type: "book", input: { op: "export", revision: book.revision, expectedCover: picked.id,
      manualReview: true, acceptResolution: true, request: randomUUID() } }, `/api/projects/${project}/workspace`);
    const exportResult = await job.text();
    assert.ok(job.ok(), exportResult);
    const exportId = JSON.parse(exportResult).job;
    const baseExport = `/api/projects/${project}/exports/${exportId}/`;
    const pdf = await until("Melbourne book PDF", () => context.request.get(baseExport + "book.pdf"), (response) => response.status() === 200, 160_000);
    assert.equal((await pdf.body()).subarray(0, 4).toString(), "%PDF");
    const individual = await context.request.get(baseExport + "page-2.png");
    assert.equal(individual.status(), 200);
    assert.equal((await context.request.get(baseExport + "pages.zip")).status(), 200);

    const other = results.find((photo) => photo.id !== picked.id)!;
    await page.goto(`/projects/${project}?view=memories`);
    await page.getByRole("button", { name: "Add from library" }).click();
    const sourceTile = page.locator(".tile-image").filter({ has: page.locator(`img[src="/api/photos/${other.id}/thumbnail"]`) });
    const targetRow = page.locator(`[data-memory-card="${memory}"]`);
    await sourceTile.hover();
    const librarySource = await sourceTile.boundingBox();
    const libraryTarget = await targetRow.boundingBox();
    assert.ok(librarySource && libraryTarget);
    await page.mouse.move(librarySource.x + librarySource.width / 2, librarySource.y + librarySource.height / 2);
    await page.mouse.down();
    await page.mouse.move(libraryTarget.x + libraryTarget.width / 2, libraryTarget.y + libraryTarget.height / 2, { steps: 20 });
    await targetRow.locator(`[data-incoming-photo][data-board-photo="${other.id}"]`).waitFor();
    await page.mouse.up();
    await until("library membership after native drag", async () => (await pool.query(
      "SELECT 1 FROM memory_asset WHERE project=$1 AND asset=$2 AND memory=$3", [project, other.id, memory])).rowCount, Boolean);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await until("library attachment undo", async () => (await pool.query(
      "SELECT 1 FROM project_asset WHERE project=$1 AND asset=$2 AND included", [project, other.id])).rowCount, (count) => count === 0);
    await sourceTile.waitFor();
    await sourceTile.click({ modifiers: ["Control"] });
    await page.getByRole("button", { name: "Add to memory" }).click();
    await page.getByRole("link", { name: /The coast in December/ }).click();
    await until("library assignment without drag", async () => (await pool.query(
      "SELECT 1 FROM memory_asset WHERE project=$1 AND asset=$2 AND memory=$3", [project, other.id, memory])).rowCount, Boolean);

    await page.goto(`/projects/${project}?view=memories&memory=${memory}`);
    await page.getByRole("button", { name: "Open " + picked.name }).click();
    await page.getByLabel("Photo options").click();
    await page.getByRole("button", { name: "Compare with another photo" }).click();
    await page.getByRole("button", { name: "Open " + other.name }).click();
    await page.getByRole("button", { name: "Different shots" }).click();
    await page.getByRole("button", { name: "Undo", exact: true }).waitFor();
    assert.equal((await pool.query("SELECT together FROM stack_override WHERE memory=$1", [memory])).rows[0]?.together, false);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await until("stack override undo", async () => (await pool.query("SELECT 1 FROM stack_override WHERE memory=$1", [memory])).rowCount,
      (count) => count === 0);
    assert.equal((await pool.query("SELECT hero FROM memory WHERE id=$1", [memory])).rows[0]?.hero, picked.id);

    await page.getByRole("link", { name: "All photos" }).click();
    await page.locator(".tile-image").filter({ has: page.locator(`img[src="/api/photos/${other.id}/thumbnail"]`) }).click({ modifiers: ["Control"] });
    await page.locator(".tile-image").filter({ has: page.locator(`img[src="/api/photos/${picked.id}/thumbnail"]`) }).click({ modifiers: ["Control"] });
    await page.getByRole("toolbar", { name: "Selected photo actions" }).locator('details > summary').click();
    await page.getByRole("button", { name: "Set date", exact: true }).click();
    await page.getByLabel("Capture day").fill("2025-01-01");
    await page.getByLabel("End day (optional)").fill("2025-01-20");
    await page.getByRole("button", { name: "Save dates" }).click();
    const metadata = async () => (await pool.query(`SELECT corrections,normalized FROM asset_metadata WHERE asset=ANY($1::uuid[])`, [[picked.id, other.id]])).rows;
    const dates = await until("bulk date ranges", metadata, (rows) => rows.every(({ corrections }) => corrections.dateRange?.end === "2025-01-20"));
    assert.ok(dates.some(({ normalized }) => normalized.localDate === null && normalized.instant === null));
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await until("bulk correction undo", metadata, (rows) => rows.every(({ corrections }) => !corrections.dateRange));

    const localDate = await request({ op: "correct", project, assets: [picked.id], fields: { day: "2025-01-01" } });
    assert.ok(localDate.ok(), await localDate.text());
    assert.ok((await metadata()).every(({ corrections }) => !corrections.day));
    assert.equal((await pool.query("SELECT overrides->>'day' AS day FROM project_asset WHERE project=$1 AND asset=$2", [project, picked.id])).rows[0]?.day, "2025-01-01");
    await page.goto("/");
    await page.getByRole("button", { name: "Select Melbourne weekend", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "1 book archived" }).waitFor();
    const libraryPhoto = await context.request.get(`/api/library?asset=${picked.id}`);
    assert.ok(libraryPhoto.ok());
    assert.ok((await context.request.get(baseExport + "book.pdf")).ok());
    await page.getByText("Archived books", { exact: true }).click();
    await page.getByRole("button", { name: "Restore", exact: true }).click();
    await page.getByRole("heading", { name: "Melbourne weekend" }).waitFor();

    const protectedPhoto = await request({ op: "trash", assets: [picked.id] });
    assert.equal(protectedPhoto.status(), 409);
    const removeFromBook = await request({ op: "remove", project, assets: [other.id] });
    assert.ok(removeFromBook.ok(), await removeFromBook.text());
    const trash = await request({ op: "trash", assets: [other.id] });
    assert.ok(trash.ok(), await trash.text());
    assert.equal((await context.request.get(`/api/library?asset=${other.id}`)).status(), 404);
    await page.getByRole("link", { name: "All photos" }).click();
    await page.getByText("Recently removed", { exact: true }).click();
    await page.getByRole("button", { name: "Restore photos" }).click();
    await until("restored library photo", () => context.request.get(`/api/library?asset=${other.id}`), (response) => response.ok());

    const trashAgain = await request({ op: "trash", assets: [other.id] });
    assert.ok(trashAgain.ok(), await trashAgain.text());
    const { rows: [{ original_key: original }] } = await pool.query<{ original_key: string }>(
      "UPDATE asset SET deleted_at=now()-interval '31 days' WHERE id=$1 AND owner=$2 RETURNING original_key", [other.id, owner]);
    assert.ok(await headBlob(original));
    await until("analysis ready to release its blob references", async () => (await pool.query(`SELECT 1 FROM processing_task
      WHERE payload->>'asset'=$1 AND state='running'`, [other.id])).rowCount, (count) => count === 0, 180_000);
    const trashReport = await collectTrash(1, true, other.id);
    assert.equal(trashReport.failed, 0);
    assert.equal(await headBlob(original), null);
    assert.ok((await context.request.get(baseExport + "book.pdf")).ok());
    assert.deepEqual(errors, []);

    console.log("Wave 3 browser flow passed: persistent shell, account upload, Kafka acceptance, sidecar recovery, drag, inline edits, private note, place search, mobile reflow and PDF/PNG/ZIP export");
    console.log("Library drag, stack undo, scoped date corrections, book and photo restoration, and retention-safe purge passed");
    if (process.argv.includes("--models")) {
      const assessment = await until("real v3 rating via the configured proxy", async () => (await pool.query<{
        elapsed_ms: number; score: number; model: string;
      }>(`SELECT elapsed_ms,(result->>'score')::int AS score,result->>'providerModel' AS model
          FROM asset_analysis WHERE asset=ANY($1::uuid[]) AND kind='instagram_worthiness_v3' LIMIT 1`, [results.map(({ id }) => id)])).rows[0], Boolean, 670_000);
      console.log(JSON.stringify(assessment));
    }
  } finally { await browser.close(); }
}
test().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
