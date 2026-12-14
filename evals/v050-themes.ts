import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { authenticate, origin, seed } from "./wave31-fixture";
import { pool, transaction } from "@7book/db";
import { editorialVersion, previousEditorialVersion, rubric } from "@7book/ai/editorial";
import { refreshThemeMemories } from "@7book/domain/memory-grouping";

async function main() {
  const fixture = await seed();
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  const project = randomUUID();
  const edited = randomUUID();
  const outing = randomUUID();
  const unrelated = randomUUID();
  const fixtures = [
    { day: "2025:06:01", tags: ["gelato", "dessert"] },
    { day: "2025:07:14", tags: ["gelato"] },
    { day: "2025:08:19", tags: ["gelato"] },
    { day: "2025:06:09", tags: ["coffee"] },
    { day: "2025:07:26", tags: ["coffee"] },
    { day: "2025:08:25", tags: ["coffee"] },
    { day: "2025:08:10", tags: ["gelato"], memory: outing, time: "12:00:00" },
    { day: "2025:08:10", tags: ["gelato"], memory: outing, time: "12:04:00" },
    { day: "2025:08:31", tags: ["gelato"], memory: edited },
    { day: "2025:05:10", tags: ["stained glass"], memory: unrelated },
    { day: "2025:05:20", tags: ["river kayak"], memory: unrelated },
  ];
  const assets = fixture.assets.slice(0, fixtures.length);
  await transaction(async (tx) => {
    await tx.query("INSERT INTO project(id,owner,title,refresh_themes_at) VALUES ($1,$2,'Recurring outings',now())", [project, owner]);
    await tx.query(`INSERT INTO memory(id,project,position,title,grouping,protected) VALUES
      ($1,$3,10,'An afternoon outing','time',false),($2,$3,11,'Our own gelato memory','manual',true),
      ($4,$3,12,'An unrelated set of photos','time',false)`, [outing, edited, project, unrelated]);
    for (const [index, item] of fixtures.entries()) {
      const asset = assets[index];
      const memory = item.memory ?? randomUUID();
      if (!item.memory) await tx.query("INSERT INTO memory(id,project,position,title,grouping) VALUES ($1,$2,$3,'One photo','time')", [memory, project, index + 1]);
      const checksum = createHash("sha256").update(asset).digest("hex");
      await tx.query("UPDATE asset_metadata SET raw=$2 WHERE asset=$1", [asset, {
        "ExifIFD:DateTimeOriginal": `${item.day} ${item.time ?? "12:00:00"}`,
      }]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)", [project, owner, asset]);
      await tx.query("INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'suggested',$3)", [memory, project, asset]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',preprocess_version,storage_key,width,height,$2 FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, checksum]);
      const result = index === 1 ? { sceneTags: [], objects: ["gelato"] } : { tags: item.tags };
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES ($1,$2,$3,$4,$5,0)`,
        [asset, rubric, index === 1 ? previousEditorialVersion : editorialVersion, checksum, { ...result, score: 70 }]);
    }
  });
  await refreshThemeMemories();
  const state = async () => (await pool.query<{ id: string; title: string; grouping: string; trip: string | null; assets: string[] }>(`SELECT m.id,m.title,m.grouping,m.trip,
    array_agg(ma.asset ORDER BY ma.asset) AS assets FROM memory m JOIN memory_asset ma ON ma.memory=m.id
    WHERE m.project=$1 GROUP BY m.id ORDER BY m.title`, [project])).rows;
  const rows = await state();
  assert.equal(rows.length, 5);
  for (const [title, group] of [["Gelato", assets.slice(0, 3)], ["Coffee", assets.slice(3, 6)]] as const) {
    const theme = rows.find((row) => row.title === title);
    assert.ok(theme);
    assert.equal(theme.grouping, "theme");
    assert.equal(theme.trip, null);
    assert.deepEqual(theme.assets, group.toSorted());
  }
  assert.deepEqual(rows.find((row) => row.id === outing)?.assets, assets.slice(6, 8).toSorted());
  assert.deepEqual(rows.find((row) => row.id === edited)?.assets, [assets[8]]);
  assert.deepEqual(rows.find((row) => row.id === unrelated)?.assets, assets.slice(9).toSorted());

  await mkdir(".local/v050-evidence", { recursive: true });
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await authenticate(context, fixture.token);
    const page = await context.newPage();
    await page.goto(`${origin}/projects/${project}?view=memories`);
    await page.getByRole("heading", { name: "Gelato", exact: true }).waitFor();
    assert.equal(await page.getByText("Recurring theme", { exact: true }).count(), 2);
    await page.getByRole("button", { name: "Regroup photos", exact: true }).tap();
    await page.getByText("2 recurring themes bring together single photos from different days.").waitFor();
    await page.screenshot({ path: ".local/v050-evidence/theme-regroup-390.png" });
    await page.getByRole("button", { name: "Apply regrouping", exact: true }).tap();
    await page.getByText("Automatic memories regrouped.").waitFor();
    await page.reload();
    await page.getByRole("heading", { name: "Coffee", exact: true }).waitFor();
    const regrouped = await state();
    assert.deepEqual(regrouped.filter((row) => row.grouping === "theme"), rows.filter((row) => row.grouping === "theme"));
    assert.deepEqual(regrouped.find((row) => row.id === edited)?.assets, [assets[8]]);
    console.log("Recurring themes kept normal outings and reviewed memories intact and survived regrouping and reload.");
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
