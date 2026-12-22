import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { applyPlacement } from "@7book/domain/photo-placement";
import { chromium, firefox, webkit, type Page } from "playwright";
import { lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { pool, transaction } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/drive-spreads-evidence";

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll(".book-leaf image")].map(async (element) => {
      const image = new Image();
      image.src = element.getAttribute("href")!;
      await image.decode();
    }));
  });
  await page.waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  await page.screenshot({ path: `${output}/${name}.png`, style: "nextjs-portal { display: none }" });
}

async function main() {
  await mkdir(output, { recursive: true });
  const { token, project, memories, assets } = await seed();
  const { rows: [{ owner }] } = await pool.query("SELECT owner FROM project WHERE id=$1", [project]);
  const places = assets.slice(90, 193).map((asset, index) => ({
    asset, name: index < 100 ? "New Zealand stop " + (index + 1) : ["The neck", "Te Anau lodge", "Moturiki Island"][index - 100],
    latitude: index < 100 ? (index < 40 ? -38 : -45) + index / 10000 : null,
    longitude: index < 100 ? (index < 40 ? 176 : 168) + index / 10000 : null,
  }));
  await transaction(async (tx) => {
    // The existing fill-style book uses the coloured-paper layout whose
    // original full-page appearance must survive the new warm-paper default.
    await tx.query("UPDATE project SET title='New Zealand',size='28x21',map=true,photo_fit='fill',paper_style='tinted' WHERE id=$1", [project]);
    await tx.query("UPDATE memory SET included=id=ANY($2::uuid[]) WHERE project=$1", [project, memories.slice(0, 3)]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'print',$2,storage_key,width,height,checksum FROM asset_derivative
      WHERE asset=ANY($1::uuid[]) AND purpose='preview'`, [assets, lock.preprocessingVersion]);
    for (const place of places) {
      await applyPlacement(tx, owner, project, { op: "namePlace", assets: [place.asset], request: randomUUID(),
        place: { label: place.name, point: place.latitude !== null && place.longitude !== null ? { latitude: place.latitude, longitude: place.longitude } : null } });
    }
  });
  const { scene: existingScene } = (await readBook(owner, project))!;
  const existingFull = existingScene.pages.find(({ memory, frames }) => memory === memories[2] && frames.length === 1)!;
  assert.ok(existingFull);
  assert.deepEqual([existingFull.frames[0].x, existingFull.frames[0].y, existingFull.frames[0].w, existingFull.frames[0].h], [0, 0, existingScene.width, existingScene.height]);
  // The warm reference uses margins for ordinary photos but still allows a
  // high-resolution, highly rated compatible image to fill a whole page.
  const featuredAsset = existingFull.frames[0].asset;
  await transaction(async tx => {
    await tx.query("UPDATE project SET paper_style='warm' WHERE id=$1", [project]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [featuredAsset, lock.preprocessingVersion]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,$2,$3,checksum,'{"score":97}',0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$4`, [featuredAsset, rubric, editorialVersion, lock.preprocessingVersion]);
  });
  const { scene } = (await readBook(owner, project))!;
  const maps = scene.pages.filter(({ label }) => label === "Memory map");
  const directory = scene.pages.filter(({ label }) => label === "Places in this book");
  assert.deepEqual(maps.map(({ side }) => side), ["left", "right"]);
  assert.deepEqual(directory.map(({ side }) => side), ["left", "right"]);
  const directoryText = directory.flatMap(({ text }) => text.map(({ text }) => text));
  for (const { name } of places) assert.ok(directoryText.includes(name), name);
  assert.equal(maps.flatMap(({ text }) => text.filter(({ text }) => /^\d+$/u.test(text))).length, 100);
  const full = scene.pages.find(({ memory, frames }) => memory === memories[2] && frames.length === 1)!;
  assert.ok(full);
  assert.deepEqual([full.frames[0].x, full.frames[0].y, full.frames[0].w, full.frames[0].h], [0, 0, scene.width, scene.height]);
  const url = `${origin}/projects/${project}?view=book&page=`;
  for (const [engine, browserType, sizes] of [
    ["chromium", chromium, [[390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]],
    ["firefox", firefox, [[1440, 900]]], ["webkit", webkit, [[768, 1024]]],
  ] as const) {
    const browser = await browserType.launch();
    try {
      for (const [width, height] of sizes) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce",
          hasTouch: width === 390 && engine === "chromium" });
        await authenticate(context, token);
        const page = await context.newPage();
        page.setDefaultTimeout(45_000);
        await page.goto(url + maps[0].number + "#book-pages");
        const single = width <= 760;
        await page.waitForFunction(expected => document.querySelector(".book-spread")?.classList.contains("book-single-page") === expected, single);
        const proof = page.getByRole("group", { name: "Book pages", exact: true });
        const mapArtwork = proof.getByRole("img", { name: /Memory map/ });
        await mapArtwork.first().waitFor();
        assert.equal(await mapArtwork.count(), single ? 1 : 2);
        if (!single) {
          const [left, right] = await Promise.all((await mapArtwork.all()).map((leaf) => leaf.boundingBox()));
          assert.ok(left && right && Math.abs(left.x + left.width - right.x) < 2 && Math.abs(left.height - right.height) < 2);
          assert.equal(await mapArtwork.nth(1).locator("g").first().getAttribute("transform"), `translate(-${scene.width} 0)`);
        }
        await capture(page, `${engine}-map-${width}`);
        const next = page.getByRole("button", { name: "Next page", exact: true });
        if (single) {
          await next.tap();
          await page.waitForFunction(number => new URL(location.href).searchParams.get("page") === String(number), maps[1].number);
          await proof.getByRole("img",{name:new RegExp(`^Page ${maps[1].number} · Memory map`)}).waitFor();
          await next.tap();
        } else { await next.focus(); await page.keyboard.press("Enter"); }
        const directoryArtwork = proof.getByRole("img", { name: /Places in this book/ });
        await page.waitForFunction(number => new URL(location.href).searchParams.get("page") === String(number), directory[0].number);
        await directoryArtwork.first().waitFor();
        assert.equal(await directoryArtwork.count(), single ? 1 : 2);
        if (single) {
          const firstCount = await directoryArtwork.locator("circle").count();
          await next.tap();
          await page.waitForFunction(number => new URL(location.href).searchParams.get("page") === String(number), directory[1].number);
          assert.equal(firstCount + await directoryArtwork.locator("circle").count(), 100);
        } else assert.equal(await directoryArtwork.locator("circle").count(), 100);
        await capture(page, `${engine}-directory-${width}`);
        await page.reload();
        await directoryArtwork.first().waitFor();
        await page.goto(url + full.number + "#book-pages");
        const artwork = proof.getByRole("img", { name: new RegExp("^Page " + full.number + " ·") });
        await artwork.waitFor();
        const frame = artwork.locator("svg[viewBox]");
        assert.deepEqual(await frame.evaluate((element) => ["x", "y", "width", "height"].map((name) => Number(element.getAttribute(name)))),
          [0, 0, scene.width, scene.height]);
        const editLinksFit = await page.locator(".print-nav [aria-label='Edit the displayed memories'] a").evaluateAll((links) =>
          links.every((link) => {
            const bounds = link.getBoundingClientRect();
            const parent = link.parentElement!.getBoundingClientRect();
            return bounds.x >= parent.x - 1 && bounds.right <= parent.right + 1;
          }));
        assert.ok(editLinksFit, "Memory edit links remain inside the preview");
        await capture(page, `${engine}-photo-${width}`);
        await context.close();
      }
    } finally { await browser.close(); }
  }
  console.log("Map and directory facing spreads, 103 places and full-page photos verified.");
}
main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
