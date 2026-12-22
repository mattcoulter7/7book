import assert from "node:assert/strict";
import { copyFile, mkdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, firefox, webkit, type Page } from "playwright";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { pool, transaction } from "@7book/db";
import { bookFormats, type BookSize } from "@7book/book/formats";
import { editBook, readBook } from "@7book/domain/books";
import { storagePath } from "@7book/storage";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/photobook-formats-evidence";
const sizes = ["28x21", "21x21", "21x28"] as const;
const bookSizeControl = (page: Page) => page.getByRole("combobox", { name: "Book size" });
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "Book settings" });
const applyButton = (page: Page) => settingsDialog(page).getByRole("button", { name: /^Apply(?: changes)?$/ });
async function openSettings(page:Page){
  if(!await settingsDialog(page).isVisible())await page.locator("#book-settings").click();
  await settingsDialog(page).waitFor();
  await bookSizeControl(page).waitFor();
}
async function stageSize(page:Page,size:BookSize, action:()=>Promise<unknown>){
  const response=page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().method()==="POST"
    &&response.request().postDataJSON()?.type==="previewBookSettings"&&response.request().postDataJSON()?.settings?.size===size);
  await action();
  const preview=await response;
  assert.ok(preview.ok(),await preview.text());
  const proposed=await preview.json();
  assert.equal(proposed.settings.size,size);
  assert.equal(proposed.blocked,false,proposed.issues.join(" "));
  await settingsDialog(page).locator(`[data-size-preview="${size}"]`).waitFor();
  await page.waitForFunction(()=>!!document.querySelector<HTMLButtonElement>(".settings-apply button.coral:not(:disabled)"));
}
async function applyStagedSize(page:Page){
  const [response]=await Promise.all([page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().method()==="POST"
    && response.request().postDataJSON()?.input?.op==="settingsApply"),applyButton(page).click()]);
  assert.ok(response.ok(),await response.text());
  await settingsDialog(page).waitFor({state:"hidden"});
}
async function applySize(page:Page,size:BookSize){
  await openSettings(page);
  const field=bookSizeControl(page);
  if(await field.inputValue()===size){await settingsDialog(page).getByRole("button",{name:"Cancel",exact:true}).click();return;}
  await stageSize(page,size,()=>field.selectOption(size));
  await applyStagedSize(page);
}

async function waitForArtwork(page: Page) {
  const images = page.locator(".book-leaf > svg image");
  await images.first().waitFor();
  await images.evaluateAll(async (nodes) => {
    const sources = [...new Set(nodes.map((node) => node.getAttribute("href")))];
    const decoded = await Promise.allSettled(sources.filter(Boolean).map((source) => {
      const image = new Image();
      image.src = source!;
      return image.decode();
    }));
    if (decoded.every((result) => result.status === "rejected")) throw new Error("No preview photos decoded.");
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function checkPageRatio(page: Page, size: BookSize) {
  const { width, height } = bookFormats[size];
  const stage = page.locator(".book-spread");
  await stage.waitFor();
  await stage.locator(".book-leaf > svg").first().waitFor();
  await page.waitForFunction((ratio) => {
    const proof=document.querySelector(".book-spread");
    const rect=proof?.getBoundingClientRect();
    const single=proof?.classList.contains("book-single-page");
    return rect && single===(innerWidth<=760) && Math.abs(rect.width/rect.height-(single?ratio:2*ratio))<.005;
  }, width / height);
  const viewBox = await stage.locator(".book-leaf > svg").first().getAttribute("viewBox");
  assert.deepEqual(viewBox?.split(" ").map(Number), [0, 0, width, height]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
}

async function preparePrintFixtures(owner: string, indexedAssets: string[], photos: string[]) {
  await Promise.all(photos.map(async (asset) => {
    const prefix = storagePath(`derivatives/${owner}/${asset}/v${lock.preprocessingVersion}`);
    await mkdir(prefix, { recursive: true });
    await copyFile(`.local/wave31-fixtures/scene-${indexedAssets.indexOf(asset) % 7 + 1}.jpg`, `${prefix}/print.jpg`);
  }));
}

async function verifyDownload(page: Page, project: string, job: string) {
  await pool.query("UPDATE export_job SET created_at='2001-01-01' WHERE id=$1", [job]);
  const renderer = process.argv.includes("--external-renderer") ? undefined : spawn(process.execPath, ["--import", "tsx", "apps/renderer/main.ts"], { stdio: "inherit", windowsHide: true });
  try {
    let state: string | undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      state = (await pool.query<{ state: string }>("SELECT state FROM export_job WHERE id=$1", [job])).rows[0]?.state;
      if (state === "done" || state === "failed" || renderer && renderer.exitCode !== null) break;
      await delay(1000);
    }
    assert.equal(state, "done");
    await page.reload();
    const review=page.getByRole("button",{name:"Review & export",exact:true});
    if(await review.isVisible())await review.click();
    const earlier=page.getByText(/^Earlier downloads · /);
    await earlier.click();
    const images = page.getByRole("link", { name: "Page images ZIP", exact: true });
    await images.waitFor();
    const download = await page.request.get(origin + await images.getAttribute("href"));
    assert.equal(download.status(), 200);
    assert.equal(download.headers()["content-type"], "application/zip");
    assert.equal((await download.body()).subarray(0, 2).toString(), "PK");
    const anonymous = await page.context().browser()!.newContext();
    try {
      const denied = await anonymous.request.head(`${origin}/api/projects/${project}/exports/${job}/page-images.zip`);
      assert.equal(denied.status(), 404);
    } finally { await anonymous.close(); }
  } finally { renderer?.kill(); }
}

async function main() {
  const fixture = await seed();
  const { project, token } = fixture;
  const owner = (await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project])).rows[0].owner;
  const [panorama, landscape, portrait, square] = fixture.assets.slice(6, 10);
  const url = `${origin}/projects/${project}?view=book&page=2`;
  await mkdir(output, { recursive: true });
  await pool.query("UPDATE project SET title='Weekends on the coast',map=false WHERE id=$1", [project]);
  await pool.query("UPDATE memory SET location_confirmed=true WHERE project=$1", [project]);
  await transaction(async (tx) => {
    const memory = fixture.memories[0];
    await tx.query("UPDATE memory SET hero=NULL WHERE id=$1",[memory]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1", [memory]);
    await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned) SELECT $1,id,id,idx,idx=1
      FROM unnest($2::uuid[]) WITH ORDINALITY a(id,idx)`, [memory, [landscape, panorama, portrait, square]]);
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, landscape]);
    // The deliberately unprocessed synthetic visits have provisional picks. This test
    // supplies the manual acceptance needed to exercise an actual frozen export.
    await tx.query(`UPDATE memory m SET automatic_picks=false,selection_accepted=true WHERE m.project=$1
      AND EXISTS(SELECT 1 FROM selection_item i WHERE i.memory=m.id)`,[project]);
  });
  for (const [asset, score] of [[landscape, 94], [portrait, 92]] as const) {
    await pool.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, lock.preprocessingVersion]);
    await pool.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`, [asset, rubric, editorialVersion, { score }]);
  }
  assert.equal((await readBook(owner, project))?.book.size, "28x21");
  await pool.query("UPDATE project SET size='legacy' WHERE id=$1", [project]);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await authenticate(context, token);
    const page = await context.newPage();
    await page.goto(url);
    await openSettings(page);
    const field = bookSizeControl(page);
    assert.equal(await field.inputValue(), "legacy");
    await checkPageRatio(page, "legacy");
    await field.focus();
    await stageSize(page,"13x10",async()=>{await field.press("Home");await field.press("ArrowDown");});
    assert.equal((await readBook(owner,project))?.book.size,"legacy");
    await applyStagedSize(page);
    await checkPageRatio(page, "13x10");
    assert.equal((await readBook(owner,project))?.book.size,"13x10");
    await page.getByRole("button",{name:"Undo book settings"}).click();
    await checkPageRatio(page,"legacy");
    assert.equal((await readBook(owner,project))?.book.size,"legacy");
    await applySize(page,"13x10");
    await checkPageRatio(page,"13x10");
    const selections = (await readBook(owner, project))!.photos.map(({ id }) => id);
    for (const size of sizes) {
      await applySize(page,size);
      await checkPageRatio(page, size);
      await page.evaluate(() => document.fonts.ready);
      await waitForArtwork(page);
      await page.evaluate((offset) => window.scrollTo(0, offset), size === "21x28" ? 85 : 0);
      await page.screenshot({ path: `${output}/${size}-1440.png`, animations: "disabled" });
    }
    await page.getByRole("button", { name: "Next page",exact:true }).click();
    await page.locator("[data-page-turn]").waitFor({ state: "visible" });
    const turning = page.locator(".book-turn-strip svg").first();
    assert.deepEqual((await turning.getAttribute("viewBox"))?.split(" ").map(Number).slice(2),
      [bookFormats["21x28"].width, bookFormats["21x28"].height]);
    await page.locator("[data-page-turn]").waitFor({ state: "hidden" });
    for (const [width, height] of [[320, 760], [390, 844], [768, 1024], [1024, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await checkPageRatio(page, "21x28");
    }

    await page.reload();
    await openSettings(page);
    assert.equal(await bookSizeControl(page).inputValue(), "21x28");
    const original = (await readBook(owner, project))!;
    assert.deepEqual(original.photos.map(({ id }) => id), selections);
    const exportInput = { op: "export" as const, revision: original.book.revision, request: randomUUID(), manualReview: true,
      acceptResolution: true, expectedCover: original.cover?.id ?? null, expectedPreview: original.previewHash };
    if (process.argv.includes("--renderer") || process.argv.includes("--external-renderer")) await preparePrintFixtures(owner,fixture.assets,original.photos.map(({id})=>id));
    const job = await editBook(owner, project, exportInput);
    assert.ok(job);

    const path = `**/api/projects/${project}/workspace`;
    const rejected = (route: import("playwright").Route) => route.request().method()==="POST" && route.request().postDataJSON()?.input?.op==="settingsApply"
      ? route.fulfill({ status: 409, json: { message: "The book changed. Reload the preview and try again." } }) : route.continue();
    await page.route(path, rejected);
    await bookSizeControl(page).focus();
    await stageSize(page,"39x29",()=>bookSizeControl(page).selectOption("39x29"));
    await applyButton(page).click();
    await page.getByRole("alert").filter({ hasText: "The book changed" }).waitFor();
    assert.equal((await readBook(owner,project))?.book.size,"21x28");
    assert.equal(await bookSizeControl(page).inputValue(),"39x29");
    await settingsDialog(page).getByRole("button",{name:"Cancel",exact:true}).click();
    await settingsDialog(page).waitFor({state:"hidden"});
    await openSettings(page);
    assert.equal(await bookSizeControl(page).inputValue(), "21x28");
    await settingsDialog(page).getByRole("button",{name:"Cancel",exact:true}).click();
    await checkPageRatio(page, "21x28");
    await page.unroute(path, rejected);

    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await authenticate(mobile, token);
    const phone = await mobile.newPage();
    await phone.goto(url);
    await applySize(phone,"21x21");
    await checkPageRatio(phone, "21x21");
    await phone.getByRole("link", { name: "Enlarge preview" }).tap();
    await phone.getByRole("dialog", { name: "Enlarged book preview" }).waitFor();
    await checkPageRatio(phone, "21x21");
    await waitForArtwork(phone);
    await phone.screenshot({ path: `${output}/21x21-enlarged-390.png`, animations: "disabled" });
    await phone.getByRole("link", { name: "Minimise preview" }).tap();
    await phone.getByRole("dialog", { name: "Enlarged book preview" }).waitFor({ state: "hidden" });
    await phone.getByRole("group", { name: "Book pages", exact: true }).scrollIntoViewIfNeeded();
    await phone.screenshot({ path: `${output}/size-control-390.png`, animations: "disabled" });

    const { rows: [{ scene }] } = await pool.query(`SELECT scene FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1`, [job]);
    assert.equal(scene.format, "21x28");
    assert.deepEqual(scene.pages, JSON.parse(JSON.stringify(original.scene.pages.map(page=>({...page,frames:page.frames.map(({cropIntent:_intent,...frame})=>frame)})))));
    assert.equal((await readBook(owner, project))?.book.size, "21x21");
    await assert.rejects(editBook(owner, project, { ...exportInput, request: randomUUID() }), { code: "REVISION_CONFLICT" });
    if (process.argv.includes("--renderer") || process.argv.includes("--external-renderer")) {
      await verifyDownload(page, project, job);
    }
  } finally {
    await browser.close();
  }
  for (const engine of [firefox, webkit]) {
    const other = await engine.launch();
    try {
      const context = await other.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" });
      await authenticate(context, token);
      const page = await context.newPage();
      await page.goto(url);
      await checkPageRatio(page, "21x21");
    } finally { await other.close(); }
  }
  console.log("Book sizes, page turns, size save rollback and frozen export passed in Chromium, with Firefox and WebKit preview checks.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
