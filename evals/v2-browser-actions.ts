import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright";
import { authenticate, origin } from "./wave31-fixture";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { createProject, getProject } from "@7book/domain/projects";
import { readBoard } from "@7book/domain/board";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { readPlaceQuestions, readProofOpportunity } from "@7book/domain/place-questions";
import { changePhotoPlacement } from "@7book/domain/photo-placement";

const evidence = ".local/v2-browser-evidence";
async function open(page: Page, url: string) {
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok(), { timeout: 60_000 }),
    ...(url === "/photos" ? [page.waitForResponse((response) => response.url().includes("/api/photo-search") && response.ok(), { timeout: 60_000 })] : []),
    page.goto(url, { waitUntil: "load", timeout: 60_000 }),
  ]);
  if (url === "/photos") {
    await page.evaluate(() => document.fonts.ready);
    await page.locator("[data-gallery-photo] img").first().evaluate((image: HTMLImageElement) => image.decode());
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
}
async function until<T>(get: () => Promise<T>, matches: (value: T) => boolean) {
  const end = Date.now() + 90_000;
  for (;;) {
    const value = await get();
    if (matches(value)) return value;
    assert.ok(Date.now() < end, "Expected persisted state did not arrive");
    await delay(250);
  }
}

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, token, assets, batch } = JSON.parse(await readFile(".local/v2-ingestion-evidence/fixture.json", "utf8"));
  await mkdir(evidence, { recursive: true });
  const targetTitle = "Batch target " + randomUUID().slice(0, 5);
  const target = await createProject(owner, { title: targetTitle });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
    await authenticate(context, token);
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    await open(page, `/projects/${target}?view=memories`);
    await page.getByRole("link", { name: "Add photos to make a memory" }).waitFor();
    assert.equal(await page.locator("[data-memory-card]").count(), 0);
    await page.screenshot({ path: `${evidence}/empty-board-390.png` });
    await open(page, "/photos");
    await page.getByLabel("Group photos by").selectOption("upload");
    const upload = page.locator(`[data-gallery-group="${batch}"]`);
    const make = upload.getByRole("button", { name: "Make book from batch", exact: true });
    await make.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${evidence}/batch-actions-390.png` });
    await make.tap();
    await page.waitForURL(/\/projects\/[a-f0-9-]+(?:\?view=book)?$/u);
    await page.locator("#book-pages").waitFor();
    const created = new URL(page.url()).pathname.split("/").at(-1)!;
    const initial = await readBoard(owner, created);
    assert.equal(initial.memories.length, 2);
    assert.equal(initial.tray.length, 1);
    assert.equal((await pool.query("SELECT count(*)::int FROM project_source_batch WHERE project=$1 AND batch=$2", [created, batch])).rows[0].count, 1);
    await open(page, "/photos");
    await page.getByLabel("Group photos by").selectOption("upload");
    const add = upload.getByRole("button", { name: "Add batch to book", exact: true });
    await add.evaluate((button) => button.scrollIntoView({ block: "center", behavior: "instant" }));
    await add.tap();
    try {
      await page.waitForFunction(() => !!document.querySelector('.batch-book-actions button[aria-expanded="true"]'));
      await page.getByRole("button", { name: targetTitle, exact: true }).waitFor();
    } catch (error) {
      await page.screenshot({ path: `${evidence}/batch-book-chooser-failure-390.png` });
      console.log(await page.locator(".batch-book-actions").first().innerText());
      throw error;
    }
    await page.screenshot({ path: `${evidence}/batch-book-chooser-390.png` });
    await page.getByRole("button", { name: targetTitle, exact: true }).tap();
    await page.getByText(`Batch added to ${targetTitle}.`, { exact: true }).waitFor();
    assert.equal((await readBoard(owner, target)).memories.flatMap(({ photos }) => photos).length, 3);

    const asset = assets[1] as string;
    const current = async () => (await effectivePhotoPlacement(pool, owner, target, [asset]))[0];
    const original = await current();
    const photo = `/projects/${target}?view=photos&photo=${asset}`;
    await open(page, photo);
    await page.getByRole("button", { name: "Change capture place" }).tap();
    await page.getByText("Place for this book", { exact: false }).waitFor();
    await page.getByText("The map is unavailable. You can still name this place.", { exact: true }).waitFor();
    await page.screenshot({ path: `${evidence}/book-place-picker-390.png` });
    await page.getByRole("button", { name: "Clear place", exact: true }).tap();
    await until(current, (value) => value.mode === "clear" && value.place_id === null);
    assert.equal((await effectivePhotoPlacement(pool, owner, created, [asset]))[0].place_id, original.place_id);
    await open(page, photo);
    await page.getByRole("button", { name: "Change capture place" }).tap();
    await page.getByRole("button", { name: "Resume automatic placement" }).tap();
    await until(current, (value) => value.place_id === original.place_id);
    await open(page, photo);
    await page.getByRole("button", { name: "Change capture place" }).tap();
    const find = page.getByRole("combobox", { name: "Find a place" });
    await find.fill("Museum");
    await page.getByRole("option", { name: /Museum.*Your places/u }).first().waitFor();
    await find.press("ArrowDown");
    await find.press("Enter");
    await page.getByRole("button", { name: "Use this place", exact: true }).tap();
    await until(current, (value) => value.mode === "manual" && value.place_id === original.place_id);
    await open(page, photo);
    await page.getByRole("button", { name: "Change capture place" }).tap();
    await page.getByRole("button", { name: "Resume automatic placement" }).tap();
    await until(current, (value) => value.mode === "automatic" && value.place_id === original.place_id);
    await open(page, photo);
    await page.getByRole("button", { name: "Change capture date" }).tap();
    await page.getByLabel("Capture date", { exact: true }).fill("2025-02-03");
    await page.getByRole("button", { name: "Save date", exact: true }).tap();
    await until(current, (value) => value.local_day === "2025-02-03");
    await open(page, photo);
    await page.getByRole("button", { name: "Photo information" }).tap();
    await page.getByText(/^Edit history/).tap();
    await page.screenshot({ path: `${evidence}/book-placement-history-390.png` });
    await page.getByRole("button", { name: "Undo capture date corrected" }).tap();
    await until(current, (value) => value.local_day === original.local_day);
    assert.equal((await effectivePhotoPlacement(pool, owner, created, [asset]))[0].local_day, original.local_day);

    // Add a deterministic sign observation to the unknown upload. The actual
    // background resolver produces the grouped exception, with no paid calls.
    const walk = assets[2] as string;
    // A suggestion for an already printed Museum day is intentionally hidden
    // in v2.2. Put this unplaced test photo on an independently missing day.
    await changePhotoPlacement(owner, null, { op: "correctCapture", request: randomUUID(), assets: [walk], day: "2025-02-04" });
    await transaction(async (tx) => {
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,'{"venueText":"Museum"}',0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$4
        ON CONFLICT DO NOTHING`, [walk, rubric, editorialVersion, lock.preprocessingVersion]);
      {
        // Supply deterministic fixture vectors at the same cache boundary as a
        // completed comparison. Let the actual worker finish the cached stages.
        for (const [index, asset] of (assets as string[]).entries()) await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
          SELECT asset,$2,$3,checksum,$4::vector FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$3
          ON CONFLICT DO NOTHING`, [asset, embeddingSpace, lock.preprocessingVersion, JSON.stringify(Array.from({ length: 768 }, (_, dimension) => Number(dimension === index)))]);
        await tx.query(`UPDATE processing_task SET available_at=now(),dispatched_at=NULL WHERE owner=$1 AND state='pending'
          AND kind IN ('vision','embedding') AND payload->>'asset'=ANY($2::text[])`, [owner, assets]);
      }
      await schedulePlaceEvidence(tx, owner, [walk]);
    });
    await until(() => readPlaceQuestions(owner, target), (groups) => groups.some(({ assets }) => assets.includes(walk)));
    await open(page, `/projects/${target}?view=memories`);
    {
      assert.equal(await page.getByRole("region", { name: "Place questions" }).count(), 0);
      await until(() => readProofOpportunity(owner, target), (opportunity) => !!opportunity?.group.assets.includes(walk));
      await until(() => getProject(owner, target), (book) => !!book && book.processing === 0);
      await open(page, `/projects/${target}?view=book`);
    }
    const tray = page.getByRole("region", { name: "Place questions" });
    await tray.getByRole("button", { name: /Add this visit/ }).tap();
    const reference = tray.getByRole("button", { name: "View reference photo" });
    await reference.tap();
    await page.getByRole("button", { name: "Close photo", exact: true }).tap();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "View reference photo");
    await page.screenshot({ path: `${evidence}/group-place-choice-390.png` });
    await tray.getByRole("button", { name: "Use Museum", exact: true }).tap();
    await tray.getByRole("status").filter({ hasText: "Photo places updated." }).waitFor();
    assert.equal((await readBoard(owner, target)).tray.length, 0);
    await tray.getByRole("button", { name: "Undo", exact: true }).tap();
    await tray.getByText("Change undone.", { exact: true }).waitFor();
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.ok((await readBoard(owner, target)).tray.some(({ id }) => id === walk));
    await context.tracing.stop({ path: `${evidence}/batch-and-place-actions.zip` });
    await context.close();

    // Preserve the existing collaborator-specific navigation and access scope.
    for (const role of ["edit", "view"] as const) {
      const guest = randomUUID(), guestToken = randomUUID();
      await transaction(async (tx) => {
        await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v2-fixture',$1::text,'Book guest',true)", [guest]);
        await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [guest, "Book guest", guest + "@example.test"]);
        await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())', [guest, guestToken]);
        await tx.query("INSERT INTO project_share(project,viewer,role) VALUES($1,$2,$3)", [target, guest, role]);
      });
      const sharedContext = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
      try {
        await authenticate(sharedContext, guestToken);
        const sharedPage = await sharedContext.newPage();
        await open(sharedPage, `/projects/${target}?view=${role === "edit" ? "memories" : "book&page=2"}`);
        await sharedPage.getByText(role === "edit" ? "Shared with you · Can edit" : "Shared with you · Can view", { exact: true }).waitFor();
        assert.equal(await sharedPage.getByRole("button", { name: "Add from library" }).count(), 0);
        if (role === "edit") {
          assert.equal(await sharedPage.getByRole("navigation", { name: "Book workspace" }).getByRole("link").count(), 2);
          assert.equal(await sharedPage.locator("[data-memory-card]").count(), 2);
          assert.equal((await sharedPage.request.get(`/api/projects/${target}/workspace?status=1`)).status(), 200);
        } else {
          assert.equal(await sharedPage.locator("[data-memory-card]").count(), 0);
          assert.equal((await sharedPage.request.get(`/api/projects/${target}/workspace?status=1`)).status(), 404);
          await sharedPage.locator(".book-spread svg image").first().waitFor();
          assert.ok(await sharedPage.locator(".book-spread svg image").count() >= 2);
          await sharedPage.evaluate(async () => {
            for (const node of document.querySelectorAll<SVGImageElement>(".book-spread svg image")) {
              const image = new Image();
              image.src = node.href.baseVal;
              await image.decode();
            }
            await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          });
        }
        await sharedPage.screenshot({ path: `${evidence}/shared-${role}-390.png`, fullPage: true });
        await sharedPage.setViewportSize({ width: 1440, height: 900 });
        await sharedPage.evaluate(() => document.fonts.ready);
        assert.ok(await sharedPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
        await sharedPage.screenshot({ path: `${evidence}/shared-${role}-1440.png`, fullPage: true });
        if (role === "edit") {
          await sharedPage.getByRole("textbox", { name: "Search memories" }).focus();
          await pool.query("UPDATE project_share SET role='view' WHERE project=$1 AND viewer=$2", [target, guest]);
          await sharedPage.evaluate(() => window.dispatchEvent(new Event("focus")));
          await sharedPage.getByText("Shared with you · Can view", { exact: true }).waitFor();
          assert.equal(await sharedPage.locator("[data-memory-card]").count(), 0);
          await pool.query("UPDATE project_share SET role='edit' WHERE project=$1 AND viewer=$2", [target, guest]);
          await open(sharedPage, `/projects/${target}?view=memories`);
          await sharedPage.getByText("Shared with you · Can edit", { exact: true }).waitFor();
        }
        await pool.query("DELETE FROM project_share WHERE project=$1 AND viewer=$2", [target, guest]);
        assert.equal((await sharedPage.request.get(`/api/projects/${target}/workspace?status=1`)).status(), 404);
        if (role === "edit") {
          await sharedPage.evaluate(() => window.dispatchEvent(new Event("focus")));
          await sharedPage.getByText("Shared with you · Can edit", { exact: true }).waitFor({ state: "detached" });
          assert.equal(await sharedPage.locator("[data-memory-card]").count(), 0);
        }
      } finally { await sharedContext.close(); }
    }
  } finally { await browser.close(); }
  console.log("Empty book, batch creation/attachment, scoped correction, history, grouped choice/Undo, reference focus, collaborator roles and revocation passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
