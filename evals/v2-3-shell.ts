import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { pool } from "@7book/db";
import { readBook } from "@7book/domain/books";
import { bookOccurrences, occurrenceLink } from "@7book/book/occurrences";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const { owner, project } = JSON.parse(await readFile(".local/v2-ingestion-evidence/rendered-39.json", "utf8"));
  const book = (await readBook(owner, project))!;
  const occurrence = Object.values(bookOccurrences(book.scene).byAsset).flat().find((item) => item.role === "interior" && item.frame > 0)!;
  assert.ok(occurrence);
  const token = randomUUID();
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval \'2 hours\',now(),now())', [randomUUID(), token, owner]);
  const evidence = ".local/v23-ui-evidence/shell";
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  const results = [];
  const errors:{width:number;message:string}[]=[];
  try {
    for (const width of process.argv.includes("--quick") ? [1440] : [320,350,351,390,760,761,768,800,801,1024,1440,1920]) {
      const height = width === 390 ? 844 : width === 768 ? 1024 : 900;
      const context = await browser.newContext({ baseURL: origin, viewport: { width, height }, hasTouch: width <= 760, reducedMotion: "reduce" });
      await authenticate(context, token);
      const page = await context.newPage();
      page.on("pageerror",error=>errors.push({width,message:error.message}));
      page.on("console",message=>{if(message.type()==="error")errors.push({width,message:message.text()});});
      page.setDefaultTimeout(60_000);
      await page.goto(occurrenceLink(project, occurrence),{waitUntil:"domcontentloaded"});
      await page.locator(`[data-frame-asset="${occurrence.asset}"][aria-pressed="true"]`).waitFor();
      await page.waitForFunction((single)=>document.querySelector(".book-spread")?.classList.contains("book-single-page")===single,width<=760);
      const header = page.locator("header.site-header");
      const nav = header.getByRole("navigation", { name: "Workspace" });
      assert.deepEqual((await nav.getByRole("link").allTextContents()).map((text) => text.trim()), ["My books", "All photos", "Your places", "Reports"]);
      await page.evaluate(() => document.fonts.ready);
      const measure = await page.evaluate(() => {
        const boxes = Object.fromEntries(Object.entries({ header: "header.site-header", brand: "header .wordmark", nav: "header nav", content: ".wave-content", proof: ".book-spread", pager: ".print-nav" }).map(([key, selector]) => {
          const box = document.querySelector(selector)!.getBoundingClientRect(); return [key, { x: box.x, y: box.y, width: box.width, height: box.height, bottom: box.bottom }];
        })) as Record<"header"|"brand"|"nav"|"content"|"proof"|"pager", {x:number;y:number;width:number;height:number;bottom:number}>;
        const controls=[...document.querySelectorAll<HTMLElement>(".proof-pager a,.proof-pager summary,.proof-pager .page-arrow")]
          .filter(item=>item.getBoundingClientRect().width>0&&item.getBoundingClientRect().height>0&&!item.closest(".book-contents-grid,.book-setting-fields"))
          .map(item=>({label:item.textContent||item.getAttribute("aria-label"),rect:item.getBoundingClientRect()}));
        const collisions=controls.flatMap((a,index)=>controls.slice(index+1).filter(b=>a.rect.left<b.rect.right-2&&a.rect.right>b.rect.left+2&&a.rect.top<b.rect.bottom-2&&a.rect.bottom>b.rect.top+2).map(b=>[a.label,b.label]));
        return { ...boxes, collisions,single: document.querySelector(".book-spread")!.classList.contains("book-single-page"), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
      });
      await page.screenshot({ path: `${evidence}/${width}.png` });
      assert.equal(measure.header.x, 0);
      assert.equal(measure.header.y,0,"The horizontal header remains visible on frame deep links");
      assert.ok(Math.abs(measure.header.width - width) <= 1);
      assert.ok(measure.header.height < 160);
      if (width <= 800) assert.ok(measure.nav.y >= measure.brand.bottom - 2);
      else assert.ok(measure.nav.y < measure.brand.bottom);
      assert.ok(measure.content.width <= 1181);
      assert.ok(measure.pager.bottom <= measure.proof.y + 2, "Pager precedes the actual proof");
      assert.equal(measure.single, width <= 760);
      assert.equal(measure.overflow, false);
      assert.deepEqual(measure.collisions,[],"Pager controls must not overlap");
      results.push({ width, ...measure });
      if(width===390){
        const selected=page.locator(`[data-frame-asset="${occurrence.asset}"][data-frame-page="${occurrence.page}"][aria-pressed="true"]`);
        for(const rotated of [{width:844,height:390},{width:390,height:844}]){
          await page.setViewportSize(rotated);await selected.waitFor();
          await page.waitForFunction(single=>document.querySelector(".book-spread")?.classList.contains("book-single-page")===single,rotated.width<=760);
          assert.equal(new URL(page.url()).searchParams.get("photo"),occurrence.asset);
        }
        await page.getByRole("link",{name:"Enlarge preview",exact:true}).click();
        await page.locator("dialog.preview-dialog[open]").waitFor();await selected.waitFor();
        await page.keyboard.press("Escape");await page.locator("dialog.preview-dialog[open]").waitFor({state:"hidden"});await selected.waitFor();
        assert.equal(new URL(page.url()).searchParams.get("photo"),occurrence.asset);
      }
      await context.close();
    }
  } finally { await browser.close(); }
  await writeFile(`${evidence}/geometry.json`, JSON.stringify(results, null, 2));
  await writeFile(`${evidence}/browser-errors.json`,JSON.stringify(errors,null,2));
  assert.equal(errors.filter(error=>error.message.includes("unique \"key\" prop")||error.message.includes("Hydration failed")).length,0,"No React key or hydration errors");
  console.log(JSON.stringify({ widths: results.length, shell: true, proof: true }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
