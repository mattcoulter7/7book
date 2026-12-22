import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { recordAssessment, saveAssessmentPrice } from "@7book/domain/assessment-cost";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { readBoard } from "@7book/domain/board";
import { readBook } from "@7book/domain/books";
import { authenticate, checkScreenAccessibility, origin } from "./wave31-fixture";

const evidence = process.env.BOOK_INGESTION_EVIDENCE ?? ".local/v22-ingestion-evidence";
async function intakeCapture(page: Page, name: string) {
  for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
    const folder=`${evidence}/intake/${viewport.width}`;
    await mkdir(folder,{recursive:true});
    await page.setViewportSize(viewport);
    await page.evaluate(async()=>{
      await document.fonts.ready;
      for(const img of document.querySelectorAll<HTMLImageElement>(".welcome-hero img, [aria-label='Selected photos'] img")) await img.decode();
      await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    });
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1),`${name} ${viewport.width} overflow`);
    await page.screenshot({path:`${folder}/${name}.png`});
    await page.screenshot({path:`${folder}/${name}-full.png`,fullPage:true});
    await writeFile(`${folder}/${name}.json`,JSON.stringify({viewport,route:new URL(page.url()).pathname+new URL(page.url()).search,role:"owner",input:"real browser"}));
    await checkScreenAccessibility(page,`${folder}/${name}-axe.json`);
  }
  await page.setViewportSize({width:1440,height:900});
}
async function until<T>(read: () => Promise<T>, accepts: (value: T) => boolean, message: string) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (accepts(value)) return value;
    await delay(500);
  }
  throw new Error(message);
}

async function run() {
  assert.ok(["/seven_v2_e2e","/seven_v23_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use an isolated ingestion database");
  const owner = randomUUID(), token = randomUUID(), reference = randomUUID();
  await mkdir(evidence, { recursive: true });
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES ($1::uuid,'v22-fixture',$1::uuid::text,'Photo fixture',true,'Australia/Sydney')", [owner]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner, "Photo fixture", owner + "@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval \'3 hours\',now(),now())', [owner, token]);
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
      VALUES ($1,$2,$3,$4,100,'Previously verified museum photo',2400,1800,'ready')`,
    [reference, owner, createHash("sha256").update(reference).digest("hex"), "fixture-reference/" + reference]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES ($1,2,$2,'{}')`, [reference,
      { "ExifIFD:DateTimeOriginal": "2025:01:01 10:00:00", "Composite:GPSLatitude": -37.8, "Composite:GPSLongitude": 145 }]);
  });
  // Synthetic self-hosted pricing exercises approval and the real usage report.
  // No external inference request or actual charge is made by this fixture.
  await saveAssessmentPrice(owner, { currency: "AUD", inputRate: 0.5, outputRate: 1.5 });
  await changePhotoPlacement(owner, null, { op: "namePlace", place: { label: "Museum", point: { latitude: -37.8, longitude: 145 } }, request: randomUUID(), assets: [reference] });
  const source = `${evidence}/${owner}`;
  await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", source, "4", "--high-res"]);
  const browser = await chromium.launch();
  let intent: string;
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, timezoneId: "Australia/Sydney" });
    await authenticate(context, token);
    await context.tracing.start({screenshots:true,snapshots:true,sources:false});
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.goto("/");
    const firstRun=page.getByRole("link",{name:"Add my photos",exact:true});
    await firstRun.waitFor();
    await intakeCapture(page,"01-welcome");
    if(await firstRun.count())await firstRun.click();else await page.getByRole("link", { name: "Make a book", exact: true }).click();
    await page.waitForURL(/\/photos\?make=1&intent=/);
    intent = new URL(page.url()).searchParams.get("intent")!;
    await page.getByRole("heading",{name:"Choose your photos",exact:true}).waitFor();
    await intakeCapture(page,"02-source-chooser");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1 AND NOT library_import",[owner])).rows[0].n,0);
    const canceledPicker=page.waitForEvent("filechooser");
    await page.locator("#photo-sources").getByRole("button",{name:"Photos",exact:true}).click();
    await (await canceledPicker).setFiles([]);
    await page.getByRole("heading",{name:"Choose your photos",exact:true}).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForURL(url=>url.pathname==="/");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1 AND NOT library_import",[owner])).rows[0].n,0);
    await page.getByRole("link",{name:"Add my photos",exact:true}).click();
    await page.waitForURL(/\/photos\?make=1&intent=/);
    intent = new URL(page.url()).searchParams.get("intent")!;
    let releaseTransfer!:()=>void;
    const transferGate=new Promise<void>(resolve=>{releaseTransfer=resolve;});
    await page.route("**/api/uploads/**",async route=>{if(route.request().method()==="PATCH")await transferGate;await route.continue();});
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#photo-sources").getByRole("button", { name: "Photos", exact: true }).click();
    await (await chooser).setFiles(Array.from({ length: 4 }, (_, i) => `${source}/photo-${i}.jpg`));
    try {
      await page.getByRole("heading",{name:"Adding your photos",exact:true}).waitFor();
      await page.getByRole("progressbar",{name:"Upload progress",exact:true}).waitFor();
      await page.waitForFunction(()=>{
        const previews=[...document.querySelectorAll<HTMLImageElement>("[aria-label='Selected photos'] img")];
        return previews.length===4&&previews.every(image=>image.complete&&image.naturalWidth>0&&image.naturalHeight>0&&Math.max(image.naturalWidth,image.naturalHeight)<=192);
      });
      await intakeCapture(page,"03-actual-transfer");
    } finally { releaseTransfer(); }
    const approve = page.getByRole("button", { name: "Approve processing", exact: true });
    await approve.waitFor({ timeout: 180_000 });
    const receipt = page.getByRole("region", { name: "Upload receipt" });
    assert.match(await receipt.innerText(), /4 to process/);
    const {rows:staged}=await pool.query<{id:string}>(`SELECT u.id FROM upload_session u JOIN import_batch b ON b.id=u.batch WHERE b.owner=$1 AND b.book_intent=$2 AND u.state='staged' ORDER BY u.id`,[owner,intent]);
    assert.equal(staged.length,4,"The reload preview must come from the four staged original files before approval");
    const previewResponses = new Map<string,{mime:string;cache:string}>();
    page.on("response", response => {
      const url=new URL(response.url());
      if(!url.pathname.endsWith("/photos/previews")||!response.ok())return;
      previewResponses.set(url.searchParams.get("upload")??"",{mime:response.headers()["content-type"]??"",cache:response.headers()["cache-control"]??""});
    });
    await page.reload();await approve.waitFor();
    assert.equal(await page.locator("#photo-sources").count(),0,"A resumed approval does not open source intake over the quote");
    await page.getByRole("heading",{name:"Ready to make your book?",level:1,exact:true}).waitFor();
    await page.waitForFunction(()=>{
      const previews=[...document.querySelectorAll<HTMLImageElement>("[aria-label='Selected photos'] img")];
      return previews.length===4&&previews.every(image=>image.complete&&image.naturalWidth>0&&image.naturalHeight>0&&Math.max(image.naturalWidth,image.naturalHeight)<=192);
    });
    assert.deepEqual([...previewResponses.keys()].sort(),staged.map(row=>row.id).sort());
    for(const response of previewResponses.values()){assert.match(response.mime,/^image\/jpeg/u);assert.match(response.cache,/no-store/u);}
    assert.match(await receipt.innerText(),/4 to process/);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM import_approval a JOIN import_batch b ON b.id=a.batch WHERE b.owner=$1 AND b.book_intent=$2",[owner,intent])).rows[0].n,0);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,0);
    await intakeCapture(page,"04-actual-approval");
    await page.screenshot({ path: `${evidence}/approval.png`, fullPage: true });
    await approve.click();
    await until(async () => (await pool.query<{ count: number }>(`SELECT count(*)::int FROM import_approval a JOIN import_batch b ON b.id=a.batch WHERE b.owner=$1 AND b.book_intent=$2`, [owner, intent])).rows[0].count,
      (count) => count === 1, "Approval was not durably recorded");
    await approve.waitFor({state:"hidden"});
    await receipt.getByText(/Processing photos|Checking photos|Your book is ready to explore|Making your book/).first().waitFor();
    await page.getByText(/saved transfers/).waitFor({state:"hidden"});
    await intakeCapture(page,"05-actual-background-handoff");
    await context.tracing.stop({path:`${evidence}/intake/real-transfer-approval-handoff.zip`});
  } finally { await browser.close(); }
  // Only deterministic observations are injected at the vision result boundary.
  // The transfer, approval, preparation, worker, placement and PDF paths are real.
  const assets = await until(async () => (await pool.query<{ id: string; name: string; sha256: string }>(`SELECT a.id,a.name,a.sha256 FROM asset a
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$3 WHERE a.owner=$1 AND a.id<>$2 AND a.state='ready' ORDER BY a.name`, [owner, reference, lock.preprocessingVersion])).rows,
    (rows) => rows.length === 4, "Four prepared originals did not arrive after the browser closed");
  for (const [i, asset] of assets.entries()) assert.equal(asset.sha256, createHash("sha256").update(await readFile(`${source}/photo-${i}.jpg`)).digest("hex"));
  const project = await until(async () => (await pool.query<{ project: string }>("SELECT project FROM book_import_intent WHERE owner=$1 AND request_key=$2", [owner, intent])).rows[0]?.project,
    Boolean, "The closed-browser import intent did not create a book");
  await transaction(async (tx) => {
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$5
        ON CONFLICT DO NOTHING`, [asset.id, rubric, editorialVersion, { ...(index === 2 ? {} : { venueText: "Museum" }), score: 82 }, lock.preprocessingVersion]);
      await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
        SELECT asset,$2,$3,checksum,$4::vector FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$3
        ON CONFLICT DO NOTHING`, [asset.id, embeddingSpace, lock.preprocessingVersion, JSON.stringify(Array.from({ length: 768 }, (_, dimension) => Number(dimension === index)))]);
      await recordAssessment(tx, asset.id, owner, false, { prompt_tokens: 2000, completion_tokens: 400 }, true, null, 0);
      await schedulePlaceEvidence(tx, owner, [asset.id]);
    }
  });
  const board = await until(() => readBoard(owner, project), (value) => value.memories.length === 2 && value.tray.length === 1,
    "Background placement did not converge");
  assert.equal(board.memories.flatMap(({ photos }) => photos).length, 3);
  const proof = (await readBook(owner, project))!;
  assert.equal(proof.blocked, false);
  assert.equal(proof.manual, false);
  assert.deepEqual(proof.issues, []);
  assert.deepEqual(proof.warnings, []);
  const { rows: [usage] } = await pool.query<{ count: number; cost: number }>(`SELECT count(*)::int AS count,coalesce(sum(estimated_cost),0)::float8 AS cost
    FROM photo_assessment_usage WHERE owner=$1`, [owner]);
  assert.equal(usage.count, 4);
  assert.ok(usage.cost > 0);
  const returning = await chromium.launch();
  try {
    const context = await returning.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await authenticate(context, token);
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.goto(`/photos?make=1&intent=${intent}#add-photos`);
    await page.getByRole("region", { name: "Upload receipt" }).getByRole("link", { name: "View book", exact: true }).click();
    await page.locator("#book-pages").waitFor();
    const review = page.getByRole("checkbox", { name: /reviewed the preview/ });
    assert.equal(await review.count(), 0, "The ordinary high-quality fixture should export without a review step");
    await page.getByRole("button", { name: "Export book", exact: true }).click();
    const downloadLink = page.getByRole("link", { name: "Download PDF", exact: true });
    try {
      await downloadLink.waitFor({ timeout: 180_000 });
    } catch (error) {
      await page.screenshot({ path: `${evidence}/download-failure.png`, fullPage: true });
      const snapshot = await readBook(owner, project);
      console.error("Export did not become visible", snapshot?.exports.map(({id,state,issue})=>({id,state,issue})));
      throw error;
    }
    assert.equal(new URL(page.url()).searchParams.get("download"),"1");
    await page.getByText("Ready to download",{exact:true}).waitFor();
    assert.equal(await page.locator("#book-pages").isVisible(),false);
    await page.screenshot({ path: `${evidence}/download.png`, fullPage: true });
    const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.click()]);
    await download.saveAs(`${evidence}/initial.pdf`);
    const job = (await readBook(owner, project))!.exports.find((item) => item.previewHash === proof.previewHash);
    assert.ok(job?.state === "done");
    const result = { owner, token, project, intent, job: job.id, assets: assets.map(({ id }) => id), previewHash: proof.previewHash, size: proof.book.size };
    await writeFile(`${evidence}/fixture.json`, JSON.stringify(result));
    console.log(JSON.stringify({ project, intent, job: job.id, assets: assets.length, placed: 3, visits: 2, downloaded: `${evidence}/initial.pdf`, assessment: "deterministic evidence boundary" }));
  } finally { await returning.close(); }
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
