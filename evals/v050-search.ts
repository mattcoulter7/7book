import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, firefox, webkit, type BrowserContext, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, previousEditorialVersion, rubric } from "@7book/ai/editorial";
import { authenticate, origin, seed } from "./wave31-fixture";
import { applyPlacement } from "@7book/domain/photo-placement";

const evidence = ".local/v050-evidence";
const vector = (which: number) => Array.from({ length: 768 }, (_, index) => Number(index === which));
const query = (context: BrowserContext, data: unknown) => context.request.post(`${origin}/api/photo-search`, { headers: { origin }, data });

async function geometry(page: Page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
  const axe = process.env.WAVE31_AXE_SOURCE;
  if (axe) {
    await page.addScriptTag({ content: await readFile(axe, "utf8") });
    assert.deepEqual(await page.evaluate(async () => {
      const { axe } = window as unknown as { axe: { run: (context: string, config: unknown) => Promise<{ violations: { id: string }[] }> } };
      return (await axe.run(".photo-search", { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] } })).violations.map(({ id }) => id);
    }), []);
  }
}

async function main() {
  const fixture = await seed();
  const [coffee, noLabel, outside, elsewhere, unplaced, unrelated] = fixture.assets.slice(6, 12);
  const [memory, second] = fixture.memories;
  const project = randomUUID(), guest = randomUUID(), guestToken = randomUUID(), email = `${guest}@example.test`;
  let coffeeMemory = "";
  const place = { latitude: -37.83, longitude: 144.98 };
  const fixtures = [
    { asset: coffee, tags: { tags: ["Coffee", "Mug"] }, people: ["Zoë Reed"], place, placeLabel: "Fixture Café" },
    { asset: noLabel, tags: { sceneTags: ["garden"], objects: ["coffee"] }, people: [], place: { latitude: -37.834, longitude: 144.979 } },
    { asset: outside, tags: { tags: ["coast"] }, people: [], place: { latitude: -37.825, longitude: 144.986 } },
    { asset: elsewhere, tags: { tags: ["coast"] }, people: [], place: { latitude: -38, longitude: 145 } },
    { asset: unplaced, tags: { tags: ["mug"] }, people: [], place: null },
    { asset: unrelated, tags: { tags: ["coffee"] }, people: ["Private Person"], place },
  ];
  await transaction(async (tx) => {
    const { rows: [{ owner }] } = await tx.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
    await tx.query("INSERT INTO project(id,owner,title) VALUES ($1,$2,'Search road trip')", [project, owner]);
    await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email)
      VALUES ($1::uuid,'search-fixture',$1::text,'Search guest',true,$2)`, [guest, email]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,true,null,now(),now())', [guest, "Search guest", email]);
    await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [guest, guestToken]);
    await tx.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,'view')", [project, guest]);
    for (const [index, item] of fixtures.entries()) {
      await tx.query(`UPDATE asset_metadata SET raw=raw||$2 WHERE asset=$1`, [item.asset, {
        "IFD0:Model": "Fixture Camera",
        "7book:Sidecars": { fixture: { source: "Google Photos", people: item.people } },
        ...(item.place ? { "Composite:GPSLatitude": item.place.latitude, "Composite:GPSLongitude": item.place.longitude } : {}),
        ...(item.placeLabel ? { "7book:Corrections": { placeLabel: item.placeLabel } } : {}),
      }]);
      if (item.asset === coffee) await tx.query("UPDATE asset SET context_note='Private custard recipe' WHERE id=$1", [item.asset]);
      if (item.asset !== unrelated) {
        await tx.query("INSERT INTO project_asset(project,asset,owner) VALUES ($1,$2,$3)", [project, item.asset, owner]);
        await applyPlacement(tx, owner, project, { op: "correctCapture", assets: [item.asset], day: "2025-06-15", request: randomUUID() });
        if (item.place) await applyPlacement(tx, owner, project, { op: "namePlace", assets: [item.asset], request: randomUUID(),
          place: { label: item.placeLabel ?? "Fixture stop " + index, point: item.place } });
        else await applyPlacement(tx, owner, project, { op: "clearPlace", assets: [item.asset], request: randomUUID() });
        if (item.asset === coffee) {
          coffeeMemory = (await tx.query<{ id: string }>("SELECT memory AS id FROM memory_asset WHERE project=$1 AND asset=$2", [project, coffee])).rows[0].id;
          await tx.query("UPDATE memory SET title='Private title hidden from guest',title_manual=true WHERE id=$1", [coffeeMemory]);
        }
      }
      const checksum = createHash("sha256").update(item.asset).digest("hex");
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',preprocess_version,storage_key,width,height,$2 FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [item.asset, checksum]);
      await tx.query("INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES ($1,$2,$3,$4,$5,0)",
        [item.asset, rubric, index === 1 ? previousEditorialVersion : editorialVersion, checksum, { ...item.tags, score: 70 }]);
      await tx.query("INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding) VALUES ($1,$2,$3,$4,$5::vector)",
        [item.asset, embeddingSpace, lock.preprocessingVersion, checksum, JSON.stringify(vector(index))]);
    }
  });

  let releaseModel: (() => void) | undefined;
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/text-embedding") {
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", async () => {
        const { text } = JSON.parse(body);
        if (text === "simulate outage") { response.statusCode = 503; response.end("{}"); return; }
        if (text === "detach fixture") await new Promise<void>((resolve) => { releaseModel = resolve; });
        response.end(JSON.stringify({ vector: vector(0), threshold: .5 }));
      });
      return;
    }
    const url = new URL(request.url!, "http://localhost");
    if (url.pathname !== "/search" || url.searchParams.get("q") !== "Fixture Quarter") {
      response.end(url.pathname === "/search" ? "[]" : "null");
      return;
    }
    assert.equal(url.searchParams.get("polygon_geojson"), "1");
    response.end(JSON.stringify([{ name: "Fixture Quarter", display_name: "Fixture Quarter, Melbourne", lat: "-37.83", lon: "144.98",
      boundingbox: ["-37.84", "-37.82", "144.97", "144.99"], address: { suburb: "Fixture Quarter" }, geojson: { type: "Polygon",
        coordinates: [[[144.97, -37.84], [144.99, -37.84], [144.97, -37.82], [144.97, -37.84]]] } }]));
  });
  await new Promise<void>((resolve) => server.listen(43150, "127.0.0.1", resolve));
  const encoder = createServer((req, res) => server.emit("request", req, res));
  await new Promise<void>((resolve) => encoder.listen(43151, "127.0.0.1", resolve));
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const guestContext = await browser.newContext();
    await Promise.all([authenticate(desktop, fixture.token), authenticate(mobile, fixture.token), authenticate(guestContext, guestToken)]);
    const page = await desktop.newPage();
    await page.goto(`${origin}/projects/${project}?view=photos`);
    const tile = page.locator(`[data-gallery-photo="${outside}"]`);
    await tile.hover();
    const check = tile.getByRole("button", { name: "Select photo" });
    assert.deepEqual(await check.evaluate(button => ({ opacity: getComputedStyle(button).opacity, pointerEvents: getComputedStyle(button).pointerEvents })),
      { opacity: "1", pointerEvents: "auto" });
    await check.click();
    const input = page.getByRole("combobox", { name: "Search photos", exact: true });
    await input.fill("coffee");
    await page.getByText("2 matching photos", { exact: true }).waitFor();
    const suggestions = page.getByRole("listbox", { name: "Search suggestions" });
    await suggestions.waitFor();
    const bounds = (await input.boundingBox())!;
    const popup = (await suggestions.boundingBox())!;
    assert.ok(popup.y >= bounds.y + bounds.height && popup.y - bounds.y - bounds.height < 8);
    assert.ok(Math.abs(popup.x - bounds.x) < 2 && Math.abs(popup.width - bounds.width) < 2);
    await input.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Search photos");
    assert.ok(await input.getAttribute("aria-activedescendant"));
    await suggestions.getByRole("option", { name: "Tag coffee", exact: true }).click();
    await input.fill("zoe");
    await suggestions.getByRole("option", { name: "Person Zoë Reed", exact: true }).click();
    await page.getByText("1 matching photo", { exact: true }).waitFor();
    assert.deepEqual(await page.locator("[data-gallery-photo]").evaluateAll((items) => items.map((item) => item.getAttribute("data-gallery-photo"))), [coffee]);
    await page.getByText("1 selected · 1 hidden or outside the loaded photos", { exact: true }).waitFor();
    await geometry(page);
    await page.screenshot({ path: `${evidence}/photo-search-facets-1440.png` });
    for (const [width, height] of [[320, 800], [768, 1024], [1024, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.getByRole("combobox", { name: "Search photos", exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.fonts.ready.then(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)));
      await page.waitForFunction(() => {
        const input = document.querySelector(".photo-search-entry input")?.getBoundingClientRect();
        const bar = document.querySelector(".gallery-selection-bar")?.getBoundingClientRect();
        return input && bar && input.bottom <= bar.top;
      });
      await page.screenshot({ path: `${evidence}/photo-search-facets-${width}.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Filter photos", exact: true }).click();
    const date = page.getByLabel("Filter by date");
    await date.fill("2020-01-01");
    await page.getByText("0 matching photos", { exact: true }).waitFor();
    await date.fill("");
    await page.getByRole("button", { name: "Filter photos", exact: true }).click();

    await page.getByRole("button", { name: "Clear photo search" }).click();
    await input.fill("steaming cup on a table");
    await page.getByRole("button", { name: "Filter photos", exact: true }).click();
    await page.getByLabel("Photo search filters", { exact: true }).click();
    await page.getByLabel("Search by", { exact: true }).selectOption("visual");
    await page.getByRole("heading", { name: "Visual matches", exact: true }).waitFor();
    assert.equal(await page.locator(`[data-gallery-photo="${coffee}"]`).count(), 1);
    await input.fill("simulate outage");
    await page.getByLabel("Photo search filters", { exact: true }).click();
    await page.getByLabel("Search by", { exact: true }).selectOption("visual");
    await page.getByText(/Visual search is temporarily unavailable/).waitFor();
    await input.fill("custard recipe");
    await page.getByText("1 matching photo", { exact: true }).waitFor();

    const touch = await mobile.newPage();
    await touch.goto(`${origin}/projects/${project}?view=photos`);
    const result = await query(mobile, { project, text: "", facets: [], area: { ...place, radius: 5,
      boundary: { bounds: [-37.84, -37.82, 144.97, 144.99], polygons: [[[[144.97, -37.84], [144.99, -37.84], [144.97, -37.82], [144.97, -37.84]]]] },
    } });
    assert.deepEqual((await result.json()).ids.toSorted(), [coffee, noLabel].toSorted());
    await geometry(touch);
    await touch.screenshot({ path: `${evidence}/photo-search-area-390.png` });
    await touch.reload();
    assert.equal(await touch.locator("[data-gallery-photo]").count(), 5);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/projects/${project}?view=memories`);
    await page.getByRole("button", { name: "Organise", exact: true }).click();
    await page.getByRole("combobox", { name: "Search photos", exact: true }).fill("coffee");
    await page.getByText("2 matching photos", { exact: true }).waitFor();
    assert.equal(await page.locator("[data-board-photo]").count(), 2);
    assert.equal(await page.getByLabel("Matching photos", { exact: true }).count(), 0);
    await geometry(page);
    await page.screenshot({ path: `${evidence}/photo-search-board-390.png` });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Search photos");

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/projects/${project}?view=memories&memory=${coffeeMemory}`);
    await page.getByRole("combobox", { name: "Search photos", exact: true }).fill("coffee");
    await page.getByText("1 matching photo", { exact: true }).waitFor();
    assert.equal(await page.locator(".curation-grid .curation-tile").count(), 1);
    for (const engine of [firefox, webkit]) {
      const alternate = await engine.launch();
      try {
        const context = await alternate.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: "reduce" });
        await authenticate(context, fixture.token);
        const other = await context.newPage();
        const hydrated = other.waitForResponse((response) => response.url().endsWith("/api/photo-search") && response.ok());
        await other.goto(`${origin}/projects/${project}?view=photos`);
        await hydrated;
        await other.getByRole("combobox", { name: "Search photos", exact: true }).fill("Fixture Café");
        await other.getByText("1 matching photo", { exact: true }).waitFor();
      } finally { await alternate.close(); }
    }

    for (const [data, expected] of [
      [{ project: fixture.project, memory, text: "coffee" }, [coffee, noLabel, unrelated]],
      [{ project: fixture.project, memory: second, text: "coffee" }, []],
      [{ project, text: "2025-06-15 fixture camera" }, [coffee, noLabel, outside, elsewhere, unplaced]],
      [{ project, reuse: true, text: "coffee" }, [unrelated]],
    ] as const) {
      const reply = await query(desktop, { ...data, facets: [] });
      assert.equal(reply.status(), 200);
      assert.deepEqual((await reply.json()).ids.toSorted(), [...expected].sort());
    }

    for (const text of ["Zoë Reed", "custard recipe", "private title hidden from guest", "Fixture Café"]) {
      const reply = await query(guestContext, { project, text, facets: [] });
      assert.equal(reply.status(), 200);
      assert.deepEqual((await reply.json()).ids, []);
    }
    assert.equal((await query(guestContext, { project: fixture.project, text: "coffee", facets: [] })).status(), 404);
    assert.equal((await query(guestContext, { project, text: "coffee", facets: [], reuse: true })).status(), 404);
    const publicTags = await query(guestContext, { project, text: "coffee", facets: [] });
    assert.deepEqual((await publicTags.json()).ids.toSorted(), [coffee, noLabel].toSorted());
    const searching = query(guestContext, { project, text: "detach fixture", visual: true, facets: [] });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(timer); reject(new Error("The visual request never reached the model fixture")); }, 5000);
      const timer = setInterval(() => { if (releaseModel) { clearTimeout(timeout); clearInterval(timer); resolve(); } }, 20);
    });
    await pool.query("UPDATE project_asset SET included=false WHERE project=$1 AND asset=$2", [project, coffee]);
    releaseModel!();
    assert.deepEqual((await (await searching).json()).ids, []);
    console.log("Photo search matched metadata, shapes and vectors, and enforced current sharing access.");
  } finally { releaseModel?.(); await browser.close(); encoder.close(); server.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
