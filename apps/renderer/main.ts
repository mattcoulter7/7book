import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { hosted } from "@7book/domain/credits";
import { notify } from "@7book/domain/notifications";
import { deleteBlobPrefix, headBlob, readBlob, temporaryDirectory } from "@7book/storage";
import { chromiumSheet, printDocument } from "../../packages/book/PrintDocument";
import { fontHashes } from "../../packages/book/fonts";
import type { Scene } from "../../packages/book/types";

type Job = { id: string; owner: string; snapshot: string; lease_token: string; attempt: number };
type FrozenScene = Scene & { fontHashes: Record<string, string>; preprocessVersion: number;
  pdfLimitBytes?: number | null;
  photoTransforms?: Record<string, import("@7book/contracts/photo-edit").PhotoTransform> };
const stop = new AbortController();
process.once("SIGINT", () => stop.abort());
process.once("SIGTERM", () => stop.abort());

class PdfLimitExceeded extends Error {}

async function rendererScript(directory: string, chunks: string[], scene: FrozenScene) {
  const sheet = chromiumSheet(scene);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.env.PYTHON_BIN ?? "python", ["apps/renderer/pages.py", directory, ...chunks], {
      stdio: "inherit", env: { ...process.env, SEVEN_PDF_FIRST_SIDE: scene.pages[0].side,
        SEVEN_PDF_WIDTH: String(scene.width), SEVEN_PDF_HEIGHT: String(scene.height), SEVEN_PDF_PAGES: String(scene.pages.length),
        SEVEN_PDF_SHEET_WIDTH: String(sheet.width), SEVEN_PDF_SHEET_HEIGHT: String(sheet.height),
        SEVEN_PDF_LIMIT_BYTES: String(scene.pdfLimitBytes ?? 0) },
    });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(code === 20 ? new PdfLimitExceeded() : new Error("Page export failed")));
  });
}

async function render(job: Job) {
  const heartbeat = setInterval(() => {
    void pool.query("UPDATE export_job SET lease_until=now()+interval '3 minutes' WHERE id=$1 AND lease_token=$2",
      [job.id, job.lease_token]).catch(() => console.warn("Could not renew export lease"));
  }, 20_000);
  let temp: Awaited<ReturnType<typeof temporaryDirectory>> | undefined;
  let published = false;
  const target = `exports/${job.owner}/${job.id}/${job.lease_token}`;
  try {
    const { rows: [snapshot] } = await pool.query<{ scene: FrozenScene; project: string }>(
      "SELECT scene,project FROM book_snapshot WHERE id=$1 AND owner=$2", [job.snapshot, job.owner]);
    const { scene } = snapshot;
    const mapKeys = [...new Set(scene.pages.flatMap(({ mapSource }) => mapSource?.artwork ? [mapSource.artwork.key] : []))];
    const maps = new Map((mapKeys.length ? (await pool.query<{ key: string; png: Buffer }>(
      "SELECT key,png FROM book_map_artwork WHERE project=$1 AND key=ANY($2::text[]) AND png IS NOT NULL", [snapshot.project, mapKeys])).rows : [])
      .map(({ key, png }) => ["map-" + key, png]));
    if (maps.size !== mapKeys.length) throw new Error("Snapshot map artwork missing");
    if (Object.entries(scene.fontHashes).some(([name, hash]) => fontHashes[name] !== hash)) {
      throw new Error("This snapshot needs the fonts used when it was created.");
    }
    const { rows: originals } = await pool.query<{ id: string; original_key: string }>(`SELECT a.id,a.original_key
      FROM snapshot_asset sa JOIN asset a ON a.id=sa.asset AND a.owner=sa.owner WHERE sa.snapshot=$1 AND sa.owner=$2`,
    [job.snapshot, job.owner]);
    const byId = new Map(originals.map((asset) => [asset.id, asset.original_key]));
    temp = await temporaryDirectory(`exports/${job.owner}/${job.id}`);
    const sources = new Map<string, string>();
    async function source(id: string) {
      const original = byId.get(id);
      if (!original) throw new Error("Snapshot image missing");
      const transform = scene.photoTransforms?.[id];
      const base = `derivatives/${job.owner}/${id}/v${scene.preprocessVersion}`;
      const prefix = transform ? `${base}/snapshot-${createHash("sha256").update(JSON.stringify(transform)).digest("hex")}` : base;
      const key = prefix + "/print.jpg";
      if (transform) await pool.query("INSERT INTO generated_print_photo(asset,storage_key) VALUES ($1,$2) ON CONFLICT DO NOTHING", [id, key]);
      if (!await headBlob(key)) {
        const response = await fetch((process.env.IMAGE_SERVICE_URL ?? "http://127.0.0.1:8000") + "/process", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ original, prefix, operation: "print", transform }), signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok || (await response.json()).key !== key) throw new Error("Print image preparation failed");
      }
      sources.set(id, key);
    }
    const server = createServer(async (request, response) => {
      const asset = request.url?.slice(1) ?? "";
      const map = maps.get(asset);
      if (map) { response.writeHead(200, { "content-type": "image/png" }).end(map); return; }
      const file = sources.get(asset);
      if (!file) { response.writeHead(404).end(); return; }
      const stream = await readBlob(file).catch(() => null);
      if (!stream) { response.writeHead(404).end(); return; }
      stream.on("error", () => response.destroy());
      response.on("close", () => stream.destroy());
      response.writeHead(200, { "content-type": "image/jpeg" });
      stream.pipe(response);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const chunks: string[] = [];
    try {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        let missingImage = false;
        page.on("requestfailed", () => { missingImage = true; });
        page.on("response", (response) => { if (!response.ok()) missingImage = true; });
        for (let offset = 0; offset < scene.pages.length; offset += 4) {
          const pages = scene.pages.slice(offset, offset + 4);
          const assets = new Set(pages.flatMap((page) => page.frames.map((frame) => frame.asset)));
          for (const asset of assets) {
            if (!sources.has(asset)) await source(asset);
          }
          missingImage = false;
          await page.setContent(printDocument({ ...scene, pages }, (asset) => origin + "/" + asset), { waitUntil: "load", timeout: 120_000 });
          await page.evaluate(() => document.fonts.ready);
          if (missingImage) throw new Error("A print image could not be loaded.");
          const chunk = join(temp.path, "batch-" + offset + ".pdf");
          await page.pdf({ path: chunk, printBackground: true, preferCSSPageSize: true });
          chunks.push(chunk);
        }
      } finally { await browser.close(); }
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
    await rendererScript(temp.path, chunks, scene);
    const pdfBytes = (await stat(join(temp.path, "book.pdf"))).size;
    if (scene.pdfLimitBytes && pdfBytes > scene.pdfLimitBytes) throw new PdfLimitExceeded();
    await transaction(async (tx) => {
      const { rowCount } = await tx.query("SELECT 1 FROM export_job WHERE id=$1 AND state='running' AND lease_token=$2 FOR UPDATE", [job.id, job.lease_token]);
      if (!rowCount) return;
      await temp!.publish(target);
      published = true;
      await tx.query(`UPDATE export_job SET state='done',artifact=$2,lease_token=NULL,lease_until=NULL WHERE id=$1`,
        [job.id, { key: target, pages: scene.pages.length, pageImages: true, pdfBytes, completedAt: new Date().toISOString() }]);
      if (hosted) await notify(tx, job.owner, "book_ready", "export-ready:" + job.id);
    });
  } catch (error) {
    console.warn("Export attempt failed", error instanceof Error ? error.message : "Error");
    await transaction(async (tx) => {
      const cap = error instanceof PdfLimitExceeded;
      const { rows: [result] } = await tx.query<{ state: string }>(`UPDATE export_job SET state=CASE WHEN attempt<3 AND NOT $3 THEN 'pending' ELSE 'failed' END,
        issue=$4, lease_until=now()+interval '30 seconds',lease_token=NULL WHERE id=$1 AND lease_token=$2 RETURNING state`, [
        job.id, job.lease_token, cap, cap ? "The PDF could not fit the size limit. Choose a higher limit and make a new export."
          : "The book could not render. Try again or contact support.",
      ]);
      if (hosted && result?.state === "failed") await notify(tx, job.owner, "book_export_failed", "export-failed:" + job.id);
    });
  } finally {
    clearInterval(heartbeat);
    if (temp && !published) await temp.remove();
  }
}

async function run() {
  while (!stop.signal.aborted) {
    try {
      const { rows: [job] } = await pool.query<Job>(`WITH due AS (
        SELECT id FROM export_job WHERE state IN ('pending','running') AND expires_at>now()
        AND (lease_until IS NULL OR lease_until<=now()) ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        UPDATE export_job e SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes',attempt=attempt+1
        FROM due WHERE e.id=due.id RETURNING e.id,e.owner,e.snapshot,e.lease_token,e.attempt`);
      if (job) await render(job);
      const { rows } = await pool.query<{ id: string; artifact: { key: string } }>(`SELECT id,artifact FROM export_job
        WHERE state='done' AND expires_at<=now() AND artifact IS NOT NULL LIMIT 10`);
      for (const old of rows) {
        await deleteBlobPrefix(old.artifact.key);
        await pool.query("UPDATE export_job SET artifact=NULL WHERE id=$1", [old.id]);
      }
    } catch (error) { console.warn("Renderer will retry", error instanceof Error ? error.name : "Error"); }
    await delay(1000, undefined, { signal: stop.signal }).catch(() => {});
  }
}
run().finally(() => pool.end()).catch(() => { process.exitCode = 1; });
