import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { readMemory } from "@7book/domain/memories";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, project } = JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json", "utf8"));
  const before = (await readBook(owner, project))!;
  const pageWithFrames = before.scene.pages.find((item) => item.memory && item.frames.length > 2 && item.frames.slice(1).some((frame) => frame.crop.w < frame.width * .95 || frame.crop.h < frame.height * .95))!;
  assert.ok(pageWithFrames);
  const chosen = pageWithFrames.frames.slice(1).find((frame) => frame.crop.w < frame.width * .95 || frame.crop.h < frame.height * .95)!;
  const occurrence = bookOccurrences(before.scene).byAsset[chosen.asset].find((item) => item.page === pageWithFrames.number)!;
  const memory = pageWithFrames.memory!;
  const originalMemory = (await readMemory(owner, project, memory))!;
  const originalPicks = originalMemory.picks.map(({ asset }) => asset).sort();
  const token = randomUUID();
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, owner]);
  const evidence = ".local/v22-edit-evidence";
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    await authenticate(context, token);
    const page = await context.newPage();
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
    await page.getByRole("button", { name: "Switch positions", exact: true }).click();
    await mutate(() => page.getByRole("button", { name: "Switch with photo 1", exact: true }).click());
    const switched = (await readMemory(owner, project, memory))!;
    assert.deepEqual(switched.picks.map(({ asset }) => asset).sort(), originalPicks);
    assert.equal(switched.picks.findIndex(({ asset }) => asset === chosen.asset), originalMemory.picks.findIndex(({ asset }) => asset === neighbour.asset));
    await page.getByRole("button", { name: "Undo photo change", exact: true }).waitFor();
    await mutate(() => page.getByRole("button", { name: "Undo photo change", exact: true }).click());
    await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
    await page.getByRole("button", { name: "Swap", exact: true }).click();
    const alternative = page.getByRole("button", { name: "Choose photo 1", exact: true });
    await alternative.click();
    // Decode the actual candidate media before capturing the chooser evidence.
    for (const image of await page.locator(".frame-options img").all()) await image.evaluate((node: HTMLImageElement) => node.decode());
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.screenshot({ path: `${evidence}/swap-confirmation.png` });
    await mutate(() => page.getByRole("button", { name: "Replace photo", exact: true }).click());
    const swapped = (await readMemory(owner, project, memory))!;
    assert.equal(swapped.picks.some(({ asset }) => asset === chosen.asset), false);
    assert.equal(swapped.picks.length, originalPicks.length);
    await page.getByRole("button", { name: "Undo photo change", exact: true }).waitFor();
    await mutate(() => page.getByRole("button", { name: "Undo photo change", exact: true }).click());
    await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
    await Promise.all([page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok()), page.reload()]);
    await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
    const restored = (await readMemory(owner, project, memory))!;
    assert.deepEqual(restored.picks.map(({ asset }) => asset).sort(), originalPicks);
    assert.deepEqual(Object.keys(bookOccurrences((await readBook(owner, project))!.scene).byMemory).sort(), Object.keys(bookOccurrences(before.scene).byMemory).sort());
    await page.locator("#book-settings > summary").click();
    const sizeControl = page.getByLabel("Book size", { exact: true });
    const savedSize = (await readBook(owner, project))!.book.size;
    for (const value of ["21x21", "a4-portrait", "28x21"].filter((value) => value !== savedSize)) {
      await page.waitForFunction((size) => {
        const select = document.querySelector<HTMLSelectElement>("#book-settings select");
        return !!select && !select.disabled && select.value === size;
      }, savedSize);
      console.log(`Changing size from ${savedSize} to ${value}`);
      try {
        if(await page.locator(".prototype-book-settings").count()){
          await sizeControl.selectOption(value);await page.locator(`[data-size-preview="${value}"]`).waitFor();
          assert.equal((await readBook(owner,project))!.book.size,savedSize);
          await mutate(()=>page.getByRole("button",{name:"Apply size",exact:true}).click());
        }else await mutate(() => sizeControl.selectOption(value));
      } catch (error) {
        console.log("Size control after failed action", await page.locator("#book-settings select").first().evaluate((node: HTMLSelectElement) => ({ value: node.value, disabled: node.disabled, open: node.closest("details")?.open })));
        await page.screenshot({ path: `${evidence}/size-change-failure.png` });
        throw error;
      }
      const undoSize = page.getByRole("button", { name: "Undo size change", exact: true });
      await undoSize.waitFor();
      const reflowed = (await readBook(owner, project))!;
      assert.equal(reflowed.book.size, value);
      assert.deepEqual(Object.keys(bookOccurrences(reflowed.scene).byMemory).sort(), Object.keys(bookOccurrences(before.scene).byMemory).sort());
      await page.locator(`[data-frame-asset="${chosen.asset}"][aria-pressed="true"]`).waitFor();
      await mutate(() => undoSize.click());
      await undoSize.waitFor({ state: "detached" });
      await page.waitForFunction((size) => {
        const select = document.querySelector<HTMLSelectElement>("#book-settings select");
        return !!select && !select.disabled && select.value === size;
      }, savedSize);
      assert.equal((await readBook(owner, project))!.book.size, savedSize);
    }
    const framing = page.getByLabel("Photo framing", { exact: true });
    const savedFit = (await readBook(owner, project))!.book.photo_fit;
    if (savedFit !== "fit") {
      await mutate(() => framing.selectOption("fit"));
      const fitted = (await readBook(owner, project))!;
      const frames = fitted.scene.pages.filter((item) => item.memory).flatMap(({ frames }) => frames);
      assert.ok(frames.every((frame) => frame.crop.w === frame.width && frame.crop.h === frame.height));
      await page.waitForFunction(() => !(document.querySelector("#book-settings select") as HTMLSelectElement).disabled);
      await mutate(() => framing.selectOption(savedFit));
    }
    await delay(500);
    await page.screenshot({ path: `${evidence}/restored.png` });
    console.log(JSON.stringify({ project, memory, asset: chosen.asset, cropPersisted: true, switchAndSwapUndone: true, originalPicks: originalPicks.length }));
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
