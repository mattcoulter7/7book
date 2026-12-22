import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { saveAssessmentPrice, recordAssessment } from "@7book/domain/assessment-cost";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { readBoard } from "@7book/domain/board";
import { readBook, readInitialBookReady } from "@7book/domain/books";
import { readPhotoUploadReceipt } from "@7book/domain/upload-receipt";
import { bookOccurrences } from "@7book/book/occurrences";
import { authenticate, checkScreenAccessibility, origin } from "./wave31-fixture";
import { readRefinementReference, referenceCaptureFacts, referenceHash, referencePhotoBytes } from "./refinement-reference";

const evidence = resolve(process.env.REFINEMENT_EVIDENCE_ROOT ?? ".local/programme-evidence/stage1", "matched-intake");
const viewports = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const accessibilityFailures: string[] = [];

async function until<T>(read: () => Promise<T>, accepts: (value: T) => boolean, message: string) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const result = await read();
    if (accepts(result)) return result;
    await delay(500);
  }
  throw new Error(message);
}

async function capturePair(page: Page, name: string) {
  for (const viewport of viewports) {
    const folder = resolve(evidence, String(viewport.width));
    await mkdir(folder, { recursive: true });
    await page.setViewportSize(viewport);
    await page.evaluate(async () => {
      await document.fonts.ready;
      for (const image of document.querySelectorAll<HTMLImageElement>(".welcome-hero img,[aria-label='Selected photos'] img")) await image.decode();
      if(location.pathname==="/reports")for(const image of document.images){
        const bounds=image.getBoundingClientRect();
        if(bounds.width&&bounds.top<innerHeight&&bounds.bottom>0)await image.decode();
      }
      for (const image of document.querySelectorAll<SVGImageElement>(".book-leaf svg image")) {
        const bounds = image.getBoundingClientRect();
        if (bounds.bottom <= 0 || bounds.top >= innerHeight) continue;
        const href = image.getAttribute("href");
        if (href) { const decoded = new Image(); decoded.src = href; await decoded.decode(); }
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    const geometry = await page.evaluate(() => {
      const progress = document.querySelector<HTMLProgressElement>('progress[aria-label="Upload progress"]');
      const photos = [...document.querySelectorAll<HTMLImageElement>("[aria-label='Selected photos'] img")];
      const heading = document.querySelector<HTMLElement>("[aria-label='Photo uploads'] h1");
      return { scroll: scrollY, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        headingSize: heading ? parseFloat(getComputedStyle(heading).fontSize) : null,
        progress: progress ? { value: progress.value, max: progress.max, height: progress.getBoundingClientRect().height } : null,
        previews: photos.map(photo => ({ id: photo.dataset.uploadPreview, width: photo.naturalWidth, height: photo.naturalHeight })) };
    });
    assert.ok(geometry.overflow <= 1, `${name} exceeds the viewport`);
    if (/^0[345]-(?:zero|partial|approval|safe-handoff|published-receipt)$/u.test(name)) {
      assert.equal(geometry.headingSize,viewport.width===1440 ? 45 : 30);
      if(geometry.progress)assert.equal(geometry.progress.height,13);
    }
    await page.screenshot({ path: resolve(folder, `${name}.png`) });
    await page.screenshot({ path: resolve(folder, `${name}-full.png`), fullPage: true });
    await writeFile(resolve(folder, `${name}.json`), JSON.stringify({ viewport, role: "owner", route: new URL(page.url()).pathname + new URL(page.url()).search, geometry }, null, 2));
    try { await checkScreenAccessibility(page, resolve(folder, `${name}-axe.json`)); }
    catch (error) { accessibilityFailures.push(`${name} ${viewport.width}: ${String(error)}`); }
  }
  await page.setViewportSize(viewports[0]);
}

async function waitForPreviews(page: Page, maximum = 192) {
  await page.waitForFunction(limit => {
    const previews = [...document.querySelectorAll<HTMLImageElement>("[aria-label='Selected photos'] img")];
    return previews.length === 6 && previews.every(image => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && Math.max(image.naturalWidth, image.naturalHeight) <= limit);
  }, maximum);
}

async function previewIdentity(page: Page) {
  return page.locator("[aria-label='Selected photos'] img").evaluateAll(images => images.map(image => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const context = canvas.getContext("2d")!;
    context.drawImage(image as HTMLImageElement, 0, 0, 8, 8);
    return { id: (image as HTMLImageElement).dataset.uploadPreview,
      pixels: Array.from(context.getImageData(0, 0, 8, 8).data) };
  }));
}

function assertSamePreviews(before: Awaited<ReturnType<typeof previewIdentity>>, after: Awaited<ReturnType<typeof previewIdentity>>) {
  assert.equal(before.length, 6);
  assert.equal(after.length, before.length);
  for (const [index, original] of before.entries()) {
    const restored = after[index];
    // The staged preview and the device's bounded JPEG use different decoders.
    // Compare their visual content as well as the actual immutable upload IDs.
    const difference = original.pixels.reduce((total, value, channel) => total + (value - restored.pixels[channel]) ** 2, 0);
    assert.ok(Math.sqrt(difference / original.pixels.length) < 12, `Intake thumbnail ${index + 1} changed photographs`);
    assert.ok(original.id, "Every device preview must identify the registered upload");
    assert.equal(restored.id, original.id, "The same upload stays in its preview position");
  }
}

async function waitForTransfer(page: Page, received: number) {
  const progress = page.getByRole("progressbar", { name: "Upload progress", exact: true });
  await progress.waitFor({ state: "visible" });
  await page.waitForFunction(value => {
    const element = document.querySelector<HTMLProgressElement>('progress[aria-label="Upload progress"]');
    return element?.max === 9 && element.value === value;
  }, received);
}

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e", "Use the dedicated worker integration database");
  assert.equal(process.env.PLACE_PUBLIC_LOOKUP, "0");
  assert.equal(process.env.PLACE_SPATIAL_LOOKUP, "0");
  await mkdir(evidence, { recursive: true });
  const input = resolve(evidence, "inputs");
  await mkdir(input, { recursive: true });
  const { photos: reference, checkoutHash } = await readRefinementReference();
  // Synthetic known private place points are deliberately distinct. They make
  // the production resolver exercise its personal-place path without paid lookups.
  const points: Record<string, { latitude: number; longitude: number }> = {
    "Brighton Beach": { latitude: -37.917, longitude: 144.986 },
    "The Jetty": { latitude: -37.95, longitude: 144.975 },
    "Garden Café": { latitude: -37.895, longitude: 145.008 },
  };
  const photos = reference.slice(0, 9).map((photo, index) => {
    const facts = referenceCaptureFacts(index);
    return { index, name: photo.name, ...facts, point: points[facts.place], sourcePath: resolve(input, `reference-${index}.jpg`), path: resolve(input, `photo-0${index}.jpg`) };
  });
  for (const photo of photos) await writeFile(photo.sourcePath, referencePhotoBytes(reference[photo.index]));
  const inputManifest = resolve(input, "metadata.json");
  await writeFile(inputManifest, JSON.stringify(photos));
  await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["evals/refinement-reference-photos.py", inputManifest]);
  const checksums = await Promise.all(photos.map(async photo => {
    const bytes = await readFile(photo.path);
    assert.ok(bytes.length < 4 * 1024 * 1024, "The partial transfer fixture expects one Tus PATCH per JPEG");
    return sha(bytes);
  }));

  const owner = randomUUID(), token = randomUUID();
  const anchors = Object.entries(points).map(([place, point]) => ({ id: randomUUID(), place, point }));
  await transaction(async tx => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES($1::uuid,'matched-intake',$1::uuid::text,'Matched intake fixture',true,'Australia/Melbourne')", [owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,false,null,now(),now())', [owner, "Matched intake fixture", `${owner}@example.test`]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'3 hours\',now(),now())', [owner, token]);
    for (const anchor of anchors) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$4,100,$5,414,414,'ready')`, [anchor.id, owner, sha(Buffer.from(anchor.id)), `fixture-reference/${anchor.id}`, `Previously verified ${anchor.place} photo`]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES($1,2,$2,'{}')", [anchor.id,
        { "ExifIFD:DateTimeOriginal": "2025:01:01 10:00:00", "Composite:GPSLatitude": anchor.point.latitude, "Composite:GPSLongitude": anchor.point.longitude }]);
    }
  });
  for (const anchor of anchors) await changePhotoPlacement(owner, null, { op: "namePlace", place: { label: anchor.place, point: anchor.point }, request: randomUUID(), assets: [anchor.id] });
  await saveAssessmentPrice(owner, { currency: "AUD", inputRate: 0.5, outputRate: 1.5 });

  const browser = await chromium.launch();
  let intent = "";
  let approvedBeforeClose = false;
  let selectedPreviews: Awaited<ReturnType<typeof previewIdentity>> = [];
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: viewports[0], timezoneId: "Australia/Melbourne" });
    await authenticate(context, token);
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
    const page = await context.newPage();page.setDefaultTimeout(180_000);
    try {
      await page.goto("/");await page.getByRole("link", { name: "Add my photos", exact: true }).click();
      await page.waitForURL(/\/photos\?make=1&intent=/u);intent = new URL(page.url()).searchParams.get("intent")!;
      const library=(await pool.query<{id:string}>("SELECT id FROM project WHERE owner=$1 AND library_import",[owner])).rows[0].id;
      let releaseZero!: () => void, releaseRest!: () => void;
      const zeroGate = new Promise<void>(resolve => { releaseZero = resolve; });
      const restGate = new Promise<void>(resolve => { releaseRest = resolve; });
      let patchCount = 0;
      await page.route("**/api/uploads/**", async route => {
        if (route.request().method() === "PATCH") {
          await zeroGate;
          if (++patchCount > 3) await restGate;
        }
        await route.continue();
      });
      const picker = page.waitForEvent("filechooser");await page.locator("#photo-sources").getByRole("button", { name: "Photos", exact: true }).click();await (await picker).setFiles(photos.map(photo => photo.path));
      try {
        await page.getByRole("heading", { name: "Adding your photos", exact: true }).waitFor();await waitForPreviews(page);await waitForTransfer(page, 0);
        selectedPreviews = await previewIdentity(page);
        await capturePair(page, "03-zero");
        releaseZero();
        await until(async () => (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM upload_session u JOIN import_batch b ON b.id=u.batch
          WHERE b.owner=$1 AND b.book_intent=$2 AND u.state='staged'`, [owner,intent])).rows[0].n, count => count === 3, "The first three actual transfers must reach staging while the remaining six are held");
        const batch = (await pool.query<{ expected_files: number; received_files: number }>("SELECT expected_files,received_files FROM import_batch WHERE owner=$1 AND book_intent=$2", [owner,intent])).rows[0];
        assert.equal(batch.expected_files, 9);assert.equal(batch.received_files, 3);
        await waitForTransfer(page, 3);assert.equal(await page.getByRole("button", { name: "Approve processing", exact: true }).count(), 0);
        const partialRead=await context.request.get(`/api/projects/${library}/photos?intent=${intent}&waiting=1`);
        assert.ok(partialRead.ok());assert.equal((await partialRead.json()).readyDraft,undefined,"Partial transfers never yield a ready draft");
        assertSamePreviews(selectedPreviews, await previewIdentity(page));
        await capturePair(page, "03-partial");
      } finally { releaseZero();releaseRest(); }

      const approve = page.getByRole("button", { name: "Approve processing", exact: true });
      await approve.waitFor();const receipt = page.getByRole("region", { name: "Upload receipt" });
      assert.match(await receipt.innerText(), /9 to process/u);assert.match(await receipt.innerText(), /estimated processing cost/u);
      const deviceSource=receipt.getByText("Device photos",{exact:true});await deviceSource.waitFor();
      assert.equal(await deviceSource.textContent(),"Device photos");
      const staged = (await pool.query<{ id: string; name:string; selection_order:number }>(`SELECT u.id,u.name,u.selection_order FROM upload_session u JOIN import_batch b ON b.id=u.batch
        WHERE b.owner=$1 AND b.book_intent=$2 AND u.state='staged' ORDER BY u.selection_order`, [owner,intent])).rows;
      assert.equal(staged.length, 9);
      assert.deepEqual(staged.map(file=>file.selection_order),photos.map(photo=>photo.index));
      assert.deepEqual(staged.map(file=>file.name),photos.map(photo=>`photo-0${photo.index}.jpg`));
      assert.deepEqual(staged.slice(0,6).map(file=>file.id),selectedPreviews.map(preview=>preview.id));
      const previews = new Map<string, { mime: string; cache: string }>();
      page.on("response", response => {
        const url = new URL(response.url());
        if (!url.pathname.endsWith("/photos/previews") || !response.ok()) return;
        previews.set(url.searchParams.get("upload") ?? "", { mime: response.headers()["content-type"] ?? "", cache: response.headers()["cache-control"] ?? "" });
      });
      await page.reload();await approve.waitFor();await waitForPreviews(page);
      assert.equal(await page.locator("#photo-sources").count(), 0);
      assert.deepEqual([...previews.keys()], selectedPreviews.map(preview => preview.id));
      assertSamePreviews(selectedPreviews, await previewIdentity(page));
      for (const response of previews.values()) { assert.match(response.mime, /^image\/jpeg/u);assert.match(response.cache, /no-store/u); }
      assert.match(await receipt.innerText(), /9 to process/u);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM import_approval a JOIN import_batch b ON b.id=a.batch WHERE b.owner=$1 AND b.book_intent=$2", [owner,intent])).rows[0].n, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].n, 0);
      await capturePair(page, "04-approval");

      await approve.click();
      await until(async () => (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM import_approval a JOIN import_batch b ON b.id=a.batch WHERE b.owner=$1 AND b.book_intent=$2", [owner,intent])).rows[0].n, count => count === 1, "One explicit nine-photo approval must be durable");
      await approve.waitFor({ state: "hidden" });await receipt.getByText(/Processing photos|Checking photos|Your book is ready to explore|Making your book/u).first().waitFor();
      await page.getByText(/saved transfers/u).waitFor({ state: "hidden" });
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM upload_session u JOIN import_batch b ON b.id=u.batch WHERE b.owner=$1 AND b.book_intent=$2 AND u.state='transferring' AND u.approval IS NULL", [owner,intent])).rows[0].n, 0);
      const handedOff=(await pool.query<{received_files:number}>("SELECT received_files FROM import_batch WHERE owner=$1 AND book_intent=$2",[owner,intent])).rows[0];assert.equal(handedOff.received_files,9);
      const preparingRead=await context.request.get(`/api/projects/${library}/photos?intent=${intent}&waiting=1`);
      assert.ok(preparingRead.ok());assert.equal((await preparingRead.json()).readyDraft,undefined,"Approval alone must not open an unfinished proof");
      await waitForPreviews(page,320);assertSamePreviews(selectedPreviews, await previewIdentity(page));await capturePair(page, "05-safe-handoff");approvedBeforeClose = true;
    } finally { await context.tracing.stop({ path: resolve(evidence, "real-nine-photo-handoff.zip") });await context.close(); }
  } finally { await browser.close(); }

  assert.ok(approvedBeforeClose);
  const assets = await until(async () => (await pool.query<{ id: string; name: string; sha256: string }>(`SELECT a.id,a.name,a.sha256 FROM asset a JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3
    WHERE a.owner=$1 AND NOT a.id=ANY($2::uuid[]) AND a.state='ready' ORDER BY a.name`, [owner,anchors.map(anchor => anchor.id),lock.preprocessingVersion])).rows, rows => rows.length === 9, "All actual originals must finish preparation after the tab is closed");
  assert.deepEqual(assets.map(asset => asset.sha256), checksums);
  const project = await until(async () => (await pool.query<{ project: string }>("SELECT project FROM book_import_intent WHERE owner=$1 AND request_key=$2", [owner,intent])).rows[0]?.project, Boolean, "The closed browser's approved intent must create the real book");
  // Deterministic observations only at the same assessment boundary as the
  // ordinary actual ingestion test. Original bytes, preparation, resolver,
  // membership and composition execute their real production paths.
  await transaction(async tx => {
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$5 ON CONFLICT DO NOTHING`,
        [asset.id,rubric,editorialVersion,{ venueText: photos[index].place, score: 82 + index % 8 },lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        SELECT asset,$2,$3,checksum,$4::vector FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$3 ON CONFLICT DO NOTHING`,
        [asset.id,embeddingSpace,lock.preprocessingVersion,JSON.stringify(Array.from({length:768},(_,dimension)=>Number(dimension===index)))]);
      await recordAssessment(tx,asset.id,owner,false,{prompt_tokens:2000,completion_tokens:400},true,null,0);
      await schedulePlaceEvidence(tx,owner,[asset.id]);
    }
  });
  const board = await until(() => readBoard(owner, project), value => value.memories.length === 4 && value.tray.length === 0, "The real resolver must converge on all four expected place-days");
  const expected = new Map<string, string[]>();
  for (const photo of photos) {
    const key = `${photo.place} ${photo.day}`;
    expected.set(key, [...(expected.get(key) ?? []), assets[photo.index].id].sort());
  }
  for (const visit of board.memories) assert.deepEqual(visit.photos.map(photo=>photo.id).sort(), expected.get(`${visit.location} ${visit.day}`));
  const placements=await effectivePhotoPlacement(pool,owner,project,assets.map(asset=>asset.id));
  assert.equal(placements.length,9);
  for(const placement of placements){const index=assets.findIndex(asset=>asset.id===placement.asset);assert.ok(index>=0);assert.equal(placement.mode,"automatic");assert.equal(placement.label,photos[index].place);assert.equal(placement.local_day,photos[index].day);}
  await until(async()=> (await pool.query<{ready:boolean}>(`SELECT NOT editorial_pending AND book_composition IS NOT NULL AS ready
    FROM project WHERE id=$1 AND owner=$2`,[project,owner])).rows[0]?.ready,Boolean,
    "The actual background editor must publish Recommended while the browser is closed");
  const proof = (await readBook(owner,project))!;
  assert.equal(proof.book.length_mode,"recommended");
  assert.equal(proof.manual,false);
  for (const visit of board.memories) assert.ok(bookOccurrences(proof.scene).byMemory[visit.id]?.some(item=>item.role==="interior"), `${visit.location} must appear in actual interior frames`);
  const usage = (await pool.query<{ n: number; cost: number }>("SELECT count(*)::int AS n,coalesce(sum(estimated_cost),0)::float8 AS cost FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0];
  assert.equal(usage.n, 9);assert.ok(usage.cost > 0);

  const returned = await chromium.launch();
  let exported: {job:string;sha256:string;pages:number;width:number;height:number}|null=null;
  let exportBlocked: {issues:string[];warnings:unknown[]}|null=null;
  let duplicateReceipt: {first:string;second:string;reused:number;oldPdfUnchanged:boolean}|null=null;
  let waitingForward: {intent:string;project:string;interactedIntent:string;interactedProject:string}|null=null;
  try {
    const context = await returned.newContext({ baseURL: origin, viewport: viewports[0],acceptDownloads:true });await authenticate(context,token);
    await context.tracing.start({screenshots:true,snapshots:true,sources:false});
    try{
    const page=await context.newPage();page.setDefaultTimeout(180_000);
    await page.goto(`/photos?make=1&intent=${intent}#add-photos`);await page.getByRole("region",{name:"Upload receipt"}).getByRole("link",{name:"View book",exact:true}).waitFor();
    await waitForPreviews(page,320);assertSamePreviews(selectedPreviews,await previewIdentity(page));
    const published=await pool.query<{id:string;asset:string}>(`SELECT u.id,u.asset FROM upload_session u JOIN import_batch b ON b.id=u.batch
      WHERE b.owner=$1 AND b.book_intent=$2 AND u.state='uploaded' ORDER BY u.selection_order`,[owner,intent]);
    assert.deepEqual(published.rows.slice(0,6).map(row=>row.id),selectedPreviews.map(preview=>preview.id));
    assert.deepEqual(published.rows.map(row=>row.asset),assets.map(asset=>asset.id));
    await capturePair(page,"05-published-receipt");
    await page.getByRole("region",{name:"Upload receipt"}).getByRole("link",{name:"View book",exact:true}).click();
    await page.waitForURL(url=>url.pathname===`/projects/${project}`);await page.locator("#book-pages").waitFor();await capturePair(page,"05-returned-proof");
    const current=(await readBook(owner,project))!;
    if(current.blocked) exportBlocked={issues:current.issues,warnings:current.warnings};
    else {
      await page.locator(".proof-primary button").click();await page.waitForURL(url=>url.searchParams.get("download")==="1");
      const review=page.getByRole("checkbox",{name:/reviewed the preview/u});
      if(current.warnings.length){await review.waitFor({state:"visible"});await review.check();}
      const exportButton=page.getByRole("button",{name:"Export book",exact:true});if(await exportButton.isVisible())await exportButton.click();
      const downloadLink=page.getByRole("link",{name:"Download PDF",exact:true});await downloadLink.waitFor();await page.getByText("Ready to download",{exact:true}).waitFor();await capturePair(page,"39-matched-download");
      const folder=resolve(evidence,"downloads");await mkdir(folder,{recursive:true});
      const href=await downloadLink.getAttribute("href");assert.ok(href&&href.endsWith("/book.pdf"));
      const [download]=await Promise.all([page.waitForEvent("download"),downloadLink.click()]);await download.saveAs(resolve(folder,"book.pdf"));
      const pdf=await readFile(resolve(folder,"book.pdf"));assert.equal(pdf.subarray(0,4).toString(),"%PDF");
      for(const file of ["page-1.pdf","page-1.png","pages.zip","page-images.zip"]){const response=await context.request.get(href.slice(0,-"book.pdf".length)+file);assert.ok(response.ok());await writeFile(resolve(folder,file),await response.body());}
      const job=(await readBook(owner,project))!.exports.find(item=>item.previewHash===current.previewHash);assert.ok(job?.state==="done");
      await promisify(execFile)(process.env.PYTHON_BIN??"python",["evals/check-v22-download.py",folder,String(current.scene.width),String(current.scene.height),String(current.scene.pages.length)]);
      exported={job:job.id,sha256:sha(pdf),pages:current.scene.pages.length,width:current.scene.width,height:current.scene.height};
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,9);
    await page.goto("/reports?period=all");await page.getByRole("heading", {name:"9 photos",exact:true}).waitFor();await page.getByText("9 completed assessments",{exact:true}).waitFor();await capturePair(page,"31-nine-photo-reports");
    // Repeat the exact real intake through the library. Deduplication should
    // retain a second receipt without inventing an extra book or charge.
    assert.ok(exported,"Two-upload Reports needs the actual frozen first export");
    const counts=async()=> (await pool.query(`SELECT
      (SELECT count(*)::int FROM project WHERE owner=$1 AND NOT library_import) AS books,
      (SELECT count(*)::int FROM asset WHERE owner=$1) AS assets,
      (SELECT count(*)::int FROM photo_assessment_usage WHERE owner=$1) AS usage,
      (SELECT coalesce(sum(estimated_cost),0)::float8 FROM photo_assessment_usage WHERE owner=$1) AS cost,
      (SELECT count(*)::int FROM credit_entry WHERE owner=$1) AS credits,
      (SELECT count(*)::int FROM export_job WHERE owner=$1) AS exports`,[owner])).rows[0];
    const before=await counts();assert.equal(before.books,1);assert.equal(before.exports,1);assert.equal(before.usage,9);
    const batches=(await pool.query<{id:string}>("SELECT id FROM import_batch WHERE owner=$1",[owner])).rows;
    assert.equal(batches.length,1);const first=batches[0].id;
    await until(()=>readInitialBookReady(owner,project,intent,[first]),Boolean,"The original ready book must satisfy the actual current-intent gate");
    assert.equal(await readInitialBookReady(owner,project,randomUUID(),[first]),false);
    assert.equal(await readInitialBookReady(randomUUID(),project,intent,[first]),false);
    assert.equal(await readInitialBookReady(owner,project,intent,[randomUUID()]),false);
    const savedBook=(await readBook(owner,project))!;
    await page.goto("/photos");await page.getByRole("link",{name:"Add photos",exact:true}).click();
    const chooser=page.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true});await chooser.waitFor();
    const duplicatePicker=page.waitForEvent("filechooser");await chooser.click();await (await duplicatePicker).setFiles(photos.map(photo=>photo.path));
    const duplicateQuote=page.getByRole("region",{name:"Upload receipt"});const approveDuplicate=duplicateQuote.getByRole("button",{name:"Approve processing",exact:true});
    await approveDuplicate.waitFor();assert.match(await duplicateQuote.innerText(),/0 to process.*9 reused or duplicate photos/su);
    await approveDuplicate.click();
    const second=await until(async()=>{
      const {rows:[batch]}=await pool.query<{id:string;received_files:number;uploaded:number;remaining:number}>(`SELECT b.id,b.received_files,
        (SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.state='uploaded') AS uploaded,
        (SELECT count(*)::int FROM upload_session u WHERE u.batch=b.id AND u.state IN ('staged','transferring')) AS remaining
        FROM import_batch b WHERE b.owner=$1 AND b.id<>$2 ORDER BY b.created_at DESC LIMIT 1`,[owner,first]);
      return batch;
    },batch=>Boolean(batch&&batch.received_files===9&&batch.uploaded===9&&batch.remaining===0),"All nine duplicate originals must finish against the existing library");
    const originalReceipt=await readPhotoUploadReceipt(owner,first),reusedReceipt=await readPhotoUploadReceipt(owner,second.id);
    assert.equal(originalReceipt.photos,9);assert.equal(originalReceipt.assessed,9);assert.equal(originalReceipt.alreadyAssessed,0);
    assert.equal(reusedReceipt.photos,9);assert.equal(reusedReceipt.assessed,0);assert.equal(reusedReceipt.alreadyAssessed,9);assert.equal(reusedReceipt.credits,0);
    assert.deepEqual(await counts(),before,"Duplicate reuse must leave original, usage, credits, book and export counts unchanged");
    const stillSaved=(await readBook(owner,project))!;assert.equal(stillSaved.book.revision,savedBook.book.revision);assert.equal(stillSaved.previewHash,savedBook.previewHash);
    const priorPdf=await context.request.get(`/api/projects/${project}/exports/${exported.job}/book.pdf`);assert.ok(priorPdf.ok());assert.equal(sha(await priorPdf.body()),exported.sha256);
    await page.goto("/reports?period=all");await page.locator(`[data-upload-receipt="${second.id}"]`).waitFor();
    assert.equal(await page.locator("[data-upload-receipt]").count(),2);
    await page.getByRole("heading",{name:"9 photos",exact:true}).waitFor();await page.getByText("9 completed assessments",{exact:true}).waitFor();
    await capturePair(page,"31-two-upload-reports");
    await page.locator(`[data-upload-receipt="${second.id}"]`).click();const receiptDialog=page.getByRole("dialog",{name:"Upload details"});await receiptDialog.waitFor();
    await capturePair(page,"32-nine-duplicate-receipt");
    await receiptDialog.getByRole("button",{name:"Close upload details"}).click();await receiptDialog.waitFor({state:"hidden"});
    duplicateReceipt={first,second:second.id,reused:9,oldPdfUnchanged:true};

    async function startReusedBook(){
      await page.goto("/");await page.getByRole("link",{name:"Make a book",exact:true}).click();
      await page.waitForURL(/\/photos\?make=1&intent=/u);const request=new URL(page.url()).searchParams.get("intent")!;
      const source=page.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true});
      const picker=page.waitForEvent("filechooser");await source.click();await (await picker).setFiles(photos.map(photo=>photo.path));
      const quote=page.getByRole("region",{name:"Upload receipt"});const confirm=quote.getByRole("button",{name:"Approve processing",exact:true});
      await confirm.waitFor();assert.match(await quote.innerText(),/0 to process.*9 reused or duplicate photos/su);
      return {request,confirm};
    }
    // A separate new book intent reuses the already assessed originals. Stay
    // on the same visible approval tab, with no further actions, until the
    // real canonical proof is ready and opens automatically.
    const waiting=await startReusedBook();await waiting.confirm.click();
    await page.waitForURL(url=>/^\/projects\/[a-f0-9-]+$/u.test(url.pathname));await page.locator("#book-pages").waitFor();
    const waitingProject=new URL(page.url()).pathname.split("/").at(-1)!;
    assert.equal((await pool.query("SELECT project FROM book_import_intent WHERE owner=$1 AND request_key=$2",[owner,waiting.request])).rows[0].project,waitingProject);
    const waitingProof=(await readBook(owner,waitingProject))!;assert.equal(waitingProof.blocked,false);assert.equal(waitingProof.manual,false);
    assert.equal(waitingProof.book.length_mode,"recommended");assert.ok((await pool.query("SELECT 1 FROM project WHERE id=$1 AND NOT editorial_pending AND book_composition IS NOT NULL",[waitingProject])).rowCount);
    assert.equal(waitingProof.scene.pages.filter(item=>item.memory&&item.frames.length).map(item=>item.memory).filter((id,index,all)=>all.indexOf(id)===index).length,4);
    await capturePair(page,"05-waiting-forward");

    // Interacting with the app ends passive waiting. Hold the real readiness
    // request until the owner has opened Activity, then verify the completed
    // draft remains reachable and never steals focus or redirects the owner.
    const interacted=await startReusedBook();let releaseReadiness!:()=>void,requestStarted!:()=>void;
    const readinessGate=new Promise<void>(resolve=>{releaseReadiness=resolve;});const readinessStarted=new Promise<void>(resolve=>{requestStarted=resolve;});
    const readinessRoute=/\/api\/projects\/[a-f0-9-]+\/photos\?[^#]*waiting=1/u;
    await page.route(readinessRoute,async route=>{requestStarted();await readinessGate;await route.continue().catch(()=>{});});
    try{
      await interacted.confirm.click();await Promise.race([readinessStarted,delay(30_000).then(()=>{throw Error("Waiting owner never requested actual proof readiness");})]);
      await page.getByRole("button",{name:/Activity/u}).click();await page.getByRole("complementary",{name:"Activity"}).waitFor();
      releaseReadiness();
      const interactedProject=await until(async()=> (await pool.query<{project:string}>("SELECT project FROM book_import_intent WHERE owner=$1 AND request_key=$2",[owner,interacted.request])).rows[0]?.project,Boolean,"The interacted owner's draft must be created");
      const library=(await pool.query<{id:string}>("SELECT id FROM project WHERE owner=$1 AND library_import",[owner])).rows[0].id;
      await until(async()=>{
        const response=await context.request.get(`/api/projects/${library}/photos?intent=${interacted.request}&waiting=1`);
        assert.ok(response.ok());return (await response.json()).readyDraft;
      },ready=>ready===interactedProject,"The actual interacted draft must be ready without redirecting the owner");
      await page.getByRole("region",{name:"Upload receipt"}).getByRole("link",{name:"View book",exact:true}).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("intent"),interacted.request);
      await capturePair(page,"05-waiting-interaction");
      await page.getByRole("button",{name:"Close activity"}).click();await page.getByRole("complementary",{name:"Activity"}).waitFor({state:"hidden"});
      assert.equal(new URL(page.url()).searchParams.get("intent"),interacted.request);
      await page.getByRole("region",{name:"Upload receipt"}).getByRole("link",{name:"View book",exact:true}).click();
      await page.waitForURL(url=>url.pathname===`/projects/${interactedProject}`);
      waitingForward={intent:waiting.request,project:waitingProject,interactedIntent:interacted.request,interactedProject};
      assert.deepEqual(await counts(),{...before,books:before.books+2},"Two deliberate reused books, no extra originals, assessments, costs or downloads");
    }finally{releaseReadiness();await page.unroute(readinessRoute);}
    }finally{await context.tracing.stop({path:resolve(evidence,"returned-proof.zip")});await context.close();}
  } finally { await returned.close(); }
  await writeFile(resolve(evidence,"result.json"),JSON.stringify({referenceHash,checkoutHash,owner,project,intent,approvedBeforeClose,photos:9,visits:4,files:checksums,usage,exported,exportBlocked,duplicateReceipt,waitingForward,accessibilityFailures,assessment:"deterministic fixture boundary",externalCalls:false},null,2));
  assert.deepEqual(accessibilityFailures,[]);
  console.log(JSON.stringify({referenceHash,photos:9,visits:4,closedBrowser:true,actualWorker:true,assessment:"deterministic fixture boundary"}));
}

run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
