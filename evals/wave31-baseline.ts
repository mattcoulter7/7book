import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { pool } from "../packages/db";
import { authenticate, origin, seed } from "./wave31-fixture";

async function run() {
  const fixture = await seed();
  const root = ".local/wave31-evidence/before";
  await mkdir(root, { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ baseURL: origin, timezoneId: "Australia/Sydney" });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    const book = `/projects/${fixture.project}`;
    for (const width of [1440, 1280, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 960 });
      for (const [name, path, selector] of [
        ["gallery", `/projects/${fixture.sparse}`, ".gallery-scroll"],
        ["board", book + "?view=memories", ".board-memory"],
        ["detail", book + "?view=memories&memory=" + fixture.memories[0], ".memory-hero"],
      ]) {
        await page.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
        await page.locator(selector).first().waitFor();
        if (name === "gallery") await page.locator(".gallery-day").first().waitFor();
        if (name === "board") await page.getByRole("button", { name: "Expanded", exact: true }).click();
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.locator(selector).first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${root}/${name}-${width}.png`, animations: "disabled" });
        if (name === "gallery") {
          const result = await page.locator(".gallery-scroll").evaluate((scroll) => {
            const headers = Array.from(scroll.querySelectorAll(".gallery-day"));
            return { nestedVertical: scroll.scrollHeight > scroll.clientHeight, headings: headers.length,
              overlap: headers.some((header) => {
                const next = header.nextElementSibling;
                return next && header.querySelector("button")!.getBoundingClientRect().bottom > next.getBoundingClientRect().top + 1;
              }) };
          });
          assert.ok(result.headings > 0);
          console.log(width, result, await page.locator(".project-head .summary").innerText());
        }
      }
      if (width === 1440) {
        await page.getByRole("button", { name: /Activity/ }).click();
        await page.screenshot({ path: `${root}/activity.png` });
      }
    }
  } finally { await browser.close(); }
}
run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
