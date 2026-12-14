import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { bookFormats, type BookSize } from "@7book/book/formats";
import { layoutBook } from "@7book/book/layout";
import { chromiumSheet, printDocument } from "@7book/book/PrintDocument";

const python = promisify(execFile);

async function verifyFormats() {
  const output = ".local/photobook-formats-evidence/render";
  const image = "data:image/jpeg;base64," + (await readFile(".local/wave31-fixtures/scene-1-preview.jpg")).toString("base64");
  const photo = { id: "scene-1", width: 4032, height: 3024, focalX: .5, focalY: .5, score: 95, alt: "Coast photograph fixture" };
  const memory = { id: "coast", title: "Coast walk", accent: 0, hero: photo.id, description: "", location: "Port Phillip",
    dates: "", coordinates: { longitude: 144.94, latitude: -37.86 }, photos: [photo] };
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const size of Object.keys(bookFormats) as BookSize[]) {
      const folder = `${output}/${size}`;
      await mkdir(folder, { recursive: true });
      const scene = layoutBook("À la mer", 1, [memory], false, true, photo, undefined, { cover: true, closing: true, size });
      // A saturated empty closing sheet makes a one-pixel white edge detectable.
      scene.pages.at(-1)!.background = "#84375d";
      const chunks: string[] = [];
      for (const pages of [scene.pages.slice(0, 2), scene.pages.slice(2)]) {
        await page.setContent(printDocument({ ...scene, pages }, () => image), { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready);
        const chunk = `${folder}/batch-${chunks.length}.pdf`;
        await page.pdf({ path: chunk, printBackground: true, preferCSSPageSize: true });
        chunks.push(chunk);
      }
      const sheet = chromiumSheet(scene);
      const binary = process.env.PYTHON_BIN ?? "python";
      const args = { env: { ...process.env, SEVEN_PDF_FIRST_SIDE: "right", SEVEN_PDF_PAGES: String(scene.pages.length),
        SEVEN_PDF_WIDTH: String(scene.width), SEVEN_PDF_HEIGHT: String(scene.height),
        SEVEN_PDF_SHEET_WIDTH: String(sheet.width), SEVEN_PDF_SHEET_HEIGHT: String(sheet.height) } };
      await python(binary, ["apps/renderer/pages.py", folder, ...chunks], args);
      const { stdout } = await python(binary, ["evals/check-book-print.py", folder], args);
      assert.match(stdout, /verified/);
      console.log(`${size}: ${stdout.trim()}`);
    }
  } finally { await browser.close(); }
}

verifyFormats().catch((error) => { console.error(error); process.exitCode = 1; });
