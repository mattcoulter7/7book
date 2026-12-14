import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { rubric, editorialVersion } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/book-review-evidence";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: output + "/" + name + ".png", fullPage: true, style: "nextjs-portal { display: none }" });
}

async function main() {
  await mkdir(output, { recursive: true });
  const { project, memories, assets, token } = await seed();
  const [picked, sameMemory, unassigned, moving, firstDestination, secondDestination] =
    [assets[6], assets[7], assets[0], assets[70], assets[24], assets[25]];
  const [firstMemory, destination] = memories;
  const source = randomUUID(), trip = randomUUID();
  await transaction(async (tx) => {
    await tx.query("UPDATE project SET cover_asset=$2,map=false WHERE id=$1", [project, picked]);
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project,
      [picked, sameMemory, unassigned, moving, firstDestination, secondDestination]]);
    for (const [asset, score] of [[picked, 77], [sameMemory, 95], [unassigned, 84]] as const) {
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`,
      [asset, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
      [asset, rubric, editorialVersion, { score }]);
    }
    await tx.query("DELETE FROM selection_item WHERE memory=$1 AND asset<>$2", [firstMemory, picked]);
    await tx.query("UPDATE asset SET width=640,height=460 WHERE id=$1", [picked]);
    await tx.query(`INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Train trip','time')`, [trip, project]);
    await tx.query("UPDATE memory SET trip=$2 WHERE id=$1", [destination, trip]);
    await tx.query(`INSERT INTO memory(id,project,position,title,trip,grouping) VALUES ($1,$2,15,'Station photo',$3,'time')`, [source, project, trip]);
    await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'suggested',$3)`, [source, project, moving]);
    await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=ANY($1::uuid[])", [[moving, firstDestination, secondDestination], {
      "ExifIFD:DateTimeOriginal": "2025:06:04 15:00:00", "Composite:GPSLatitude": -37.82, "Composite:GPSLongitude": 144.96,
    }]);
    await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2", [project, moving, { placeLabel: "Station pier" }]);
  });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    const page = await context.newPage();
    const book = origin + "/projects/" + project;
    const review = book + "?view=review";
    await page.goto(review);
    await page.getByRole("link", { name: "Print quality", exact: true }).click();
    await page.getByRole("heading", { name: "Low print resolution", exact: true }).waitFor();
    await page.getByRole("link", { name: "Open in memory" }).waitFor();
    await page.getByText("Upload a higher-resolution version", { exact: true }).waitFor();
    await capture(page, "print-1440");
    await page.getByRole("button", { name: "Review later" }).click();
    await page.getByText(/reached the end of this pass/).waitFor();
    await page.getByRole("button", { name: "Check again" }).click();
    await page.getByRole("heading", { name: "Low print resolution", exact: true }).waitFor();

    await page.goto(review + "&section=standouts");
    const assigned = page.getByRole("button", { name: "Select standout rated 95 out of 100" });
    const tray = page.getByRole("button", { name: "Select standout rated 84 out of 100" });
    await assigned.waitFor();
    await tray.waitFor();
    assert.equal(await page.getByRole("button", { name: "Select standout rated 77 out of 100" }).count(), 0);
    await capture(page, "standouts-1440");
    await assigned.click();
    assert.equal(await page.getByRole("combobox", { name: "Memory" }).inputValue(), firstMemory);
    await page.getByRole("button", { name: "Replace photo 1", exact: true }).click();
    await page.getByRole("button", { name: "Replace selected photo", exact: true }).click();
    await page.getByText("Photo swapped. The previous photo stays in the memory.").waitFor();
    await page.reload();
    assert.equal(await assigned.count(), 0);
    assert.equal((await pool.query("SELECT asset FROM selection_item WHERE memory=$1", [firstMemory])).rows[0].asset, sameMemory);

    await page.goto(book + "?photo=" + sameMemory);
    await page.getByRole("button", { name: "Photo information", exact: true }).click();
    await page.getByRole("link", { name: /Open memory/ }).click();
    await page.waitForURL("**/projects/*?view=memories&memory=" + firstMemory);
    assert.equal(await page.getByRole("dialog", { name: "Photo viewer" }).count(), 0);

    await page.goto(review + "&photo=" + moving);
    await page.getByRole("heading", { name: "Move to Walk through the dunes", exact: true }).waitFor();
    const link = page.getByRole("link", { name: /View destination memory/ });
    const popup = page.waitForEvent("popup");
    await link.click();
    const fullMemory = await popup;
    await fullMemory.waitForURL("**/projects/*?view=memories&memory=" + destination);
    await fullMemory.close();
    await capture(page, "move-1440");
    await page.getByRole("button", { name: "Apply suggestion" }).click();
    await page.getByText("Change applied.", { exact: true }).waitFor();
    await page.goto(book + "?view=memories");
    assert.equal(await page.locator(`[data-memory-card="${source}"]`).count(), 0);
    assert.equal(await page.locator(`[data-memory-card="${memories.at(-1)}"]`).count(), 0);
    await page.goto(review + "&photo=" + moving);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("heading", { name: "Move to Walk through the dunes", exact: true }).waitFor();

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
  console.log("Unpicked standouts, print quality, memory destinations, empty-memory undo and square profile cropping passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
