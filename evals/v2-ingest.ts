import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, copyFile, readFile, stat, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import archiver from "archiver";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { pool, transaction } from "@7book/db";
import { lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { registerPhotoUpload, expeditePhotoUpload } from "@7book/domain/photo-ingestion";
import { libraryImport } from "@7book/domain/account-gallery";
import { createProject } from "@7book/domain/projects";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { readBoard } from "@7book/domain/board";
import { readBook, editBook } from "@7book/domain/books";
import { storagePath } from "@7book/storage";

async function until<T>(read: () => Promise<T>, predicate: (value: T) => boolean, message: string) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(300);
  }
  throw new Error(message);
}

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  const owner = randomUUID(), token = randomUUID(), batchKey = randomUUID();
  const zip = process.argv.includes("--zip");
  const batchKeys = zip ? [batchKey, randomUUID()] : [batchKey];
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES ($1::uuid,'v2-fixture',$1::uuid::text,'Photo fixture',true,'Australia/Sydney')", [owner]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner, "Photo fixture", owner + "@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval \'3 hours\',now(),now())', [owner, token]);
    await tx.query(`INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true))
      ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
  });
  const library = await libraryImport(owner);
  // A previously verified personal place is already in this owner's library,
  // independently of the new upload. The new batch needs no placement action.
  const reference = randomUUID();
  await transaction(async (tx) => {
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
      VALUES ($1,$2,$3,$4,100,'Previously verified museum photo',2400,1800,'ready')`,
    [reference, owner, createHash("sha256").update(reference).digest("hex"), "fixture-reference/" + reference]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES ($1,2,$2,'{}')`, [reference,
      { "ExifIFD:DateTimeOriginal": "2025:01:01 10:00:00", "Composite:GPSLatitude": -37.8, "Composite:GPSLongitude": 145 }]);
  });
  await changePhotoPlacement(owner, null, { op: "namePlace", place: { label: "Museum", point: { latitude: -37.8, longitude: 145 } },
    request: randomUUID(), assets: [reference] });
  const source = ".local/v2-ingestion-evidence/" + owner;
  await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", source, ...(zip ? ["4", "--late-gps"] : [])]);
  await mkdir(storagePath("uploads"), { recursive: true });
  let beforeSidecar: string | null = null;
  if (zip) {
    for (const [index, members] of [[0, 1], [0, 2, 3]].entries()) {
      const upload = randomUUID();
      const path = storagePath("uploads/" + upload);
      const archive = archiver("zip", { store: true });
      const written = pipeline(archive, createWriteStream(path));
      for (const member of members) archive.file(source + `/photo-${member}.jpg`, { name: `album/photo-${member}.jpg` });
      // This supplemental metadata belongs to a photo in the earlier ZIP only.
      if (index === 1) archive.append(JSON.stringify({ title: "photo-1.jpg", geoDataExif: { latitude: -37.8, longitude: 145 } }),
        { name: "album/photo-1.jpg.json" });
      await archive.finalize();
      await written;
      await registerPhotoUpload({ upload, owner, project: library, batch: batchKeys[index],
        name: `takeout-20250203T010203Z-00${index + 1}.zip`, bytes: (await stat(path)).size });
      await expeditePhotoUpload(upload);
      if (index === 0) {
        await until(async () => (await pool.query<{ count: number }>(`SELECT count(*)::int FROM asset WHERE owner=$1 AND id<>$2 AND state='ready'`,
          [owner, reference])).rows[0].count, (count) => count === 2, "First ZIP did not finish preparing before the later import");
        const { rows: [fact] } = await pool.query<{ latitude: number | null; fingerprint: string }>(`SELECT f.latitude,f.fingerprint FROM photo_capture_fact f
          JOIN asset a ON a.id=f.asset WHERE a.owner=$1 AND a.name='photo-1.jpg'`, [owner]);
        assert.equal(fact.latitude, null);
        beforeSidecar = fact.fingerprint;
      }
    }
  } else {
    for (let index = 0; index < 4; index++) {
      const upload = randomUUID();
      const path = storagePath("uploads/" + upload);
      await copyFile(source + "/photo-" + index + ".jpg", path);
      await registerPhotoUpload({ upload, owner, project: library, batch: batchKey, name: "photo-" + index + ".jpg", bytes: (await stat(path)).size });
      await expeditePhotoUpload(upload);
    }
  }
  const assets = await until(async () => (await pool.query<{ id: string; name: string; raw: Record<string, unknown>; sha256: string }>(`SELECT a.id,a.name,m.raw,a.sha256
    FROM asset a JOIN asset_metadata m ON m.asset=a.id WHERE a.owner=$1 AND a.id<>$2 AND a.state='ready' ORDER BY a.name`, [owner, reference])).rows,
  (rows) => rows.length === 4, "Actual worker did not prepare the four originals");
  for (const [index, asset] of assets.entries()) assert.equal(asset.sha256, createHash("sha256").update(await readFile(source + `/photo-${index}.jpg`)).digest("hex"));
  const { rows: batches } = await pool.query<{ id: string; client_key: string; metadata_group: string | null }>(
    "SELECT id,client_key,metadata_group FROM import_batch WHERE project=$1 AND client_key=ANY($2::text[])", [library, batchKeys]);
  assert.equal(batches.length, batchKeys.length);
  if (zip) {
    assert.ok(batches[0].metadata_group && batches[0].metadata_group === batches[1].metadata_group);
    const links = await until(async () => (await pool.query<{ batch: string; asset: string }>(`SELECT batch,asset FROM imported_photo_name
      WHERE batch=ANY($1::uuid[])`, [batches.map(({ id }) => id)])).rows, (rows) => rows.length === 5, "Later ZIP did not preserve the reused import link");
    assert.equal(new Set(links.map(({ asset }) => asset)).size, 4);
    assert.equal(links.filter(({ asset }) => asset === assets[0].id).length, 2);
    await until(async () => (await pool.query<{ matched: boolean }>(`SELECT EXISTS(SELECT 1 FROM imported_sidecar s JOIN photo_capture_fact f ON f.asset=s.asset
      WHERE s.asset=$1 AND s.filename='photo-1.jpg.json' AND f.fingerprint<>$2 AND f.latitude=-37.8 AND f.longitude=145) AS matched`,
      [assets[1].id, beforeSidecar])).rows[0].matched, Boolean, "Late cross-ZIP sidecar did not update the first archive's capture fact");
  }
  const project = await createProject(owner, { title: "Museum weekend", batches: batches.map(({ id }) => id), requestKey: randomUUID() });
  // Deterministic assessment observations are injected at the same evidence boundary
  // used by real vision completion. No paid assessment service is required.
  await transaction(async (tx) => {
    for (const asset of [assets[0], assets[1], assets[3]]) {
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
        SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$5`,
      [asset.id, rubric, editorialVersion, { venueText: "Museum", score: 82 }, lock.preprocessingVersion]);
      await schedulePlaceEvidence(tx, owner, [asset.id]);
    }
  });
  const board = await until(() => readBoard(owner, project), (value) => value.memories.length === 2 && value.tray.length === 1,
    "Background placement did not converge without a browser");
  assert.equal(board.memories.flatMap(({ photos }) => photos).length, 3);
  assert.equal(board.memories[0].day, "2025-02-01");
  assert.equal(board.memories[1].day, "2025-02-02");
  const { rows: [runs] } = await pool.query<{ runs: number; accepted: number }>(`SELECT
    (SELECT count(*)::int FROM place_resolution_run r JOIN place_resolution_window w ON w.id=r.window_id WHERE w.owner=$1 AND NOT r.shadow) AS runs,
    (SELECT count(*)::int FROM processing_task WHERE owner=$1 AND kind='resolve_places' AND state='done' AND accepted_generation=generation) AS accepted`, [owner]);
  assert.ok(runs.runs > 0 && runs.accepted > 0);
  const book = (await readBook(owner, project))!;
  assert.equal(book.blocked, false);
  assert.equal(new Set(book.scene.pages.filter((page) => page.memory && page.frames.length).map((page) => page.memory)).size, 2);
  const job = await editBook(owner, project, { op: "export", revision: book.book.revision, request: randomUUID(), manualReview: true,
    acceptResolution: true, expectedCover: book.cover?.id ?? null, expectedPreview: book.previewHash });
  const exported = await until(async () => (await pool.query<{ state: string; artifact: Record<string, unknown>; issue: string }>(
    "SELECT state,artifact,issue FROM export_job WHERE id=$1", [job])).rows[0], (row) => row.state === "done" || row.state === "failed", "Renderer did not finish");
  assert.equal(exported.state, "done", exported.issue);
  assert.ok(exported.artifact.pages);
  const result = { owner, token, project, batch: batches[0].id, assets: assets.map(({ id }) => id), job, runs, artifact: exported.artifact };
  await writeFile(`.local/v2-ingestion-evidence/${zip ? "zip-fixture" : "fixture"}.json`, JSON.stringify(result));
  const { rows: [manual] } = await pool.query<{ count: number }>(`SELECT count(*)::int FROM place_change_item i JOIN place_change c ON c.id=i.change_id
    WHERE c.owner=$1 AND c.source='manual' AND i.asset=ANY($2::uuid[])`, [owner, assets.map(({ id }) => id)]);
  assert.equal(manual.count, 0);
  console.log(JSON.stringify({ project, job, runs, artifact: exported.artifact, originalCount: assets.length, batchPlacementActions: manual.count, zip }));
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
