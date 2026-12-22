import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { lock, embeddingSpace } from "@7book/ai";
import { rubric, editorialVersion } from "@7book/ai/editorial";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { pool, transaction } from "@7book/db";
import { createBookFromPhotos } from "@7book/domain/projects";
import { readBook, editBook } from "@7book/domain/books";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { storagePath } from "@7book/storage";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const owner = randomUUID(), token = randomUUID(), asset = randomUUID();
  const evidence = `.local/v22-panorama-evidence`;
  await mkdir(evidence, { recursive: true });
  await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", evidence, "1", "--panorama"]);
  const bytes = await readFile(`${evidence}/photo-0.jpg`);
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const key = `fixtures/${owner}/wide.jpg`;
  await mkdir(storagePath(`fixtures/${owner}`), { recursive: true });
  await writeFile(storagePath(key), bytes);
  const raw = { "ExifIFD:DateTimeOriginal": "2025:02:01 10:00:00" };
  // Prepared synthetic original, deterministic assessed fixture. The book read,
  // placement, page rendering, commands and browser interactions are real.
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'v22-panorama',$1::uuid::text,'Panorama fixture',true)", [owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())', [owner, "Panorama fixture", owner + "@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, owner]);

    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,mime,width,height,state)
      VALUES($1,$2,$3,$4,$5,'Coast panorama','image/jpeg',6400,2500,'ready')`, [asset, owner, checksum, key, bytes.length]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)`, [asset, raw, normalizeMetadata(raw)]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT $1,purpose,$2,$3,6400,2500,$4 FROM unnest(ARRAY['analysis','thumb','print']) purpose`, [asset, lock.preprocessingVersion, key, checksum]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES($1,$2,$3,$4,'{"score":97}',0)`, [asset, rubric, editorialVersion, checksum]);
    await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding) VALUES($1,$2,$3,$4,$5::vector)`,
      [asset, embeddingSpace, lock.preprocessingVersion, checksum, JSON.stringify(Array.from({ length: 768 }, (_, index) => Number(index === 0)))]);
  });
  await changePhotoPlacement(owner, null, { op: "namePlace", request: randomUUID(), assets: [asset], place: { label: "Coast" } });
  const project = await createBookFromPhotos(owner, [asset], randomUUID());
  const first = (await readBook(owner, project))!;
  if (first.book.size !== "28x21") await editBook(owner, project, { op: "size", revision: first.book.revision, size: "28x21" });
  const before = (await readBook(owner, project))!;
  const occurrences = bookOccurrences(before.scene).byAsset[asset].filter((item) => item.role === "interior");
  assert.deepEqual(occurrences.map(({ side }) => side), ["left", "right"]);
  const interior = (book: typeof before) => book.scene.pages.filter(({ memory }) => memory).flatMap(({ frames }) => frames);
  const original = interior(before).map(({ crop }) => crop);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    await page.goto(occurrenceLink(project, occurrences[1]));
    await page.locator(`[data-frame-page="${occurrences[1].page}"][aria-pressed="true"]`).waitFor();
    await page.getByRole("button", { name: "Crop", exact: true }).click();
    const crop = page.getByRole("button", { name: /Position photo in book/ });
    await crop.focus();
    await page.keyboard.press("ArrowUp");
    const zoom = page.getByRole("slider", { name: "Zoom" });
    await zoom.focus();
    await zoom.press("Home");
    for (let step = 0; step < 12; step++) await zoom.press("ArrowRight");
    assert.equal(await zoom.inputValue(), "1.6");
    await page.screenshot({ path: `${evidence}/panorama-crop.png` });
    const mutate = async (action: () => Promise<unknown>) => {
      const [response] = await Promise.all([page.waitForResponse((response) => response.url().includes("/workspace") && response.request().method() === "POST"), action()]);
      assert.ok(response.ok(), await response.text());
    };
    await mutate(() => page.getByRole("button", { name: "Done", exact: true }).click());
    const editedBook = (await readBook(owner, project))!;
    const editedFrames = interior(editedBook);
    const edited = editedFrames.map(({ crop }) => crop);
    assert.notDeepEqual(edited, original);
    assert.equal(edited[0].x + edited[0].w, edited[1].x);
    assert.equal(edited[0].y, edited[1].y);
    assert.ok(editedFrames.every(frame => frame.cropIntent?.zoom === 1.6));
    assert.ok(edited[0].w < original[0].w && edited[0].h < original[0].h);
    assert.ok(editedFrames[0].ppi < interior(before)[0].ppi);
    const undo = page.getByRole("button", { name: "Undo crop", exact: true });
    await undo.waitFor();
    await mutate(() => undo.click());
    assert.deepEqual(interior((await readBook(owner, project))!).map(({ crop }) => crop), original);
    await page.reload();
    await page.locator(`[data-frame-page="${occurrences[1].page}"][aria-pressed="true"]`).waitFor();
    const restored = interior((await readBook(owner, project))!);
    assert.deepEqual(restored.map(({ crop }) => crop), original);
    assert.ok(restored.every(frame => frame.cropIntent?.zoom === 1));
    console.log(JSON.stringify({ project, asset, continuousCrop: true, editedFromRight: true, magnification: true, undoAndReload: true }));
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
