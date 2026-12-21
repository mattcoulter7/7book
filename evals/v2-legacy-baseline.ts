import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool, transaction, type Tx } from "@7book/db";
import { groupPhoto } from "@7book/domain/memory-grouping";

async function example(count: 39 | 523) {
  const owner = randomUUID(), project = randomUUID();
  const photos = Array.from({ length: count }, (_, index) => {
    const examplePlace = index < 16 || index >= 30 ? "Museum" : index < 19 ? null : "Café";
    const place = count === 39 ? examplePlace : index % 11 ? "Place " + index % 7 : null;
    const day = count === 39 ? index < 35 ? 1 : 2 : index % 13 + 1;
    const minute = count === 39 ? index < 16 ? index : index < 19 ? 45 : index < 30 ? (index - 19) * 4 : index - 30 : index % 60;
    const hour = count === 39 ? index < 19 || index >= 35 ? 9 : index < 30 ? 10 : 14 : 10;
    const raw = { "ExifIFD:DateTimeOriginal": `2025:02:${String(day).padStart(2, "0")} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`,
      ...(place ? { "7book:Corrections": { placeLabel: place, latitude: -37.8, longitude: 145 + (count === 39 ? Number(place === "Café") : index % 7) * .005 } } : {}) };
    return { asset: randomUUID(), raw, place, day: `2025-02-${String(day).padStart(2,"0")}`, index };
  });
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'legacy-fixture',$1::uuid::text,'Legacy fixture',true)", [owner]);
    await tx.query("INSERT INTO project(id,owner,title) VALUES ($1,$2,'Legacy comparison')", [project, owner]);
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
      SELECT asset,$1,replace(asset::text,'-',''),asset::text,100,'Fixture '||index,4000,3000,'ready'
      FROM jsonb_to_recordset($2::jsonb) x(asset uuid,index int)`, [owner, JSON.stringify(photos)]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical)
      SELECT asset,2,raw,'{}' FROM jsonb_to_recordset($1::jsonb) x(asset uuid,raw jsonb)`, [JSON.stringify(photos)]);
    await tx.query(`INSERT INTO project_asset(project,owner,asset) SELECT $1,$2,asset FROM jsonb_to_recordset($3::jsonb) x(asset uuid)`, [project, owner, JSON.stringify(photos)]);
  });
  let fullScans = 0, scannedRows = 0;
  const start = performance.now();
  for (const photo of photos) await transaction(async (tx) => {
    const counted = Object.create(tx) as Tx;
    counted.query = (async (...args: Parameters<Tx["query"]>) => {
      const result = await (tx.query as Function).apply(tx, args);
      if (typeof args[0] === "string" && args[0].includes("AS held") && args[0].includes("pa.project=$1")) {
        fullScans++; scannedRows += result.rows.length;
      }
      return result;
    }) as Tx["query"];
    await groupPhoto(counted, { id: project, timezone: "Australia/Sydney", timezone_confirmed: true }, { asset: photo.asset, raw: photo.raw, overrides: {} });
  });
  const { rows } = await pool.query<{ memory: string; asset: string }>("SELECT memory,asset FROM memory_asset WHERE project=$1", [project]);
  const labels = new Map<string, typeof photos[number]>(photos.map((photo) => [photo.asset, photo]));
  const keys = new Map<string, Set<string>>();
  let unknownInMemory = 0;
  for (const row of rows) {
    const { place, day } = labels.get(row.asset)!;
    if (!place) { unknownInMemory++; continue; }
    const key = `${place}/${day}`;
    const memories = keys.get(key) ?? new Set<string>();
    memories.add(row.memory);
    keys.set(key, memories);
  }
  return { photos: count, legacyMemories: new Set(rows.map(({ memory }) => memory)).size, knownKeys: keys.size,
    sameKeyInMultipleMemories: [...keys.values()].filter((memory) => memory.size > 1).length, unknownInMemory, fullScans, scannedRows,
    groupingElapsedMs: Math.round(performance.now() - start), providerCalls: 0 };
}

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  for (const count of [39, 523] as const) console.log(JSON.stringify(await example(count)));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
