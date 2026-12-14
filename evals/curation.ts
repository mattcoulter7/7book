import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, firefox, webkit, type Page } from "playwright";
import { pool, transaction } from "../packages/db";
import { storagePath } from "../packages/storage";
import { refreshAutomaticPicks } from "../packages/domain/memories";
import { groupPhoto } from "../packages/domain/memory-grouping";
import { receiveSidecar } from "../packages/domain/metadata";
import { queueAutomaticStories, runStory } from "../packages/domain/stories";
import { runIngestionTask } from "../packages/domain/photo-ingestion";
import { editorialVersion, rubric } from "../packages/ai/editorial";
import type { IngestionTask } from "../packages/domain/task-state";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/curation-evidence";

async function verifyReimport(page: Page, project: string) {
  const file = { name: "takeout-photo.jpg", mimeType: "image/jpeg", buffer: await readFile(".local/wave31-fixtures/scene-5-preview.jpg") };
  const json = { name: file.name + ".supplemental-metadata.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
    title: file.name, photoTakenTime: { timestamp: "1790067650" }, people: [{ name: "Import fixture" }],
  })) };
  const state = async () => (await pool.query(`SELECT a.id,a.state,md.normalized,
    (SELECT array_agg(t.id ORDER BY t.id) FROM processing_task t WHERE t.payload->>'asset'=a.id::text
      AND t.kind IN ('prepare','vision','embedding')) AS tasks FROM project_asset pa JOIN asset a ON a.id=pa.asset
    LEFT JOIN asset_metadata md ON md.asset=a.id WHERE pa.project=$1`, [project])).rows;
  const processUpload = async (enriched: boolean) => {
    const deadline = Date.now() + 40_000;
    do {
      const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute'
        WHERE id=(SELECT t.id FROM processing_task t WHERE state='pending' AND available_at<=now() AND (t.kind='complete'
          AND EXISTS (SELECT 1 FROM upload_session u WHERE u.id::text=t.payload->>'upload' AND u.project=$1) OR t.kind='prepare'
          AND EXISTS (SELECT 1 FROM project_asset pa WHERE pa.asset::text=t.payload->>'asset' AND pa.project=$1)) ORDER BY t.created_at LIMIT 1)
        RETURNING *`, [project]);
      if (task) await runIngestionTask(task);
      const rows = await state();
      if (rows.length === 1 && rows[0].state === "ready" && (!enriched || rows[0].normalized?.people.includes("Import fixture"))) return rows[0];
      await delay(200);
    } while (Date.now() < deadline);
    throw new Error("Takeout fixture did not finish processing");
  };
  const upload = async (files: (typeof file)[]) => {
    await page.goto(`${origin}/projects/${project}`);
    await page.getByRole("button", { name: "Add photos" }).click();
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"),
      page.locator("#photo-sources").getByRole("button", { name: "Photos", exact: true }).click()]);
    await chooser.setFiles(files);
  };
  await upload([file]);
  const initial = await processUpload(false);
  await upload([file, json]);
  const enriched = await processUpload(true);
  assert.equal(enriched.id, initial.id);
  assert.deepEqual(enriched.tasks, initial.tasks);
  assert.equal(enriched.normalized.localDate, "2026-09-22");
  console.log("Browser upload and hash reimport reused the photo and all existing processing tasks");
}

async function main() {
const fixture = await seed();
const projectPath = `/projects/${fixture.project}`;
const memoryPath = `${projectPath}?view=memories&memory=${fixture.memories[0]}`;
const viewer = randomUUID();
const viewerToken = randomUUID();
const email = `${viewer}@example.test`;
const exactSource = "https://photos.google.com/photo/fixture_42";
const assets = [fixture.assets[7], fixture.assets[15]];
const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
await mkdir(evidence, { recursive: true });
await transaction(async (tx) => {
  await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
    SELECT asset,'print',preprocess_version,storage_key,width,height,checksum FROM asset_derivative WHERE asset=ANY($1) AND purpose='preview'`, [fixture.assets]);
  await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email)
    VALUES ($1::uuid,'curation-fixture',$1::text,'Fixture viewer',true,$2)`, [viewer, email]);
  await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,true,null,now(),now())', [viewer, "Fixture viewer", email]);
  await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [viewer, viewerToken]);
  const batch = randomUUID();
  await tx.query("INSERT INTO import_batch(id,project,owner,client_key) VALUES ($1::uuid,$2,$3,$1::text)", [batch, fixture.project, owner]);
  await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,'album','visit.jpg',$2),($1,'album','visit-edited.jpg',$3)`, [batch, ...assets]);
  await tx.query("UPDATE asset_metadata SET raw=raw-'ExifIFD:DateTimeOriginal' WHERE asset=ANY($1)", [assets]);
});
const { rows: [{ id: batch }] } = await pool.query("SELECT id FROM import_batch WHERE project=$1", [fixture.project]);
await receiveSidecar(owner, fixture.project, { batch, relative: "album/visit.jpg.json", filename: "visit.jpg.json", text: JSON.stringify({
  title: "visit.jpg", photoTakenTime: { timestamp: "1790067650" }, geoData: { latitude: 0, longitude: 0 },
  people: [{ name: "Fixture Person" }], url: exactSource,
}) });
const { rows: resolved } = await pool.query("SELECT normalized FROM asset_metadata WHERE asset=ANY($1)", [assets]);
assert.equal(resolved.length, 2);
assert.ok(resolved.every(({ normalized }) => normalized.people.includes("Fixture Person") && normalized.sourceUrl === exactSource));
await refreshAutomaticPicks();
const { rows: stack } = await pool.query("SELECT DISTINCT stack FROM memory_asset WHERE project=$1 AND asset=ANY($2)", [fixture.project, assets]);
assert.equal(stack.length, 1);

const { rows: [pendingGrouping] } = await pool.query(`SELECT pa.asset,am.raw,pa.overrides FROM project_asset pa JOIN asset_metadata am ON am.asset=pa.asset
  WHERE pa.project=$1 AND pa.asset=$2`, [fixture.project, fixture.assets[5]]);
await transaction((tx) => groupPhoto(tx, { id: fixture.project, timezone: "Australia/Sydney", timezone_confirmed: false }, pendingGrouping));
assert.equal((await pool.query("SELECT 1 FROM memory_asset WHERE project=$1 AND asset=$2", [fixture.project, fixture.assets[5]])).rowCount, 1);

const { rows: picks } = await pool.query<{ asset: string; storage_key: string }>(`SELECT s.asset,d.storage_key FROM selection_item s
  JOIN asset_derivative d ON d.asset=s.asset AND d.purpose='thumb' WHERE s.memory=$1 ORDER BY s.position`, [fixture.memories[0]]);
await pool.query(`UPDATE project_asset SET overrides=overrides||jsonb_build_object('latitude',-37.83,'longitude',144.98)
  WHERE project=$1 AND asset=ANY($2::uuid[])`, [fixture.project, picks.map(({ asset }) => asset)]);
for (const { asset, storage_key } of picks) {
  const key = `derivatives/${owner}/${asset}/v1/thumb.jpg`;
  await mkdir(storagePath(`derivatives/${owner}/${asset}/v1`), { recursive: true });
  await copyFile(storagePath(storage_key), storagePath(key));
  await pool.query("UPDATE asset_derivative SET storage_key=$2 WHERE asset=$1 AND purpose='thumb'", [asset, key]);
}
let requests = 0;
const provider = createServer(async (request, response) => {
  try {
    const route = new URL(request.url!, "http://localhost");
    if (route.pathname === "/reverse" || route.pathname === "/search") {
      response.setHeader("Content-Type", "application/json");
      const location = { lat: "-37.83", lon: "144.98", display_name: "1 Fixture Walk, Fixture Bay", address: { town: "Fixture Bay" } };
      response.end(JSON.stringify(route.pathname === "/reverse" ? location : [{ ...location, name: "The dunes", category: "natural", type: "dune" }]));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(input.model, "memory-story");
    const images = input.messages[0].content.filter((block: { type: string }) => block.type === "image_url");
    assert.equal(images.length, 1);
    const url: string = images[0].image_url.url;
    assert.match(url, /^data:image\/jpeg;base64,\/9j\//u);
    assert.equal(Buffer.from(url.split(",")[1], "base64").readUInt16BE(0), 0xffd8);
    assert.match(input.messages[0].content[0].text, /Fixture Bay/u);
    requests++;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ venue: "The dunes" }) } }] }));
  } catch (error) {
    console.error(error);
    response.writeHead(500).end();
  }
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const address = provider.address();
assert.ok(address && typeof address !== "string");
process.env.LITELLM_URL = `http://127.0.0.1:${address.port}`;
process.env.LITELLM_KEY = "curation-fixture";
process.env.MAP_REVERSE_GEOCODER_URL = `http://127.0.0.1:${address.port}/reverse`;

async function finishStory() {
  const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute'
    WHERE id=(SELECT t.id FROM processing_task t JOIN memory_story_draft d ON d.id=t.input_key::uuid
      WHERE t.kind='story' AND t.state='pending' AND d.memory=$1 AND d.state='pending' ORDER BY d.created_at DESC LIMIT 1) RETURNING *`, [fixture.memories[0]]);
  assert.ok(task, "Story should have been queued");
  await runStory(task);
}

const browser = await chromium.launch();
try {
  const editor = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-AU" });
  const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await authenticate(editor, fixture.token);
  await authenticate(guest, viewerToken);
  const page = await editor.newPage();
  const shared = await guest.newPage();
  const sharedPhoto = `${origin}/api${projectPath}/shared-photo/${assets[0]}`;
  const victimPhoto = `${origin}/api${projectPath}/shared-photo/${fixture.assets[525]}`;
  assert.equal((await guest.request.get(sharedPhoto)).status(), 404);
  await page.goto(origin + projectPath);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByLabel("Find by sign-in email").fill("unknown@example.test");
  await page.getByRole("button", { name: "Find person" }).click();
  await page.getByText(/No matching account/).waitFor();
  await page.getByLabel("Find by sign-in email").fill(email.toUpperCase());
  await page.getByLabel("Find by sign-in email").press("Enter");
  await page.getByRole("button", { name: "Give view access" }).click();
  await page.getByText("This person can now view the book.").waitFor();
  await page.screenshot({ path: `${evidence}/share-desktop.png` });
  assert.equal((await guest.request.get(sharedPhoto)).status(), 200);
  assert.equal((await guest.request.head(victimPhoto)).status(), 404);
  assert.equal((await guest.request.get(`${origin}/api/photos/${assets[0]}/preview`)).status(), 404);
  const attack = await guest.request.post(`${origin}/api${projectPath}/workspace`, { headers: { origin }, data: { type: "sharing", input: { op: "find", email } } });
  assert.equal(attack.status(), 404);
  await shared.goto(origin + "/");
  await shared.getByRole("link", { name: "Coast and country" }).click();
  await shared.getByText("Shared with you · Can view").waitFor();
  assert.equal(await shared.getByRole("link", { name: "Edit memory" }).count(), 0);
  await shared.screenshot({ path: `${evidence}/viewer-mobile.png` });
  await page.getByRole("button", { name: "Remove access for Fixture viewer" }).click();
  await page.getByText("Access removed.").waitFor();
  assert.equal((await guest.request.get(sharedPhoto)).status(), 404);
  assert.equal((await shared.reload())?.status(), 404);

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search photos" }).click();
  await page.getByRole("searchbox", { name: "Search photos" }).fill("Fixture Person");
  await page.getByRole("button", { name: "Person Fixture Person", exact: true }).click();
  await page.getByText("2 matching photos", { exact: true }).waitFor();
  assert.equal(await page.locator("[data-gallery-photo]").count(), 2);
  await page.locator(`[data-gallery-photo="${assets[0]}"] button`).first().click();
  await page.getByRole("button", { name: "Photo information" }).click();
  assert.equal(await page.getByRole("link", { name: "Open in Google Photos" }).getAttribute("href"), exactSource);
  await page.screenshot({ path: `${evidence}/people-filter.png` });

  await page.goto(origin + projectPath + "?view=memories");
  await page.getByRole("button", { name: "Open stack of 2 photos" }).first().click();
  await page.getByLabel("Photo stack").getByRole("button").first().waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Select memories" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await page.screenshot({ path: `${evidence}/bulk-selection.png` });
  await page.getByRole("button", { name: "Regenerate names" }).click();
  await page.getByText(/Renaming \d+ memories/).waitFor();
  await finishStory();
  await page.goto(origin + memoryPath);
  await page.getByRole("heading", { name: "The dunes" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Apply draft" }).count(), 0);
  await page.getByRole("button", { name: "Undo name change" }).click();
  await page.getByRole("heading", { name: "Sunrise by the water" }).waitFor();
  await pool.query(`UPDATE memory SET title='Untitled memory',description='',protected=false,automatic_picks=true,automatic_title_attempted=false WHERE id=$1`, [fixture.memories[0]]);
  await pool.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
    SELECT asset,'analysis',preprocess_version,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='thumb'`, [picks[0].asset]);
  await pool.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
    SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`, [picks[0].asset, rubric, editorialVersion,
    { score: 88, observation: "The dunes are covered with grass.", sceneTags: ["The dunes"] }]);
  await pool.query("UPDATE memory SET refresh_picks_at=NULL WHERE id=$1", [fixture.memories[0]]);
  await queueAutomaticStories();
  await finishStory();
  await page.reload();
  await page.getByRole("heading", { name: "The dunes" }).waitFor();
  assert.equal(requests, 2);

  const readMemory = async () => (await editor.request.get(`${origin}/api${projectPath}/workspace?memory=${fixture.memories[0]}`)).json();
  const editMemory = async (data: unknown) => {
    const response = await editor.request.post(`${origin}/api${projectPath}/workspace`, { headers: { origin }, data });
    assert.equal(response.status(), 200);
  };
  const current = await readMemory();
  await editMemory({ type: "story", memory: fixture.memories[0], input: { op: "request", revision: current.memory.revision } });
  await editMemory({ type: "memory", memory: fixture.memories[0], input: { op: "story", fields: { revision: current.memory.revision, title: "A later title" } } });
  await finishStory();
  const changedDuringGeneration = await readMemory();
  assert.equal(changedDuringGeneration.memory.title, "A later title");
  assert.equal(changedDuringGeneration.draft.state, "cancelled");

  const tile = page.locator(".curation-grid .board-picture");
  let asset: string | undefined;
  for (let i = 0; i < Math.min(await tile.count(), 7); i++) {
    await tile.nth(i).click();
    const crop = page.getByRole("button", { name: "Adjust book crop" });
    if (await crop.count()) {
      asset = /\/api\/photos\/([^/]+)\//u.exec(await tile.nth(i).locator("img").getAttribute("src") ?? "")?.[1];
      await crop.click();
      break;
    }
    await page.keyboard.press("Escape");
  }
  assert.ok(asset);
  const surface = page.getByRole("button", { name: "Position photo in its frame" });
  await page.locator(".crop-overhang").evaluate((image: HTMLImageElement) => image.decode());
  const bounds = (await surface.boundingBox())!;
  const horizontal = await surface.evaluate((element) => getComputedStyle(element).cursor === "ew-resize");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * (horizontal ? .6 : .5), bounds.y + bounds.height * (horizontal ? .5 : .6), { steps: 7 });
  const overhang = page.locator(".crop-overhang");
  assert.match(await overhang.getAttribute("style") ?? "", /translate\(/u);
  await page.screenshot({ path: `${evidence}/crop-in-flight.png` });
  await page.mouse.up();
  await page.waitForFunction(async ({ origin, projectPath, memory, asset, horizontal }) => {
    const detail = await (await fetch(origin + "/api" + projectPath + "/workspace?memory=" + memory)).json();
    const photo = detail.photos?.find((photo: { id: string }) => photo.id === asset);
    return photo && (horizontal ? photo.focal_x < .5 : photo.focal_y < .5);
  }, { origin, projectPath, memory: fixture.memories[0], asset, horizontal });
  await surface.press(horizontal ? "ArrowLeft" : "ArrowUp");
  await surface.waitFor();
  await page.keyboard.press("Escape");
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await authenticate(touch, fixture.token);
    const mobile = await touch.newPage();
    await mobile.goto(origin + memoryPath);
    await mobile.locator(`.curation-grid .board-picture:has(img[src*="${asset}"])`).tap();
    await mobile.getByRole("button", { name: "Adjust book crop" }).tap();
    const target = mobile.getByRole("button", { name: "Position photo in its frame" });
    await mobile.locator(".crop-overhang").evaluate((image: HTMLImageElement) => image.decode());
    await target.scrollIntoViewIfNeeded();
    const rect = (await target.boundingBox())!;
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    const pointer = await touch.newCDPSession(mobile);
    await pointer.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await pointer.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - (horizontal ? rect.width / 6 : 0), y: y - (horizontal ? 0 : rect.height / 6) }] });
    await mobile.screenshot({ path: `${evidence}/crop-touch.png` });
    await Promise.all([mobile.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST" && response.ok()),
      pointer.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })]);
  } finally { await touch.close(); }
  await page.goto(origin + projectPath + `?view=book&memory=${fixture.memories[0]}`);
  for (const [width, height] of [[390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await page.locator(".book-spread").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: `${evidence}/spread-${width}.png` });
  }
  await Promise.all([page.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST" && response.ok()),
    page.getByLabel("Photo framing").selectOption("fit")]);
  await page.reload();
  assert.equal(await page.getByLabel("Photo framing").inputValue(), "fit");
  for (const engine of [firefox, webkit]) {
    const other = await engine.launch();
    try {
      const context = await other.newContext({ viewport: { width: 390, height: 844 } });
      await authenticate(context, fixture.token);
      const sample = await context.newPage();
      await sample.goto(origin + projectPath + "?view=book");
      assert.equal(await sample.getByLabel("Photo framing").inputValue(), "fit");
      const next = sample.getByRole("button", { name: /Next/ }).first();
      const panel = await sample.locator(".preview-section").boundingBox();
      const button = await next.boundingBox();
      assert.ok(panel && button && button.x + button.width <= panel.x + panel.width + 1, engine.name() + " clipped the next page control");
      const source = await sample.locator('.book-leaf image[href$="/full"]').first().getAttribute("href");
      assert.equal((await context.request.get(origin + source)).status(), 200);
      await sample.screenshot({ path: `${evidence}/${engine.name()}-book.png` });
    } finally { await other.close(); }
  }
  await verifyReimport(await editor.newPage(), fixture.empty);
  console.log("Sharing, Takeout variant stack and People, automatic and bulk stories, crop persistence and framing passed");
} finally {
  await browser.close();
  provider.close();
}
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
