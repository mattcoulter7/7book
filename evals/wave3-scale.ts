import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { pool, transaction } from "../packages/db";

async function run() {
  const origin = process.env.APP_ORIGIN;
  const secret = process.env.BETTER_AUTH_SECRET;
  assert.ok(origin && secret);
  const { rows: [fixture] } = await pool.query<{ owner: string; asset: string; token: string }>(`SELECT a.owner,a.id AS asset,s.token
    FROM asset a JOIN app_profile p ON p.id=a.owner JOIN session s ON s."userId"=p.id::text
    WHERE p.issuer='wave3-fixture' AND a.state='ready' AND s."expiresAt">now() AND a.name NOT LIKE 'Virtual gallery fixture %'
    AND EXISTS(SELECT 1 FROM asset_derivative d WHERE d.asset=a.id AND d.purpose='thumb')
    ORDER BY a.created_at LIMIT 1`);
  assert.ok(fixture, "Run the browser fixture first.");
  const { rows: [{ count }] } = await pool.query<{ count: number }>(
    "SELECT count(*)::int FROM asset WHERE owner=$1 AND name LIKE 'Virtual gallery fixture %'", [fixture.owner]);
  if (!count) await transaction(async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`INSERT INTO asset(owner,sha256,original_key,bytes,name,width,height,mime,state)
      SELECT owner,encode(sha256(convert_to($2 || '/' || idx,'UTF8')),'hex'),original_key,bytes,
        'Virtual gallery fixture ' || idx || '.jpg',width,height,mime,'ready'
      FROM asset,generate_series(1,1050) idx WHERE id=$1 RETURNING id`, [fixture.asset, randomUUID()]);
    const ids = rows.map(({ id }) => id);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT item.asset,'thumb',d.preprocess_version,d.storage_key,d.width,d.height,d.checksum
      FROM asset_derivative d,unnest($2::uuid[]) item(asset) WHERE d.asset=$1 AND d.purpose='thumb'`, [fixture.asset, ids]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical)
      SELECT asset,2,jsonb_build_object('ExifIFD:DateTimeOriginal',
        to_char(timestamp '2025-02-01 12:00:00'+(position % 7) * interval '1 day','YYYY:MM:DD HH24:MI:SS')),'{}'
      FROM unnest($1::uuid[]) WITH ORDINALITY photos(asset,position)`, [ids]);
  });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, timezoneId: "Australia/Melbourne" });
    const signature = createHmac("sha256", secret).update(fixture.token).digest("base64");
    await context.addCookies([{ name: "better-auth.session_token", value: encodeURIComponent(fixture.token + "." + signature), url: origin }]);
    const page = await context.newPage();
    const requests = new Set<string>();
    page.on("request", (request) => { if (request.url().endsWith("/thumbnail")) requests.add(request.url()); });
    const start = performance.now();
    await page.goto(origin + "/photos");
    await page.locator(".tile-image").first().waitFor();
    const first = Math.round(performance.now() - start);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    const tiles = page.locator(".tile-image");
    await tiles.nth(0).click();
    await tiles.nth(3).click({ modifiers: ["Shift"] });
    await page.getByText("4 selected", { exact: true }).waitFor();
    const old = await tiles.first().locator("img").getAttribute("src");
    const scroll = page.locator(".gallery-scroll");
    const scrollStart = performance.now();
    await scroll.evaluate((node) => { node.scrollTop = node.scrollHeight - node.clientHeight - 25; });
    await page.waitForFunction(() => (document.querySelector(".gallery-scroll")?.scrollTop ?? 0) > 1000);
    await page.waitForFunction((before) => document.querySelector(".tile-image img")?.getAttribute("src") !== before, old);
    const changed = Math.round(performance.now() - scrollStart);
    const candidates = await scroll.evaluate((container) => {
      const region = container.getBoundingClientRect();
      return Array.from(container.querySelectorAll(".tile-image img")).flatMap((image) => {
        const frame = image.getBoundingClientRect();
        return frame.top >= region.top + 4 && frame.bottom <= region.bottom - 4 ? [image.getAttribute("src")] : [];
      });
    });
    assert.ok(candidates.length >= 3, "Expected a visible photo row at the new scroll position");
    await page.locator(`.tile-image:has(img[src="${candidates[0]}"])`).click({ modifiers: ["Control"] });
    await page.locator(`.tile-image:has(img[src="${candidates[2]}"])`).click({ modifiers: ["Shift"] });
    await page.getByText("7 selected", { exact: true }).waitFor();
    assert.ok(await tiles.count() < 160);
    assert.ok(requests.size < 240);
    console.log(JSON.stringify({ fixtureAssets: 1050, firstRenderMs: first, scrollMs: changed, renderedTiles: await tiles.count(),
      thumbnailRequests: requests.size, preservedDisjointSelection: 7 }));
  } finally { await browser.close(); }
}
run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
