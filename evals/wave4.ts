import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import archiver from "archiver";
import Stripe from "stripe";
import { chromium, firefox, webkit, type Page } from "playwright";
import { pool, transaction } from "../packages/db";
import { getCreditBalance, grantCredit, lockBilling, readCreditHistory, reserveCredit, settleCredit } from "../packages/domain/credits";
import { checkAccountInactivity } from "../packages/domain/account-lifecycle";
import { markNotificationsRead, notify, readNotifications } from "../packages/domain/notifications";
import { InvalidPhotoArchive, scanPhotoArchive } from "../packages/domain/photo-archive";
import { runIngestionTask } from "../packages/domain/photo-ingestion";
import { readActivity } from "../packages/domain/activity";
import { refreshAutomaticPicks } from "../packages/domain/memories";
import { readBook } from "../packages/domain/books";
import { editBoard } from "../packages/domain/board";
import { createProject } from "../packages/domain/projects";
import { admitPhotoAnalysis } from "../packages/domain/hosted-processing";
import { lock } from "../packages/ai";
import { editorialVersion, rubric } from "../packages/ai/editorial";
import { storagePath } from "../packages/storage";
import type { IngestionTask } from "../packages/domain/task-state";
import { authenticate, origin } from "./wave31-fixture";

const directory = ".local/wave4-feedback-evidence";
const day = (days: number) => new Date(Date.now() + days * 86_400_000);

async function fixture() {
  const subject = randomUUID();
  const token = randomUUID().replaceAll("-", "");
  return transaction(async (tx) => {
    const email = subject + "@example.invalid";
    const { rows: [user] } = await tx.query<{ id: string }>(`INSERT INTO app_profile
      (issuer,subject,display_name,verified_email,timezone,onboarded) VALUES ('wave4-fixture',$1,'Morgan Fixture',$2,'Australia/Sydney',true) RETURNING id`,
    [subject, email]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,true,NULL,now(),now())', [user.id, "Morgan Fixture", email]);
    await tx.query("INSERT INTO session VALUES ($1,$2,$3,now()+interval '1 hour',NULL,NULL,now(),now())", [randomUUID(), token, user.id]);
    return { id: user.id, token };
  });
}

async function ledger(owner: string) {
  assert.equal((await getCreditBalance(owner)).available, 0);
  assert.equal(await transaction((tx) => reserveCredit(tx, owner)), null);
  await transaction(async (tx) => {
    await lockBilling(tx, owner);
    assert.equal(await grantCredit(tx, owner, "pack", "local-pack", 50, day(0), null), true);
    assert.equal(await grantCredit(tx, owner, "pack", "local-pack", 50, day(0), null), false);
  });
  const reserved = (await Promise.all(Array.from({ length: 51 }, () => transaction((tx) => reserveCredit(tx, owner)))))
    .filter((item): item is string => item !== null);
  assert.equal(reserved.length, 50);
  assert.equal((await getCreditBalance(owner)).available, 0);
  await Promise.all(reserved.map((request, index) => transaction((tx) =>
    settleCredit(tx, owner, request, index !== 0, new Date(), { id: randomUUID(), name: "Our Melbourne holiday.jpg" }))));
  await transaction((tx) => settleCredit(tx, owner, reserved[0], true));
  const balance = await getCreditBalance(owner);
  assert.equal(balance.available, 1);
  assert.equal(balance.reserved, 0);
  const history = await readCreditHistory(owner);
  assert.equal(history.entries.filter((item) => item.action === "consume" && item.photo_name === "Our Melbourne holiday.jpg").length, 49);
  assert.ok(await transaction((tx) => reserveCredit(tx, owner, day(400))));
  const { rows: [count] } = await pool.query("SELECT count(*)::int FROM credit_lot WHERE owner=$1 AND kind IN ('free','plus')", [owner]);
  assert.equal(count.count, 0);
}

async function stripeEvents(owner: string) {
  process.env.STRIPE_MODE = "test";
  process.env.STRIPE_ACCOUNT_ID = "acct_wave4fixture";
  process.env.STRIPE_SECRET_KEY = "sk_test_fixture_only";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_fixture_only";
  const stripe = await import("../packages/domain/stripe-billing");
  const api = new Stripe(process.env.STRIPE_SECRET_KEY);
  const price = "price_credits_100_fixture";
  const customer = "cus_" + randomUUID().replaceAll("-", "");
  const order = randomUUID();
  const intent = "pi_" + randomUUID();
  const sessionId = "cs_test_" + randomUUID();
  const charge = "ch_" + randomUUID();
  let refunded = 0;
  const session = { id: sessionId, customer, status: "complete", livemode: false, mode: "payment", currency: "aud",
    payment_status: "unpaid", amount_total: 1500, created: Math.floor(Date.now() / 1000), metadata: { order },
    payment_intent: intent, client_reference_id: order };
  const item = { price: { id: price, currency: "aud" }, quantity: 1, amount_subtotal: 1500 };
  const currentCharge = () => ({ id: charge, customer, payment_intent: intent, livemode: false, currency: "aud", paid: true,
    amount: 1500, amount_refunded: refunded, refunded: refunded === 1500 });
  const fake = { checkout: { sessions: { retrieve: async () => session, listLineItems: async () => ({ data: [item] }) } },
    charges: { retrieve: async () => currentCharge() },
    paymentIntents: { retrieve: async () => ({ status: "succeeded", latest_charge: currentCharge() }) } } as unknown as Stripe;
  await transaction(async (tx) => {
    await lockBilling(tx, owner);
    await tx.query("UPDATE billing_account SET stripe_customer=$2 WHERE owner=$1", [owner, customer]);
    await tx.query("INSERT INTO plan_catalog_version(price_id,livemode,kind,currency,amount,credits) VALUES ($1,false,'pack','aud',1500,100) ON CONFLICT DO NOTHING", [price]);
    await tx.query("INSERT INTO purchase_order(id,owner,price_id,kind) VALUES ($1,$2,$3,'pack')", [order, owner, price]);
  });
  function signed(type: string, object: string, livemode = false) {
    const payload = JSON.stringify({ id: "evt_" + randomUUID(), type, api_version: Stripe.API_VERSION, livemode,
      data: { object: { id: object, livemode } } });
    const signature = api.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! });
    return { payload: Buffer.from(payload), signature };
  }
  const a = signed("checkout.session.completed", sessionId);
  await assert.rejects(stripe.acceptStripeWebhook(a.payload, "wrong"));
  const wrong = signed("checkout.session.completed", sessionId, true);
  await assert.rejects(stripe.acceptStripeWebhook(wrong.payload, wrong.signature), stripe.StripeMismatch);
  await stripe.acceptStripeWebhook(a.payload, a.signature);
  await stripe.processStripeInbox(fake);
  assert.equal((await getCreditBalance(owner)).available, 0);
  session.payment_status = "paid";
  const b = signed("checkout.session.async_payment_succeeded", sessionId);
  const c = signed("checkout.session.completed", sessionId);
  for (const event of [b, b, c]) await stripe.acceptStripeWebhook(event.payload, event.signature);
  await stripe.processStripeInbox(fake);
  await stripe.processStripeInbox(fake);
  assert.equal((await getCreditBalance(owner)).available, 100);
  assert.equal((await readNotifications(owner)).filter((item) => item.title === "Payment received").length, 1);
  refunded = 750;
  const refund = signed("charge.refunded", charge);
  await stripe.acceptStripeWebhook(refund.payload, refund.signature);
  await stripe.processStripeInbox(fake);
  assert.equal((await getCreditBalance(owner)).available, 50);
  const pending = await transaction((tx) => reserveCredit(tx, owner));
  assert.ok(pending);
  refunded = 1500;
  const full = signed("charge.refunded", charge);
  await stripe.acceptStripeWebhook(full.payload, full.signature);
  await stripe.processStripeInbox(fake);
  await transaction((tx) => settleCredit(tx, owner, pending, false));
  const repeat = signed("charge.refunded", charge);
  await stripe.acceptStripeWebhook(repeat.payload, repeat.signature);
  await stripe.processStripeInbox(fake);
  assert.equal((await getCreditBalance(owner)).available, 0);
  assert.equal((await getCreditBalance(owner)).frozen, false);
  // Keep a separate purchased balance for the inactive-account protection check.
  await transaction((tx) => grantCredit(tx, owner, "pack", "dormancy-fixture", 3, day(0), null));
}

async function archiveFiles() {
  const good = directory + "/fixture.zip";
  const output = createWriteStream(good);
  const archive = archiver("zip", { store: true });
  const ended = finished(output);
  archive.pipe(output);
  const photo = await readFile(".local/wave31-fixtures/scene-1-thumb.jpg");
  archive.append(photo, { name: "AA/example.jpg" });
  archive.append(photo, { name: "BB/example.jpg" });
  archive.append("do not import", { name: "AA/readme.txt" });
  await archive.finalize();
  await ended;
  const extracted = directory + "/extracted-" + randomUUID();
  assert.deepEqual(await scanPhotoArchive(good, async (file) => {
    assert.match(file.relative, /^(AA|BB)\/example\.jpg$/u);
    await file.extract(extracted + file.relative.slice(0, 2));
  }, AbortSignal.timeout(10_000)), { skipped: 1, products: [], photos: 2 });
  assert.deepEqual(await readFile(extracted + "AA"), photo);
  const corrupt = directory + "/unsafe.zip";
  const bytes = await readFile(good);
  let index = 0;
  while ((index = bytes.indexOf("AA/", index)) >= 0) { bytes.write("../", index); index += 3; }
  await writeFile(corrupt, bytes);
  await assert.rejects(scanPhotoArchive(corrupt, async () => assert.fail("Unsafe archives must not extract"), AbortSignal.timeout(10_000)), InvalidPhotoArchive);
}

async function tusArchive(page: import("playwright").Page, owner: string) {
  await page.goto(origin + "/photos");
  await page.getByRole("heading", { name: "All photos", exact: true }).waitFor();
  await page.getByRole("button", { name: "Add photos", exact: true }).click();
  await page.getByRole("link", { name: "0 available", exact: true }).waitFor();
  await page.getByRole("button", { name: "Photos", exact: true }).waitFor();
  await page.getByRole("button", { name: "Folder", exact: true }).waitFor();
  await page.getByRole("button", { name: "Google Photos", exact: true }).waitFor();
  await page.screenshot({ path: directory + "/import-sources.png", fullPage: true });
  assert.equal((await page.request.get(origin + "/imports/google")).status(), 404);
  const { rows: [library] } = await pool.query("SELECT id FROM project WHERE owner=$1 AND library_import", [owner]);
  const bytes = await readFile(directory + "/fixture.zip");
  const batch = randomUUID();
  const metadata = [`name ${Buffer.from("fixture.zip").toString("base64")}`, `batch ${Buffer.from(batch).toString("base64")}`].join(",");
  const base = origin + "/api/uploads/" + library.id;
  const creation = await page.request.post(base, { headers: { Origin: origin, "Tus-Resumable": "1.0.0",
    "Upload-Length": String(bytes.length), "Upload-Metadata": metadata } });
  assert.equal(creation.status(), 201, await creation.text());
  const path = new URL(creation.headers().location, origin);
  const patched = await page.request.patch(path.href, { headers: { Origin: origin, "Tus-Resumable": "1.0.0",
    "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream" }, data: bytes });
  assert.equal(patched.status(), 204, await patched.text());
  const upload = path.pathname.split("/").at(-1);
  for (let i = 0; i < 3; i++) {
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),attempt=1
      WHERE id=(SELECT id FROM processing_task WHERE owner=$1 AND kind='complete' AND state='pending'
        AND (input_key=$2 OR input_key IN (SELECT upload::text FROM archive_import_entry WHERE archive=$2::uuid))
        ORDER BY input_key LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [owner, upload]);
    assert.ok(task, "Expected ZIP or member to enter the existing processing task queue");
    await runIngestionTask(task);
  }
  const { rows: [outcome] } = await pool.query(`SELECT
    (SELECT count(*)::int FROM asset WHERE owner=$1) AS assets,
    (SELECT count(*)::int FROM imported_photo_name n JOIN asset a ON a.id=n.asset WHERE a.owner=$1) AS names,
    (SELECT count(*)::int FROM processing_task WHERE owner=$1 AND kind='prepare' AND state='pending') AS jobs`, [owner]);
  assert.deepEqual(outcome, { assets: 1, names: 2, jobs: 1 });
  assert.equal((await getCreditBalance(owner)).available, 0);
  if (process.env.IMAGE_SERVICE_URL) {
    const { rows: [task] } = await pool.query<IngestionTask>("UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),attempt=1 WHERE owner=$1 AND kind='prepare' AND state='pending' RETURNING *", [owner]);
    await runIngestionTask(task);
    const { rows: [asset] } = await pool.query("SELECT a.state,a.original_key,(SELECT count(*)::int FROM asset_derivative d WHERE d.asset=a.id AND d.purpose='thumb') AS thumbs FROM asset a WHERE a.owner=$1", [owner]);
    assert.equal(asset.state, "ready");
    assert.equal(asset.thumbs, 1);
    assert.ok((await readFile(storagePath(asset.original_key))).length > 0);
    assert.equal((await readActivity(owner)).some((item) => item.status === "Waiting for credits"), true);
    const downloaded = await page.request.get(origin + "/api/account/data?photos=1");
    assert.equal(downloaded.status(), 200);
    const zip = await downloaded.body();
    assert.equal(zip.subarray(0, 2).toString(), "PK");
    assert.ok(zip.includes(Buffer.from("7book-account.json")) && zip.includes(Buffer.from("example.jpg")));
    const batchCancel = await page.request.post(origin + "/api/activity", {
      headers: { Origin: origin }, data: { project: library.id, batch },
    });
    assert.equal(batchCancel.status(), 200, await batchCancel.text());
    assert.deepEqual(await batchCancel.json(), { canceled: true });
    assert.equal((await readActivity(owner)).some((item) => item.status === "Waiting for credits"), false);
    const blocked = await page.request.post(base, { headers: { Origin: origin, "Tus-Resumable": "1.0.0",
      "Upload-Length": String(bytes.length), "Upload-Metadata": metadata } });
    assert.equal(blocked.status(), 404, await blocked.text());
  }
}

async function creativeBook(page: Page, owner: string, other: string) {
  const project = randomUUID(), memory = randomUUID();
  const ids = Array.from({ length: 10 }, () => randomUUID());
  const folder = "wave4-feedback/" + project;
  await mkdir(storagePath(folder), { recursive: true });
  await Promise.all(["", "-thumb"].map((suffix) => copyFile(`.local/wave31-fixtures/scene-1${suffix}.jpg`,
    storagePath(`${folder}/photo${suffix}.jpg`))));
  await transaction(async (tx) => {
    await tx.query("INSERT INTO project(id,owner,title) VALUES ($1,$2,'Melbourne in winter')", [project, owner]);
    await tx.query(`INSERT INTO memory(id,project,position,title,description,location,location_confirmed)
      VALUES ($1,$2,1,'Winter by the bay','We walked along the beach at sunset.','Melbourne',true)`, [memory, project]);
    for (const [index, asset] of ids.entries()) {
      const checksum = asset.replaceAll("-", "").repeat(2);
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,mime,state)
        VALUES ($1,$2,$3,$4,1000,$5,4032,3024,'image/jpeg','ready')`,
      [asset, owner, checksum, folder + "/photo.jpg", `Melbourne ${index + 1}.jpg`]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)", [project, owner, asset]);
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES ($1,2,$2,'{}')`, [asset,
        { "ExifIFD:DateTimeOriginal": `2025:06:0${1 + index % 3} 18:09:00`, "Composite:GPSLatitude": -37.81, "Composite:GPSLongitude": 144.96 }]);
      for (const purpose of ["thumb", "analysis"]) await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        VALUES ($1,$2,$3,$4,320,240,$5)`, [asset, purpose, lock.preprocessingVersion, folder + "/photo-thumb.jpg", checksum]);
      if (index !== 9) {
        await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'confirmed',$3)`, [memory, project, asset]);
        await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES ($1,$2,$3,$4,$5,5)`,
          [asset, rubric, editorialVersion, checksum, { score: 95 - index, observation: "Beach at sunset." }]);
      }
      if (index < 3) for (const stage of ["vision", "embedding"]) await tx.query(`INSERT INTO processing_task(kind,input_key,payload,state,finished_at)
        VALUES ($1,$2,$3,'done',now())`, [stage, "feedback:" + asset, { asset }]);
    }
    await lockBilling(tx, owner);
    await grantCredit(tx, owner, "pack", "feedback-fixture", 5, new Date(), null);
    const spent = await reserveCredit(tx, owner);
    await settleCredit(tx, owner, spent!, true, new Date(), { id: randomUUID(), name: "Archived Melbourne.jpg" });
    await admitPhotoAnalysis(tx, owner, ids[9], ids[9].replaceAll("-", "").repeat(2));
    await tx.query("UPDATE processing_task SET accepted_generation=generation WHERE payload->>'asset'=$1 AND state='pending'", [ids[9]]);
  });
  await refreshAutomaticPicks();
  const initial = await readBook(owner, project);
  assert.equal(initial?.stories[0].photos.length, 7);
  assert.equal(initial?.stories[0].hero, ids[0]);
  assert.equal(initial?.cover?.id, ids[0]);
  const move = await editBoard(owner, project, { op: "move", revision: initial!.book.revision,
    request: randomUUID(), from: memory, assets: [ids[0]], target: { kind: "tray" } }) as { change: string };
  await refreshAutomaticPicks();
  assert.equal((await readBook(owner, project))?.stories[0].hero, ids[1]);
  await editBoard(owner, project, { op: "undo", change: move.change });
  await refreshAutomaticPicks();
  assert.equal((await readBook(owner, project))?.stories[0].hero, ids[0]);
  assert.ok((await readActivity(owner)).find((item) => item.asset === ids[9] && item.estimate)?.estimate?.perMinute);
  assert.equal((await readActivity(other)).some((item) => item.asset === ids[9]), false);

  const path = origin + "/projects/" + project;
  await page.goto(path);
  await page.getByRole("heading", { name: "Melbourne in winter" }).waitFor();
  assert.equal(await page.getByText("Photo timezone", { exact: true }).count(), 0);
  const groups = page.locator("[data-gallery-group]");
  assert.equal(await groups.count(), 3);
  await groups.first().getByRole("checkbox").click();
  await groups.last().getByRole("checkbox").click({ modifiers: ["Shift"] });
  await page.getByText("10 selected", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.locator(`[data-gallery-photo="${ids[0]}"] .tile-image`).click();
  const lightbox = page.getByRole("dialog", { name: "Photo viewer" });
  await lightbox.getByText("95/100", { exact: true }).waitFor();
  const fullImage = lightbox.locator(".full-photo:not(.loading)");
  await fullImage.waitFor();
  assert.equal(await fullImage.evaluate((image: HTMLImageElement) => image.naturalWidth), 4032);
  await lightbox.getByRole("button", { name: "What do you remember about this photo?" }).click();
  const note = lightbox.getByRole("textbox", { name: "What do you remember?" });
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/library") && response.request().method() === "POST");
  await note.fill("This was the first evening on the bay.");
  assert.equal((await saved).status(), 200);
  await page.screenshot({ path: directory + "/assessment-note.png" });
  await page.reload();
  await page.locator(`[data-gallery-photo="${ids[0]}"] .tile-image`).click();
  await lightbox.getByRole("button", { name: "What do you remember about this photo?" }).click();
  await note.waitFor();
  assert.equal(await note.inputValue(), "This was the first evening on the bay.");
  await note.press("Escape");
  await lightbox.locator(".photo-note").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await lightbox.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: /Activity/ }).click();
  const activity = page.getByRole("complementary", { name: "Activity" });
  await activity.getByText(/photos\/min across 7book/u).waitFor();
  await activity.getByRole("button", { name: "Cancel processing for Melbourne 10.jpg" }).click();
  await page.getByText("Cancellation requested.", { exact: true }).waitFor();
  assert.equal((await getCreditBalance(owner)).reserved, 0);
  assert.equal((await getCreditBalance(owner)).available, 4);
  await activity.getByRole("button", { name: "Close activity", exact: true }).click();

  await page.goto(path + "?view=book");
  await page.getByRole("heading", { name: "Book pages", exact: true }).waitFor();
  const cover = page.getByRole("checkbox", { name: "Include cover page" });
  const closing = page.getByRole("checkbox", { name: "Include closing page" });
  await cover.uncheck();
  await page.getByText("Pages 1–2 of 3", { exact: true }).waitFor();
  await closing.uncheck();
  await page.getByText("Pages 1–2 of 2", { exact: true }).waitFor();
  await page.reload();
  assert.equal(await cover.isChecked(), false);
  assert.equal(await closing.isChecked(), false);
  assert.equal(await page.locator('.book-spread image[href$="/full"]').count(), 7);
  if (process.env.VERIFY_WAVE4_RENDERER === "1") {
    await page.getByLabel("I’ve reviewed the preview and want to export it as shown.").check();
    await page.getByRole("button", { name: "Export book & pages" }).click();
    const pdf = page.getByRole("link", { name: "Book PDF", exact: true });
    await pdf.waitFor({ timeout: 180_000 });
    const file = await page.request.get(origin + await pdf.getAttribute("href"));
    assert.equal(file.status(), 200);
    const bytes = await file.body();
    assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
    await writeFile(directory + "/no-cover-no-closing.pdf", bytes);
  }
  await cover.check();
  await page.getByText("Page 1 of 3", { exact: true }).waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const bookSurface = page.locator(".book-spread");
  await bookSurface.scrollIntoViewIfNeeded();
  const box = (await bookSurface.boundingBox())!;
  const y = box.y + box.height / 2;
  const startX = box.x + box.width * .72;
  assert.ok(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".book-spread") != null, { x: startX, y }));
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .3, y, { steps: 10 });
  const progress = Number(await page.locator("[data-page-turn]").getAttribute("data-page-turn"));
  assert.ok(progress > .3 && progress < 1);
  const during = (await page.locator(".book-spread").boundingBox())!;
  assert.ok(Math.abs(box.width - during.width) < 1 && Math.abs(box.height - during.height) < 1);
  await page.screenshot({ path: directory + "/book-turn-active.png" });
  await page.mouse.up();
  await page.getByText("Pages 2–3 of 3", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Enlarge preview" }).click();
  const enlarged = page.getByRole("dialog", { name: "Enlarged book preview" });
  await enlarged.waitFor();
  await enlarged.getByRole("button", { name: "Previous" }).focus();
  await page.keyboard.press("Enter");
  await enlarged.getByText("Page 1 of 3", { exact: true }).waitFor();
  await page.screenshot({ path: directory + "/book-enlarged.png" });
  await enlarged.getByRole("link", { name: "Minimise preview" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path + "?view=book&page=2");
    await page.getByText("Pages 2–3 of 3", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    const launcher = await page.locator(".activity-trigger").boundingBox();
    const editMemory = await page.getByRole("link", { name: "Edit memory", exact: true }).boundingBox();
    if (launcher && editMemory) assert.ok(
      launcher.x + launcher.width <= editMemory.x || editMemory.x + editMemory.width <= launcher.x ||
      launcher.y + launcher.height <= editMemory.y || editMemory.y + editMemory.height <= launcher.y,
    `Activity intersects Edit memory at ${width}px`);
    await page.screenshot({ path: `${directory}/preview-${width}.png` });
    await page.goto(path);
    assert.equal(await page.locator("[data-gallery-photo]").count(), 10);
    assert.equal(await page.evaluate(() => {
      const tiles = [...document.querySelectorAll("[data-gallery-photo]")].map((tile) => tile.getBoundingClientRect());
      const headings = [...document.querySelectorAll("[data-gallery-group] :is(h2,h3)")].map((heading) => heading.getBoundingClientRect());
      return document.documentElement.scrollWidth <= innerWidth + 1 && tiles.every((tile, index) =>
        ![...headings, ...tiles.slice(index + 1)].some((other) =>
          Math.min(tile.right, other.right) - Math.max(tile.left, other.left) > 1
          && Math.min(tile.bottom, other.bottom) - Math.max(tile.top, other.top) > 1));
    }), true, `Gallery geometry at ${width}px`);
  }
  await page.goto(origin + "/billing");
  await page.getByText("Archived Melbourne.jpg", { exact: true }).waitFor();
  assert.equal(await page.getByText("Monthly reset", { exact: true }).count(), 0);
  const emptyProject = await createProject(owner, { title: "Waiting for photos" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(origin + "/projects/" + emptyProject + "?view=book");
  await page.getByText("Page 1 of 2", { exact: true }).waitFor();
  const emptySurface = page.locator(".book-spread");
  await emptySurface.scrollIntoViewIfNeeded();
  const closed = (await emptySurface.boundingBox())!;
  await page.mouse.move(closed.x + closed.width * .72, closed.y + closed.height / 2);
  await page.mouse.down();
  await page.mouse.move(closed.x + closed.width * .34, closed.y + closed.height / 2, { steps: 8 });
  await page.waitForFunction(() => Number(document.querySelector("[data-page-turn]")?.getAttribute("data-page-turn")) > .3);
  assert.deepEqual(await emptySurface.boundingBox(), closed);
  await page.mouse.up();
  await page.getByText("Page 2 of 2", { exact: true }).waitFor();
  if (process.env.VERIFY_WAVE4_AXE === "1") {
    const source = await readFile(".local/wave4-axe.js", "utf8");
    const scans = [];
    for (const route of [path + "?view=book", path, origin + "/billing"]) {
      await page.goto(route);
      if (route === path) await page.locator(".tile-image").first().click();
      await page.addScriptTag({ content: source });
      const result = await page.evaluate(async () => {
        const answer = await (window as any).axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
        return { passes: answer.passes.length, violations: answer.violations.map(({ id, impact, nodes }: any) =>
          ({ id, impact, nodes: nodes.map((node: any) => node.target) })) };
      });
      scans.push({ route: route === path ? "photo lightbox" : route.endsWith("billing") ? "billing" : "book", ...result });
    }
    await writeFile(directory + "/accessibility.json", JSON.stringify(scans, null, 2));
    console.log("WCAG accessibility scans saved for the book, photo lightbox, and billing.");
  }
  return path;
}

async function previewInputs(path: string, token: string) {
  const results = await Promise.allSettled([firefox, webkit].map(async (engine) => {
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
      await authenticate(context, token);
      const page = await context.newPage();
      await page.goto(path + "?view=book");
      const next = page.getByRole("button", { name: "Next →", exact: true });
      await next.focus();
      await page.keyboard.press("Enter");
      await page.getByText("Pages 2–3 of 3", { exact: true }).waitFor();
      assert.equal(await next.evaluate((button) => document.activeElement === button), true);
      assert.equal(await page.locator("[data-page-turn]").count(), 0);
      const enlarge = page.getByRole("link", { name: "Enlarge preview" });
      await enlarge.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("dialog", { name: "Enlarged book preview" }).waitFor();
      await page.keyboard.press("Escape");
      await enlarge.waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Enlarge preview");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
      console.log(engine.name() + " keyboard and reduced-motion preview passed");
    } finally { await browser.close(); }
  }));
  for (const result of results) if (result.status === "rejected") throw result.reason;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
    await authenticate(context, token);
    const page = await context.newPage();
    await page.goto(path + "?view=book");
    const book = page.locator(".book-spread");
    const box = (await book.boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const y = Math.round(box.y + box.height / 2);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", fraction: number) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: type === "touchEnd" ? [] : [{ x: Math.round(box.x + box.width * fraction), y, id: 1 }],
    });
    await touch("touchStart", .72);
    for (const fraction of [.65, .58, .48, .35]) await touch("touchMove", fraction);
    await page.waitForFunction(() => Number(document.querySelector("[data-page-turn]")?.getAttribute("data-page-turn")) > 0.3);
    await page.screenshot({ path: directory + "/book-touch-active.png" });
    await touch("touchEnd", 0);
    await page.getByText("Pages 2–3 of 3", { exact: true }).waitFor();
    console.log("Chromium touch page turn passed");
  } finally { await browser.close(); }
}

async function browser(owner: Awaited<ReturnType<typeof fixture>>, other: string) {
  const engine = await chromium.launch();
  const context = await engine.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(origin + "/pricing");
    await page.getByRole("heading", { name: "Pricing", exact: true }).waitFor();
    assert.equal((await page.request.get(origin + "/api/account/data")).status(), 401);
    await authenticate(context, owner.token);
    const foreign = (await readNotifications(other))[0];
    await markNotificationsRead(owner.id, foreign.id);
    assert.equal((await readNotifications(other))[0].readAt, null);
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 960 });
      for (const [route, title] of [["/billing", "Billing & credits"], ["/notifications", "Notifications"], ["/pricing", "Pricing"]]) {
        await page.goto(origin + route + (route === "/billing" ? "?checkout=canceled" : ""), { timeout: 90_000 });
        await page.getByRole("heading", { name: title, exact: true }).waitFor({ timeout: 90_000 });
        await page.evaluate(async () => document.fonts.ready);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `Overflow on ${route} at ${width}`);
        await page.screenshot({ path: `${directory}/${route.slice(1)}-${width}.png`, animations: "disabled", fullPage: true });
      }
    }
    await page.goto(origin + "/notifications");
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await page.getByText("You’re all caught up.").waitFor();
    await page.reload();
    await page.getByText("You’re all caught up.").waitFor();
    await page.goto(origin + "/archive");
    await page.getByRole("heading", { name: "Archive", exact: true }).waitFor();
    await page.getByText("No archived books.").waitFor();
    await page.goto(origin + "/privacy");
    await page.getByRole("heading", { name: "Privacy & data", exact: true }).waitFor();
    await page.getByText("Request account closure", { exact: true }).click();
    await page.getByRole("checkbox").focus();
    await page.keyboard.press("Space");
    await page.getByRole("button", { name: "Request closure" }).click();
    await page.getByText("Your closure request is recorded.", { exact: false }).waitFor();
    await page.screenshot({ path: directory + "/privacy-closure.png", fullPage: true });
    await page.getByRole("button", { name: "Withdraw request" }).click();
    await page.getByText("Request account closure", { exact: true }).waitFor();
    const response = await page.request.get(origin + "/api/account/data");
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-disposition"], /attachment/);
    assert.equal((await response.json()).profile.display_name, "Morgan Fixture");
    await tusArchive(page, owner.id);
    await context.tracing.start({ screenshots: true, snapshots: true });
    try {
      const path = await creativeBook(page, owner.id, other);
      if (process.env.VERIFY_WAVE4_BROWSERS === "1") await previewInputs(path, owner.token);
    } finally {
      await context.tracing.stop({ path: directory + "/book-preview-trace.zip" });
    }
    assert.deepEqual(errors, []);
  } finally { await engine.close(); }
}

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/wave4_ux");
  await mkdir(directory, { recursive: true });
  if (process.argv.includes("--creative-only")) {
    const [owner, other] = await Promise.all([fixture(), fixture()]);
    const engine = await chromium.launch();
    try {
      const context = await engine.newContext({ viewport: { width: 1440, height: 900 } });
      await authenticate(context, owner.token);
      await context.tracing.start({ screenshots: true, snapshots: true });
      const path = await creativeBook(await context.newPage(), owner.id, other.id);
      await context.tracing.stop({ path: directory + "/book-preview-trace.zip" });
      if (process.env.VERIFY_WAVE4_BROWSERS === "1") await previewInputs(path, owner.token);
      console.log("Book preview, automatic picks, gallery, notes and cancellation passed.");
    } finally { await engine.close(); }
    return;
  }
  const [standalone, plus, free, dormant] = await Promise.all(Array.from({ length: 4 }, fixture));
  await ledger(standalone.id);
  await stripeEvents(plus.id);
  await archiveFiles();
  await transaction(async (tx) => {
    for (const id of [dormant.id, plus.id]) {
      await lockBilling(tx, id);
      await tx.query("UPDATE billing_account SET last_active_at=$2 WHERE owner=$1", [id, day(-91)]);
    }
    await notify(tx, free.id, "credits_waiting", "fixture:waiting");
  });
  await checkAccountInactivity();
  assert.equal((await pool.query("SELECT inactive_at FROM billing_account WHERE owner=$1", [plus.id])).rows[0].inactive_at, null);
  assert.ok((await pool.query("SELECT inactive_at FROM billing_account WHERE owner=$1", [dormant.id])).rows[0].inactive_at);
  assert.equal((await pool.query('SELECT 1 FROM session WHERE "userId"=$1', [dormant.id])).rowCount, 0);
  await browser(free, plus.id);
  console.log("Wave 4 fixtures passed (ledger, signed webhook replay with provider fixture, ZIP, inactivity, browser).");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
