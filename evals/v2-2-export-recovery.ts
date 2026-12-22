import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { lock } from "@7book/ai";
import { bookOccurrences } from "@7book/book/occurrences";
import { pdfMegabyte } from "@7book/book/pdf-size";
import { pool } from "@7book/db";
import { editBook, readBook } from "@7book/domain/books";
import { readBoard } from "@7book/domain/board";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos } from "@7book/domain/projects";
import { headBlob } from "@7book/storage";
import { authenticate, origin } from "./wave31-fixture";

const evidence = process.env.BOOK_INGESTION_EVIDENCE ?? ".local/v22-ingestion-evidence";
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const readJob = async (id: string) => (await pool.query<{ state: string; snapshot: string; attempt: number; artifact: unknown; issue: string | null }>(
  "SELECT state,snapshot,attempt,artifact,issue FROM export_job WHERE id=$1", [id])).rows[0];

async function terminal(id: string, timeout = 180_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const job = await readJob(id);
    if (job.state === "done" || job.state === "failed") return job;
    assert.ok(Date.now() < deadline, `Export did not reach a terminal state: ${JSON.stringify({ state: job.state, attempt: job.attempt, issue: job.issue })}`);
    await delay(1000);
  }
}

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const original = JSON.parse(await readFile(`${evidence}/fixture.json`, "utf8"));
  const { owner, token } = original;
  const prior = hash(await readFile(`${evidence}/initial.pdf`));
  const usage = async () => (await pool.query<{ count: number }>("SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].count;
  if (process.argv.includes("--prepare")) {
    const book = (await readBook(owner, original.project))!;
    // v2-2-ingestion verifies the asset array against photo-0..3.jpg.
    // Photo 2 is the walking shot without GPS or venue evidence. An
    // omitted Museum photo may already have a frozen print derivative.
    const asset = original.assets[2] as string;
    assert.ok(asset, "Need the fixture's unplaced walking photo");
    assert.equal((await pool.query(`SELECT 1 FROM asset WHERE id=$1 AND owner=$2 AND name='photo-2.jpg'
      AND state='ready' AND deleted_at IS NULL AND NOT original_missing AND visual_transform IS NULL`, [asset, owner])).rowCount, 1);
    assert.ok((await readBoard(owner, original.project)).tray.some(photo => photo.id === asset), "The walking photo must still be unplaced");
    assert.equal(bookOccurrences(book.scene).byAsset[asset], undefined);
    const printKey = `derivatives/${owner}/${asset}/v${lock.preprocessingVersion}/print.jpg`;
    assert.equal(await headBlob(printKey), null);
    const project = await createBookFromPhotos(owner, [asset], randomUUID());
    await changePhotoPlacement(owner, project, { op: "namePlace", assets: [asset], request: randomUUID(), place: { label: "Recovery fixture" } });
    const deadline = Date.now() + 180_000;
    let proof = (await readBook(owner, project))!;
    while (proof.blocked && Date.now() < deadline) {
      await delay(400);
      proof = (await readBook(owner, project))!;
    }
    assert.equal(proof.blocked, false, `Context publication must finish before testing export failure: ${proof.issues.join("; ")}`);
    assert.ok(bookOccurrences(proof.scene).byAsset[asset]?.some(item => item.role === "interior"), "The recovery proof must require the uncached walking photo");
    assert.equal(await headBlob(printKey), null, "No print derivative may exist before the real renderer outage");
    await writeFile(`${evidence}/recovery.json`, JSON.stringify({ project, asset, usage: await usage() }));
    console.log(JSON.stringify({ recoveryProject: project, freshPrintDerivative: true }));
    return;
  }
  const recovery = JSON.parse(await readFile(`${evidence}/recovery.json`, "utf8"));
  const project = recovery.project as string;
  if (process.argv.includes("--fail")) {
    // The isolated image service must actually be stopped by the test runner.
    await assert.rejects(fetch(`${process.env.IMAGE_SERVICE_URL}/health`, { signal: AbortSignal.timeout(10_000) }));
    const proof = (await readBook(owner, project))!;
    assert.ok(bookOccurrences(proof.scene).byAsset[recovery.asset]?.some(item => item.role === "interior"));
    assert.equal(await headBlob(`derivatives/${owner}/${recovery.asset}/v${lock.preprocessingVersion}/print.jpg`), null);
    const job = (await editBook(owner, project, { op: "export", revision: proof.book.revision, request: randomUUID(), manualReview: true,
      acceptResolution: true, expectedCover: proof.cover?.id ?? null, expectedPreview: proof.previewHash }))!;
    // Three real 120-second image requests and two 30-second retry delays may elapse.
    const failed = await terminal(job, 480_000);
    assert.equal(failed.state, "failed");
    assert.equal(failed.attempt, 3);
    assert.equal(failed.artifact, null);
    await writeFile(`${evidence}/recovery.json`, JSON.stringify({ ...recovery, job, snapshot: failed.snapshot }));
    console.log(JSON.stringify({ failedJob: job, snapshot: failed.snapshot, actualAttempts: failed.attempt }));
    return;
  }
  assert.ok(process.argv.includes("--retry"));
  assert.ok((await fetch(`${process.env.IMAGE_SERVICE_URL}/health`, { signal: AbortSignal.timeout(10_000) })).ok);
  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
  try {
    await authenticate(context, token);
    const page = await context.newPage();
    await page.goto(`/projects/${project}?view=book`);
    const unavailable = await context.request.get(`/api/projects/${project}/exports/${recovery.job}/book.pdf`);
    assert.equal(unavailable.status(), 404);
    await unavailable.dispose();
    await page.getByRole("button",{name:"Export status",exact:true}).click();
    const retryButton = page.getByRole("button", { name: "Retry export", exact: true });
    await retryButton.waitFor();
    await retryButton.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${evidence}/export-failed.png` });
    const [accepted] = await Promise.all([page.waitForResponse((response) => response.url().includes("/workspace") && response.request().method() === "POST"),
      retryButton.click()]);
    assert.ok(accepted.ok());
    const retry = await terminal(recovery.job);
    assert.equal(retry.state, "done", retry.issue ?? undefined);
    assert.equal(retry.snapshot, recovery.snapshot);
    const link = page.getByRole("link", { name: "Download PDF", exact: true });
    await link.waitFor({ timeout: 90_000 });
    assert.match(await link.getAttribute("href") ?? "", new RegExp(`${recovery.job}/book.pdf$`));
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    await download.saveAs(`${evidence}/recovered.pdf`);
    assert.ok((await readFile(`${evidence}/recovered.pdf`)).subarray(0, 5).equals(Buffer.from("%PDF-")));
    await page.goto(`/projects/${project}?view=book`);
    await page.getByRole("button",{name:"Print options",exact:true}).click();
    const printOptions = page.locator("#download-details > summary");
    await printOptions.waitFor();
    assert.match(await printOptions.innerText(), /^Print options(?: and earlier downloads)?$/u);
    if (!await page.locator("#download-details").evaluate(node => (node as HTMLDetailsElement).open)) await printOptions.click();
    await page.getByText("Download options", { exact: true }).click();
    const limit = page.getByLabel("Maximum PDF size (MB)", { exact: true });
    await limit.waitFor();
    await page.screenshot({ path: `${evidence}/download-options.png` });
    await limit.fill("1");
    const [saved] = await Promise.all([page.waitForResponse((response) => response.url().includes("/workspace") && response.request().method() === "POST"), limit.press("Tab")]);
    assert.ok(saved.ok());
    const limited = (await readBook(owner, project))!;
    assert.equal(limited.book.pdf_limit_mb, 1);
    const exportButton = page.getByRole("button", { name: "Export book", exact: true });
    await exportButton.waitFor();
    const review = page.getByRole("checkbox", { name: /reviewed the preview/ });
    if (await review.count()) await review.check();
    const [exported] = await Promise.all([page.waitForResponse((response) => response.url().includes("/workspace") && response.request().method() === "POST"),
      exportButton.click()]);
    assert.ok(exported.ok());
    const { job: limitedId } = await exported.json();
    assert.ok(limitedId);
    const limitedJob = await terminal(limitedId);
    if (limitedJob.state === "done") {
      const output = await context.request.get(`/api/projects/${project}/exports/${limitedId}/book.pdf`);
      assert.ok(output.ok()); assert.ok((await output.body()).length <= pdfMegabyte); await output.dispose();
      for (const job of [recovery.job, limitedId]) {
        const image = await context.request.get(`/api/projects/${project}/exports/${job}/page-1.png`);
        assert.ok(image.ok()); await writeFile(`${evidence}/print-${job}.png`, await image.body()); await image.dispose();
      }
      assert.equal(hash(await readFile(`${evidence}/print-${recovery.job}.png`)), hash(await readFile(`${evidence}/print-${limitedId}.png`)));
    } else {
      assert.match(limitedJob.issue ?? "", /size limit/);
      await assert.rejects(editBook(owner, project, { op: "retryExport", job: limitedId }), { code: "EXPORT_UNAVAILABLE" });
      await page.goto(`/projects/${project}?view=book`);
      await page.getByRole("button", { name: "Export status", exact: true }).click();
      await page.getByRole("button", { name: "Change PDF size limit" }).click();
      assert.ok(await page.getByLabel("Maximum PDF size (MB)").isVisible());
    }
    const earlier = await context.request.get(`/api/projects/${original.project}/exports/${original.job}/book.pdf`);
    assert.ok(earlier.ok()); assert.equal(hash(await earlier.body()), prior); await earlier.dispose();
    assert.equal(await usage(), recovery.usage);
    const result = { retryJob: recovery.job, sameSnapshot: true, previousPdfUnchanged: true, assessmentRows: recovery.usage, pdfLimitState: limitedJob.state, recoveredHash: hash(await readFile(`${evidence}/recovered.pdf`)) };
    await writeFile(`${evidence}/export-recovery-results.json`, JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } finally {
    await context.tracing.stop({ path: `${evidence}/export-recovery-trace.zip` });
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
