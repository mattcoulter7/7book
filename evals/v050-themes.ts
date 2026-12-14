import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { authenticate, origin, seed } from "./wave31-fixture";
import { pool, transaction } from "@7book/db";
import { retireTagMemories } from "@7book/domain/memory-grouping";
import { photoReview } from "@7book/domain/photo-review";
import { inspectAsset } from "@7book/domain/account-gallery";

async function main() {
  const fixture = await seed();
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  const project = randomUUID();
  const [first, second, edited, outing, partial] = Array.from({ length: 5 }, () => randomUUID());
  const photos = fixture.assets.slice(0, 12);
  const groups = [
    { id: first, title: "Glasses", grouping: "theme", protected: false, photos: photos.slice(0, 3) },
    { id: second, title: "Coffee", grouping: "theme", protected: false, photos: photos.slice(3, 6) },
    { id: edited, title: "Our own memory", grouping: "theme", protected: true, photos: photos.slice(6, 8) },
    { id: outing, title: "An afternoon outing", grouping: "time", protected: false, photos: photos.slice(8, 10) },
    { id: partial, title: "A photo is being prepared", grouping: "theme", protected: false, photos: photos.slice(10) },
  ];
  await transaction(async (tx) => {
    await tx.query("INSERT INTO project(id,owner,title,retire_tag_memories_at) VALUES ($1,$2,'Recurring outings',now())", [project, owner]);
    for (const [index, group] of groups.entries()) {
      await tx.query(`INSERT INTO memory(id,project,position,title,grouping,protected,theme_tag) VALUES
        ($1,$2,$3,$4,$5,$6,CASE WHEN $5='theme' THEN lower($4) END)`,
      [group.id, project, index + 1, group.title, group.grouping, group.protected]);
      for (const [shot, asset] of group.photos.entries()) {
        await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)", [project, owner, asset]);
        await tx.query("INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'suggested',$3)", [group.id, project, asset]);
        const month = group.id === outing ? 6 : 6 + shot;
        const day = group.id === second ? "14" : "10";
        const raw = { "ExifIFD:DateTimeOriginal": "2025:0" + month + ":" + day + " 12:00:00",
          ...(group.id === edited && shot === 1 ? { "Composite:GPSLatitude": -37.82, "Composite:GPSLongitude": 144.96 } : {}) };
        await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [asset, raw]);
      }
    }
    await tx.query("UPDATE asset SET state='queued' WHERE id=$1", [photos[11]]);
    await tx.query("UPDATE memory SET location_confirmed=true,location='Crown',latitude=-37.82,longitude=144.96 WHERE id=$1", [edited]);
  });
  await retireTagMemories();
  const state = async () => (await pool.query<{ id: string; title: string; grouping: string; assets: string[] }>(`SELECT m.id,m.title,m.grouping,
    array_agg(ma.asset ORDER BY ma.asset) AS assets FROM memory m JOIN memory_asset ma ON ma.memory=m.id
    WHERE m.project=$1 GROUP BY m.id ORDER BY m.id`, [project])).rows;
  const rows = await state();
  assert.equal(rows.length, 9);
  assert.ok(rows.every(({ grouping }) => grouping !== "theme"));
  assert.ok(photos.slice(0, 6).every((asset) => rows.some(({ assets }) => assets.length === 1 && assets[0] === asset)));
  assert.deepEqual(rows.find(({ id }) => id === edited)?.assets, photos.slice(6, 8).toSorted());
  assert.deepEqual(rows.find(({ id }) => id === outing)?.assets, photos.slice(8, 10).toSorted());
  assert.deepEqual(rows.find(({ id }) => id === partial)?.assets, photos.slice(10).toSorted());
  assert.equal((await photoReview(owner, project, undefined, undefined, undefined, photos[6])).suggestions, 0);
  assert.equal((await inspectAsset(owner, photos[6], project)).nearby, null);

  await mkdir(".local/v050-evidence", { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    await page.goto(`${origin}/projects/${project}?view=memories`);
    await page.locator(`[data-memory-card="${edited}"]`).getByRole("heading", { name: "Crown", exact: true }).waitFor();
    assert.equal(await page.getByText("Recurring theme", { exact: true }).count(), 0);
    await page.getByRole("button", { name: "Regroup photos", exact: true }).tap();
    await page.getByRole("button", { name: "Apply regrouping", exact: true }).waitFor();
    await page.screenshot({ path: ".local/v050-evidence/theme-regroup-390.png" });
    await page.getByRole("button", { name: "Apply regrouping", exact: true }).tap();
    await page.getByText("Automatic memories regrouped.").waitFor();
    await page.reload();
    await page.locator(`[data-memory-card="${edited}"]`).getByRole("heading", { name: "Crown", exact: true }).waitFor();
    const regrouped = await state();
    assert.ok(regrouped.every(({ grouping }) => grouping !== "theme"));
    assert.deepEqual(regrouped.find(({ id }) => id === edited)?.assets, photos.slice(6, 8).toSorted());
    assert.deepEqual(regrouped.find(({ id }) => id === partial)?.assets, photos.slice(10).toSorted());
  } finally { await browser.close(); }
  console.log("Automatic tag groups retired, protected photo assignments survived, and months-apart photos could not supply a location.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
