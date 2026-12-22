import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { lock, embeddingSpace } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { storagePath } from "@7book/storage";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { libraryImport } from "@7book/domain/account-gallery";
import { changePhotoPlacement, canonicalPlace } from "@7book/domain/photo-placement";
import { createProject, getProject } from "@7book/domain/projects";
import { bookSettingsSchema, editBook, readBook, readBookSettingsPreview } from "@7book/domain/books";
import { editMemory, readMemory } from "@7book/domain/memories";
import { readBoard } from "@7book/domain/board";
import { editSharing } from "@7book/domain/sharing";
import { auditPlaceDayMemories } from "@7book/domain/place-day";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import type { IngestionTask } from "@7book/domain/task-state";
import { bookOccurrences } from "@7book/book/occurrences";

const referenceHash = "edcf3c5d6c284537fa490d083c8bb1cca3025659b0f73d33f4bbb036b56e2696";
const evidence = resolve(process.env.REFINEMENT_EVIDENCE_ROOT ?? ".local/programme-evidence/stage1");
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type ReferencePhoto = { name: string; large: string; width: number; height: number };
type Derivative = { key: string; width: number; height: number; checksum: string };
type Prepared = { original: string; digest: string; bytes: number; files: Record<string, Derivative> };

function requireLocalPath(path: string) {
  const inside = relative(resolve(".local"), resolve(path));
  assert.ok(inside && !inside.startsWith("..") && !isAbsolute(inside), "Fixture data must stay within the ignored .local directory");
}

async function referencePhotos() {
  const reference = resolve("7book-v2.2-walkthrough.html");
  const bytes = await readFile(reference);
  const checkoutHash = hash(bytes);
  // Git may check out this tracked text file with CRLF on Windows. Verify its
  // canonical bytes without rewriting the reference or any embedded image.
  assert.equal(hash(Buffer.from(bytes.toString("utf8").replaceAll("\r\n", "\n"), "utf8")), referenceHash, "The designated visual reference must retain its exact identity");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    // The reference is an offline, embedded visual fixture. It may not call
    // Google or any external service while supplying comparison photographs.
    await context.route("**/*", route => {
      const protocol = new URL(route.request().url()).protocol;
      return protocol === "http:" || protocol === "https:" ? route.abort() : route.continue();
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(reference).href);
    await page.waitForFunction("typeof samples !== 'undefined' && samples.length === 9 && typeof city !== 'undefined' && city.length === 9");
    const photos = await page.evaluate<ReferencePhoto[]>("[...samples,...city].map(({name,large,full})=>({name,large,width:full.width,height:full.height}))");
    assert.equal(photos.length, 18);
    assert.equal(photos[0].name, "Striped beach huts");
    assert.equal(photos[3].name, "Bicycle by the huts");
    assert.equal(photos[15].name, "City tram");
    return { photos, checkoutHash };
  } finally { await browser.close(); }
}

function captureFacts(index: number) {
  const place = index < 5 || index === 8 ? "Brighton Beach" : index === 5 ? "The Jetty" : index < 8 ? "Garden Café" : index < 12 ? "Queen Victoria Market" : index < 15 ? "Fitzroy Gardens" : "Swanston Street";
  const day = index < 6 ? "2026-02-14" : index < 9 ? "2026-02-15" : index < 15 ? "2026-10-03" : "2026-10-04";
  const time = index < 5 ? `10:${String(index * 8).padStart(2, "0")}:00` : index === 5 ? "18:30:00" : index === 6 ? "09:30:00" : index === 7 ? "09:42:00" : index === 8 ? "18:45:00" : index < 12 ? `09:${String((index - 9) * 12).padStart(2, "0")}:00` : index < 15 ? `14:${String((index - 12) * 12).padStart(2, "0")}:00` : `11:${String((index - 15) * 12).padStart(2, "0")}:00`;
  return { place, day, time, offset: day === "2026-10-03" ? "+10:00" : "+11:00" };
}

async function configureBook(owner: string, project: string, size: "21x21" | "28x21") {
  const current = await readBook(owner, project);
  assert.ok(current);
  const settings = bookSettingsSchema.parse({ ...current.book, size, pick_count: 3, map: false, include_cover: true, include_closing: false,
    photo_fit: "fill", page_layout: "auto", cover_color: "paper", paper_style: "warm", captions: true });
  const proposal = await readBookSettingsPreview(owner, project, { revision: current.book.revision, settings });
  assert.equal(proposal.blocked, false, proposal.issues.join(" "));
  await editBook(owner, project, { op: "settingsApply", revision: current.book.revision, request: randomUUID(), settings, proposalHash: proposal.proposalHash });
}

async function prepare() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_stage1_matched", "Use the dedicated matched fixture database");
  requireLocalPath(evidence);
  requireLocalPath(process.env.STORAGE_ROOT!);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM app_profile")).rows[0].n, 0, "Use a newly migrated matched fixture database");
  const service = new URL(process.env.IMAGE_SERVICE_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(service.hostname), "Use the isolated local image service");
  assert.equal(process.env.PLACE_PUBLIC_LOOKUP, "0");
  assert.equal(process.env.PLACE_SPATIAL_LOOKUP, "0");
  assert.equal(process.env.PLACE_SELECTIVE_VISION, "0");
  await mkdir(evidence, { recursive: true });

  const { photos: reference, checkoutHash } = await referencePhotos();
  const accounts = Object.fromEntries(["owner", "editor", "viewer", "empty"].map(role => [role, {
    id: randomUUID(), token: randomUUID(), name: role === "owner" ? "Bayside fixture" : role === "empty" ? "First book fixture" : `${role} fixture`,
  }]));
  const owner = accounts.owner.id;
  const photos = reference.map(({ name, width, height }, index) => ({ index, name, width, height, id: randomUUID(), ...captureFacts(index) }));
  const preparedPhotos = new Map<string, Prepared>();
  await mkdir(storagePath(`fixtures/${owner}`), { recursive: true });
  // Store only these synthetic fixture originals in isolated storage. The app
  // bundle and public assets never receive the walkthrough or its photographs.
  for (const photo of photos) {
    const source = reference[photo.index].large;
    assert.ok(source.startsWith("data:image/jpeg;base64,"), `Reference ${photo.name} must contain an embedded JPEG`);
    const buffer = Buffer.from(source.split(",")[1], "base64");
    assert.equal(buffer.subarray(0, 2).toString("hex"), "ffd8");
    const original = `fixtures/${owner}/${photo.id}.jpg`;
    await writeFile(storagePath(original), buffer);
    const prefix = `derivatives/${owner}/${photo.id}/v${lock.preprocessingVersion}`;
    const response = await fetch(new URL("/process", service), { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ original, prefix, operation: "prepare" }), signal: AbortSignal.timeout(90_000) });
    assert.ok(response.ok, `Real image service rejected ${photo.name}: ${response.status}`);
    const { width, height, derivatives } = await response.json() as { width: number; height: number; derivatives: Record<string, Derivative> };
    assert.ok(width > 0 && height > 0);
    photo.width = width; photo.height = height;
    for (const purpose of ["thumb", "preview", "analysis"]) {
      const file = derivatives[purpose];
      assert.ok(file.width > 0 && file.height > 0);
      assert.equal(hash(await readFile(storagePath(file.key))), file.checksum);
    }
    preparedPhotos.set(photo.id, { original, digest: hash(buffer), bytes: buffer.length, files: derivatives });
  }

  const places = await transaction(async tx => {
    for (const account of Object.values(accounts)) {
      const email = `${account.id}@example.test`;
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone,verified_email) VALUES($1::uuid,'stage1-matched',$1::uuid::text,$2,true,'Australia/Melbourne',$3)", [account.id, account.name, email]);
      await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())', [account.id, account.name, email]);
      await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'4 hours\',now(),now())', [randomUUID(), account.token, account.id]);
    }
    for (const photo of photos) {
      const prepared = preparedPhotos.get(photo.id)!;
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,mime,state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'image/jpeg','ready')`, [photo.id, owner, prepared.digest, prepared.original, prepared.bytes, `${photo.name}.jpg`, photo.width, photo.height]);
      const raw = { "ExifIFD:DateTimeOriginal": `${photo.day.replaceAll("-", ":")} ${photo.time}`, "ExifIFD:OffsetTimeOriginal": photo.offset };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)", [photo.id, raw, normalizeMetadata(raw)]);
      for (const [purpose, file] of Object.entries(prepared.files)) {
        await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
          VALUES($1,$2,$3,$4,$5,$6,$7)`, [photo.id, purpose, lock.preprocessingVersion, file.key, file.width, file.height, file.checksum]);
      }
      // Settled deterministic editorial evidence isolates layout and interaction
      // checks. Assessment accuracy and cost need their separate live gates.
      await tx.query("INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES($1,$2,$3,$4,$5,0)",
        [photo.id, rubric, editorialVersion, prepared.files.analysis.checksum, { score: 82 + photo.index % 8 }]);
      await tx.query("INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding) VALUES($1,$2,$3,$4,$5::vector)",
        [photo.id, embeddingSpace, lock.preprocessingVersion, prepared.files.analysis.checksum, JSON.stringify(Array.from({ length: 768 }, (_, i) => Number(i === photo.index)))]);
    }
    const result = new Map<string, string>();
    for (const label of new Set(photos.map(photo => photo.place))) result.set(label, await canonicalPlace(tx, owner, { source: "manual", label, kind: "private" }));
    return result;
  });
  for (const photo of photos) await changePhotoPlacement(owner, null, { op: "correctCapture", day: photo.day, capture: `${photo.day}T${photo.time}${photo.offset}`, request: randomUUID(), assets: [photo.id] });
  for (const [label, place] of places) await changePhotoPlacement(owner, null, { op: "setPlace", assets: photos.filter(photo => photo.place === label).map(photo => photo.id), place, request: randomUUID() });

  const library = await libraryImport(owner);
  const batches = Object.fromEntries(["bayside", "city", "outside", "tram"].map(name => [name, randomUUID()]));
  await transaction(async tx => {
    for (const [name, indices] of Object.entries({ bayside: [0,1,2,3,4,5,6,7,8], city: [9,10,11,12,13,14,15], outside: [16,17], tram: [15] })) {
      const batch = batches[name];
      await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES($1,$2,$3,$4,now())", [batch, library, owner, `stage1 ${name}`]);
      for (const index of indices) await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'',$2,$3)", [batch, `${photos[index].name}.jpg`, photos[index].id]);
    }
  });
  const bayside = await createProject(owner, { title: "Bayside weekend", batches: [batches.bayside], requestKey: randomUUID() });
  const city = await createProject(owner, { title: "Melbourne in spring", batches: [batches.city], requestKey: randomUUID() });
  const tram = await createProject(owner, { title: "Swanston Street", batches: [batches.tram], requestKey: randomUUID() });
  await configureBook(owner, bayside, "21x21");
  await configureBook(owner, city, "28x21");
  await configureBook(owner, tram, "21x21");

  const picks: Record<string, number[]> = { "Brighton Beach 2026-02-14": [1,0,3], "The Jetty 2026-02-14": [5], "Garden Café 2026-02-15": [6,7], "Brighton Beach 2026-02-15": [8] };
  const memories = (await readBoard(owner, bayside)).memories;
  assert.equal(memories.length, 4);
  for (const memory of memories) {
    const indices = picks[`${memory.location} ${memory.day}`];
    assert.ok(indices, `Unexpected fixture visit ${memory.location} ${memory.day}`);
    const detail = await readMemory(owner, bayside, memory.id);
    assert.ok(detail);
    await editMemory(owner, bayside, memory.id, { op: "selection", fields: { revision: detail.memory.revision,
      picks: indices.map(index => ({ asset: photos[index].id, pinned: false })), hero: photos[indices[0]].id } });
  }
  for (const [project, index] of [[bayside,0], [city,10], [tram,15]] as const) {
    const book = await readBook(owner, project);
    assert.ok(book);
    assert.ok(book.coverPhotos.some(photo => photo.id === photos[index].id));
    await editBook(owner, project, { op: "cover", revision: book.book.revision, asset: photos[index].id, x: .5, y: .5 });
  }
  for (const role of ["editor", "viewer"] as const) await editSharing(owner, bayside, { op: "grant", viewer: accounts[role].id, email: `${accounts[role].id}@example.test`, role: role === "editor" ? "edit" : "view" });

  // Execute the real isolated resolver for the prescribed manual decisions.
  // Ingestion and background handoff have separate actual queue integration.
  let resolvedTasks = 0;
  for (let step = 0; step < 200; step++) {
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
      WHERE id=(SELECT t.id FROM processing_task t JOIN place_resolution_window w ON w.id::text=t.input_key
        WHERE w.owner=$1 AND t.kind='resolve_places' AND t.state='pending' ORDER BY w.project NULLS FIRST,w.local_day,w.hour_bucket LIMIT 1) RETURNING *`, [owner]);
    if (!task) break;
    await runPlaceResolution(task, new AbortController().signal); resolvedTasks++;
  }
  const book = await readBook(owner, bayside);
  assert.ok(book);
  assert.equal(book.book.size, "21x21"); assert.equal(book.book.pick_count, 3); assert.equal(book.book.cover_asset, photos[0].id);
  assert.equal(book.book.include_closing, false); assert.equal(book.scene.pages.length, 5);
  const occurrences = bookOccurrences(book.scene);
  const primary = occurrences.byAsset[photos[3].id]?.find(item => item.role === "interior" && item.frame > 0);
  assert.ok(primary, "The bicycle must be a non-first actual collage frame"); assert.equal(primary.page, 2);
  const other = occurrences.byAsset[photos[8].id]?.find(item => item.role === "interior"); assert.equal(other?.page, 5);
  assert.deepEqual(await transaction(tx => auditPlaceDayMemories(tx, bayside)), []);
  const manifest = { referenceHash, referenceCheckoutHash: checkoutHash, schema: (await pool.query("SELECT name FROM schema_migration ORDER BY name DESC LIMIT 1")).rows[0].name,
    accounts, owner, library, bayside, city, tram, batches, photos, revision: book.book.revision, previewHash: book.previewHash, primary, other, visits: book.visits,
    pages: book.scene.pages.map(page => ({ number: page.number, memory: page.memory, label: page.label, side: page.side,
      frames: page.frames.map(frame => ({ asset: frame.asset, x: frame.x, y: frame.y, w: frame.w, h: frame.h, crop: frame.crop })) })),
    warnings: book.warnings, issues: book.issues, manual: book.manual, processing: (await getProject(owner, bayside))?.processing, resolvedTasks,
    fixtureLimitations: ["Low-resolution sample images produce genuine print-quality warnings.", "Assessment and embedding records are deterministic fixture evidence.", "Explicit reference place/day facts use the production placement command.", "Image preparation and book layout execute production services."] };
  // The manifest contains only ephemeral fixture identities and tokens. Keep
  // it in ignored local storage; publish screenshots and test results instead.
  await writeFile(resolve(evidence, "matched-fixture.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ referenceHash, photos: photos.length, visits: book.visits.length, pages: book.scene.pages.length, resolvedTasks }));
}

prepare().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
