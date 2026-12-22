import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { readBook, readSharedBook } from "@7book/domain/books";
import { readPlaceDirectory } from "@7book/domain/personal-places";
import { readAccountGallery, inspectAsset, updateGallery, libraryImport } from "@7book/domain/account-gallery";
import { editLibrary } from "@7book/domain/library";
import { editMemory, readMemory } from "@7book/domain/memories";
import { editSharing } from "@7book/domain/sharing";
import { activateContextFiles } from "@7book/domain/context-source";
import { parseContextFile } from "@7book/domain/context-parsers";
import { contextHash } from "@7book/domain/context-types";
import { registerPhotoUpload } from "@7book/domain/photo-ingestion";
import { cancelActivity } from "@7book/domain/cancel-activity";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const source = process.env.BOOK_INGESTION_EVIDENCE ?? ".local/v22-ingestion-evidence";
  const { owner, token, project, assets, job } = JSON.parse(await readFile(`${source}/fixture.json`, "utf8")) as {
    owner: string; token: string; project: string; assets: string[]; job: string;
  };
  const proof = (await readBook(owner, project))!;
  const occurrences = bookOccurrences(proof.scene);
  const libraryPlacements = new Map((await effectivePhotoPlacement(pool, owner, null, assets)).map(placement => [placement.asset, placement]));
  const fixtureAssets = new Set(assets);
  const pairs = [];
  for (const visit of proof.visits) {
    if (!visit.placeId || !visit.day || !occurrences.byMemory[visit.id]?.length) continue;
    const detail = await readMemory(owner, project, visit.id);
    assert.ok(detail);
    const eligible = detail.photos.filter(photo => {
      const placement = libraryPlacements.get(photo.id);
      return fixtureAssets.has(photo.id) && !photo.excluded && placement?.eligible && placement.place_id === visit.placeId && placement.local_day === visit.day;
    });
    for (const photo of eligible) {
      const original = occurrences.byMemory[visit.id].find(item => item.asset === photo.id);
      if (!original) continue;
      const alternatives = eligible.filter(item => item.id !== photo.id && item.stack !== photo.stack);
      const rendered = alternatives.find(item => occurrences.byMemory[visit.id].some(frame => frame.asset === item.id));
      const alternate = rendered ?? alternatives[0];
      if (alternate) pairs.push({ printed: photo.id, original, additional: alternate.id, visit,
        additionalPrinted: Boolean(rendered) });
    }
  }
  // The editor may use just one photo on a visit's pages. Reuse and omission
  // concern the eligible membership, including unprinted alternatives.
  const pair = pairs.find(item => item.additionalPrinted) ?? pairs[0];
  assert.ok(pair, "Fixture needs a printed photo and another eligible library photo from the same place and day");
  const { printed, original, additional, visit: sourceVisit } = pair;
  const before = (await pool.query("SELECT count(*)::int AS count FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].count;
  const viewer = randomUUID(), viewerToken = randomUUID(), email = `${viewer}@example.test`;
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email) VALUES($1::uuid,'v22-fixture',$1::uuid::text,'Viewer fixture',true,$2)", [viewer, email]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())', [viewer, "Viewer fixture", email]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())', [viewer, viewerToken]);
  });
  const evidence = ".local/v22-account-evidence";
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
    await authenticate(context, token);
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    await page.goto("/photos");
    const tile = page.locator(`[data-gallery-photo="${printed}"]`).first();
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.getByRole("toolbar", { name: "Selected photo actions", exact: true }).waitFor();
    const check = tile.getByRole("button", { name: "Select photo", exact: true });
    assert.equal(await check.evaluate(button => getComputedStyle(button).pointerEvents), "auto");
    await check.click();
    await page.route("**/api/library", (route) => {
      const request = route.request();
      if (request.method() === "POST" && request.postDataJSON()?.op === "removalImpact") return route.abort("failed");
      return route.continue();
    });
    await page.getByRole("toolbar", { name: "Selected photo actions" }).locator('details > summary').click();
    await page.getByRole("button", { name: "Remove from library", exact: true }).click();
    const confirmation = page.getByRole("dialog", { name: "Change selected photos" });
    await confirmation.getByText("Couldn’t check affected books.", { exact: true }).waitFor();
    assert.ok(await confirmation.getByRole("button", { name: "Remove selected photos", exact: true }).isDisabled());
    await page.screenshot({ path: `${evidence}/removal-impact-failed.png` });
    await page.unroute("**/api/library");
    await confirmation.getByRole("button", { name: "Retry", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLButtonElement>(".gallery-action button")].some((button) => button.textContent === "Remove selected photos" && !button.disabled));
    assert.ok(await confirmation.getByText(proof.book.title, { exact: true }).isVisible());
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Use in book", exact: true }).click();
    const createBook=page.getByRole("button", { name: /^(Make a book with 1 photo|Make a new book)$/ });
    const [creation] = await Promise.all([page.waitForResponse(response=>response.url().endsWith("/api/library")&&response.request().method()==="POST"),
      createBook.click()]);
    assert.ok(creation.ok(),await creation.text());
    await page.waitForURL(/\/projects\//,{waitUntil:"domcontentloaded"});
    const second = new URL(page.url()).pathname.split("/").at(-1)!;
    assert.notEqual(second, project);
    const secondProof = (await readBook(owner, second))!;
    assert.ok(bookOccurrences(secondProof.scene).byAsset[printed]?.some(item => item.role === "interior"));
    assert.equal((await readAccountGallery(owner, second)).photos.length, 1);
    const attachment = await editLibrary(owner, second, { op: "attach", assets: [additional] });
    assert.ok(attachment && typeof attachment === "object" && attachment.change);
    // A later revision of an unrelated field must not invalidate this attachment.
    await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1", [second]);
    const latest = (await readAccountGallery(owner, second)).revision!;
    // The retired raw-asset Undo cannot detach a previously included photo.
    await assert.rejects(updateGallery(owner, { op: "undoAttach", project: second, assets: [printed], revision: latest }), { name: "ZodError" });
    await assert.rejects(updateGallery(owner, { op: "undoAttachment", project: second, change: randomUUID() }), { code: "UNDO_STALE" });
    assert.equal((await readAccountGallery(owner, second)).photos.length, 2);
    await updateGallery(owner, { op: "undoAttachment", project: second, change: attachment.change });
    assert.equal((await readAccountGallery(owner, second)).photos.length, 1);
    await assert.rejects(() => inspectAsset(owner, additional, second), /unavailable|not found/i);
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM photo_assessment_usage WHERE owner=$1", [owner])).rows[0].count, before);
    const directory = await readPlaceDirectory(owner);
    const place = directory.find((item) => item.assets.includes(printed) && item.visits?.some(({ project: book }) => book === second))!;
    assert.ok(place?.visits?.some(({ project: book }) => book === project));
    await page.goto("/places");
    await page.getByRole("textbox", { name: "Search your places" }).fill(place.name);
    await page.locator(`a[href*="place=${place.id}"]`).click();
    await page.getByText("Visits and photos", { exact: true }).waitFor();
    const links = page.getByRole("link", { name: /Page \d+ in/ });
    assert.ok(await links.count() >= 2);
    await page.screenshot({ path: `${evidence}/place-visits.png`, fullPage: true });
    await page.locator(`a[href^="/projects/${second}?view=book"]`).first().click();
    await page.locator(`[data-frame-asset="${printed}"][aria-pressed="true"]`).waitFor();
    await page.goBack(); await page.getByText("Visits and photos", { exact: true }).waitFor();
    await page.locator('.place-directory-title').getByRole("link", { name: "Back", exact: true }).click();
    assert.equal(await page.getByRole("textbox", { name: "Search your places" }).inputValue(), place.name);
    const library = await libraryImport(owner);
    const savedPath = `${evidence}/saved-fixture.json`, aliasesPath = `${evidence}/aliases-fixture.json`;
    await writeFile(savedPath, JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { name: "Saved garden" }, geometry: { type: "Point", coordinates: [144.5,-37.5] } }] }));
    await writeFile(aliasesPath, JSON.stringify([{ name: "Private label" }]));
    const saved = await parseContextFile("saved", savedPath, "Saved.json", contextHash("saved"));
    const alias = await parseContextFile("aliases", aliasesPath, "Labels.json", contextHash("aliases"));
    assert.equal(saved.observations.length, 1);
    assert.equal(alias.observations.length, 1);
    await transaction((tx) => activateContextFiles(tx, owner, library, randomUUID(), { scope: "library", activity: false }, [
      { ...saved, path: "Saved.json", fingerprint: contextHash(saved) }, { ...alias, path: "Labels.json", fingerprint: contextHash(alias) },
    ]));
    const savedPlaces = await readPlaceDirectory(owner);
    assert.ok(savedPlaces.some((item) => item.name === "Saved garden" && item.origin === "imported" && !item.saved && !item.visits.length));
    assert.ok(savedPlaces.some((item) => item.name === "Private label" && item.origin === "imported" && !item.saved && !item.visits.length));
    await page.goto("/places");
    const externalRequests: string[] = [];
    page.on("request", (request) => { if (request.url().startsWith("http") && new URL(request.url()).origin !== origin) externalRequests.push(request.url()); });
    await page.getByRole("textbox", { name: "Search your places" }).fill("Private label");
    await page.getByRole("link", { name: /Private label/ }).click();
    await page.getByText("No photos or visits yet.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Save place: Private label" }).click();
    await page.getByRole("button", { name: "Remove from saved places: Private label" }).waitFor();
    await page.reload();
    await page.getByText("Saved place · No book visits yet.", { exact: true }).waitFor();
    assert.deepEqual(externalRequests, []);
    await page.goto("/reports?period=all");
    await page.getByRole("heading", { name: "Downloads", exact: true }).waitFor();
    const earlierDownload=page.locator(`a[href*="${job}/book.pdf"]`);
    for(let reportPage=1;reportPage<=100&&!await earlierDownload.count();reportPage++){
      const older=page.getByRole("link",{name:"Older downloads",exact:true});
      if(!await older.count())break;
      const destination=new URL((await older.getAttribute("href"))!,origin);
      await Promise.all([page.waitForURL(destination.href),older.click()]);
      const previous=Number(destination.searchParams.get("downloads"))-1;
      await page.locator(`nav[aria-label="Download report pages"] a[href*="downloads=${previous}&"]`).waitFor();
    }
    assert.ok(await earlierDownload.count());
    assert.ok(await page.getByText(`${before} completed assessments`, { exact: true }).isVisible());
    await page.screenshot({ path: `${evidence}/reports.png`, fullPage: true });
    await page.getByText("Daily figures",{exact:true}).click();
    assert.ok(await page.getByText(`${before} completed assessments in this period.`, { exact: true }).isVisible());
    await page.screenshot({ path: `${evidence}/reports-daily.png`, fullPage: true });
    await page.goto("/reports?period=custom&from=2024-01-01&through=2024-01-01");
    await page.getByText("No exports in this period.", { exact: true }).waitFor();
    await page.goBack();
    await earlierDownload.waitFor({state:"attached"});
    const edition=page.locator("details.report-download").filter({has:earlierDownload});
    if(await edition.getAttribute("open")===null)await edition.locator("summary").click();
    await earlierDownload.waitFor({state:"visible"});
    const [previousFile]=await Promise.all([page.waitForEvent("download"),earlierDownload.click()]);
    await previousFile.saveAs(`${evidence}/earlier-book.pdf`);
    assert.deepEqual(await readFile(`${evidence}/earlier-book.pdf`),await readFile(`${source}/initial.pdf`));
    await editLibrary(owner, second, { op: "attach", assets: [additional] });
    const current = (await readBook(owner, second))!;
    const secondMemory = current.visits.find((visit) => visit.placeId === sourceVisit.placeId && visit.day === sourceVisit.day);
    assert.ok(secondMemory, "The attached library assets must retain the source place and local day");
    assert.equal(current.visits.length, 1);
    const choices = await readMemory(owner, second, secondMemory.id);
    assert.ok(choices);
    assert.deepEqual(choices.photos.map(photo => photo.id).sort(), [printed, additional].sort());
    await editMemory(owner, second, secondMemory.id, { op: "photoPreference", asset: printed, mode: "leave", revision: choices.memory.revision, bookRevision: current.book.revision });
    const omitted = (await readBook(owner, second))!;
    assert.equal(bookOccurrences(omitted.scene).byAsset[printed]?.some(({ role }) => role === "interior") ?? false, false);
    assert.ok(bookOccurrences(omitted.scene).byAsset[additional]?.some(({ role }) => role === "interior"));
    await editSharing(owner, second, { op: "grant", email, viewer, role: "edit" });
    const foreign = await browser.newContext({ baseURL: origin });
    await authenticate(foreign, viewerToken);
    const sharedPage = await foreign.newPage();
    await sharedPage.goto(`/projects/${second}?view=book`);
    await sharedPage.getByText("Shared with you · Can edit", { exact: true }).waitFor();
    await editSharing(owner, second, { op: "role", viewer, role: "view" });
    await sharedPage.reload();
    await sharedPage.getByText("Shared with you · Can view", { exact: true }).waitFor();
    assert.ok(await readSharedBook(viewer, second));
    assert.equal(await readSharedBook(viewer, project), null);
    assert.equal((await foreign.request.get(`/api/projects/${second}/shared-photo/${printed}`)).status(), 200);
    assert.equal((await foreign.request.get(`/api/projects/${project}/shared-photo/${printed}`)).status(), 404);
    assert.equal((await foreign.request.get(`/api/projects/${project}/exports/${job}/book.pdf`)).status(), 404);
    assert.equal((await readPlaceDirectory(viewer)).length, 0);
    assert.equal((await readAccountGallery(viewer)).photos.length, 0);
    await sharedPage.goto(occurrenceLink(second, original));
    await sharedPage.getByText("This photo is no longer on a page in this book.", { exact: true }).waitFor();
    assert.equal(await sharedPage.locator(`[data-frame-asset="${printed}"]`).count(), 0);
    await sharedPage.screenshot({ path: `${evidence}/shared-view.png`, fullPage: true });
    await editSharing(owner, second, { op: "revoke", viewer });
    assert.equal((await foreign.request.get(`/api/projects/${second}/shared-photo/${printed}`)).status(), 404);
    await page.goto(occurrenceLink(project, original));
    await page.locator(`[data-frame-asset="${printed}"][aria-pressed="true"]`).waitFor();
    const staleMemory = randomUUID();
    await page.goto(`/projects/${project}?view=memories&memory=${staleMemory}&photo=${printed}`);
    await page.waitForURL((url) => url.searchParams.get("memory") === original.memory && url.searchParams.get("photo") === printed);
    await page.getByRole("button", { name: "Close photo", exact: true }).waitFor();
    await page.goto(`/projects/${project}?view=memories&memory=${staleMemory}`);
    await page.getByText("This visit has changed. Here are the current memories in this book.", { exact: true }).waitFor();
    assert.ok(await page.locator("[data-memory-card]").count());
    const pendingBatch = randomUUID();
    await registerPhotoUpload({ upload: randomUUID(), owner, project, batch: pendingBatch, name: "Pending fixture.jpg", bytes: 1024, device: true, expectedFiles: 2 });
    try {
      await page.goto(`/projects/${project}`);
      await page.getByRole("region", { name: "Upload receipt" }).getByText("0 of 2 selected files received.", { exact: true }).waitFor();
      assert.match(await page.getByRole("navigation", { name: "Book workspace" }).locator('[aria-current="page"]').innerText(), /Photos/);
      await page.getByRole("link", { name: "Book", exact: true }).click();
      await page.getByRole("button",{name:"Downloads",exact:true}).click();
      await page.getByRole("link", { name: "Download PDF", exact: true }).waitFor();
    } finally { await cancelActivity(owner, { project, batch: pendingBatch }); }
    await page.goto(`/projects/${project}`);
    await page.locator("#book-pages").waitFor();
    console.log(JSON.stringify({ first: project, second, asset: printed, additional, additionalPreviouslyPrinted: pair.additionalPrinted,
      canonicalVisit: { placeId: sourceVisit.placeId, day: sourceVisit.day }, reused: true, attachmentUndoAfterRevision: true,
      placesReturn: true, report: true, sharingDowngradeRevoke: true }));
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
