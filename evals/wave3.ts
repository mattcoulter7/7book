import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { pool, transaction } from "../packages/db";

const origin = process.env.APP_ORIGIN;
const key = process.env.BETTER_AUTH_SECRET;
const output = resolve(".local/wave3-e2e");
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
    await page.getByRole("button", { name: "Close", exact: true }).click();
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
    await page.getByRole("button", { name: picked.name }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Expanded" }).click();
    await page.locator('[data-drop="new-memory"]').scrollIntoViewIfNeeded();
    const source = await page.getByRole("button", { name: picked.name }).boundingBox();
    assert.ok(source);
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2 + 14, source.y + source.height / 2, { steps: 4 });
    await page.locator(".drag-preview").waitFor();
    const target = await page.locator('[data-drop="new-memory"]').boundingBox();
    assert.ok(target);
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 14 });
    await page.locator('[data-drop="new-memory"].over').waitFor();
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
    await page.getByRole("button", { name: "Untitled memory", exact: true }).click();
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
    await page.getByRole("button", { name: "Add a few words about this memory" }).click();
    await page.getByRole("textbox", { name: "Memory description" }).fill("We stopped for chips on the way to the bay.");
    await until("persisted inline description", async () => (await pool.query("SELECT description FROM memory WHERE id=$1", [memory])).rows[0]?.description,
      (value) => value === "We stopped for chips on the way to the bay.");
    await page.locator(".inline-description").getByRole("status").getByText("Saved", { exact: true }).waitFor();
    await page.reload();
    await page.getByRole("button", { name: "We stopped for chips on the way to the bay." }).waitFor();
    const choose = page.getByRole("button", { name: "Choose", exact: true });
    if (await choose.isVisible()) await choose.click();
    const picksResponse = page.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Save 1 picks" }).click();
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
    console.log("Wave 3 browser flow passed: persistent shell, account upload, Kafka acceptance, sidecar recovery, drag, inline edits, private note, place search, mobile reflow and PDF/PNG/ZIP export");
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
