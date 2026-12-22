import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { readMemory } from "@7book/domain/memories";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { authenticate, origin } from "./wave31-fixture";
import { chooseFrameEditTargets, legalSwapAlternatives } from "./frame-edit-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, project } = JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json", "utf8"));
  const before = (await readBook(owner, project))!;
  const targets = await chooseFrameEditTargets(owner, project, before.scene);
  const { page: pageWithFrames, frame: chosen, memory: originalMemory } = targets.crop;
  const occurrence = bookOccurrences(before.scene).byAsset[chosen.asset].find((item) => item.page === pageWithFrames.number)!;
  const memory = pageWithFrames.memory!;
  const originalPicks = originalMemory.picks.map(({ asset }) => asset).sort();
  const token = randomUUID();
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, owner]);
  const evidence = ".local/v22-edit-evidence";
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
    const page = await context.newPage();
    try {
      page.setDefaultTimeout(60_000);
      await page.goto(occurrenceLink(project, occurrence));
      await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
      const mutate = async (action: () => Promise<unknown>) => {
        const [response] = await Promise.all([page.waitForResponse((response) => response.url().includes("/workspace") && response.request().method() === "POST"), action()]);
        assert.ok(response.ok(), await response.text());
        return response.json();
      };
      await page.getByRole("button", { name: "Crop", exact: true }).click();
      const crop = page.getByRole("button", { name: /Position photo in book/ });
      await crop.focus();
      await page.keyboard.press(chosen.crop.w < chosen.width * .95 ? (chosen.crop.x > 1 ? "ArrowRight" : "ArrowLeft") : (chosen.crop.y > 1 ? "ArrowDown" : "ArrowUp"));
      await page.screenshot({ path: `${evidence}/crop-preview.png` });
      await mutate(() => page.getByRole("button", { name: "Done", exact: true }).click());
      await Promise.all([page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok()), page.reload()]);
      const afterCrop = (await readBook(owner, project))!;
      const changed = afterCrop.scene.pages.flatMap(({ frames }) => frames).find((frame) => frame.asset === chosen.asset && frame.crop.w === chosen.crop.w && frame.crop.h === chosen.crop.h)!;
      assert.notDeepEqual(changed.crop, chosen.crop);
      const neighbour = pageWithFrames.frames.find((frame) => frame.asset !== chosen.asset)!;
      assert.ok(afterCrop.scene.pages.flatMap(({ frames }) => frames).some((frame) => frame.asset === neighbour.asset && JSON.stringify(frame.crop) === JSON.stringify(neighbour.crop)));
      const currentCrop = async () => (await readBook(owner, project))!.scene.pages
        .find((item) => item.number === occurrence.page)!.frames.find((frame) => frame.asset === chosen.asset)!.crop;
      const retryBaseline = await currentCrop();
      await page.getByRole("button", { name: "Crop", exact: true }).click();
      await crop.focus();
      await page.keyboard.press(chosen.crop.w < chosen.width * .95
        ? (retryBaseline.x > 1 ? "ArrowRight" : "ArrowLeft")
        : (retryBaseline.y > 1 ? "ArrowDown" : "ArrowUp"));
      const path = `**/api/projects/${project}/workspace`;
      await page.route(path, async (route) => {
        if (route.request().method() !== "POST" || route.request().postDataJSON()?.input?.op !== "focal") {
          await route.continue();
          return;
        }
        await route.fulfill({ status: 503, json: { message: "The crop could not be saved." } });
      });
      await page.getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "The crop could not be saved." }).waitFor();
      assert.deepEqual(await currentCrop(), retryBaseline, "A rejected crop must leave the committed artwork intact");
      await page.screenshot({ path: `${evidence}/crop-save-failure.png` });
      await page.unroute(path);
      await page.reload({ waitUntil: "load" });
      await page.getByRole("alert").filter({ hasText: "There’s an unsaved crop change." }).waitFor();
      await mutate(() => page.getByRole("button", { name: "Retry crop" }).click());
      await page.getByRole("button", { name:"Undo crop", exact:true }).waitFor();
      assert.notDeepEqual(await currentCrop(), retryBaseline);
      await mutate(() => page.getByRole("button", { name: "Undo crop" }).click());
      await page.getByText("Saving crop…", { exact: true }).waitFor({ state: "hidden" });
      assert.deepEqual(await currentCrop(), retryBaseline);
      const beforeSwitch = (await readMemory(owner, project, memory))!;
      await page.getByRole("button", { name: "Switch positions", exact: true }).click();
      await mutate(() => page.getByRole("button", { name: "Switch with photo 1", exact: true }).click());
      const switched = (await readMemory(owner, project, memory))!;
      assert.deepEqual(switched.picks.map(({ asset }) => asset).sort(), originalPicks);
      assert.equal(switched.picks.findIndex(({ asset }) => asset === chosen.asset), beforeSwitch.picks.findIndex(({ asset }) => asset === neighbour.asset));
      await page.getByRole("button", { name: "Undo photo change", exact: true }).waitFor();
      await mutate(() => page.getByRole("button", { name: "Undo photo change", exact: true }).click());
      await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
      const cropAfterSwitch = (await readMemory(owner, project, memory))!;
      assert.deepEqual(cropAfterSwitch.picks, beforeSwitch.picks);
      const swapPage = targets.swap.page.number;
      const swapAsset = targets.swap.frame.asset;
      const swapMemory = targets.swap.page.memory!;
      if (swapAsset !== chosen.asset) {
        if (!legalSwapAlternatives(cropAfterSwitch, chosen.asset).length) {
          await page.locator(".frame-swap").filter({ hasText: "View memory" }).waitFor();
          assert.equal(await page.getByRole("button", { name: "Swap", exact: true }).count(), 0);
        }
        const fresh = (await readBook(owner, project))!;
        const swapOccurrence = bookOccurrences(fresh.scene).byAsset[swapAsset].find(item => item.page === swapPage)!;
        assert.ok(swapOccurrence);
        await page.goto(occurrenceLink(project, swapOccurrence));
        await page.locator(`[data-frame-asset="${swapAsset}"][aria-pressed="true"]`).waitFor();
      }
      const swapBefore = (await readMemory(owner, project, swapMemory))!;
      const expectedAlternative = legalSwapAlternatives(swapBefore, swapAsset)[0];
      assert.ok(expectedAlternative, "The selected collage frame must have an actual legal alternative in its visit");
      await writeFile(`${evidence}/swap-fixture.json`, JSON.stringify({ crop: { asset: chosen.asset, memory, page: occurrence.page },
        swap: { asset: swapAsset, memory: swapMemory, page: swapPage, alternative: expectedAlternative.id,
          selectedStack: swapBefore.photos.find(photo=>photo.id===swapAsset)?.stack, alternativeStack: expectedAlternative.stack,
          photos: swapBefore.photos.length, picks: swapBefore.picks.length } }, null, 2));
      await page.screenshot({ path: `${evidence}/swap-before.png` });
      await page.getByRole("button", { name: "Swap", exact: true }).click();
      const alternative = page.getByRole("button", { name: "Use this photo 1", exact: true });
      await alternative.waitFor();
      // Decode the actual candidate media before capturing the chooser evidence.
      for (const image of await page.locator(".frame-options img").all()) await image.evaluate((node: HTMLImageElement) => node.decode());
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await page.screenshot({ path: `${evidence}/swap-confirmation.png` });
      await mutate(() => alternative.click());
      const swapped = (await readMemory(owner, project, swapMemory))!;
      assert.equal(swapped.memory.start_date, swapBefore.memory.start_date);
      assert.equal(swapped.memory.place_id, swapBefore.memory.place_id);
      assert.deepEqual(swapped.picks.map(({ asset }) => asset).sort(), swapBefore.picks.map(({ asset }) => asset === swapAsset ? expectedAlternative.id : asset).sort());
      await page.locator(`[data-frame-asset="${expectedAlternative.id}"][aria-pressed="true"]`).waitFor();
      await page.getByRole("button", { name: "Undo photo change", exact: true }).waitFor();
      await mutate(() => page.getByRole("button", { name: "Undo photo change", exact: true }).click());
      await page.locator(`[data-frame-asset="${swapAsset}"][aria-pressed="true"]`).waitFor();
      await Promise.all([page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok()), page.reload()]);
      await page.locator(`[data-frame-asset="${swapAsset}"][aria-pressed="true"]`).waitFor();
      const restored = (await readMemory(owner, project, swapMemory))!;
      assert.deepEqual(restored.picks, swapBefore.picks);
      assert.deepEqual((await readMemory(owner, project, memory))!.picks.map(({ asset }) => asset).sort(), originalPicks);
      if (swapAsset !== chosen.asset) {
        const freshCrop = bookOccurrences((await readBook(owner, project))!.scene).byAsset[chosen.asset].find(item=>item.page===occurrence.page)!;
        assert.ok(freshCrop);
        await page.goto(occurrenceLink(project, freshCrop));
        await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
      }
      assert.deepEqual(Object.keys(bookOccurrences((await readBook(owner, project))!.scene).byMemory).sort(), Object.keys(bookOccurrences(before.scene).byMemory).sort());
      const openSettings=async()=>{
        await page.locator("#book-settings").click();
        const modal=page.getByRole("dialog",{name:"Book settings"});await modal.waitFor();
        await modal.getByText("Preview ready",{exact:true}).waitFor();return modal;
      };
      const savedSize = (await readBook(owner, project))!.book.size;
      for (const value of ["21x21", "a4-portrait", "28x21"].filter((value) => value !== savedSize)) {
        const modal=await openSettings();
        const revisionBefore=(await readBook(owner,project))!.book.revision;
        await modal.getByLabel("Book size",{exact:true}).selectOption(value);
        await modal.locator(`[data-size-preview="${value}"]`).waitFor();
        assert.equal((await readBook(owner,project))!.book.size,savedSize);
        assert.equal((await readBook(owner,project))!.book.revision,revisionBefore);
        await mutate(()=>modal.getByRole("button",{name:"Apply changes",exact:true}).click());
        const undoSize = page.getByRole("button", { name: "Undo book settings", exact: true });
        await undoSize.waitFor();
        const reflowed = (await readBook(owner, project))!;
        assert.equal(reflowed.book.size, value);
        assert.deepEqual(Object.keys(bookOccurrences(reflowed.scene).byMemory).sort(), Object.keys(bookOccurrences(before.scene).byMemory).sort());
        await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
        await mutate(() => undoSize.click());
        await undoSize.waitFor({ state: "detached" });
        assert.equal((await readBook(owner, project))!.book.size, savedSize);
      }
      const savedFit = (await readBook(owner, project))!.book.photo_fit;
      if (savedFit !== "fit") {
        const modal=await openSettings();
        await modal.getByLabel("Photo framing",{exact:true}).selectOption("fit");
        await modal.getByText("Preview ready",{exact:true}).waitFor();
        await mutate(()=>modal.getByRole("button",{name:"Apply changes",exact:true}).click());
        const fitted = (await readBook(owner, project))!;
        const frames = fitted.scene.pages.filter((item) => item.memory).flatMap(({ frames }) => frames);
        assert.ok(frames.every((frame) => frame.crop.w === frame.width && frame.crop.h === frame.height));
        const undo=page.getByRole("button",{name:"Undo book settings",exact:true});
        await mutate(()=>undo.click());await undo.waitFor({state:"detached"});
        assert.equal((await readBook(owner,project))!.book.photo_fit,savedFit);
      }
      await delay(500);
      await page.screenshot({ path: `${evidence}/restored.png` });
      const phone = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      try {
        await authenticate(phone, token);
        const touch = await phone.newPage();
        touch.setDefaultTimeout(60_000);
        await touch.goto(occurrenceLink(project, occurrence));
        await touch.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
        const touchBaseline = await currentCrop();
        await touch.getByRole("button", { name: "Crop", exact: true }).click();
        const target = touch.getByRole("button", { name: /Position photo in book/ });
        await target.evaluate(element => element.scrollIntoView({block:"center",inline:"center",behavior:"instant"}));
        const rect = (await target.boundingBox())!;
        assert.ok(rect.width > 0 && rect.height > 0);
        const horizontal = (await target.getAttribute("aria-keyshortcuts"))?.includes("ArrowLeft");
        const leading = horizontal ? touchBaseline.x : touchBaseline.y;
        const trailing = horizontal ? chosen.width-touchBaseline.w-touchBaseline.x : chosen.height-touchBaseline.h-touchBaseline.y;
        const direction = leading >= trailing ? 1 : -1;
        const distance = Math.min(24, (horizontal?rect.width:rect.height)/3);
        assert.ok(Math.max(leading,trailing)>0 && distance>2, "The current crop has room to move on the available axis");
        const point = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
        assert.ok(await target.evaluate((node, {x,y}) => node.contains(document.elementFromPoint(x,y)), point), "Touch begins on the visible crop frame, below the sticky header");
        const done = touch.getByRole("button", { name: "Done", exact: true });
        assert.equal(await done.isEnabled(),false);
        const cdp = await phone.newCDPSession(touch);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
        for (let step = 1; step <= 5; step++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{
            x: point.x + (horizontal ? direction * step * distance/5 : 0), y: point.y + (horizontal ? 0 : direction * step * distance/5),
          }] });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await cdp.detach();
        await touch.screenshot({ path: `${evidence}/touch-crop-preview.png` });
        await touch.waitForFunction(() => Array.from(document.querySelectorAll<HTMLButtonElement>("button")).some(button=>button.textContent?.trim()==="Done"&&!button.disabled));
        const saved = touch.waitForResponse(response => response.url().includes("/workspace") && response.request().method() === "POST");
        await done.click();
        assert.ok((await saved).ok());
        await touch.reload({ waitUntil: "load" });
        await touch.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
        assert.notDeepEqual(await currentCrop(), touchBaseline, "Touch crop must persist across reload");
      } finally { await phone.close(); }
      console.log(JSON.stringify({ project, memory, asset: chosen.asset, cropPersisted: true, cropRetryAndUndo: true, touchCropPersisted: true, switchAndSwapUndone: true, originalPicks: originalPicks.length }));
    } catch (error) {
      await page.screenshot({ path: `${evidence}/editing-failure.png`,timeout: 3_000 }).catch(() => {});
      throw error;
    } finally {
      await context.tracing.stop({ path: `${evidence}/desktop-editing.zip` });
      await context.close();
    }
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
