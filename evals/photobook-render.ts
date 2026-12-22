import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { chromium, type Page } from "playwright";
import { bookFormats, type BookSize } from "@7book/book/formats";
import { bookPageCounts, bookSections, bookSide, currentVisitRecipe, enumerateVisitLayouts, layoutBook } from "@7book/book/layout";
import { chromiumSheet, printDocument } from "@7book/book/PrintDocument";
import type { AssetGeometry, Scene, Story } from "@7book/book/types";

const python = promisify(execFile);

async function renderEdition(page: Page, folder: string, scene: Scene, source: (asset: string) => string) {
  await mkdir(folder, { recursive: true });
  await writeFile(`${folder}/scene.json`, JSON.stringify(scene, null, 2));
  await page.setContent(printDocument(scene, source), { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: `${folder}/batch.pdf`, printBackground: true, preferCSSPageSize: true });
  const sheet = chromiumSheet(scene);
  const binary = process.env.PYTHON_BIN ?? "python";
  await python(binary, ["apps/renderer/pages.py", folder, `${folder}/batch.pdf`], {
    env: { ...process.env, SEVEN_PDF_FIRST_SIDE: scene.pages[0].side,
      SEVEN_PDF_PAGES: String(scene.pages.length), SEVEN_PDF_WIDTH: String(scene.width), SEVEN_PDF_HEIGHT: String(scene.height),
      SEVEN_PDF_SHEET_WIDTH: String(sheet.width), SEVEN_PDF_SHEET_HEIGHT: String(sheet.height) },
  });
  const { stdout } = await python(binary, ["evals/check-length-print.py", folder]);
  console.log(stdout.trim());
}

async function verifyInsideLength(page: Page, output: string) {
  // The synthetic integration corpus supplies seven distinct, real JPEGs
  // at their decoded original sizes (fixtures/generate.py).
  const source = new Map<string, string>();
  const photos: AssetGeometry[] = [];
  const dimensions = [[4032, 3024], [3024, 4032], [4032, 2268], [3200, 3200], [3600, 2700], [2600, 3900], [4032, 1320]];
  for (const [index, [width, height]] of dimensions.entries()) {
    const id = `scene-${index + 1}`;
    source.set(id, "data:image/jpeg;base64," + (await readFile(`.local/wave31-fixtures/${id}.jpg`)).toString("base64"));
    photos.push({ id, width, height, focalX: .5, focalY: .5, score: 72, alt: id,
      ...(index === 0 ? { focalX: .62, cropZoom: 1.22 } : {}) });
  }
  const stories: Story[] = [photos.slice(0, 3), photos.slice(3, 4), photos.slice(4, 6), photos.slice(6)].map((selected, index) => {
    const title = ["Bayside", "Jetty", "Café", "Beach"][index];
    return { id: `visit-${index + 1}`, logicalId: `place/day-${index + 1}`, title,
      description: "", location: title, dates: `2026-02-0${index + 1}`, accent: index, coordinates: null,
      hero: selected[0].id, photos: selected, paperStyle: "warm" };
  });
  const settings = { size: "21x21" as const, paperStyle: "warm" as const, cover: true, closing: false };
  const original = layoutBook("Four visits", 1, stories, false, true, photos[0], undefined, settings);
  assert.deepEqual(bookPageCounts(original), { inside: 4, exported: 5, cover: 1, map: 0, directory: 0, visits: 4, closing: 0 });
  const compact = `${output}/length-compact`;
  await renderEdition(page, compact, original, id => source.get(id)!);
  const earlier = createHash("sha256").update(await readFile(`${compact}/book.pdf`)).digest("hex");
  for (const cover of [true, false]) {
    const proposed = { ...settings, cover };
    const sections = bookSections(stories, false, proposed);
    let number = 1 + Number(cover);
    const planned = stories.map((story, index) => {
      const side = bookSide(number - 1, cover);
      const option = enumerateVisitLayouts({ ...story, captionYear: sections.captionYear }, bookFormats[settings.size], side, number)
        .find(option => option.pageCount === (index === 2 ? 2 : 1));
      assert.ok(option, "The five-page custom length must have a printable witness");
      number += option.pageCount;
      return { ...story, recipe: option.recipe };
    });
    const scene = layoutBook("Four visits", 2, planned, false, true, photos[0], undefined, proposed);
    assert.deepEqual(bookPageCounts(scene), { inside: 5, exported: 5 + Number(cover), cover: Number(cover), map: 0, directory: 0, visits: 5, closing: 0 });
    const interiors = scene.pages.filter(page => page.memory);
    assert.deepEqual([...new Set(interiors.map(page => page.memory))], stories.map(story => story.id));
    assert.deepEqual(interiors.flatMap(page => page.frames.map(frame => frame.asset)), photos.map(photo => photo.id));
    assert.deepEqual(interiors.map(page => page.side), ["left", "right", "left", "right", "left"]);
    for (const story of stories) {
      assert.ok(interiors.find(page => page.memory === story.id)?.text.some(line => line.text === story.location));
    }
    const folder = `${output}/length-custom${cover ? "" : "-no-cover"}`;
    await renderEdition(page, folder, scene, id => source.get(id)!);
  }
  assert.equal(createHash("sha256").update(await readFile(`${compact}/book.pdf`)).digest("hex"), earlier, "Later layouts preserve the earlier export");
}

async function verifyFormats() {
  const output = ".local/photobook-formats-evidence/render";
  const image = "data:image/jpeg;base64," + (await readFile(".local/wave31-fixtures/scene-1-preview.jpg")).toString("base64");
  const photo = { id: "scene-1", width: 4032, height: 3024, focalX: .5, focalY: .5, score: 95, alt: "Coast photograph fixture" };
  const memory = { id: "coast", title: "Coast walk", accent: 0, hero: photo.id, description: "", location: "Port Phillip",
    dates: "", coordinates: { longitude: 144.94, latitude: -37.86 }, photos: [photo] };
  const gradient = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="384"><defs><linearGradient id="coast"><stop stop-color="#174fb2"/><stop offset="1" stop-color="#e25831"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#coast)"/></svg>');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const size of Object.keys(bookFormats) as BookSize[]) {
      const folder = `${output}/${size}`;
      await mkdir(folder, { recursive: true });
      const { width, height } = bookFormats[size];
      const wide = { ...photo, id: "wide", width: 2 * width * 5, height: height * 5, score: 97 };
      const album = { ...memory, location: "", photos: [wide] };
      const checkMap = size === "28x21";
      const ordinary = { ...photo, id: "ordinary", width: width * 5, height: height * 5, score: 45 };
      const places = Array.from({ length: 100 }, (_, index) => ({
        name: "Stop " + (index + 1), photos: 1,
        latitude: (index < 40 ? -38 : -45) + index / 10000,
        longitude: (index < 40 ? 176 : 168) + index / 10000,
      }));
      const stories = checkMap ? [{ ...album, places }, { ...memory, id: "ordinary", coordinates: null, dates: "", location: "", photos: [ordinary] }] : [album];
      const ends = { cover: true, closing: true, size };
      const baseline = layoutBook("À la mer", 1, stories, checkMap, true, photo, undefined, ends);
      const sections = bookSections(stories, checkMap, ends);
      const planned = stories.map(story => {
        const first = baseline.pages.find(page => page.memory === story.id)!;
        return { ...story, recipe: currentVisitRecipe({ ...story, captionYear: sections.captionYear }, bookFormats[size], first.side, first.number) };
      });
      const scene = layoutBook("À la mer", 1, planned, checkMap, true, photo, undefined, ends);
      assert.deepEqual(scene, baseline, "Explicit recipe replay must preserve the actual earlier proof at every physical size");
      // A saturated empty closing sheet makes a one-pixel white edge detectable.
      scene.pages.at(-1)!.background = "#84375d";
      const panorama = scene.pages.filter(({ memory, frames }) => memory && frames.some(({ asset }) => asset === wide.id));
      assert.deepEqual(panorama.map(({ side }) => side), ["left", "right"]);
      const chunks: string[] = [];
      for (const pages of [scene.pages.slice(0, 2), scene.pages.slice(2)]) {
        await page.setContent(printDocument({ ...scene, pages }, (asset) => asset === wide.id || asset === ordinary.id ? gradient : image), { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready);
        const chunk = `${folder}/batch-${chunks.length}.pdf`;
        await page.pdf({ path: chunk, printBackground: true, preferCSSPageSize: true });
        chunks.push(chunk);
      }
      const sheet = chromiumSheet(scene);
      const binary = process.env.PYTHON_BIN ?? "python";
      const args = { env: { ...process.env, SEVEN_PDF_FIRST_SIDE: "right", SEVEN_PDF_PAGES: String(scene.pages.length),
        SEVEN_TEST_PANORAMA: String(panorama[0].number),
        ...(checkMap ? {
          SEVEN_TEST_MAP: String(scene.pages.find(({ label }) => label === "Memory map")!.number),
          SEVEN_TEST_FULL_PAGE: String(scene.pages.find(({ memory }) => memory === "ordinary")!.number),
        } : {}),
        SEVEN_PDF_WIDTH: String(scene.width), SEVEN_PDF_HEIGHT: String(scene.height),
        SEVEN_PDF_SHEET_WIDTH: String(sheet.width), SEVEN_PDF_SHEET_HEIGHT: String(sheet.height) } };
      await python(binary, ["apps/renderer/pages.py", folder, ...chunks], args);
      const { stdout } = await python(binary, ["evals/check-book-print.py", folder], args);
      assert.match(stdout, /verified/);
      console.log(`${size}: ${stdout.trim()}`);
    }
    await verifyInsideLength(page, output);
  } finally { await browser.close(); }
}

verifyFormats().catch((error) => { console.error(error); process.exitCode = 1; });
