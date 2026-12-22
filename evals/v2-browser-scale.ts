import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { lock } from "@7book/ai";
import { createProject } from "@7book/domain/projects";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { readBoard } from "@7book/domain/board";
import { editLibrary, undoLibraryAttachment } from "@7book/domain/library";
import { authenticate, origin } from "./wave31-fixture";
import { storagePath } from "@7book/storage";

const evidence = ".local/v2-browser-evidence";
async function visibleImages(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const tiles = [...document.querySelectorAll<HTMLElement>("[data-gallery-photo], [data-board-photo]")].filter((tile) => {
      const bounds = tile.getBoundingClientRect();
      const strip = tile.closest("[data-photo-strip]")?.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && bounds.top < window.innerHeight && bounds.bottom > 0 &&
        bounds.right > (strip?.left ?? 0) && bounds.left < (strip?.right ?? window.innerWidth);
    });
    const images = tiles.map((tile) => {
      const image = tile.querySelector<HTMLImageElement>("img");
      if (!image) throw new Error("A visible photo has no image");
      return image;
    });
    await Promise.all(images.map((image) => image.decode()));
    if (images.some((image) => !image.naturalWidth)) throw new Error("A visible thumbnail did not decode");
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}
async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, project } = JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json", "utf8"));
  const token = randomUUID();
  const noisy = Array.from({ length: 523 }, (_, index) => ({ asset: randomUUID(), index, day: index % 13 + 1, place: index % 7, known: index % 11 !== 0 }));
  const batch = randomUUID();
  await pool.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now()) ON CONFLICT(id) DO NOTHING', [owner, "Scale photos", owner + "@example.test"]);
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval \'3 hours\',now(),now())', [randomUUID(), token, owner]);
  let large: string;
  if (process.argv.includes("--reuse")) {
    large = (await pool.query("SELECT id FROM project WHERE owner=$1 AND title='Noisy 523-photo batch' ORDER BY created_at DESC LIMIT 1", [owner])).rows[0].id;
  } else {
    await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-thumbnails.py", storagePath("fixtures/" + owner)]);
    await transaction(async (tx) => {
      const { rows: originals } = await tx.query<{ id: string; original_key: string; width: number; height: number; sha256: string }>(`SELECT a.id,a.original_key,a.width,a.height,a.sha256 FROM asset a
        JOIN project_asset pa ON pa.asset=a.id AND pa.project=$1 ORDER BY a.id`, [project]);
      assert.equal(originals.length, 39);
      const derivatives = await Promise.all(originals.map(async (original) => {
        const key = `fixtures/${owner}/thumbs/${original.id}.jpg`;
        const checksum = createHash("sha256").update(await readFile(storagePath(key))).digest("hex");
        const scale = 320 / Math.max(original.width, original.height);
        return { ...original, thumb_key: key, thumb_checksum: checksum, thumb_width: Math.round(original.width * scale), thumb_height: Math.round(original.height * scale) };
      }));
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT id,'thumb',$2,thumb_key,thumb_width,thumb_height,thumb_checksum FROM jsonb_to_recordset($1::jsonb) x(id uuid,thumb_key text,thumb_width int,thumb_height int,thumb_checksum text)
        ON CONFLICT(asset,purpose,preprocess_version) DO UPDATE SET storage_key=excluded.storage_key,width=excluded.width,height=excluded.height,checksum=excluded.checksum`, [JSON.stringify(derivatives), lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT id,'preview',$2,original_key,width,height,sha256 FROM jsonb_to_recordset($1::jsonb) x(id uuid,original_key text,width int,height int,sha256 text)
        ON CONFLICT DO NOTHING`, [JSON.stringify(derivatives), lock.preprocessingVersion]);
      const { rows: [library] } = await tx.query<{ id: string }>("SELECT id FROM project WHERE owner=$1 AND library_import", [owner]);
      await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES ($1,$2,$3,$4,now())", [batch, library.id, owner, "noisy-" + batch]);
      // The large browser fixture uses the previously rendered synthetic images as
      // representative visual assets. It measures layout and interaction, not accuracy.
      const rows = noisy.map((photo) => ({ ...photo, ...derivatives[photo.index % derivatives.length] }));
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        SELECT asset,$1,replace(asset::text,'-',''),original_key,100,'Capture '||index,width,height,'ready'
        FROM jsonb_to_recordset($2::jsonb) x(asset uuid,index int,original_key text,width int,height int)`, [owner, JSON.stringify(rows)]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'thumb',$2,thumb_key,thumb_width,thumb_height,thumb_checksum FROM jsonb_to_recordset($1::jsonb) x(asset uuid,thumb_key text,thumb_width int,thumb_height int,thumb_checksum text)`, [JSON.stringify(rows), lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical)
        SELECT asset,2,jsonb_build_object('ExifIFD:DateTimeOriginal','2025:02:'||lpad(day::text,2,'0')||' 10:00:00'),'{}'
        FROM jsonb_to_recordset($1::jsonb) x(asset uuid,day int)`, [JSON.stringify(rows)]);
      await tx.query(`INSERT INTO imported_photo_name(batch,directory,filename,asset)
        SELECT $1,'','Capture '||index,asset FROM jsonb_to_recordset($2::jsonb) x(asset uuid,index int)`, [batch, JSON.stringify(rows)]);
    });
    for (let place = 0; place < 7; place++) await changePhotoPlacement(owner, null, { op: "namePlace", request: randomUUID(), place: { label: "Place " + place },
      assets: noisy.filter((photo) => photo.known && photo.place === place).map(({ asset }) => asset) });
    large = await createProject(owner, { title: "Noisy 523-photo batch", batches: [batch] });
  }
  assert.equal((await readBoard(owner, large)).memories.length, 91);
  assert.equal((await readBoard(owner, large)).tray.length, 48);
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const width of [390, 1440]) {
      const context = await browser.newContext({ baseURL: origin, viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: "reduce" });
      await authenticate(context, token);
      const page = await context.newPage();
      for (const [id, count] of [[project, 39], [large, 523]] as const) {
        for (const view of ["photos", "memories"]) {
          const ready = page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok());
          await page.goto(`/projects/${id}?view=${view}`, { waitUntil: "domcontentloaded" });
          await ready;
          await page.getByRole("navigation", { name: "Book workspace" }).waitFor();
          if (view === "photos") {
            assert.equal(await page.locator("[data-gallery-photo]").count(), count);
            const firstRow = page.locator(".gallery-row").first();
            const expectedColumns = width === 390 ? 2 : 5;
            await page.waitForFunction(expected => document.querySelector(".gallery-row")?.children.length === expected, expectedColumns);
            assert.equal(await firstRow.locator("[data-gallery-photo]").count(), expectedColumns);
            const imageBounds = (await firstRow.locator(".tile-image").first().boundingBox())!;
            assert.ok(Math.abs(imageBounds.width - imageBounds.height) <= 1);
            await page.screenshot({ path: `${evidence}/scale-${count}-${width}-browse-cards.png` });
            await page.getByRole("button", { name: "Filter photos", exact: true }).click();
            await page.getByLabel("Group photos by").selectOption("date");
            for (const group of await page.locator("[data-gallery-group]").all()) {
              await group.locator(".gallery-day").scrollIntoViewIfNeeded();
              const heading = (await group.locator(".gallery-day").boundingBox())!;
              const tile = group.locator("[data-gallery-photo]").first();
              const bounds = (await tile.boundingBox())!;
              assert.ok(heading.y + heading.height <= bounds.y + 1);
              await tile.locator("img").evaluate(async (image: HTMLImageElement) => { await image.decode(); });
            }
          } else {
            const cards = page.locator("[data-memory-card]");
            assert.equal(await cards.count(), count === 523 ? 91 : 3);
            for (const card of await cards.all()) {
              const bounds = (await card.boundingBox())!;
              assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
            }
          }
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), true);
          await visibleImages(page);
          await page.screenshot({ path: `${evidence}/scale-${count}-${width}-${view}.png` });
          if (count === 523 || view === "memories") {
            await page.evaluate((steps) => window.scrollBy({ top: window.innerHeight * steps, behavior: "instant" }), count === 523 ? 2 : .8);
            await visibleImages(page);
            await page.screenshot({ path: `${evidence}/scale-${count}-${width}-${view}-scrolled.png` });
          }
        }
      }
      if (width === 1440) {
        await page.goto(`/projects/${large}?view=photos`);
        try {
          await page.getByRole("button", { name: "Select", exact: true }).click();
          await page.getByRole("button", { name: "Cancel selection", exact: true }).waitFor();
          const emptyToolbar=page.getByRole("toolbar",{name:"Selected photo actions"});
          await emptyToolbar.getByText("0 selected",{exact:true}).waitFor();
          assert.equal(await emptyToolbar.getByRole("button",{name:"Set place",exact:true}).count(),0);
          assert.equal(await emptyToolbar.getByRole("button",{name:"Leave out",exact:true}).count(),0);
          await page.getByRole("button", { name: "Select all 523 results", exact: true }).click();
        } catch (error) {
          await page.screenshot({ path: `${evidence}/bulk-selection-failure.png` });
          throw error;
        }
        const toolbar = page.getByRole("toolbar", { name: "Selected photo actions" });
        await toolbar.getByText("523 selected", { exact: true }).waitFor();
        const tiles = page.locator("[data-gallery-photo]");
        await tiles.nth(0).getByRole("button", { name: "Deselect photo", exact: true }).click();
        await tiles.nth(1).getByRole("button", { name: "Deselect photo", exact: true }).click();
        await toolbar.getByText("521 selected", { exact: true }).waitFor();
        await page.getByRole("button", { name: "Filter photos", exact: true }).click();
        await page.getByLabel("Sort photos").selectOption("latest");
        await toolbar.getByText("521 selected", { exact: true }).waitFor();
        const { rows: [newcomer] } = await pool.query<{ asset: string }>("SELECT asset FROM project_asset WHERE project=$1 AND included AND NOT EXISTS(SELECT 1 FROM project_asset p WHERE p.project=$2 AND p.asset=project_asset.asset AND p.included) LIMIT 1", [project, large]);
        const attachment = await editLibrary(owner, large, { op: "attach", assets: [newcomer.asset] });
        assert.ok(attachment && typeof attachment === "object" && attachment.change);
        try {
          const tile = page.locator(`[data-gallery-photo="${newcomer.asset}"]`);
          await tile.waitFor();
          assert.equal(await tile.getByRole("button", { name: "Select photo", exact: true }).getAttribute("aria-pressed"), "false");
          await toolbar.getByText("521 selected", { exact: true }).waitFor();
          await page.screenshot({ path: `${evidence}/v22-fixed-521-selection.png` });
          await toolbar.getByRole("button", { name: "Clear selection" }).click();
        } finally { await undoLibraryAttachment(owner, large, attachment.change); }
      }
      await context.close();
    }
  } finally { await browser.close(); }
  console.log("39 and 523-photo gallery and memory-board geometry captured at 390 and 1440 widths.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
