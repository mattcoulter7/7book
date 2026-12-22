import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page, type Route } from "playwright";
import { pool, transaction } from "../packages/db";
import { readBook } from "../packages/domain/books";
import { authenticate, origin, seed } from "./wave31-fixture";
import { openBookPhotoSources } from "./book-ui";

const evidence = ".local/ux-hardening/evidence";

async function visit(page: Page, path: string) {
  const hydrated = page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok());
  await Promise.all([page.goto(path), hydrated]);
  await page.evaluate(() => document.fonts.ready);
}

async function main() {
  await mkdir(evidence, { recursive: true });
  const fixture = await seed();
  const path = "/projects/" + fixture.sparse + "?view=photos";
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 } });
  await authenticate(context, fixture.token);
  const failed: string[] = [];
  async function check(name: string, test: (page: Page) => Promise<void>) {
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    try { await test(page); console.log("PASS " + name); }
    catch (error) {
      failed.push(name);
      console.error("FAIL " + name, error);
      await page.screenshot({ path: `${evidence}/${name}-failure.png` });
    } finally { await page.close(); }
  }
  try {
    await check("profile-keyboard", async (page) => {
      await visit(page, path);
      const profile = page.getByRole("button", { name: /UX fixture/ });
      await profile.focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Tab");
      const link = page.getByRole("link", { name: "Profile", exact: true });
      assert.equal(await link.evaluate((node) => node === document.activeElement), true);
      await page.screenshot({ path: `${evidence}/profile-keyboard.png`, animations: "disabled" });
      await page.keyboard.press("Escape");
      assert.equal(await profile.evaluate((node) => node === document.activeElement), true);
      const activity = page.getByRole("button", { name: /^Activity/ });
      await activity.focus();
      await activity.press("Enter");
      await page.getByRole("complementary", { name: "Activity" }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await activity.evaluate((node) => node === document.activeElement), true);
    });

    await check("library-picker", async (page) => {
      await visit(page, path);
      const gallery = page.getByRole("region", { name: "Photos", exact: true });
      await gallery.getByRole("button", { name: "Select photo", exact: true }).first().press("Enter");
      const library = page.getByRole("button", { name: "From library", exact: true });
      const picker = page.getByRole("region", { name: "Choose reusable photos" });
      const delayed = /\/api\/library\?.*reuse=1$/u;
      const release = Promise.withResolvers<void>();
      const interrupted = async (route: Route) => { await release.promise; await route.continue().catch(() => {}); };
      await page.route(delayed, interrupted);
      const add = await openBookPhotoSources(page, "keyboard");
      await library.press("Enter");
      await page.getByRole("button", { name: "Opening library…" }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await add.evaluate((node) => node === document.activeElement), true);
      release.resolve();
      await page.unroute(delayed, interrupted);
      await openBookPhotoSources(page, "keyboard");
      await library.press("Enter");
      await picker.waitFor();
      await gallery.waitFor({ state: "hidden" });
      await page.screenshot({ path: `${evidence}/library-picker.png`, animations: "disabled" });
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      await gallery.getByText("1 selected", { exact: true }).waitFor();
      assert.equal(await add.evaluate((node) => node === document.activeElement), true);
    });

    await check("gallery-action-keyboard", async (page) => {
      await visit(page, path);
      const check = page.getByRole("button", { name: "Select photo", exact: true }).first();
      await check.press("Enter");
      await page.getByRole("toolbar", { name: "Selected photo actions" }).locator('details > summary').press("Enter");
      const remove = page.getByRole("button", { name: "Remove from book" });
      await remove.press("Enter");
      const confirmation = page.getByRole("dialog", { name: "Change selected photos" });
      await confirmation.waitFor();
      assert.equal(await confirmation.evaluate((node) => node.contains(document.activeElement)), true);
      const reject = (route: Route) => route.request().method() === "POST"
        ? route.fulfill({ status: 409, json: { message: "This photo still belongs to a spread." } }) : route.continue();
      await page.route("**/api/library", reject);
      await confirmation.getByRole("button", { name: "Remove 1 photo from this book" }).click();
      await confirmation.getByRole("alert").filter({ hasText: "This photo still belongs to a spread." }).waitFor();
      await page.screenshot({ path: `${evidence}/gallery-action-error.png` });
      await page.unroute("**/api/library", reject);
      await page.keyboard.press("Escape");
      await confirmation.waitFor({ state: "hidden" });
      assert.equal(await remove.evaluate((node) => node === document.activeElement), true);
      await page.keyboard.press("Escape");
      await page.getByRole("toolbar", { name: "Selected photo actions" }).waitFor({ state: "hidden" });
    });

    await check("title-draft-recovery", async (page) => {
      const detail = "/projects/" + fixture.project;
      const title = page.getByRole("button", { name: /^Edit book title/ });
      const input = page.getByRole("textbox", { name: "Book title" });
      const edited = "Sunrise at the quiet shore";
      const reject = async (route: Route) => {
        if (route.request().postDataJSON()?.type === "renameBook") await route.abort();
        else await route.continue();
      };
      await visit(page, detail);
      await page.route("**/workspace", reject);
      await title.click();
      await input.fill(edited);
      const rejected = page.waitForEvent("requestfailed", (request) => request.postDataJSON()?.type === "renameBook");
      await Promise.all([input.press("Enter"), rejected]);
      assert.equal(await input.inputValue(), edited);
      await page.unroute("**/workspace", reject);
      const saved = page.waitForResponse((response) => response.ok() && response.request().postDataJSON()?.title === edited);
      await Promise.all([visit(page, detail), saved]);
      await visit(page, detail);
      await title.filter({ hasText: edited }).waitFor();

      await title.click();
      const workspace = `/api/projects/${fixture.project}/workspace`;
      const newer = "Sunrise with the whole family";
      const response = await page.request.post(workspace, { headers: { origin }, data: {
        type: "renameBook", title: newer, previous: edited,
      } });
      assert.ok(response.ok(), await response.text());
      await input.fill("The walk at dawn");
      await input.press("Enter");
      await page.getByText("A newer version is saved. Your draft is still here.").waitFor();
      assert.equal(await input.inputValue(), "The walk at dawn");
      await page.getByText("Read the saved version").click();
      await page.getByText(newer, { exact: true }).waitFor();
      await page.screenshot({ path: `${evidence}/title-draft-conflict.png` });
      await page.getByRole("button", { name: "Keep saved version" }).click();
      await title.filter({ hasText: newer }).waitFor();
    });

    await check("activity-failure", async (page) => {
      const setState = (state: string) => pool.query(`UPDATE processing_task SET state=$2,finished_at=now(),error='Fixture failure'
        WHERE kind='vision' AND input_key=$1`, [fixture.assets[0], state]);
      await setState("failed");
      try {
        await visit(page, path);
        await page.getByRole("button", { name: /^Activity/ }).click();
        const activity = page.getByRole("complementary", { name: "Activity" });
        await activity.getByText(/Could not finish/).waitFor();
        await page.screenshot({ path: `${evidence}/activity-failure.png`, animations: "disabled" });
      } finally { await setState("blocked"); }
    });

    await check("interrupted-upload", async (page) => {
      await visit(page, path);
      await page.route("**/api/uploads/**", (route) => route.fulfill({ status: 413, body: "Fixture upload rejected" }));
      await page.locator('input[aria-label="Choose photos or ZIP"]').setInputFiles(".local/wave31-fixtures/scene-1-thumb.jpg");
      const uploads = page.getByRole("region", { name: "Photo uploads" });
      await uploads.getByRole("button", { name: "Resume transfer" }).waitFor();
      await page.getByRole("button", { name: /^Activity/ }).click();
      const activity = page.getByRole("complementary", { name: "Activity" });
      await activity.getByText("Transfer interrupted").waitFor();
      assert.equal(await activity.getByText(/^Uploading \d/).count(), 0);
      assert.equal(await activity.getByRole("progressbar", { name: "Photo transfer" }).count(), 0);
      await page.screenshot({ path: `${evidence}/interrupted-upload.png`, animations: "disabled" });
    });

    await check("export-retry", async (page) => {
      const project = fixture.project;
      const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
      // Fixture snapshots require an actual picked photo in every included visit.
      // A missing rating in this deliberately unprocessed fixture is not the retry under test.
      await transaction(async tx => {
        const {rows} = await tx.query<{memory:string;asset:string;stack:string}>(`SELECT DISTINCT ON (m.id) m.id AS memory,ma.asset,ma.stack
          FROM memory m JOIN memory_asset ma ON ma.memory=m.id WHERE m.project=$1 AND m.included
          AND NOT EXISTS(SELECT 1 FROM selection_item i WHERE i.memory=m.id) ORDER BY m.id,ma.asset`,[project]);
        for(const item of rows){
          await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$3,1,true)",[item.memory,item.asset,item.stack]);
          await tx.query("UPDATE memory SET hero=$2,automatic_picks=false,selection_accepted=true WHERE id=$1",[item.memory,item.asset]);
        }
        await tx.query(`UPDATE memory m SET automatic_picks=false,selection_accepted=true WHERE project=$1 AND included
          AND EXISTS(SELECT 1 FROM selection_item i WHERE i.memory=m.id)`,[project]);
      });
      const book = await readBook(owner, project);
      assert.ok(book && !book.blocked);
      const response = await page.request.post(`/api/projects/${project}/workspace`, { headers: { origin }, data: {
        type: "book", input: { op: "export", revision: book.book.revision, request: randomUUID(),
          manualReview: true, acceptResolution: true, expectedCover: book.cover?.id ?? null, expectedPreview: book.previewHash },
      } });
      assert.ok(response.ok(), await response.text());
      const { rows: [job] } = await pool.query<{ id: string; snapshot: string }>(`UPDATE export_job
        SET state='failed',attempt=3,issue='The book could not render.' WHERE project=$1 RETURNING id,snapshot`, [project]);
      const preview = "/projects/" + project + "?view=book";
      await visit(page, preview);
      await page.getByRole("button", { name: "Export status" }).click();
      await page.getByRole("button", { name: "Try this export again" }).click();
      await page.getByText("Export requested again. It uses the same pages as before.").waitFor();
      await visit(page, preview);
      await page.getByRole("button",{name:"Making files",exact:true}).click();
      await page.locator(".export-list").getByText("Waiting", { exact: true }).waitFor();
      const { rows } = await pool.query("SELECT id,snapshot,state,attempt FROM export_job WHERE project=$1", [project]);
      assert.deepEqual(rows, [{ ...job, state: "pending", attempt: 0 }]);
    });
  } finally { await browser.close(); }
  assert.deepEqual(failed, []);
}

main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
