import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pool, transaction } from "@7book/db";
import { readBook, editBook } from "@7book/domain/books";
import { storagePath } from "@7book/storage";

// Run this fixture from the immutable previous release worktree, with its actual
// renderer and image service running. It creates a real export before conflicting
// historical edits are made, then the latest migration test checks its bytes.
async function main() {
  assert.ok(["/seven_programme_upgrade", "/seven_latest_upgrade", "/seven_programme_legacy_upgrade"].includes(new URL(process.env.DATABASE_URL!).pathname), "Use an isolated upgrade database.");
  const owner = randomUUID(), viewer = randomUUID(), original = randomUUID(), memory = randomUUID();
  const token = randomUUID();
  const assets = [randomUUID(), randomUUID()];
  const originals = new Map<string, { key: string; digest: string; bytes: number; width: number; height: number }>();
  const source = `.local/programme-seed-legacy/${owner}`;
  await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", source]);
  await mkdir(storagePath(`fixtures/${owner}`), { recursive: true });
  for (const [index, asset] of assets.entries()) {
    const bytes = await readFile(`${source}/photo-${index}.jpg`);
    const key = `fixtures/${owner}/${asset}.jpg`;
    await writeFile(storagePath(key), bytes);
    originals.set(asset, { key, bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex"),
      width: index === 0 ? 2400 : 1800, height: index === 0 ? 1800 : 2400 });
  }
  async function finished(job: string) {
    const deadline = Date.now() + 120_000;
    for (;;) {
      const { rows: [result] } = await pool.query<{ state: string; artifact: { key: string; pages: number; pdfBytes: number; pageImages: boolean }; issue: string }>(
        "SELECT state,artifact,issue FROM export_job WHERE id=$1", [job]);
      assert.notEqual(result.state, "failed", result.issue);
      if (result.state === "done") {
        assert.ok(result.artifact.pages && result.artifact.pageImages);
        return result.artifact;
      }
      assert.ok(Date.now() < deadline, "Conversion export did not render");
      await delay(500);
    }
  }
  await transaction(async (tx) => {
    for (const id of [owner, viewer]) await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'v2-conversion',$1::uuid::text,'Fixture',true)", [id]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner,"Conversion fixture",owner + "@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())', [owner, token]);
    await tx.query("INSERT INTO project(id,owner,title,pipeline_version) VALUES ($1,$2,'Original book',1)", [original, owner]);
    await tx.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,'edit')", [original, viewer]);
    await tx.query(`INSERT INTO memory(id,project,position,title,title_manual,location,location_confirmed,start_date,end_date,
      selection_accepted,automatic_picks,context_note,note_printable) VALUES ($1,$2,1,'Our museum',true,'Museum',true,'2025-02-01','2025-02-01',true,false,'Our day',true)`, [memory, original]);
    const corrections = { placeLabel: "Museum", latitude: -37.8, longitude: 145, placeEvidence: "confirmed" };
    for (const asset of assets) {
      const file = originals.get(asset)!;
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES ($1,$2,$3,$4,$5,'Museum photo',$6,$7,'ready')`, [asset, owner, file.digest, file.key, file.bytes, file.width, file.height]);
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,storage_key,width,height,checksum)
        SELECT $1,purpose,$2,$3,$4,$5 FROM (VALUES ('thumb'),('preview')) d(purpose)`, [asset,file.key,file.width,file.height,file.digest]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,corrections) VALUES ($1,2,$2,'{}',$3)",
        [asset, { "ExifIFD:DateTimeOriginal": "2025:02:01 10:00:00", "7book:Corrections": corrections }, corrections]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES ($1,$2,$3)", [original, owner, asset]);
      await tx.query("INSERT INTO memory_asset(memory,project,asset,stack,provenance,focal_x) VALUES ($1,$2,$3,$3,'confirmed',.7)", [memory, original, asset]);
    }
    await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$2,1,true)", [memory, assets[0]]);
    await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$2,2,false)", [memory, assets[1]]);
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, assets[1]]);
    await tx.query("UPDATE project SET memory_order=$2 WHERE id=$1", [original, { kind: "manual" }]);
    await tx.query("INSERT INTO photo_metadata_change(owner,project,photos,automatic) VALUES ($1,$2,$3,false)", [owner, original, JSON.stringify(assets.map((asset) => ({ asset, before: {}, after: corrections })))]);
  });
  const before = (await readBook(owner, original))!;
  const oldExport = await editBook(owner, original, { op: "export", revision: before.book.revision, request: randomUUID(),
    expectedCover: before.cover?.id ?? null, expectedPreview: before.previewHash, manualReview: true, acceptResolution: true });
  assert.ok(oldExport);
  const oldArtifact = await finished(oldExport);
  const oldPdf = await readFile(storagePath(oldArtifact.key + "/book.pdf"));
  assert.equal(oldPdf.subarray(0, 5).toString(), "%PDF-");

  const secondMemory = randomUUID();
  await transaction(async (tx) => {
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [memory, assets[0]]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1 AND asset=$2", [memory, assets[1]]);
    await tx.query(`INSERT INTO memory(id,project,position,title,title_manual,location,location_confirmed,start_date,end_date,context_note,note_printable)
      VALUES ($1,$2,2,'Second title',true,'Museum',true,'2025-02-01','2025-02-01','Second story',true)`, [secondMemory, original]);
    await tx.query("UPDATE memory_asset SET memory=$2 WHERE project=$1 AND asset=$3", [original, secondMemory, assets[1]]);
    await tx.query("UPDATE project SET revision=revision+1 WHERE id=$1", [original]);
  });

  const empty=randomUUID();
  await pool.query("INSERT INTO project(id,owner,title,pipeline_version) VALUES($1,$2,'Empty historical fixture',1)",[empty,owner]);
  await mkdir(".local/programme-seed-legacy",{recursive:true});
  await writeFile(".local/programme-seed-legacy/fixture.json",JSON.stringify({owner,viewer,original,memory,secondMemory,empty,assets,oldExport,oldArtifact,oldPdfSha:createHash("sha256").update(oldPdf).digest("hex")}));
  console.log("Seeded a legacy book with private manual edits, a collaborator, real frozen export, merged-place conflict and empty legacy book.");
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
