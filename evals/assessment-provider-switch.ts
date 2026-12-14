import assert from "node:assert/strict";
import { lock } from "@7book/ai";
import { pool } from "@7book/db";
import { seed } from "./wave31-fixture";

async function main() {
  process.env.ASSESSMENT_ROUTE_VERSION = "gpt-6.2-sol";
  process.env.ASSESSMENT_COMPATIBLE_ROUTE_VERSIONS = "gemini-3.1-flash-lite";
  process.env.COMPARISON_ROUTE_VERSION = "gpt-6.2-sol";
  process.env.COMPARISON_COMPATIBLE_ROUTE_VERSIONS = "gemini-3.1-flash-lite";
  const { editorialVersion, readableEditorialVersions, rubric } = await import("@7book/ai/editorial");
  const { readBook } = await import("@7book/domain/books");
  const { readBookPhotos } = await import("@7book/domain/photos");
  const { readMemory } = await import("@7book/domain/memories");
  const { curationInput } = await import("@7book/domain/curation-state");
  const { project, memories, assets } = await seed();
  const asset = assets[6];
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [project]);
  await pool.query("UPDATE project_asset SET included=false WHERE project=$1 AND asset<>ALL($2::uuid[])", [project, [asset, assets[7]]]);
  const gemini = readableEditorialVersions.find((value) => value.startsWith("gemini-3.1-flash-lite:editorial-prompt4:"));
  assert.ok(gemini);
  await pool.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
    SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, lock.preprocessingVersion]);
  const save = (version: string, score: number) => pool.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
    SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`, [asset, rubric, version, { score, tags: ["coast"] }]);
  await save(gemini, 91);
  assert.equal((await readBook(owner, project))?.photos.find((photo) => photo.id === asset)?.score, 91);
  assert.equal((await readBookPhotos(owner, project))?.photos.find((photo) => photo.id === asset)?.stage, "Rated");
  assert.equal((await readMemory(owner, project, memories[0]))?.photos.find((photo) => photo.id === asset)?.legacy?.score, 91);
  const input = await curationInput(pool, memories[0]);
  assert.equal(input.compatibleSnapshots.length, 2);
  await pool.query(`INSERT INTO memory_curation(memory,snapshot,scores,ballots) VALUES ($1,$2,$3,$4)`,
    [memories[0], input.compatibleSnapshots[1], { [asset]: .9 }, JSON.stringify([{ forward: [asset, assets[7]], reverse: [assets[7], asset] }])]);
  assert.equal((await readMemory(owner, project, memories[0]))?.suggestion.comparison?.scores[asset], .9);
  await save(editorialVersion, 92);
  assert.equal((await readBook(owner, project))?.photos.find((photo) => photo.id === asset)?.score, 92);
  await pool.query("UPDATE asset_derivative SET checksum=checksum||'changed' WHERE asset=$1 AND purpose='analysis'", [asset]);
  assert.equal((await readBook(owner, project))?.photos.find((photo) => photo.id === asset)?.score, null);
  assert.equal((await readBookPhotos(owner, project))?.photos.find((photo) => photo.id === asset)?.stage, "Not rated yet");
  console.log("Books and galleries retain a compatible photo rating, prefer the new model rating, and discard ratings for a changed image.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
