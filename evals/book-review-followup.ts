import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { rubric, editorialVersion } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { readBook } from "@7book/domain/books";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/book-review-evidence";
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: output + "/" + name + ".png", fullPage: true });
}

async function main() {
  await mkdir(output, { recursive: true });
  const { project, memories, assets, token } = await seed();
  const [picked, alternative, unassigned] = [assets[6], assets[10], assets[0]];
  const { rows: [{ owner }] } = await pool.query<{owner:string}>("SELECT owner FROM project WHERE id=$1", [project]);
  await transaction(async (tx) => {
    await tx.query("UPDATE project SET cover_asset=$2,map=false WHERE id=$1", [project, picked]);
    for (const [asset, score] of [[picked, 77], [alternative, 95], [unassigned, 84]] as const) {
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`, [asset, rubric, editorialVersion, { score }]);
    }
    await tx.query("DELETE FROM selection_item WHERE memory=$1 AND asset<>$2", [memories[0], picked]);
    await tx.query("UPDATE asset SET width=640,height=460 WHERE id=$1", [picked]);
  });
  const book = await readBook(owner, project);
  assert.ok(book);
  const warning = book.warnings.find(item => item.asset === picked);
  assert.ok(warning && warning.ppi < 300);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    const page = await context.newPage();
    const route = origin + "/projects/" + project;
    await page.goto(route + "?view=book");
    await page.getByRole("button", { name: "Review & export" }).click();
    await page.getByText(/images? below 300 PPI after cropping/).click();
    const warningLink = page.locator(".print-warning-photos a").filter({hasText: `Page ${warning.page} may look soft`}).first();
    await warningLink.waitFor();
    await capture(page, "print-warning-1440");
    await warningLink.click();
    await page.locator(`[data-frame-asset="${picked}"][aria-pressed="true"]`).waitFor();

    await page.goto(route + "?view=photos&section=standouts");
    await page.getByLabel("Filter by photo details").selectOption("unpicked-standouts");
    await page.locator(`[data-gallery-photo="${alternative}"]`).waitFor();
    await page.locator(`[data-gallery-photo="${unassigned}"]`).waitFor();
    assert.equal(await page.locator(`[data-gallery-photo="${picked}"]`).count(), 0);
    await capture(page, "standouts-1440");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin + "/profile");
    const avatar = page.getByRole("button", { name: "Change profile photo" });
    await avatar.click();
    await page.getByText("Choose from library", { exact: true }).click();
    await page.getByRole("searchbox", { name: "Find a library photo" }).fill("Coast photo 6.jpg");
    await page.getByRole("button", { name: "Use Coast photo 6.jpg", exact: true }).click();
    const crop = page.getByRole("group", { name: "Square crop with circular preview" });
    await page.waitForFunction(() => {
      const image = document.querySelector<HTMLImageElement>(".profile-crop-frame img");
      return Boolean(image?.complete && image.naturalWidth > 0 && image.style.left);
    });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Square crop with circular preview");
    await page.getByRole("slider", { name: "Zoom" }).press("End");
    const x = await crop.locator("img").evaluate((img: HTMLImageElement) => img.style.left);
    await crop.press("ArrowRight");
    await page.waitForFunction((left) => document.querySelector<HTMLImageElement>(".profile-crop-frame img")?.style.left !== left, x);
    const frame = await crop.boundingBox();
    assert.ok(frame && Math.abs(frame.width - frame.height) <= 1);
    await capture(page, "avatar-crop-390");
    await page.getByRole("button", { name: "Use profile photo" }).click();
    await page.getByText("Profile photo updated.", { exact: true }).waitFor();
    await page.reload();
    const dimensions = await avatar.locator("img").evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    });
    assert.deepEqual(dimensions, [256, 256]);

    await avatar.click();
    await page.getByLabel("Upload photo").setInputFiles(".local/wave31-fixtures/scene-3.jpg");
    await crop.waitFor();
    await page.getByRole("button", { name: "Use profile photo" }).click();
    await page.getByText("Profile photo updated.", { exact: true }).waitFor();
  } finally { await browser.close(); }
  console.log("Current proof warnings and destinations, standouts filter and square profile cropping passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
