import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { bookFormats, type BookSize } from "@7book/book/formats";
import { bookOccurrences } from "@7book/book/occurrences";
import { bookSettingsSchema, editBook, readBook, readBookSettingsPreview } from "@7book/domain/books";
import { authenticate, origin } from "./wave31-fixture";

const base = process.env.BOOK_INGESTION_EVIDENCE ?? ".local/v22-ingestion-evidence";
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, token, project, job: firstJob } = JSON.parse(await readFile(`${base}/fixture.json`, "utf8"));
  const initial = (await readBook(owner, project))!;
  const visits = Object.keys(bookOccurrences(initial.scene).byMemory).sort();
  const charges = async () => (await pool.query("SELECT count(*)::int AS count FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].count;
  const before = await charges();
  assert.equal(before, 4, "Fixture must have a real recorded usage baseline from deterministic assessments");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin });
    await authenticate(context, token);
    const download = async (job: string, file: string) => {
      const response = await context.request.get(`/api/projects/${project}/exports/${job}/${file}`, { maxRetries: 2 });
      try {
        assert.equal(response.status(), 200, file);
        return await response.body();
      } finally { await response.dispose(); }
    };
    const inspectReady = async (expected: { job: string; pdf: string }) => {
      const page = await context.newPage();
      try {
        await page.goto(`/projects/${project}?view=book`, { waitUntil: "domcontentloaded" });
        await page.getByRole("button",{name:"Downloads",exact:true}).click();
        const link = page.locator("#export").getByRole("link", { name: "Download PDF", exact: true });
        await link.waitFor({ timeout: 60_000 });
        assert.match(await link.getAttribute("href") ?? "", new RegExp(`/exports/${expected.job}/book.pdf$`));
        await page.evaluate(async () => {
          await document.fonts.ready;
          for (const node of document.querySelectorAll<SVGImageElement>(".book-leaf svg image")) {
            const image = new Image(); image.src = node.getAttribute("href")!; await image.decode();
          }
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        });
        await link.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${base}/download-ready.png` });
        const history = page.getByText(/^Earlier downloads · /, { exact: false });
        if (await history.count()) {
          const printOptions = page.locator("#download-details > summary");
          if (!await history.isVisible()) {
            await printOptions.click();
            await history.waitFor();
          }
          await history.click();
          await page.getByRole("link", { name: "All downloads in Reports", exact: true }).waitFor();
          await history.click();
        }
        const [downloaded] = await Promise.all([page.waitForEvent("download"), link.click()]);
        await downloaded.saveAs(`${base}/ready-copy.pdf`);
        assert.equal(hash(await readFile(`${base}/ready-copy.pdf`)), expected.pdf);
      } finally { await page.close(); }
    };
    if (process.argv.includes("--proof-only")) {
      const results = JSON.parse(await readFile(`${base}/downloads/results.json`, "utf8"));
      const matching = results.find((item: { size: string }) => item.size === initial.book.size);
      assert.ok(matching);
      await inspectReady(matching);
      console.log(JSON.stringify({ readyProof: matching.job, sameDownloadedBytes: true }));
      return;
    }
    const original = hash(await download(firstJob, "book.pdf"));
    assert.equal(original, hash(await readFile(`${base}/initial.pdf`)));
    const results = [];
    for (const size of Object.keys(bookFormats) as BookSize[]) {
      let book = (await readBook(owner, project))!;
      if (book.book.size !== size) {
        const settings=bookSettingsSchema.parse({...book.book,size});
        const preview=await readBookSettingsPreview(owner,project,{revision:book.book.revision,settings});
        assert.equal(preview.blocked,false,preview.issues.join(" "));
        await editBook(owner,project,{op:"settingsApply",revision:book.book.revision,request:randomUUID(),settings,proposalHash:preview.proposalHash});
      }
      book = (await readBook(owner, project))!;
      assert.equal(book.book.size, size);
      assert.deepEqual(Object.keys(bookOccurrences(book.scene).byMemory).sort(), visits);
      assert.equal(book.blocked, false);
      const job = await editBook(owner, project, { op: "export", revision: book.book.revision, request: randomUUID(), manualReview: true,
        acceptResolution: true, expectedCover: book.cover?.id ?? null, expectedPreview: book.previewHash });
      assert.ok(job);
      const deadline = Date.now() + 180_000;
      while (true) {
        const { rows: [record] } = await pool.query<{ state: string; issue: string }>("SELECT state,issue FROM export_job WHERE id=$1", [job]);
        if (record.state === "done") break;
        assert.notEqual(record.state, "failed", record.issue);
        assert.ok(Date.now() < deadline, `Export timed out for ${size}`);
        await delay(1000);
      }
      const { rows: [frozen] } = await pool.query("SELECT s.preview_hash,s.scene FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1", [job]);
      assert.equal(frozen.preview_hash, book.previewHash);
      assert.deepEqual(frozen.scene.pages, JSON.parse(JSON.stringify(book.scene.pages.map(page=>({...page,frames:page.frames.map(({cropIntent:_intent,...frame})=>frame)})))));
      const folder = `${base}/downloads/${size}`;
      await mkdir(folder, { recursive: true });
      for (const file of ["book.pdf", "pages.zip", "page-images.zip", "page-1.pdf", "page-1.png"]) await writeFile(`${folder}/${file}`, await download(job, file));
      const { width, height } = bookFormats[size];
      const { stdout } = await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["evals/check-v22-download.py", folder, String(width), String(height), String(book.scene.pages.length)]);
      console.log(size, stdout.trim());
      results.push({ size, job, width, height, pages: book.scene.pages.length, preview: book.previewHash, pdf: hash(await readFile(`${folder}/book.pdf`)) });
      await writeFile(`${base}/downloads/results.json`, JSON.stringify(results, null, 2));
    }
    assert.equal(hash(await download(firstJob, "book.pdf")), original);
    assert.equal(await charges(), before);
    await inspectReady(results.at(-1)!);
    const foreign = await browser.newContext({ baseURL: origin });
    const denied = await foreign.request.get(`/api/projects/${project}/exports/${firstJob}/book.pdf`);
    assert.equal(denied.status(), 404);
    console.log(JSON.stringify({ formats: results.length, original, assessmentRows: before, inaccessibleWithoutSession: true }));
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
