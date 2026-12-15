import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { chromium, firefox, webkit, type Page } from "playwright";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { lock } from "@7book/ai";
import { fullCrop } from "@7book/contracts/photo-edit";
import { pool, transaction } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { editPhoto } from "@7book/domain/photo-edit";
import { decidePhotoReview, photoReview } from "@7book/domain/photo-review";
import { storagePath } from "@7book/storage";
import { authenticate, origin, seed } from "./wave31-fixture";

const output = ".local/review-and-spreads-evidence";

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
  await page.screenshot({ path: `${output}/${name}.png`, style: "nextjs-portal { display: none }" });
}

async function main() {
  await mkdir(output, { recursive: true });
  const { project, memories, assets, token } = await seed();
  const [panorama, full, portrait, square, wide] = [assets[6], assets[7], assets[8], assets[10], assets[13]];
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  await copyFile(".local/wave31-fixtures/scene-1.jpg", storagePath(`wave31/${owner}/full.jpg`));
  const large = spawnSync(process.env.PYTHON_BIN ?? "python", ["-c",
    "from PIL import Image; import sys; Image.open(sys.argv[1]).resize((8064,2640), Image.Resampling.LANCZOS).save(sys.argv[2])",
    ".local/wave31-fixtures/scene-7.jpg", storagePath(`wave31/${owner}/panorama.jpg`)]);
  assert.equal(large.status, 0, large.stderr?.toString());
  await transaction(async (tx) => {
    await tx.query("UPDATE project SET size='28x21',map=false,cover_asset=$2 WHERE id=$1", [project, full]);
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1",
      [project, [panorama, full, portrait, square, wide]]);
    await tx.query("UPDATE memory SET included=id=$2 WHERE project=$1", [project, memories[0]]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1", [memories[0]]);
    await tx.query(`INSERT INTO selection_item(memory,asset,stack,position,pinned)
      SELECT $1,id,id,idx,false FROM unnest($2::uuid[]) WITH ORDINALITY AS item(id,idx)`, [memories[0], [full, panorama, portrait, square, wide]]);
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memories[0], full]);
    await tx.query("UPDATE asset SET width=8064,height=2640 WHERE id=$1", [panorama]);
    for (const [asset, score, original] of [[full, 93, "full.jpg"], [panorama, 98, "panorama.jpg"]] as const) {
      await tx.query("UPDATE asset SET original_key=$2 WHERE id=$1", [asset, `wave31/${owner}/${original}`]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`,
      [asset, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
      [asset, rubric, editorialVersion, { score }]);
    }
    for (const [asset, latitude] of [[panorama, -38.31], [portrait, -38.3101], [square, -38.3102], [wide, -37.9]] as const) {
      await tx.query("UPDATE asset_metadata SET raw=raw||$2 WHERE asset=$1", [asset,
        { "Composite:GPSLatitude": latitude, "Composite:GPSLongitude": 144.93,
          "ExifIFD:DateTimeOriginal": "2025:05:26 12:10:00" }]);
    }
    await tx.query("UPDATE asset_metadata SET raw=raw||$2 WHERE asset=$1",
      [full, { "ExifIFD:DateTimeOriginal": "2025:05:26 12:00:00" }]);
    await tx.query(`UPDATE memory SET location='Coastal Coffee',location_confirmed=true,latitude=-38.31,longitude=144.93 WHERE id=$1`, [memories[0]]);
  });
  const book = await readBook(owner, project);
  assert.ok(book);
  const { scene } = book;
  const pano = scene.pages.filter(({ frames }) => frames.some(({ asset }) => asset === panorama));
  const hero = scene.pages.find(({ memory, frames }) => memory && frames.some(({ asset }) => asset === full));
  const collage = scene.pages.find(({ frames }) => frames.length >= 2);
  assert.ok(hero && collage);
  assert.deepEqual(pano.map(({ side }) => side), ["left", "right"]);
  const url = `${origin}/projects/${project}`;
  const bookUrl = (page: number) => `${url}?view=book&page=${page}#book-pages`;
  const reviewUrl = url + "?view=review&photo=" + full;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    const desktop = await context.newPage();
    await desktop.goto(reviewUrl);
    const review = desktop.getByRole("article", { name: "Photo to review" });
    await review.getByRole("heading", { name: "Coastal Coffee" }).waitFor();
    const references = review.getByRole("group", { name: "Reference photos" }).getByRole("button");
    assert.equal(await references.count(), 3);
    await capture(desktop, "reference-photos-1440");
    const reference = references.nth(1);
    const referenceSource = await reference.locator("img").getAttribute("src");
    assert.ok(referenceSource);
    await reference.focus();
    await desktop.keyboard.press("Enter");
    const viewer = desktop.getByRole("dialog", { name: "Photo viewer" });
    await viewer.waitFor();
    const openedSource = await viewer.getByAltText("Reference photo", { exact: true }).first().getAttribute("src");
    assert.equal(openedSource?.split("/").at(-2), referenceSource.split("/").at(-2));
    await capture(desktop, "reference-viewer-1440");
    await desktop.keyboard.press("Escape");
    await viewer.waitFor({ state: "hidden" });
    await desktop.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open reference photo 2");
    await review.getByRole("button", { name: "Apply suggestion" }).click();
    await desktop.getByText("Change applied.", { exact: true }).waitFor();
    await desktop.reload();
    await desktop.getByRole("button", { name: "Undo", exact: true }).click();
    await desktop.getByText("Change undone.", { exact: true }).waitFor();
    await review.getByRole("heading", { name: "Coastal Coffee" }).waitFor();
    assert.equal(await references.count(), 3);
    const { rows: [restored] } = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [project, full]);
    assert.deepEqual(restored.overrides, {});
    await capture(desktop, "suggestion-undone-1440");
    await review.getByRole("button", { name: "Try another suggestion" }).click();
    await review.getByRole("heading", { name: "Use this reference pin" }).waitFor();
    const referenceMap = await review.getByRole("link", { name: "Check pin on Google Maps" }).getAttribute("href");
    assert.equal(new URL(referenceMap!).searchParams.get("query"), "-37.9,144.93");
    assert.equal(await references.count(), 1);

    for (const [name, number] of [["full-page", hero.number], ["facing-panorama", pano[0].number], ["mixed-collage", collage.number]] as const) {
      await desktop.goto(bookUrl(number));
      const artwork = desktop.locator(".book-open > .book-leaf > svg");
      await artwork.first().waitFor();
      const prints = await artwork.evaluateAll(async (pages) => {
        const images = [...new Set(pages.flatMap((page) => [...page.querySelectorAll("image")].map((image) => image.getAttribute("href")!)))];
        await Promise.allSettled(images.map((source) => { const image = new Image(); image.src = source; return image.decode(); }));
        return pages.map((page) => page.getAttribute("viewBox"));
      });
      assert.ok(prints.every((viewbox) => viewbox === `0 0 ${scene.width} ${scene.height}`));
      if (name === "facing-panorama") {
        assert.equal(await artwork.count(), 2);
        for (const leaf of await artwork.all()) {
          const frame = leaf.locator("svg");
          assert.equal(await frame.count(), 1);
          assert.equal(await frame.getAttribute("width"), String(scene.width));
          assert.equal(await frame.getAttribute("height"), String(scene.height));
          assert.ok(await frame.locator(`image[href="/api/photos/${panorama}/full"]`).count());
        }
      }
      await capture(desktop, name + "-1440");
    }
    for (const width of [320, 390, 768, 1024, 1920]) {
      await desktop.setViewportSize({ width, height: width < 500 ? 844 : 900 });
      await desktop.goto(bookUrl(pano[0].number));
      await desktop.locator(".book-open > .book-leaf > svg").nth(1).waitFor();
      await capture(desktop, "facing-panorama-" + width);
    }
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await authenticate(mobile, token);
    const phone = await mobile.newPage();
    await phone.goto(reviewUrl);
    await phone.getByRole("button", { name: "Open reference photo 1" }).tap();
    const mobileViewer = phone.getByRole("dialog", { name: "Photo viewer" });
    await mobileViewer.waitFor();
    await capture(phone, "reference-viewer-loading-390");
    await mobileViewer.getByAltText("Reference photo", { exact: true }).first().evaluate((image: HTMLImageElement) => image.decode());
    await mobileViewer.getByText(/Coast photo .*\.jpg/).first().waitFor();
    await capture(phone, "reference-viewer-390");
    await phone.getByRole("button", { name: "Close photo", exact: true }).tap();
    await phone.getByRole("dialog", { name: "Photo viewer" }).waitFor({ state: "hidden" });
  } finally { await browser.close(); }

  for (const engine of [firefox, webkit]) {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1024, height: 768 } });
      await authenticate(context, token);
      const page = await context.newPage();
      await page.goto(bookUrl(pano[0].number));
      assert.equal(await page.locator(".book-open > .book-leaf > svg").count(), 2);
      await capture(page, `facing-panorama-${engine.name()}-1024`);
      await page.goto(reviewUrl);
      await page.getByRole("button", { name: "Open reference photo 1" }).click();
      await page.getByRole("dialog", { name: "Photo viewer" }).waitFor();
    } finally { await browser.close(); }
  }

  if (process.argv.includes("--image-service")) {
    // Start from a real crop so Undo has to restore the earlier transform, not the untouched original.
    const crop = { ...fullCrop, x: .05, width: .9 };
    const prior = await editPhoto(owner, full, { op: "edit", revision: 1, turn: 0, crop });
    await pool.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$5`,
    [full, rubric, editorialVersion, { score: 85, rotation: { confidence: .95, turn: 90, evidence: "The horizon is sideways." } },
      lock.preprocessingVersion]);
    const review = await photoReview(owner, project);
    assert.equal(review.card?.title, "Rotate right");
    const applied = await decidePhotoReview(owner, project, { decision: "apply", revision: review.revision, asset: full, key: review.card!.key });
    assert.equal(applied.undo?.kind, "rotation");
    await decidePhotoReview(owner, project, { decision: "undo", ...applied.undo! });
    const { rows: [restored] } = await pool.query("SELECT visual_revision,visual_transform FROM asset WHERE id=$1", [full]);
    assert.deepEqual(restored, { visual_revision: prior.revision + 2, visual_transform: { turn: 0, crop } });
    const rereview = await photoReview(owner, project, undefined, full, review.card!.key);
    assert.equal(rereview.card?.key, review.card!.key);
  }
  const source = memories.at(-1)!;
  const singleton = assets[70];
  await transaction(async (tx) => {
    const trip = randomUUID();
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Kayak trip','time')", [trip, project]);
    await tx.query("UPDATE memory SET trip=$2,included=true WHERE id=ANY($1::uuid[])", [[source, memories[0]], trip]);
    await tx.query("UPDATE project_asset SET included=true,overrides=$3 WHERE asset=$1 AND project=$2",
      [singleton, project, { placeLabel: "Launch ramp", latitude: -38.31005, longitude: 144.93 }]);
    await tx.query("UPDATE asset_metadata SET raw=raw||$2 WHERE asset=$1",
      [singleton, { "ExifIFD:DateTimeOriginal": "2025:05:26 12:15:00" }]);
    await tx.query("INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'confirmed',$3)", [source, project, singleton]);
    const tagged = [portrait, square, wide, singleton];
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=ANY($1::uuid[]) AND purpose='preview'`,
    [tagged, lock.preprocessingVersion]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=ANY($1::uuid[]) AND purpose='analysis' AND preprocess_version=$5`,
    [tagged, rubric, editorialVersion, { score: 73, tags: ["kayak"] }, lock.preprocessingVersion]);
  });
  const proposal = await photoReview(owner, project, undefined, singleton);
  assert.equal(proposal.card?.change.kind, "move");
  const moved = await decidePhotoReview(owner, project, { decision: "apply", revision: proposal.revision, asset: singleton, key: proposal.card!.key });
  assert.equal(moved.undo?.kind, "board");
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1", [project]);
  await decidePhotoReview(owner, project, { decision: "undo", ...moved.undo! });
  const { rows: [restored] } = await pool.query(`SELECT m.included,ma.memory FROM memory_asset ma JOIN memory m ON m.id=ma.memory
    WHERE ma.project=$1 AND ma.asset=$2`, [project, singleton]);
  assert.deepEqual(restored, { included: true, memory: source });
  assert.equal((await photoReview(owner, project, undefined, singleton, proposal.card!.key)).card?.key, proposal.card!.key);
  console.log("Reference photos, Undo, alternatives, full-page photos and panoramas passed in Chromium, Firefox and WebKit.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
