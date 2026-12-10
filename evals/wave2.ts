import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { pool, transaction } from "../packages/db";

const origin = process.env.APP_ORIGIN;
const secret = process.env.BETTER_AUTH_SECRET;
const output = resolve(process.env.WAVE2_PROOF_DIR ?? ".local/wave2-e2e");
const fixtures = resolve(process.env.WAVE2_FIXTURES ?? ".local/fixtures");
assert.ok(origin && secret && process.env.DATABASE_URL, "Configure an isolated running stack before this test.");

async function account(browser: Browser, onboarded: boolean) {
  const id = randomUUID();
  const token = randomUUID();
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'wave2-browser-test',$1::text,'Wave 2 tester',$2)", [id, onboarded]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [id, "Wave 2 tester", id + "@example.test"]);
    await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt")
      VALUES ($1,$2,$1,now()+interval '1 hour',now(),now())`, [id, token]);
  });
  const signature = createHmac("sha256", secret!).update(token).digest("base64");
  const context = await browser.newContext({ baseURL: origin, timezoneId: "Australia/Melbourne", viewport: { width: 1440, height: 960 } });
  await context.addCookies([{ name: "better-auth.session_token", value: encodeURIComponent(token + "." + signature), url: origin! }]);
  return { context, id };
}

async function until<T>(label: string, load: () => Promise<T>, verify: (value: T) => boolean, max = 60_000) {
  const end = Date.now() + max;
  for (;;) {
    const value = await load();
    if (verify(value)) return value;
    if (Date.now() >= end) throw new Error("Timed out: " + label);
    await delay(1000);
  }
}

async function mutation(context: BrowserContext, project: string, data: unknown, status = 200) {
  const response = await context.request.post(`/api/projects/${project}/workspace`, { data, headers: { origin: origin! } });
  assert.equal(response.status(), status, await response.text());
  return response.json();
}

async function scale(context: BrowserContext, owner: string, asset: string) {
  const { rows: [{ id: project }] } = await pool.query(`INSERT INTO project(owner,title,timezone)
    VALUES ($1,'Scale fixture','UTC') RETURNING id`, [owner]);
  const photos = await Promise.all(["rotated-complete.heic", "rotated-location-only.jpg", "corrupt.jpg"]
    .map(async (name) => ({ name, bytes: await readFile(resolve(fixtures, name)) })));
  const batch = randomUUID();
  const started = performance.now();
  async function upload(index: number) {
    const { name, bytes } = photos[index % photos.length];
    const result = await context.request.post(`/api/uploads/${project}`, { headers: {
      origin: origin!, "Tus-Resumable": "1.0.0", "Upload-Length": String(bytes.length),
      "Upload-Metadata": `batch ${Buffer.from(batch).toString("base64")},name ${Buffer.from(index + "-" + name).toString("base64")}`,
    } });
    assert.equal(result.status(), 201, await result.text());
    const transferred = await context.request.patch(result.headers().location, { data: bytes, headers: {
      origin: origin!, "Tus-Resumable": "1.0.0", "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream",
    } });
    assert.equal(transferred.status(), 204, await transferred.text());
    await transferred.dispose();
    await result.dispose();
  }
  for (let index = 0; index < 102; index += 3) await Promise.all([index, index + 1, index + 2].map(upload));
  await until("102 committed transfers", async () => (await pool.query(
    "SELECT count(*)::int FROM upload_session WHERE project=$1 AND state='uploaded'", [project],
  )).rows[0].count, (count) => count === 102, 180_000);
  assert.equal((await pool.query("SELECT count(*)::int FROM project_asset WHERE project=$1", [project])).rows[0].count, 3);
  console.log(`102 mixed fixture transfers mapped to three existing assets in ${Math.round(performance.now() - started)} ms`);

  // Seed gallery-only fixtures to measure rendering without queuing hundreds of duplicate model calls.
  await transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`INSERT INTO asset(owner,sha256,original_key,bytes,name,width,height,mime,state)
      SELECT owner,encode(sha256(convert_to($2 || '/' || idx,'UTF8')),'hex'),original_key,bytes,
      'Gallery fixture ' || idx || '.jpg',width,height,mime,'ready' FROM asset,generate_series(1,520) idx
      WHERE id=$1 RETURNING id`, [asset, project]);
    const ids = rows.map((row) => row.id);
    await tx.query(`INSERT INTO project_asset(project,owner,asset) SELECT $1,$2,asset FROM unnest($3::uuid[]) asset`, [project, owner, ids]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT item.asset,'thumb',d.preprocess_version,d.storage_key,d.width,d.height,d.checksum
      FROM asset_derivative d,unnest($2::uuid[]) item(asset) WHERE d.asset=$1 AND d.purpose='thumb'`, [asset, ids]);
  });
  const page = await context.newPage();
  const first = performance.now();
  await page.goto("/projects/" + project);
  await page.locator(".photo-grid img").first().waitFor();
  assert.ok(await page.locator(".photo-grid li").count() <= 24);
  const initialMs = Math.round(performance.now() - first);
  const change = performance.now();
  const firstName = await page.locator(".photo-grid strong").first().textContent();
  await page.getByRole("button", { name: "More photos" }).click();
  await until("next gallery page", () => page.locator(".photo-grid strong").first().textContent(), (name) => name !== firstName);
  assert.ok(await page.locator(".photo-grid li").count() <= 24);
  console.log(`523-asset gallery. Initial page ${initialMs} ms, next page ${Math.round(performance.now() - change)} ms, 24 cards per page.`);
  await page.close();
}

async function run() {
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch();
  const title = "Postcards from the coast";
  try {
    const { context, id: owner } = await account(browser, false);
    const { context: stranger } = await account(browser, true);
    const page = await context.newPage();
    page.on("pageerror", (error) => console.error("Browser error", error.message));
    await page.goto("/");
    await page.getByRole("heading", { name: "Set up your profile" }).waitFor();
    await page.getByRole("searchbox", { name: "Search timezones" }).fill("Melbourne");
    await page.getByRole("searchbox", { name: "Search timezones" }).press("Enter");
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByLabel("Book title").fill(title);
    await page.getByRole("button", { name: "Make a book" }).click();
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    const project = new URL(page.url()).pathname.split("/").at(-1)!;
    assert.match(project, /^[0-9a-f-]{36}$/);
    assert.equal((await pool.query("SELECT timezone FROM project WHERE id=$1", [project])).rows[0].timezone, "Australia/Melbourne");
    assert.equal((await stranger.request.get(`/api/projects/${project}/photos`)).status(), 404);
    assert.equal((await stranger.request.get(`/api/projects/${project}/workspace`)).status(), 404);
    console.log("Signed-in onboarding, keyboard timezone choice and cross-account project isolation passed");

    const image = await readFile(resolve(fixtures, "rotated-complete.heic"));
    const staged = await context.request.post(`/api/uploads/${project}`, { headers: {
      origin: origin!, "Tus-Resumable": "1.0.0", "Upload-Length": String(image.length),
      "Upload-Metadata": `batch ${Buffer.from(randomUUID()).toString("base64")},name ${Buffer.from("coast.heic").toString("base64")}`,
    } });
    assert.equal(staged.status(), 201, await staged.text());
    const location = staged.headers().location;
    const split = Math.floor(image.length / 2);
    const patch = (offset: number, data: Buffer) => context.request.patch(location, { data, headers: {
      origin: origin!, "Tus-Resumable": "1.0.0", "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream",
    } });
    assert.equal((await patch(0, image.subarray(0, split))).status(), 204);
    const offset = await context.request.head(location, { headers: { "Tus-Resumable": "1.0.0" } });
    assert.equal(offset.headers()["upload-offset"], String(split));
    assert.equal((await stranger.request.head(location, { headers: { "Tus-Resumable": "1.0.0" } })).status(), 404);
    assert.equal((await patch(split, image.subarray(split))).status(), 204);

    await page.locator('input[aria-label="Choose photo files"]').setInputFiles([
      { name: "renamed.heic", mimeType: "image/heic", buffer: image },
      ...await Promise.all(["rotated-location-only.jpg", "corrupt.jpg"].map(async (name) => ({
        name, mimeType: "image/jpeg", buffer: await readFile(resolve(fixtures, name)),
      }))),
    ]);
    await page.getByRole("link", { name: /^Memories/ }).click();
    await until("file bytes transferred during navigation", async () =>
      (await pool.query("SELECT count(*)::int FROM upload_session WHERE project=$1 AND state='uploaded'", [project])).rows[0].count,
    (count) => count === 4);
    await page.close();
    const gallery = `/api/projects/${project}/photos`;
    const state = await until("three distinct assets, corrupt failure and metadata grouping", async () => {
      const response = await context.request.get(gallery);
      assert.ok(response.ok(), await response.text());
      return response.json();
    }, (state) => state.total === 3 && state.photos.some((photo: { state: string }) => photo.state === "failed") &&
      state.photos.some((photo: { memory: string | null }) => photo.memory) &&
      state.photos.some((photo: { reasons: string[] }) => photo.reasons.includes("Missing capture time")));
    const missing = state.photos.find((photo: { reasons: string[] }) => photo.reasons.includes("Missing capture time"));
    const valid = state.photos.find((photo: { memory: string | null }) => photo.memory);
    assert.ok(valid.thumbnail);
    assert.ok(valid.progress >= 30 && valid.progress <= 100);
    assert.equal((await stranger.request.get(`/api/photos/${valid.id}/preview`)).status(), 404);
    assert.equal((await context.request.get(`/api/photos/${valid.id}/preview`)).status(), 200);
    console.log("Resumed HEIC upload, exact dedup, real thumbnail, corrupt-file handling and background grouping passed");

    const editor = await context.newPage();
    await editor.goto(`/projects/${project}?view=memories`);
    await editor.getByRole("heading", { name: "Needs a memory" }).waitFor();
    const { rows: [revision] } = await pool.query("SELECT revision FROM project WHERE id=$1", [project]);
    await mutation(context, project, { type: "assign", input: { assets: [missing.id], memory: valid.memory, revision: revision.revision } });
    await editor.goto(`/projects/${project}?view=memories&memory=${valid.memory}`);
    await editor.getByRole("heading", { name: "Photo picks" }).waitFor();
    const memoryEndpoint = `/api/projects/${project}/workspace?memory=${valid.memory}`;
    const read = async () => (await context.request.get(memoryEndpoint)).json();
    let memory = await read();
    assert.equal(memory.photos.length, 2);
    const pick = { asset: valid.id, pinned: true };
    await mutation(context, project, { type: "memory", memory: valid.memory,
      input: { op: "selection", fields: { picks: [pick], hero: valid.id, revision: memory.memory.revision } } });
    memory = await read();
    await mutation(context, project, { type: "memory", memory: valid.memory,
      input: { op: "story", fields: { title: "À l’heure dorée", description: "We followed the coast and stopped when the sun dropped below the cliffs.",
        location: "São Paulo", locationConfirmed: true, revision: memory.memory.revision } } });
    await editor.reload();
    await editor.getByRole("heading", { name: "À l’heure dorée" }).waitFor();
    await editor.screenshot({ path: resolve(output, "memory.png"), fullPage: true });
    await editor.setViewportSize({ width: 390, height: 844 });
    await editor.emulateMedia({ reducedMotion: "reduce" });
    await editor.screenshot({ path: resolve(output, "memory-mobile.png"), fullPage: true });
    assert.equal(await editor.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await editor.setViewportSize({ width: 1440, height: 960 });
    assert.equal((await stranger.request.get(memoryEndpoint)).status(), 404);

    await editor.getByRole("link", { name: "Preview & export" }).click();
    await editor.getByLabel("Include the two-page memory map").click();
    await editor.getByText("Page 1 of 6").waitFor();
    await editor.evaluate(() => window.scrollTo(0, 0));
    await editor.screenshot({ path: resolve(output, "book.png"), fullPage: true });
    const { rows: [book] } = await pool.query("SELECT revision FROM project WHERE id=$1", [project]);
    const { job } = await mutation(context, project, { type: "book", input: { op: "export", revision: book.revision,
      request: randomUUID(), manualReview: true, acceptResolution: true, expectedCover: valid.id } });
    const pdf = `/api/projects/${project}/exports/${job}/book.pdf`;
    const download = await until("export PDF", () => context.request.get(pdf), (response) => response.ok(), 180_000);
    const exported = await download.body();
    assert.equal(exported.subarray(0, 4).toString(), "%PDF");
    await writeFile(resolve(output, "book.pdf"), exported);
    assert.equal((await stranger.request.get(pdf)).status(), 404);
    for (const name of ["page-1.pdf", "page-1.png"]) {
      const individual = await context.request.get(pdf.replace("book.pdf", name));
      assert.equal(individual.status(), 200);
      await writeFile(resolve(output, name), await individual.body());
    }
    assert.equal((await context.request.get(pdf.replace("book.pdf", "pages.zip"))).status(), 200);
    memory = await read();
    await mutation(context, project, { type: "memory", memory: valid.memory,
      input: { op: "story", fields: { title: "A later edit", revision: memory.memory.revision } } });
    assert.deepEqual(await (await context.request.get(pdf)).body(), exported);
    console.log("Exception assignment, saved pin/hero, story editing, mobile reflow, offline map and immutable private PDF/PNG/ZIP export passed");

    const { rows: [reuse] } = await pool.query(`INSERT INTO project(owner,title,timezone) VALUES ($1,'Reused photos','UTC') RETURNING id`, [owner]);
    const calls = async () => (await pool.query(`SELECT count(*)::int FROM processing_task
      WHERE kind IN ('vision','embedding') AND payload->>'asset'=$1`, [valid.id])).rows[0].count;
    const before = await calls();
    await mutation(context, reuse.id, { type: "library", input: { op: "attach", assets: [valid.id] } });
    assert.equal(await calls(), before);
    console.log("Account photo reuse created no new analysis task");

    if (process.argv.includes("--scale")) await scale(context, owner, valid.id);

    if (process.argv.includes("--models")) {
      memory = await until("real local photo assessment and embedding", read,
        (detail) => detail.photos.some((photo: { id: string; assessment: unknown; embedded: boolean }) => photo.id === valid.id && photo.assessment && photo.embedded),
        650_000);
      assert.deepEqual(memory.picks, [pick]);
      await mutation(context, project, { type: "story", memory: valid.memory, input: {
        op: "request", revision: memory.memory.revision, context: "We took chips to the lookout. The wind made the chips cold and we laughed.",
      } });
      const result = await until("real local story draft", read, (detail) => detail.draft?.state === "ready", 650_000);
      assert.equal(result.memory.title, "A later edit");
      const description = result.memory.description;
      await mutation(context, project, { type: "story", memory: valid.memory, input: {
        op: "apply", revision: result.memory.revision, draft: result.draft.id, title: result.draft.output.title,
      } });
      assert.equal((await read()).memory.description, description);
      console.log("Pinned local Qwen assessment/story and offline SigLIP2 embedding passed");
    }
  } finally { await browser.close(); }
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
