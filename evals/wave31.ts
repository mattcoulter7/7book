import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, firefox, webkit, type Page } from "playwright";
import { pool } from "@7book/db";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/wave31-evidence";
const gallery = (page: Page) => page.getByRole("region", { name: "Photos", exact: true });
async function visit(page: Page, path: string) {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => { await document.fonts.ready; });
}

async function accessibility(page: Page, name: string, source: string) {
  await page.addScriptTag({ content: source });
  const result = await page.evaluate(async () => {
    const axe = (window as Window & { axe?: { run: (options: unknown) => Promise<{ passes: unknown[]; violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe!;
    const scan = await axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    return { passes: scan.passes.length, violations: scan.violations.map(({id, impact, nodes}) => ({id, impact, targets: nodes.map(node => node.target)})) };
  });
  await writeFile(`${evidence}/${name}-accessibility.json`, JSON.stringify(result, null, 2));
  assert.deepEqual(result.violations, [], "Accessibility violations in " + name);
}

async function checkGallery(page: Page, expected: number) {
  const tiles = gallery(page).locator("[data-gallery-photo]");
  await tiles.first().waitFor();
  assert.equal(await tiles.count(), expected);
  const geometry = await tiles.evaluateAll(items => items.map(item => {
    const {x, y, width, height} = item.getBoundingClientRect();
    return {x, y, width, height};
  }));
  for (const [index, rect] of geometry.entries()) {
    assert.ok(rect.width > 0 && rect.height > 0);
    for (const other of geometry.slice(index + 1)) {
      assert.ok(rect.x + rect.width <= other.x + 1 || other.x + other.width <= rect.x + 1 ||
        rect.y + rect.height <= other.y + 1 || other.y + other.height <= rect.y + 1, "Gallery photos overlap");
    }
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
}

async function main() {
  const fixture = await seed();
  await mkdir(evidence, { recursive: true });
  const source = await readFile(process.env.WAVE31_AXE_SOURCE!, "utf8");
  const sparse = `/projects/${fixture.sparse}?view=photos`;
  const memories = `/projects/${fixture.project}?view=memories`;
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await engine.launch();
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 }, timezoneId: "Australia/Sydney", reducedMotion: "reduce", hasTouch: true });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await context.tracing.start({ screenshots: true, snapshots: true });
    try {
      await visit(page, sparse);
      await checkGallery(page, 5);
      const tile = gallery(page).locator(".tile-image").first();
      await tile.tap();
      const viewer = page.getByRole("dialog", { name: "Photo viewer" });
      await viewer.waitFor();
      if (engine === chromium) await accessibility(page, "gallery-viewer", source);
      await page.screenshot({ path: `${evidence}/${engine.name()}-viewer.png` });
      await page.keyboard.press("Escape");
      await viewer.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("tile-image"));
      assert.ok(await tile.evaluate(node => node === document.activeElement));
      await page.getByRole("button",{name:"Select",exact:true}).tap();
      await gallery(page).getByRole("button", { name: "Select photo", exact: true }).first().tap();
      await page.getByRole("toolbar", { name: "Selected photo actions" }).waitFor();
      await page.getByRole("button", { name: "Clear selection", exact: true }).tap();
      await checkGallery(page, 5);
      await visit(page, memories);
      await page.locator(`[data-memory-card="${fixture.memories[0]}"]`).waitFor();
      assert.equal(await page.locator("[data-memory-card]").count(), fixture.memories.length);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: `${evidence}/${engine.name()}-memories.png` });
      if (engine === chromium) {
        await accessibility(page, "memory-board", source);
        await visit(page, memories + "&memory=" + fixture.memories[0]);
        await page.getByRole("button", { name: "What do you remember?" }).click();
        await accessibility(page, "memory-note", source);
        await page.screenshot({ path: `${evidence}/memory-note.png` });
        for (const width of [320, 390, 760, 761, 768, 800, 801, 1024, 1440, 1920]) {
          await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
          await visit(page, sparse);
          await checkGallery(page, 5);
          await page.screenshot({ path: `${evidence}/gallery-${width}.png` });
        }
        await visit(page, `/projects/${fixture.project}?view=photos`);
        await gallery(page).locator("[data-gallery-photo]").first().waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        // The complete fixture verifies a large gallery while the dedicated scale
        // tests assert the bounded place-day and selection operations.
        await page.screenshot({ path: `${evidence}/large-gallery.png` });
      }
      console.log("PASS current gallery, selection, viewer return and memories", engine.name());
    } finally {
      await context.tracing.stop({ path: `${evidence}/${engine.name()}.zip` });
      await browser.close();
    }
  }
}
main().finally(() => pool.end()).catch(error => { console.error(error); process.exitCode = 1; });
