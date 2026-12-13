import assert from "node:assert/strict";
import { verifyRelease020 } from "./release-020";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit, type Locator, type Page } from "playwright";
import { pool } from "../packages/db";
import { authenticate, origin, seed } from "./wave31-fixture";

const root = ".local/wave31-evidence";
const output = root + "/after";
const matrix = [1440, 1280, 1024, 390, 320, 768, 1920];
const widths = (width: number) => ({ width, height: width <= 768 ? 844 : 960 });
const gallery = (page: Page) => page.getByRole("region", { name: "Photos", exact: true });
const cards = (page: Page) => page.locator("[data-board-list] > [data-memory-card]");
const photo = (page: Page, id: string) => page.locator('[data-board-photo="' + id + '"]');
const memory = (page: Page, id: string) => page.locator('[data-memory-card="' + id + '"]');
const ids = (nodes: Locator, attribute: string) => nodes.evaluateAll((elements, key) => elements.map((node) => node.getAttribute(key)), attribute);
type Bounds = NonNullable<Awaited<ReturnType<Locator["boundingBox"]>>>;

async function visit(page: Page, path: string) {
  const hydrated = page.waitForResponse((response) => response.url().includes("/api/activity?snapshot=1") && response.ok(), { timeout: 90_000 });
  await page.goto(path, { waitUntil: "load", timeout: 90_000 });
  await hydrated;
  await page.evaluate(async () => { await document.fonts.ready; });
  if (await page.locator("nextjs-portal").count()) await page.locator("nextjs-portal").evaluateAll((nodes) => nodes.forEach((node) => { (node as HTMLElement).style.display = "none"; }));
}

async function shot(page: Page, name: string, motion = false) {
  await page.evaluate(async () => {
    const visible = [...document.images].filter((image) => {
      const rect = image.getBoundingClientRect();
      const region = image.closest("[data-photo-strip]")?.getBoundingClientRect();
      return rect.top < innerHeight && rect.bottom > 0 && rect.right > (region?.left ?? 0) && rect.left < (region?.right ?? innerWidth);
    });
    await Promise.race([Promise.allSettled(visible.map((image) => image.decode())), new Promise((done) => setTimeout(done, 1600))]);
  });
  await page.screenshot({ path: output + "/" + name + ".png", animations: motion ? "allow" : "disabled", timeout: 40_000 });
}

async function bounds(locator: Locator): Promise<Bounds> {
  const result = await locator.boundingBox();
  assert.ok(result && result.width && result.height, "Target has no rendered bounds: " + locator);
  return result;
}

async function noOverflow(page: Page) {
  const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.ok(size[0] <= size[1] + 1, "Document overflow: " + size.join(" vs "));
}

async function geometry(scope: Locator, expected: number) {
  await scope.locator("[data-gallery-photo]").first().waitFor();
  const structure = await scope.evaluate((node) => {
    const violations: string[] = [];
    const groups = [...node.querySelectorAll<HTMLElement>("[data-gallery-group]")];
    const grid = node.querySelector(".gallery-photos")!.getBoundingClientRect();
    const rects = groups.map((group) => {
      const parent = group.getBoundingClientRect();
      const header = group.querySelector(".gallery-day")!.getBoundingClientRect();
      const tiles = [...group.querySelectorAll<HTMLElement>("[data-gallery-photo]")].map((tile) => tile.getBoundingClientRect());
      if (header.bottom > tiles[0].top + 1) violations.push("date overlaps its photos");
      if (tiles.some((tile) => tile.right > grid.right + 1 || tile.left < grid.left - 1 || tile.width < 30)) violations.push("tile outside grid");
      tiles.forEach((one, i) => { if (tiles.slice(i + 1).some((two) => Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1
        && Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1)) violations.push("photos overlap"); });
      return { parent, tiles: tiles.length, key: group.dataset.galleryGroup };
    });
    for (let i = 0; i < rects.length; i++) {
      const one = rects[i].parent;
      for (const { parent: two } of rects.slice(i + 1)) {
        if (Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 && Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1) violations.push("date groups overlap");
      }
    }
    if (node.querySelectorAll(".gallery-photos, .gallery-group, .gallery-row").length < groups.length) violations.push("missing gallery rows");
    for (const candidate of [node, ...node.querySelectorAll<HTMLElement>(".gallery-photos,.gallery-group,.gallery-row")]) {
      if (["auto", "scroll"].includes(getComputedStyle(candidate).overflowY) && candidate.scrollHeight > candidate.clientHeight + 2) violations.push("nested vertical scrollbar");
    }
    if (new Set(rects.map((group) => group.key)).size !== rects.length) violations.push("duplicate dates");
    return { violations, count: rects.reduce((sum, value) => sum + value.tiles, 0),
      packed: rects.some((row, index) => index > 0 && Math.abs(row.parent.top - rects[index - 1].parent.top) < 2 && row.parent.left > rects[index - 1].parent.left) };
  });
  assert.equal(structure.count, expected);
  assert.deepEqual(structure.violations, []);
  return structure;
}

async function checkCount(page: Page, expected: number) {
  const counts = await page.locator("[data-project-photo-count]").evaluateAll((items) => items.map((node) => Number((node as HTMLElement).dataset.projectPhotoCount)));
  assert.deepEqual(counts, [expected, expected]);
}

async function moveMouse(page: Page, from: Bounds, to: { x: number; y: number }) {
  const x = from.x + from.width / 2, y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 16 });
}

async function verifyGallery(page: Page, fixture: Awaited<ReturnType<typeof seed>>) {
  for (const width of matrix) {
    await page.setViewportSize(widths(width));
    await visit(page, "/projects/" + fixture.sparse);
    const scope = gallery(page);
    await scope.locator("img").first().evaluate((image: HTMLImageElement) => image.decode());
    const layout = await geometry(scope, 5);
    if (width >= 1024) assert.equal(layout.packed, true, "Sparse groups should share a row");
    await checkCount(page, 5);
    await noOverflow(page);
    if (width === 1440) {
      const heading = scope.locator(".gallery-day").first();
      await heading.evaluate((node) => { (node as HTMLElement).style.transform = "translateY(60px)"; });
      await assert.rejects(() => geometry(scope, 5), /date overlaps its photos/);
      await heading.evaluate((node) => { (node as HTMLElement).style.removeProperty("transform"); });
      await geometry(scope, 5);
      const count = page.locator("[data-project-photo-count]").first();
      await count.evaluate((node) => node.setAttribute("data-project-photo-count", "0"));
      await assert.rejects(() => checkCount(page, 5));
      await count.evaluate((node) => node.setAttribute("data-project-photo-count", "5"));
    }
    await scope.locator(".gallery-day").first().scrollIntoViewIfNeeded();
    await shot(page, "gallery-" + width);
  }
  await visit(page, "/projects/" + fixture.empty);
  await gallery(page).getByText("Photos appear here after you add them.").waitFor();
  await checkCount(page, 0);
  await shot(page, "gallery-empty");
  await visit(page, "/projects/" + fixture.one);
  await geometry(gallery(page), 1);
  await checkCount(page, 1);
  const photoWidth = (await bounds(gallery(page).locator(".wave-tile"))).width;
  assert.ok(photoWidth < 250);
  await gallery(page).locator(".gallery-day").first().scrollIntoViewIfNeeded();
  await shot(page, "gallery-one");

  await page.setViewportSize(widths(1440));
  await visit(page, "/projects/" + fixture.project);
  await geometry(gallery(page), 523);
  await checkCount(page, 523);
  await page.locator(".gallery-group").last().scrollIntoViewIfNeeded();
  await geometry(gallery(page), 523);
  await shot(page, "gallery-deep-scroll");
  await page.setViewportSize(widths(320));
  await geometry(gallery(page), 523);
  await noOverflow(page);
  await page.setViewportSize(widths(1440));
  await page.evaluate(() => window.scrollTo(0, 0));
  const attach = await page.request.post("/api/library", { data: { op: "attach", project: fixture.project, assets: [fixture.assets[523]] }, headers: { origin } });
  assert.ok(attach.ok(), await attach.text());
  await page.waitForFunction(() => document.querySelector("[data-project-photo-count]")?.getAttribute("data-project-photo-count") === "524", undefined, { timeout: 20_000 });
  await geometry(gallery(page), 524);
  await checkCount(page, 524);
  await visit(page, "/projects/" + fixture.project);
  await checkCount(page, 524);
  await page.getByRole("region", { name: "Photo uploads" }).getByRole("button", { name: "Add photos", exact: true }).click();
  await page.getByRole("button", { name: "Folder", exact: true }).waitFor();
  const extras = page.getByRole("button", { name: "From library", exact: true });
  await extras.click();
  const picker = page.getByRole("region", { name: "Choose reusable photos" });
  await geometry(picker, 2);
  assert.equal(await gallery(page).count(), 0, "Only one photo gallery should be interactive while choosing from the library");
  await shot(page, "library-picker");

  await visit(page, "/photos");
  const account = gallery(page);
  await geometry(account, 526);
  const mixed = account.locator(".gallery-group").filter({ has: page.locator('[data-gallery-photo="' + fixture.assets[5] + '"]') });
  const first = mixed.locator(".tile-image").first();
  await first.hover();
  const anchor = await bounds(first);
  await mixed.getByRole("button", { name: "Select photo" }).first().click();
  const group = mixed.getByRole("checkbox");
  await mixed.locator('[role="checkbox"][aria-checked="mixed"]').waitFor();
  assert.deepEqual(await bounds(first), anchor);
  await shot(page, "selection-mixed");
  await group.click();
  await mixed.locator('[role="checkbox"][aria-checked="true"]').waitFor();
  await page.keyboard.press("Escape");
  await mixed.locator('[role="checkbox"][aria-checked="false"]').waitFor();
  const tiles = account.locator(".tile-image");
  await tiles.nth(0).click({ modifiers: ["Control"] });
  await tiles.nth(3).click({ modifiers: ["Shift"] });
  await tiles.nth(6).click({ modifiers: ["Control"] });
  await tiles.nth(8).click({ modifiers: ["Shift"] });
  await account.getByText("7 selected", { exact: true }).waitFor();
  await page.keyboard.press("Escape");

  let inspectionRequests = 0;
  page.on("request", (request) => { if (request.url().includes("/api/library?asset=")) inspectionRequests++; });
  const inspected = page.waitForResponse((response) => response.url().includes("/api/library?asset=") && response.ok());
  await first.click();
  const lightbox = page.getByRole("dialog", { name: "Photo viewer" });
  await lightbox.waitFor();
  await inspected;
  await lightbox.locator("img:not(.loading)").evaluate((image: HTMLImageElement) => image.decode());
  await shot(page, "lightbox");
  assert.equal(inspectionRequests, 1, "Only the opened photo should request its information");
  await page.keyboard.press("ArrowRight");
  await lightbox.getByRole("button", { name: "Previous photo" }).waitFor();
  await page.keyboard.press("Escape");
  await lightbox.waitFor({ state: "hidden" });
  assert.equal(await first.evaluate((node) => node === document.activeElement), true);
  await account.getByRole("button", { name: "Filter photos" }).click();
  await account.getByLabel("Filter by date").fill("2025-06-01");
  await geometry(account, 1);

  const release = Promise.withResolvers<void>();
  const delayMedia = async (route: import("playwright").Route) => { await release.promise; await route.continue(); };
  await page.route("**/thumbnail", delayMedia);
  await page.route("**/*.woff2", delayMedia);
  try {
    await page.goto("/projects/" + fixture.sparse, { waitUntil: "domcontentloaded" });
    await geometry(gallery(page), 5);
  } finally { release.resolve(); }
  await page.evaluate(async () => { await document.fonts.ready; });
  await gallery(page).locator("img").first().evaluate((image: HTMLImageElement) => image.decode());
  await geometry(gallery(page), 5);
  await page.unroute("**/thumbnail", delayMedia);
  await page.unroute("**/*.woff2", delayMedia);
  console.log("Gallery matrix, counts, filters, range selection and lightbox passed");
}

async function verifyBoard(page: Page, fixture: Awaited<ReturnType<typeof seed>>) {
  const url = "/projects/" + fixture.project + "?view=memories";
  const [firstId, secondId, thirdId] = fixture.memories;
  const first = memory(page, firstId), second = memory(page, secondId), third = memory(page, thirdId);
  const order = () => ids(cards(page), "data-memory-card");
  const member = async (asset: string) => (await pool.query<{ memory: string }>(
    "SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [fixture.project, asset])).rows[0]?.memory ?? null;
  const moves: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/workspace")) return;
    const payload = request.postDataJSON();
    if (payload.type === "board") moves.push(payload.input);
  });
  const waitOrder = (id: string) => page.waitForFunction((expected) =>
    document.querySelector("[data-board-list] > [data-memory-card]")?.getAttribute("data-memory-card") === expected, id);
  const waitPhoto = (asset: string, destination: string) => memory(page, destination).locator('[data-board-photo="' + asset + '"]').waitFor();
  const firstStrip = first.locator("[data-photo-strip]");
  const secondStrip = second.locator("[data-photo-strip]");
  await page.setViewportSize(widths(1440));
  await visit(page, url);
  await first.waitFor();
  await page.locator('[data-board-view="compact"]').waitFor();
  assert.deepEqual(await order(), fixture.memories);
  for (const width of process.argv.includes("--motion-only") ? [] : matrix) {
    await page.setViewportSize(widths(width));
    await first.locator("img").first().evaluate((image: HTMLImageElement) => image.decode());
    await noOverflow(page);
    await shot(page, "compact-board-" + width);
  }
  await page.setViewportSize(widths(1440));
  const expand = page.getByRole("button", { name: "Expand memory strips" });
  await expand.click();
  await page.locator(".board-rows").waitFor();
  const collapse = page.getByRole("button", { name: "Show compact memory cards" });
  assert.equal(await collapse.getAttribute("aria-pressed"), "true");
  for (const width of process.argv.includes("--motion-only") ? [] : matrix) {
    await page.setViewportSize(widths(width));
    await noOverflow(page);
    await shot(page, "expanded-board-" + width);
  }
  await page.setViewportSize(widths(1440));
  await firstStrip.hover();
  await first.getByRole("button", { name: "Scroll to more photos" }).waitFor();
  assert.equal(await first.getByRole("button", { name: "Scroll to previous photos" }).count(), 0);
  await shot(page, "strip-start", true);
  await firstStrip.evaluate((node) => { node.scrollLeft = node.scrollWidth; });
  await first.getByRole("button", { name: "Scroll to previous photos" }).waitFor();
  await first.getByRole("button", { name: "Scroll to more photos" }).waitFor({ state: "detached" });
  await shot(page, "strip-end", true);
  await firstStrip.evaluate((node) => { node.scrollLeft = 0; });
  assert.equal(await third.getByRole("button", { name: /Scroll to/ }).count(), 0);

  const grip = first.getByRole("button", { name: /Reorder/ });
  await grip.scrollIntoViewIfNeeded();
  const start = await bounds(grip);
  const previous = await bounds(second);
  await moveMouse(page, start, { x: previous.x + 60, y: previous.y + previous.height * .72 });
  await waitOrder(secondId);
  await page.waitForFunction(({ id, y }) => {
    const box = document.querySelector('[data-memory-card="' + id + '"]')?.getBoundingClientRect();
    return box && box.y < y - 20;
  }, { id: secondId, y: previous.y });
  await page.locator(".drag-memory").waitFor();
  assert.equal(moves.length, 0);
  await shot(page, "drag-order-held", true);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await waitOrder(firstId);
  assert.equal(moves.length, 0);
  await shot(page, "drag-order-cancelled", true);

  const again = await bounds(grip);
  const below = await bounds(second);
  await moveMouse(page, again, { x: below.x + 60, y: below.y + below.height * .74 });
  await waitOrder(secondId);
  await page.mouse.up();
  await page.getByText("Spread moved.", { exact: true }).waitFor();
  assert.equal(moves.length, 1);
  await visit(page, url);
  await waitOrder(secondId);
  await page.locator(".board-rows").waitFor();

  await first.getByRole("button", { name: /Reorder/ }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowUp");
  await waitOrder(firstId);
  assert.equal(moves.length, 1);
  await page.keyboard.press("Enter");
  await page.getByText("Spread moved.", { exact: true }).waitFor();
  assert.equal(moves.length, 2);

  let asset = fixture.assets[10];
  let tile = photo(page, asset).locator(".board-picture");
  await tile.scrollIntoViewIfNeeded();
  const original = await bounds(secondStrip.locator(".board-tile").first());
  await moveMouse(page, await bounds(tile), { x: original.x + 19, y: original.y + original.height / 2 });
  await waitPhoto(asset, secondId);
  let preview = second.locator("[data-incoming-photo]");
  await preview.waitFor();
  assert.equal(await preview.getAttribute("data-board-photo"), asset);
  await page.waitForFunction(({ id, x }) => {
    const strip = document.querySelector('[data-memory-card="' + id + '"]');
    const item = strip?.querySelector("[data-board-photo]:not([data-incoming-photo])")?.getBoundingClientRect();
    return item && item.x > x + 50;
  }, { id: secondId, x: original.x });
  await page.locator("[data-photo-drag-preview] img").waitFor();
  assert.equal(await member(asset), firstId);
  assert.equal(moves.length, 2);
  await shot(page, "drag-photo-cross-memory-held", true);
  await page.mouse.up();
  await page.getByText("Photos moved.", { exact: true }).waitFor();
  assert.equal(moves.length, 3);
  assert.equal(await member(asset), secondId);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Change undone.", { exact: true }).waitFor();
  assert.equal(await member(asset), firstId);

  const tray = page.locator(".board-tray");
  await tray.locator('[data-board-photo="' + fixture.assets[0] + '"]').getByRole("button", { name: /^Select / }).click();
  await photo(page, asset).getByRole("button", { name: /^Select / }).click();
  await page.getByText("2 selected", { exact: true }).waitFor();
  const gap = await bounds(first);
  const pile = await bounds(photo(page, asset).locator(".board-picture"));
  await moveMouse(page, pile, { x: gap.x + 80, y: gap.y + gap.height + 7 });
  const newCard = page.locator(".new-memory-preview");
  await newCard.waitFor();
  assert.equal(await newCard.locator("[data-incoming-photo]").count(), 2);
  assert.equal(await page.locator("[data-photo-drag-preview] .pill").innerText(), "2");
  await shot(page, "drag-new-memory-held", true);
  await page.mouse.up();
  await page.getByRole("link", { name: "Open memory" }).waitFor();
  const href = await page.getByRole("link", { name: "Open memory" }).getAttribute("href");
  const created = new URL(href!, origin).searchParams.get("memory");
  assert.ok(created);
  assert.equal(await member(asset), created);
  assert.equal(await member(fixture.assets[0]), created);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Change undone.", { exact: true }).waitFor();
  assert.equal(await member(asset), firstId);
  assert.equal(await member(fixture.assets[0]), null);
  await visit(page, url);
  await waitPhoto(asset, firstId);

  await page.route("**/workspace", async (route) => {
    if (route.request().method() === "POST" && route.request().postDataJSON().type === "board") {
      await route.fulfill({ status: 409, json: { message: "The board changed. Try the move on the refreshed board." } });
    } else await route.continue();
  });
  tile = photo(page, asset).locator(".board-picture");
  await tile.scrollIntoViewIfNeeded();
  const to = await bounds(secondStrip);
  await moveMouse(page, await bounds(tile), { x: to.x + 30, y: to.y + to.height / 2 });
  await waitPhoto(asset, secondId);
  await page.mouse.up();
  await page.getByRole("alert").filter({ hasText: "The board changed" }).waitFor();
  await waitPhoto(asset, firstId);
  assert.equal(await member(asset), firstId);
  await page.unroute("**/workspace");
  assert.equal(await page.getByText(/Move here|Drop photos to make a memory|Earlier|Later/).count(), 0);

  await secondStrip.evaluate((node) => {
    node.scrollIntoView({ block: "center", inline: "nearest" });
    node.scrollLeft = 0;
  });
  const scrollStart = await page.evaluate(() => window.scrollY);
  const stripEdge = await bounds(secondStrip);
  await moveMouse(page, await bounds(photo(page, asset).locator(".board-picture")), {
    x: stripEdge.x + stripEdge.width - 8, y: stripEdge.y + stripEdge.height / 2,
  });
  await page.waitForFunction((id) => (document.querySelector('[data-memory-card="' + id + '"] [data-photo-strip]')?.scrollLeft ?? 0) > 60, secondId);
  await page.mouse.move(stripEdge.x + 75, widths(1440).height - 8, { steps: 8 });
  await page.waitForFunction((start) => window.scrollY > start + 55, scrollStart);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await waitPhoto(asset, firstId);

  await visit(page, url);
  await page.locator('[data-board-view="expanded"]').waitFor();
  await page.getByRole("button", { name: "Add from library" }).click();
  const libraryAsset = fixture.assets.at(-1)!;
  const source = page.locator('[data-gallery-photo="' + libraryAsset + '"] .tile-image');
  await source.hover();
  const destination = await bounds(memory(page, firstId));
  await moveMouse(page, await bounds(source), { x: destination.x + destination.width * .35, y: destination.y + destination.height * .57 });
  await waitPhoto(libraryAsset, firstId);
  await shot(page, "drag-library-held", true);
  const added = page.waitForResponse((response) => response.url().endsWith("/workspace") && response.request().method() === "POST"
    && response.request().postDataJSON()?.input?.op === "add");
  await page.mouse.up();
  const nativeDrop = await added;
  assert.ok(nativeDrop.ok(), await nativeDrop.text());
  assert.equal(await member(libraryAsset), firstId);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Change undone.", { exact: true }).waitFor();
  assert.equal(await member(libraryAsset), null);
  await page.getByRole("button", { name: "Close library", exact: true }).click();

  await page.setViewportSize(widths(390));
  await noOverflow(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await first.getByRole("button", { name: /Reorder/ }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await waitOrder(secondId);
  await page.keyboard.press("Escape");
  await waitOrder(firstId);
  console.log("Board arrows, live reorder, keyboard, cross-strip, multiselect new memory, rollback and undo passed");
}

async function verifyDetail(page: Page, fixture: Awaited<ReturnType<typeof seed>>) {
  const path = "/projects/" + fixture.project;
  const id = fixture.memories[0];
  const detail = path + "?view=memories&memory=" + id;
  await page.setViewportSize(widths(1440));
  await visit(page, detail);
  const editor = page.locator(".memory-editor");
  const title = editor.getByRole("button", { name: /^Edit memory title/ });
  const thought = editor.getByRole("button", { name: "What do you remember?", exact: true });
  const note = editor.getByRole("textbox", { name: "What do you remember?" });
  const chips = editor.locator(".memory-chips");
  const noteValue = "We arrived before sunrise and watched the hills change colour.";
  const cloud = editor.locator(".cloud-panel");
  for (const width of matrix) {
    await page.setViewportSize(widths(width));
    await title.waitFor();
    await noOverflow(page);
    await shot(page, "detail-" + width);
  }
  await page.setViewportSize(widths(1440));
  await thought.click();
  await note.waitFor();
  await shot(page, "thought-cloud-desktop");
  await note.fill(noteValue);
  await page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/workspace")
    && response.request().postDataJSON()?.input?.op === "note" && response.ok());
  await page.keyboard.press("Escape");
  await cloud.waitFor({ state: "hidden" });
  assert.equal(await thought.evaluate((node) => node === document.activeElement), true);
  await visit(page, detail);
  await thought.click();
  await note.waitFor();
  assert.equal(await note.inputValue(), noteValue);
  await page.setViewportSize(widths(320));
  await noOverflow(page);
  const cloudBox = await bounds(cloud), titleBox = await bounds(title);
  assert.ok(cloudBox.y + cloudBox.height <= titleBox.y + 1);
  await title.focus();
  const focusedTitle = await bounds(title);
  const dock = await bounds(page.locator(".activity-dock"));
  assert.ok(focusedTitle.y + focusedTitle.height <= dock.y, "The Activity dock must leave focused editor controls visible");
  await shot(page, "thought-cloud-mobile");
  await page.setViewportSize(widths(1440));
  await thought.click();

  await title.click();
  const input = editor.getByRole("textbox", { name: "Memory title" });
  await input.fill("A quieter sunrise");
  await page.keyboard.press("Escape");
  await editor.getByRole("button", { name: /Edit memory title, Sunrise/ }).waitFor();
  await title.click();
  await input.fill("A quieter sunrise");
  const saved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/workspace")
    && response.request().postDataJSON()?.input?.fields?.title === "A quieter sunrise" && response.ok());
  await page.keyboard.press("Enter");
  await saved;
  await title.filter({ hasText: "A quieter sunrise" }).waitFor();

  assert.equal(await editor.getByRole("button", { name: "Edit memory description" }).count(), 0);
  await title.click();
  const { rows: [noteRevision] } = await pool.query<{ context_revision: number }>("SELECT context_revision FROM memory WHERE id=$1", [id]);
  const noteFromAnotherTab = await page.request.post("/api" + path + "/workspace", { headers: { origin }, data: {
    type: "story", memory: id, input: { op: "note", text: noteValue + " We packed before dawn.", noteRevision: noteRevision.context_revision },
  } });
  assert.ok(noteFromAnotherTab.ok(), await noteFromAnotherTab.text());
  const savedWithNote = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/workspace")
    && response.request().postDataJSON()?.input?.fields?.title === "When the hills changed colour" && response.ok());
  await input.fill("When the hills changed colour");
  await page.keyboard.press("Enter");
  await savedWithNote;
  await visit(page, detail);
  await title.filter({ hasText: "When the hills changed colour" }).waitFor();

  await pool.query("UPDATE memory SET note_printable=false WHERE id=$1", [id]);
  await visit(page, detail);
  await thought.click();
  await cloud.getByText(/This note is private/).waitFor();
  const noteIncluded = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/workspace")
    && response.request().postDataJSON()?.input?.op === "note" && response.ok());
  await cloud.getByRole("button", { name: "Include this note in the book" }).click();
  await noteIncluded;
  const { rows: [printable] } = await pool.query<{ note_printable: boolean }>("SELECT note_printable FROM memory WHERE id=$1", [id]);
  assert.equal(printable.note_printable, true);
  await thought.click();

  const spare = editor.locator(".curation-tile").filter({ has: page.getByRole("button", { name: "Open Coast photo 10.jpg" }) });
  await spare.hover();
  const picksSaved = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/workspace")
    && response.request().postDataJSON()?.input?.op === "selection" && response.ok());
  await spare.getByRole("button", { name: "Pick photo" }).click();
  await editor.getByText("5/7 picked", { exact: true }).waitFor();
  await picksSaved;
  await visit(page, detail);
  await editor.getByText("5/7 picked", { exact: true }).waitFor();
  await editor.getByLabel("Memory options").click();
  await editor.getByRole("button", { name: "Leave memory out of book" }).click();
  await editor.getByText("Memory left out of the book.").waitFor();
  await editor.getByRole("button", { name: "Undo", exact: true }).click();
  await editor.getByText("Memory included in the book.").waitFor();
  assert.equal(await editor.getByRole("slider").count(), 0);
  assert.equal(await editor.getByRole("button", { name: /Save note|Save [0-9]+ picks|Check text fit/ }).count(), 0);

  await pool.query(`INSERT INTO memory_story_draft(memory,revision,context,input,state,output)
    SELECT id,revision-1,'','{}','ready','{"title":"Draft from earlier","description":"An earlier draft."}' FROM memory WHERE id=$1`, [id]);
  await visit(page, detail);
  assert.equal(await editor.getByRole("heading", { name: "Draft from earlier" }).count(), 0);
  await title.filter({ hasText: "When the hills changed colour" }).waitFor();
  await visit(page, path + "?view=book");
  await page.getByRole("heading", { name: "Book pages" }).waitFor();
  assert.equal(await page.getByRole("slider").count(), 0);
  console.log("Detail matrix, note autosave, cancel, picks and late draft handling passed");
}

async function verifyTimeline(page: Page, fixture: Awaited<ReturnType<typeof seed>>) {
  const trip = randomUUID();
  const [first, second, third] = fixture.memories;
  const path = `/projects/${fixture.project}?view=memories`;
  await pool.query(`INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Coast trip','place')`, [trip, fixture.project]);
  await pool.query(`UPDATE memory SET trip=$1,grouping='time' WHERE id=ANY($2::uuid[])`, [trip, [first, second]]);
  await pool.query(`UPDATE memory SET grouping='uncertain' WHERE id=$1`, [third]);
  const section = page.locator(`[data-memory-trip="${trip}"]`);
  const tripCards = () => ids(section.locator("[data-memory-card]"), "data-memory-card");
  for (const width of matrix) {
    await page.setViewportSize(widths(width));
    await visit(page, path);
    await section.getByText(/2 memories · 29 photos/).waitFor();
    await memory(page, first).getByLabel("4 of 7 picked").waitFor();
    await memory(page, first).getByText(/18 photos/).waitFor();
    await memory(page, third).getByText("Check this grouping").waitFor();
    const heading = await bounds(section.locator(".timeline-trip-head"));
    const child = await bounds(memory(page, first));
    assert.ok(heading.y + heading.height <= child.y && heading.x <= child.x, "Trip header should stay above the children");
    await noOverflow(page);
    if ([390, 768, 1440].includes(width)) {
      await section.locator(".timeline-trip-head").evaluate((node) => node.scrollIntoView({ block: "center" }));
      await shot(page, `timeline-${width}`);
    }
  }
  await page.setViewportSize(widths(1440));
  const collapse = section.getByRole("button", { name: "Collapse Coast trip" });
  await collapse.focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await tripCards(), []);
  await visit(page, path);
  await section.getByRole("button", { name: "Expand Coast trip" }).click();
  assert.deepEqual(await tripCards(), [first, second]);

  await memory(page, first).getByRole("button", { name: /Reorder/ }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await tripCards(), [second, first]);
  await shot(page, "timeline-reorder-held", true);
  await page.keyboard.press("Enter");
  await page.getByText("Spread moved.").waitFor();
  await visit(page, path);
  assert.deepEqual(await tripCards(), [second, first]);

  await section.getByRole("button", { name: "Edit trip title, Coast trip" }).click();
  const title = section.getByRole("textbox", { name: "Trip title" });
  await title.fill("Week by the water");
  await title.press("Enter");
  await section.getByRole("button", { name: "Edit trip title, Week by the water" }).waitFor();
  await visit(page, path);
  await section.getByRole("button", { name: "Edit trip title, Week by the water" }).waitFor();

  await memory(page, third).getByLabel(/Move .* to a trip/).click();
  await memory(page, third).getByRole("button", { name: "Week by the water" }).click();
  await section.getByText(/3 memories · 32 photos/).waitFor();
  await visit(page, path);
  assert.deepEqual(await tripCards(), [second, first, third]);
  await page.getByRole("button", { name: "Regroup photos" }).click();
  const preview = page.getByRole("region", { name: "Regrouping preview" });
  await preview.getByText(/photos checked/).waitFor();
  await shot(page, "timeline-regroup-preview");
  await preview.getByRole("button", { name: "Apply regrouping" }).click();
  await page.getByText("Automatic memories regrouped.").waitFor();
  await visit(page, path);
  await section.getByText(/3 memories · 32 photos/).waitFor();
  console.log("Timeline counts, geometry, disclosure, sibling reorder, rename, reparent and regroup preview/apply passed");
}

async function verifyActivity(page: Page, fixture: Awaited<ReturnType<typeof seed>>) {
  const activity = page.getByRole("button", { name: /^Activity/ });
  const overlay = page.getByRole("complementary", { name: "Activity", exact: true });
  for (const width of matrix) {
    await page.setViewportSize(widths(width));
    await visit(page, "/projects/" + fixture.sparse);
    assert.equal(await page.locator(".wave-rail").getByRole("button", { name: /^Activity/ }).count(), 0);
    await activity.click();
    await overlay.getByText("Looking at photos · Will try again", { exact: true }).waitFor();
    await noOverflow(page);
    await shot(page, "activity-" + width);
    await page.keyboard.press("Escape");
    await overlay.waitFor({ state: "hidden" });
    assert.equal(await activity.evaluate((node) => node === document.activeElement), true);
  }
  await visit(page, "/photos");
  await activity.waitFor();
  await pool.query("UPDATE processing_task SET state='done',finished_at=now() WHERE kind='vision' AND input_key=$1", [fixture.assets[0]]);
  await activity.click();
  await overlay.getByText("Looking at photos · Ready", { exact: true }).waitFor();
  await overlay.getByRole("button", { name: "Clear completed" }).click();
  await overlay.getByText("No recent activity.").waitFor();
  assert.equal(await overlay.evaluate((node) => node === document.activeElement), true, "Clearing completed items should keep focus in Activity");
  await page.keyboard.press("Escape");
  await overlay.waitFor({ state: "hidden" });
  await activity.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("button", { name: /UX fixture/ }).evaluate((node) => node === document.activeElement), true);
  await shot(page, "activity-dismissed");
  assert.equal((await pool.query("SELECT 1 FROM processing_task WHERE input_key=$1", [fixture.assets[0]])).rowCount, 1);
  await pool.query("UPDATE processing_task SET state='blocked',finished_at=NULL WHERE kind='vision' AND input_key=$1", [fixture.assets[0]]);
  console.log("Account-wide floating activity, reconnect snapshot and dismissal passed");
}

async function verifyTransactions(page: Page, fixture: Awaited<ReturnType<typeof seed>>) {
  const [left, right, next] = fixture.memories;
  const [pin, otherPin] = [fixture.assets[6], fixture.assets[24]];
  const base = "/api/projects/" + fixture.project + "/workspace";
  const revision = async () => (await pool.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1", [fixture.project])).rows[0].revision;
  const post = (input: object) => page.request.post(base, { headers: { origin }, data: { type: "board", input } });
  const pickOrder = async (memory: string) => (await pool.query<{ asset: string; pinned: boolean }>(
    "SELECT asset,pinned FROM selection_item WHERE memory=$1 ORDER BY position", [memory])).rows;
  const undo = async (change: string) => {
    const response = await post({ op: "undo", change });
    assert.ok(response.ok(), await response.text());
  };
  const leftBefore = await pickOrder(left), rightBefore = await pickOrder(right);
  const originalRevision = await revision();
  const rejected = await post({ op: "move", request: randomUUID(), revision: originalRevision, assets: [pin], target: { kind: "memory", memory: right, beforePhoto: null } });
  assert.equal(rejected.status(), 409);
  assert.equal((await rejected.json()).code, "SELECTION_LIMIT");
  assert.equal(await revision(), originalRevision);
  assert.deepEqual(await pickOrder(left), leftBefore);
  assert.deepEqual(await pickOrder(right), rightBefore);

  const candidate = fixture.assets[12];
  const reorder = await post({ op: "move", request: randomUUID(), revision: originalRevision, assets: [candidate],
    target: { kind: "memory", memory: left, beforePhoto: pin } });
  assert.ok(reorder.ok(), await reorder.text());
  assert.equal((await pool.query("SELECT board_position FROM project_asset WHERE project=$1 AND asset=$2", [fixture.project, candidate])).rows[0].board_position, 1);
  assert.deepEqual(await pickOrder(left), leftBefore);
  await undo((await reorder.json()).change);

  const current = await revision();
  const request = randomUUID();
  const move = { op: "move", request, revision: current, assets: [otherPin, pin], target: { kind: "new", before: next } };
  const moved = await post(move);
  assert.ok(moved.ok(), await moved.text());
  const result = await moved.json();
  assert.deepEqual((await pickOrder(result.memory)).map(({ asset, pinned }) => [asset, pinned]).sort(), [[otherPin, true], [pin, true]].sort());
  const replay = await post(move);
  assert.deepEqual(await replay.json(), result);
  assert.equal(await revision(), current + 1);
  await undo(request);
  assert.deepEqual(await pickOrder(left), leftBefore);
  assert.deepEqual(await pickOrder(right), rightBefore);
  console.log("Atomic cap rollback, candidate order, multi-memory pins and idempotent replay passed");
}

async function verifyAccessibility(page: Page, fixture: Awaited<ReturnType<typeof seed>>, axePath: string) {
  const source = await readFile(axePath, "utf8");
  const scans: unknown[] = [];
  const projects = "/projects/";
  for (const [name, route] of [["gallery", projects + fixture.sparse], ["board", projects + fixture.project + "?view=memories"],
    ["editor", projects + fixture.project + "?view=memories&memory=" + fixture.memories[0]]]) {
    await page.setViewportSize(widths(390));
    await visit(page, route);
    if (name === "gallery") await gallery(page).locator(".tile-image").first().click();
    if (name === "editor") await page.getByRole("button", { name: "What do you remember?" }).click();
    await page.addScriptTag({ content: source });
    const scan = await page.evaluate(async () => {
      const axe = (window as Window & { axe?: { run: (options: unknown) => Promise<{ passes: unknown[];
        violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe!;
      const result = await axe.run({ runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
      return { passes: result.passes.length, violations: result.violations.map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map((node) => node.target) })) };
    });
    scans.push({ name, ...scan });
    assert.deepEqual(scan.violations, [], "Accessibility violations in " + name);
  }
  await writeFile(root + "/accessibility.json", JSON.stringify(scans, null, 2));
  console.log("Automated WCAG checks passed in the gallery lightbox, memory board and thought cloud");
}

async function verifyBrowsers(fixture: Awaited<ReturnType<typeof seed>>) {
  for (const type of [firefox, webkit]) {
    const browser = await type.launch();
    try {
      const context = await browser.newContext({ baseURL: origin, viewport: widths(390), timezoneId: "Australia/Sydney", reducedMotion: "reduce" });
      await authenticate(context, fixture.token);
      const page = await context.newPage();
      await visit(page, "/projects/" + fixture.sparse);
      await geometry(gallery(page), 5);
      await noOverflow(page);
      await gallery(page).locator(".tile-image").first().click();
      await page.getByRole("dialog", { name: "Photo viewer" }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog", { name: "Photo viewer" }).waitFor({ state: "hidden" });
      await shot(page, type.name() + "-390");
    } finally { await browser.close(); }
  }
}

async function verifyTouch(browser: Awaited<ReturnType<typeof chromium.launch>>, fixture: Awaited<ReturnType<typeof seed>>) {
  const context = await browser.newContext({ baseURL: origin, viewport: widths(390), hasTouch: true, isMobile: true });
  await authenticate(context, fixture.token);
  const page = await context.newPage();
  try {
    await visit(page, "/projects/" + fixture.sparse);
    const tile = gallery(page).locator(".tile-image").first();
    await tile.scrollIntoViewIfNeeded();
    const box = await bounds(tile);
    const input = await context.newCDPSession(page);
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await gallery(page).getByText("1 selected", { exact: true }).waitFor();
    await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const toolbar = page.getByRole("toolbar", { name: "Selected photo actions" });
    assert.ok(await toolbar.locator("button").evaluateAll((buttons) => buttons.every((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })));
    await shot(page, "touch-selection");
    await page.getByRole("button", { name: "Clear selection" }).tap();
    await tile.tap();
    const dialog = page.getByRole("dialog", { name: "Photo viewer" });
    await dialog.waitFor();
    const frame = await bounds(dialog.locator(".lightbox-frame"));
    const y = frame.y + frame.height * .5;
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: frame.x + frame.width * .75, y }] });
    await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: frame.x + frame.width * .25, y }] });
    await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await dialog.getByRole("button", { name: "Previous photo" }).waitFor();
    await dialog.locator("img:not(.loading)").evaluate((image: HTMLImageElement) => image.decode());
    await dialog.getByRole("button", { name: "Close photo" }).tap();
    await dialog.waitFor({ state: "hidden" });
    const openedFrom = await tile.elementHandle();
    await page.waitForFunction((node) => node === document.activeElement, openedFrom, { timeout: 4000 });
    assert.ok(await tile.evaluate((node) => node === document.activeElement));

    await visit(page, "/projects/" + fixture.project + "?view=memories");
    await page.locator('[data-board-view="compact"]').waitFor();
    const first = memory(page, fixture.memories[0]);
    const second = memory(page, fixture.memories[1]);
    await second.evaluate((node) => node.scrollIntoView({ block: "center" }));
    const grip = await bounds(first.getByRole("button", { name: /Reorder/ }));
    const destination = await bounds(second);
    const start = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    const end = { x: destination.x + destination.width * .67, y: destination.y + destination.height * .72 };
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
    await page.locator(".drag-memory").waitFor();
    for (const fraction of [.2, .4, .6, .8, 1]) await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{
      x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction,
    }] });
    await page.waitForFunction(([before, moved]) => {
      const visible = document.querySelectorAll("[data-board-list] > [data-memory-card]");
      return visible[0]?.getAttribute("data-memory-card") === before && visible[1]?.getAttribute("data-memory-card") === moved;
    }, [fixture.memories[1], fixture.memories[0]]);
    await shot(page, "touch-drag-held", true);
    await input.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await page.waitForFunction((id) => document.querySelector("[data-board-list] > [data-memory-card]")?.getAttribute("data-memory-card") === id, fixture.memories[0]);
    console.log("Touch long press, selection, lightbox swipe, focus return and held reorder passed");
  } catch (error) {
    await shot(page, "touch-failure", true);
    throw error;
  } finally { await context.close(); }
}

async function main() {
  await mkdir(output, { recursive: true });
  const fixture = await seed();
  const softwareWebGL = process.env.WAVE31_SOFTWARE_WEBGL === "1";
  const browser = await chromium.launch(softwareWebGL ? {
    args: ["--disable-gpu-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  } : undefined);
  try {
    const context = await browser.newContext({ baseURL: origin, timezoneId: "Australia/Sydney", viewport: widths(1440) });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    page.setDefaultTimeout(18_000);
    page.on("pageerror", (error) => console.error("Browser error:", error.message));
    const boardOnly = process.argv.includes("--board-only");
    const detailOnly = process.argv.includes("--detail-only");
    const activityOnly = process.argv.includes("--activity-only");
    const touchOnly = process.argv.includes("--touch-only");
    const galleryOnly = process.argv.includes("--gallery-only");
    const axe = process.env.WAVE31_AXE_SOURCE;
    if (process.argv.includes("--tree-only")) { await verifyTimeline(page, fixture); return; }
    if (process.argv.includes("--release-only")) { await verifyRelease020(page); return; }
    if (process.argv.includes("--transaction-only")) { await verifyTransactions(page, fixture); return; }
    if (detailOnly) { await verifyDetail(page, fixture); return; }
    if (process.argv.includes("--accessibility-only")) {
      assert.ok(axe, "Set WAVE31_AXE_SOURCE to the pinned axe-core browser script.");
      await verifyAccessibility(page, fixture, axe);
      return;
    }
    if (touchOnly) { await verifyTouch(browser, fixture); await verifyBrowsers(fixture); return; }
    if (!boardOnly && !detailOnly && !activityOnly) await verifyGallery(page, fixture);
    if (!boardOnly && !galleryOnly) {
      if (!activityOnly) await verifyDetail(page, fixture);
      const isolatedActivity = activityOnly ? fixture : await seed();
      await authenticate(context, isolatedActivity.token);
      await verifyActivity(page, isolatedActivity);
      await verifyTouch(browser, fixture);
      await verifyBrowsers(fixture);
      if (axe) {
        await authenticate(context, fixture.token);
        await verifyAccessibility(page, fixture, axe);
      }
    }
    if (!galleryOnly && !detailOnly && !activityOnly) {
      const filmed = await browser.newContext({ baseURL: origin, timezoneId: "Australia/Sydney", viewport: widths(1440),
        recordVideo: { dir: root + "/video", size: { width: 1440, height: 960 } } });
      await authenticate(filmed, fixture.token);
      const board = await filmed.newPage();
      board.setDefaultTimeout(18_000);
      board.on("pageerror", (error) => console.error("Browser error:", error.message));
      try { await verifyBoard(board, fixture); await verifyTransactions(board, fixture); }
      catch (error) { await shot(board, "board-failure", true); throw error; }
      finally {
        await filmed.close();
        await board.video()?.saveAs(root + "/board-interactions.webm");
      }
    }
    if (!boardOnly && !detailOnly && !activityOnly && !galleryOnly) await verifyRelease020(page);
    if (!detailOnly && !activityOnly && !galleryOnly) {
      const timeline = await seed();
      await authenticate(context, timeline.token);
      await verifyTimeline(page, timeline);
    }
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
