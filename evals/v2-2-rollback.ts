import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { authenticate, origin } from "./wave31-fixture";
import { readBoard } from "@7book/domain/board";

const hash = (value: Buffer) => createHash("sha256").update(value).digest("hex");

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  assert.equal(process.env.SEVEN_V22_UX, "0", "Start the isolated app with the same rollback flag");
  const source = process.env.SEVEN_V22_EVIDENCE ?? ".local/v22-ingestion-evidence";
  const { owner, token, project, job } = JSON.parse(await readFile(`${source}/fixture.json`, "utf8"));
  const board = await readBoard(owner, project);
  const original = hash(await readFile(`${source}/initial.pdf`));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    await authenticate(context, token);
    const page = await context.newPage();
    await page.goto("/");
    await page.getByLabel("Book title", { exact: true }).waitFor();
    await page.goto(`/projects/${project}`);
    await page.locator("[data-memory-card]").first().waitFor();
    assert.equal(await page.locator("[data-memory-card]").count(), board.memories.length);
    await page.goto(`/projects/${project}?view=book`);
    await page.locator("#book-pages").waitFor();
    assert.equal(await page.locator(".book-frame-select").count(), 0);
    const response = await context.request.get(`/api/projects/${project}/exports/${job}/book.pdf`);
    assert.ok(response.ok());
    assert.equal(hash(await response.body()), original);
    const after = await readBoard(owner, project);
    assert.deepEqual(after.memories.map(({ id, day, placeId }) => ({ id, day, placeId })), board.memories.map(({ id, day, placeId }) => ({ id, day, placeId })));
    await mkdir(".local/v22-rollback-evidence", { recursive: true });
    await page.screenshot({ path: ".local/v22-rollback-evidence/legacy-v2-proof.png", fullPage: true });
    console.log(JSON.stringify({ revertedNavigation: true, placeDaysRetained: true, frozenPdf: original }));
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
