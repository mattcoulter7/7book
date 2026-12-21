import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pool, transaction } from "@7book/db";
import { dryRunConversion, prepareConversion, advanceConversion } from "../packages/db/legacy-place-conversion";
import { migrateHistoricalBooks } from "../packages/db/historical-books";
import { readMigrationReview, acknowledgeMigrationReview } from "@7book/domain/place-day-conversion";
import { readBoard } from "@7book/domain/board";
import { readBook, editBook, readSharedBook } from "@7book/domain/books";
import { readBookMapArtwork } from "@7book/domain/book-map-artwork";
import { layoutBook } from "@7book/book/layout";
import { mapRegions } from "@7book/book/map-source";
import { getProject } from "@7book/domain/projects";
import { readPhotoSearch } from "@7book/domain/photo-search";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { readMemory } from "@7book/domain/memories";
import { auditPlaceDayMemories, effectivePhotoPlacement, refreshCaptureFacts } from "@7book/domain/place-day";


import { storagePath } from "@7book/storage";
import { chromium } from "playwright";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  const render = process.argv.includes("--render");
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, render ? "/seven_v2_e2e" : "/seven_v2_test", "Use the isolated v2 fixture database.");
  const owner = randomUUID(), viewer = randomUUID(), original = randomUUID(), memory = randomUUID();
  const token = randomUUID();
  const assets = [randomUUID(), randomUUID()];
  const originals = new Map<string, { key: string; digest: string; bytes: number; width: number; height: number }>();
  if (render) {
    const source = `.local/v2-ingestion-evidence/${owner}`;
    await promisify(execFile)(process.env.PYTHON_BIN ?? "python", ["fixtures/v2-photos.py", source]);
    await mkdir(storagePath(`fixtures/${owner}`), { recursive: true });
    for (const [index, asset] of assets.entries()) {
      const bytes = await readFile(`${source}/photo-${index}.jpg`);
      const key = `fixtures/${owner}/${asset}.jpg`;
      await writeFile(storagePath(key), bytes);
      originals.set(asset, { key, bytes: bytes.length, digest: createHash("sha256").update(bytes).digest("hex"),
        width: index === 0 ? 2400 : 1800, height: index === 0 ? 1800 : 2400 });
    }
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
    if (render) {
      await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,false,null,now(),now())', [owner,"Conversion fixture",owner + "@example.test"]);
      await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())', [owner, token]);
    }
    await tx.query("INSERT INTO project(id,owner,title,pipeline_version) VALUES ($1,$2,'Original book',1)", [original, owner]);
    await tx.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,'edit')", [original, viewer]);
    await tx.query(`INSERT INTO memory(id,project,position,title,title_manual,location,location_confirmed,start_date,end_date,
      selection_accepted,automatic_picks,context_note,note_printable) VALUES ($1,$2,1,'Our museum',true,'Museum',true,'2025-02-01','2025-02-01',true,false,'Our day',true)`, [memory, original]);
    const corrections = { placeLabel: "Museum", latitude: -37.8, longitude: 145, placeEvidence: "confirmed" };
    for (const asset of assets) {
      const file = originals.get(asset);
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES ($1,$2,$3,$4,$5,'Museum photo',$6,$7,'ready')`, [asset, owner, file?.digest ?? asset.replaceAll("-",""), file?.key ?? "fixture/" + asset,
          file?.bytes ?? 100, file?.width ?? 4000, file?.height ?? 3000]);
      if (file) await tx.query(`INSERT INTO asset_derivative(asset,purpose,storage_key,width,height,checksum)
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
  const dry = await dryRunConversion(owner, original);
  assert.deepEqual(await dryRunConversion(owner, original), dry);
  assert.equal(dry.report.keys.length, 1);
  const conversion = await prepareConversion(owner, original);
  assert.ok(conversion.draft);
  assert.equal((await prepareConversion(owner, original)).draft, conversion.draft);
  assert.equal((await advanceConversion(owner, conversion.id, 1)).cursor, 1);
  assert.equal((await advanceConversion(owner, conversion.id, 1)).state, "preview");
  const {rows:[copiedMemory]}=await pool.query("SELECT id,title,hero,accent,context_note FROM memory WHERE project=$1",[conversion.draft]);
  assert.equal(copiedMemory.title,"Our museum");
  assert.equal(copiedMemory.hero,assets[1]);
  assert.equal(copiedMemory.context_note,"Our day");
  assert.deepEqual((await pool.query("SELECT asset,pinned FROM selection_item WHERE memory=$1 ORDER BY position",[copiedMemory.id])).rows,
    [{asset:assets[0],pinned:true},{asset:assets[1],pinned:false}]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM project_share WHERE project=$1",[conversion.draft])).rows[0].n,0);

  const hiddenSearch = (project: string) => readPhotoSearch(owner, { project, text: "", facets: [] }, new AbortController().signal);
  const hiddenEdit = (project: string) => changePhotoPlacement(owner, project, { op: "clearPlace", request: randomUUID(), assets: [assets[0]] });
  assert.equal(await getProject(owner, conversion.draft!), null);
  assert.equal(await readBook(owner, conversion.draft!), null);
  assert.equal(await readMemory(owner, conversion.draft!, copiedMemory.id), null);
  assert.equal(await readMigrationReview(owner, conversion.draft!), null);
  await assert.rejects(hiddenSearch(conversion.draft!), { code: "PHOTO_SEARCH_SCOPE" });
  await assert.rejects(hiddenEdit(conversion.draft!), { code: "BOOK_NOT_FOUND" });

  // A resumed migration cannot publish a stale source inventory.
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1",[original]);
  const stale=await prepareConversion(owner,original);
  await advanceConversion(owner,stale.id,1);
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1",[original]);
  await assert.rejects(advanceConversion(owner,stale.id),{code:"CONVERSION_CHANGED"});

  // A location copied from a historical suggestion remains a protected choice
  // with its original non-anchor provenance.
  await pool.query(`UPDATE asset_metadata SET raw=jsonb_set(raw,'{7book:Corrections,automaticPlaceSource}','"reference"'::jsonb,true) WHERE asset=$1`,[assets[1]]);
  const copied=await prepareConversion(owner,original);
  assert.equal((await advanceConversion(owner,copied.id)).state,"preview");
  const {rows:[decision]}=await pool.query("SELECT mode,source FROM photo_place_decision WHERE project=$1 AND asset=$2",[copied.draft,assets[1]]);
  assert.deepEqual(decision,{mode:"manual",source:"conversion-copied"});

  // Merging two old memories with separate titles and notes must retain both in
  // history and prevent new export before owner review.
  const secondMemory=randomUUID();
  await transaction(async tx=>{
    await tx.query("UPDATE memory SET hero=$2 WHERE id=$1",[memory,assets[0]]);
    await tx.query("DELETE FROM selection_item WHERE memory=$1 AND asset=$2",[memory,assets[1]]);
    await tx.query(`INSERT INTO memory(id,project,position,title,title_manual,location,location_confirmed,start_date,end_date,context_note,note_printable)
      VALUES($1,$2,2,'Second title',true,'Museum',true,'2025-02-01','2025-02-01','Second story',true)`,[secondMemory,original]);
    await tx.query("UPDATE memory_asset SET memory=$2 WHERE project=$1 AND asset=$3",[original,secondMemory,assets[1]]);
    await tx.query("UPDATE project SET revision=revision+1 WHERE id=$1",[original]);
  });
  const merged=await prepareConversion(owner,original);
  const conflict=await advanceConversion(owner,merged.id);
  assert.equal(conflict.state,"conflict");
  assert.ok(conflict.report.conflicts.some(message=>message.includes("Merged memories")));

  // Reviewed aliases survive the migration without equating unrelated venues.
  await transaction(async tx=>{
    await tx.query("UPDATE project_asset SET overrides=jsonb_build_object('googlePlaceId','fixture-venue-a') WHERE project=$1 AND asset=$2",[original,assets[0]]);
    await tx.query("UPDATE project_asset SET overrides=jsonb_build_object('googlePlaceId','fixture-venue-b') WHERE project=$1 AND asset=$2",[original,assets[1]]);
    await tx.query("INSERT INTO project_venue_relation(project,first_id,second_id,relation,reviewed) VALUES($1,'fixture-venue-a','fixture-venue-b','same',true)",[original]);
    await tx.query("UPDATE project SET revision=revision+1 WHERE id=$1",[original]);
  });
  const relation=await prepareConversion(owner,original);
  const related=await advanceConversion(owner,relation.id);
  assert.equal(related.report.keys.length,1);
  assert.match(related.report.keys[0].key,/^reviewed:/u);
  assert.deepEqual((await pool.query(`SELECT namespace,external_id FROM place_alias WHERE owner=$1
    AND external_id IN ('fixture-venue-a','fixture-venue-b','reviewed:fixture-venue-a')`,[owner])).rows,
    [{namespace:"conversion:"+original,external_id:"reviewed:fixture-venue-a"}]);

  // Install the current model on the original public identity. A second run is
  // idempotent. The archived facts and owner review remain distinct.
  await migrateHistoricalBooks();
  const {rows:[history]}=await pool.query("SELECT archived_project,review_required FROM project_history WHERE project=$1",[original]);
  assert.ok(history.review_required);
  assert.equal(await getProject(owner, history.archived_project), null);
  assert.equal(await readBook(owner, history.archived_project), null);
  assert.equal(await readMemory(owner, history.archived_project, memory), null);
  assert.equal(await readMigrationReview(owner, history.archived_project), null);
  await assert.rejects(hiddenSearch(history.archived_project), { code: "PHOTO_SEARCH_SCOPE" });
  await assert.rejects(hiddenEdit(history.archived_project), { code: "BOOK_NOT_FOUND" });
  assert.equal((await pool.query("SELECT pipeline_version FROM project WHERE id=$1",[original])).rows[0].pipeline_version,2);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM memory WHERE project=$1",[history.archived_project])).rows[0].n,2);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM project_share WHERE project=$1 AND viewer=$2 AND role='edit'",[original,viewer])).rows[0].n,1);
  const revisionBefore=await readMigrationReview(owner,original);
  await migrateHistoricalBooks();
  assert.deepEqual(await readMigrationReview(owner,original),revisionBefore);
  const review=revisionBefore!;
  assert.equal(review.originalMemories.length,2);
  assert.equal(review.originalMemories[1].context_note,"Second story");
  assert.equal(await readMigrationReview(viewer,original),null);
  const shared=await readSharedBook(viewer,original);
  assert.ok(shared?.migrationReviewRequired);
  assert.equal(shared.scene.pages.length,0,"An unapproved new composition must not appear to a collaborator when no older export exists");
  const board=await readBoard(owner,original);
  assert.equal(board.memories.length,1);
  assert.equal(board.memories[0].photos.length,2);
  assert.ok(board.memories[0].photos.some(photo=>photo.id===assets[0]&&photo.pinned));

  const beforeReview=(await readBook(owner,original))!;
  // A pending migration authorises only map artwork from the still-readable
  // prior scene. An arbitrary current preview map key must not leak to a share.
  const priorKey="a".repeat(64),proposedKey="b".repeat(64);
  const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwAB/epvF8sAAAAASUVORK5CYII=","base64");
  await pool.query("INSERT INTO book_map_artwork(project,key,png,width,height) VALUES($1,$2,$4,1,1),($1,$3,$4,1,1)",[original,priorKey,proposedKey,png]);
  assert.deepEqual(await readBookMapArtwork(owner,original,proposedKey),png);
  assert.equal(await readBookMapArtwork(viewer,original,proposedKey),undefined);
  assert.equal(await readBookMapArtwork(viewer,original,priorKey),undefined);
  const mapScene=layoutBook(beforeReview.book.title,beforeReview.book.revision,beforeReview.stories,true,false,beforeReview.cover,await mapRegions(),
    {cover:beforeReview.book.include_cover,closing:beforeReview.book.include_closing,photoFit:beforeReview.book.photo_fit,size:beforeReview.book.size});
  assert.ok(mapScene.pages.some(page=>page.mapSource));
  for(const page of mapScene.pages) if(page.mapSource) page.mapSource.artwork={key:priorKey,width:1,height:1,bytes:png.length};
  await pool.query("UPDATE project_history SET prior_scene=$2 WHERE project=$1",[original,mapScene]);
  assert.deepEqual(await readBookMapArtwork(viewer,original,priorKey),png);
  assert.equal(await readBookMapArtwork(viewer,original,proposedKey),undefined);
  const priorFrame=mapScene.pages.flatMap(page=>page.frames)[0];
  priorFrame.asset=randomUUID();
  await pool.query("UPDATE project_history SET prior_scene=$2 WHERE project=$1",[original,mapScene]);
  assert.equal(await readBookMapArtwork(viewer,original,priorKey),undefined,"A withdrawn prior frame makes the prior scene unavailable");
  await pool.query("UPDATE project_history SET prior_scene=NULL WHERE project=$1",[original]);

  const exportInput={op:"export" as const,revision:beforeReview.book.revision,request:randomUUID(),expectedCover:beforeReview.cover?.id??null,expectedPreview:beforeReview.previewHash,manualReview:true,acceptResolution:true};
  await assert.rejects(editBook(owner,original,exportInput),{code:"CONVERSION_REVIEW"});
  await assert.rejects(acknowledgeMigrationReview(viewer,original,review),{code:"BOOK_NOT_FOUND"});
  await assert.rejects(acknowledgeMigrationReview(owner,original,{revision:review.revision,reportHash:"0".repeat(64)}),{code:"CONVERSION_REVIEW"});
  await pool.query("UPDATE project SET revision=revision+1 WHERE id=$1",[original]);
  await assert.rejects(acknowledgeMigrationReview(owner,original,review),{code:"CONVERSION_REVIEW"});
  const currentReview=(await readMigrationReview(owner,original))!;

  if(render){
    const browser=await chromium.launch();
    try{
      for(const [width,height] of [[390,844],[1440,900]]){
        const context=await browser.newContext({baseURL:origin,viewport:{width,height},reducedMotion:"reduce"});
        await authenticate(context,token);
        const page=await context.newPage();
        await page.goto(`/projects/${original}?view=book&page=2`,{waitUntil:"domcontentloaded",timeout:60000});
        await page.getByRole("heading",{name:"Review your updated book"}).waitFor();
        await page.getByText("Previous memory titles and notes",{exact:true}).click();
        await page.getByText("Second story",{exact:true}).waitFor();
        assert.ok(await page.getByRole("button",{name:"Keep this updated book",exact:true}).isVisible());
        await page.evaluate(()=>document.fonts.ready);
        await mkdir(".local/v2-browser-evidence",{recursive:true});
        await page.screenshot({path:`.local/v2-browser-evidence/conversion-review-${width}.png`,fullPage:true});
        await context.close();
      }
    }finally{await browser.close()}
  }
  await acknowledgeMigrationReview(owner,original,currentReview);
  assert.equal((await readMigrationReview(owner,original))?.reviewRequired,false);
  assert.deepEqual(await readBookMapArtwork(viewer,original,proposedKey),png);
  assert.ok(!(await readSharedBook(viewer,original))?.migrationReviewRequired);
  const activated=(await readBook(owner,original))!;
  assert.equal(activated.blocked,false);
  if(render){
    const exported=await editBook(owner,original,{...exportInput,revision:activated.book.revision,request:randomUUID(),
      expectedCover:activated.cover?.id??null,expectedPreview:activated.previewHash});
    assert.ok(exported);
    const artifact=await finished(exported);
    assert.equal(artifact.pages,activated.scene.pages.length);
    const pdf=await readFile(storagePath(artifact.key+"/book.pdf"));
    assert.equal(pdf.subarray(0,4).toString(),"%PDF");
    for(const file of originals.values()) assert.equal(createHash("sha256").update(await readFile(storagePath(file.key))).digest("hex"),file.digest);
    await writeFile(".local/v2-ingestion-evidence/conversion-render.json",JSON.stringify({original,converted:original,convertedExport:exported,artifact}));
  }
  // A historical explicit date range contradicting EXIF is still unresolved,
  // even if the raw capture day becomes available again after the migration.
  const rangeOwner=randomUUID(),rangeBook=randomUUID(),rangeAsset=randomUUID();
  const range={placeLabel:"Range museum",latitude:-37.8,longitude:145,placeEvidence:"confirmed",dateRange:{start:"2025-02-10",end:"2025-02-12"}};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'migration-range',$1::uuid::text,'Range fixture',true)",[rangeOwner]);
    await tx.query("INSERT INTO project(id,owner,title,pipeline_version) VALUES($1,$2,'Range fixture',1)",[rangeBook,rangeOwner]);
    await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$1::uuid::text,$1::uuid::text,100,'Range photo',4000,3000,'ready')",[rangeAsset,rangeOwner]);
    await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,corrections) VALUES($1,2,$2,'{}',$3)",
      [rangeAsset,{"ExifIFD:DateTimeOriginal":"2025:02:01 10:00:00"},range]);
    await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES($1,$2,$3)",[rangeBook,rangeOwner,rangeAsset]);
    await tx.query("INSERT INTO photo_metadata_change(owner,photos,automatic) VALUES($1,$2,false)",
      [rangeOwner,JSON.stringify([{asset:rangeAsset,before:{},after:range}])]);
  });
  assert.deepEqual((await dryRunConversion(rangeOwner,rangeBook)).report.unplaced,[rangeAsset]);
  await migrateHistoricalBooks();
  for (const scope of [null,rangeBook]) {
    const [placement]=await effectivePhotoPlacement(pool,rangeOwner,scope,[rangeAsset]);
    assert.equal(placement.local_day,null);
    assert.equal(placement.capture_corrected,true);
    assert.ok(placement.place_id);
  }
  assert.equal((await readBoard(rangeOwner,rangeBook)).memories.length,0);
  await transaction(tx=>refreshCaptureFacts(tx,rangeOwner,[rangeAsset]));
  assert.equal((await effectivePhotoPlacement(pool,rangeOwner,null,[rangeAsset]))[0].local_day,null);
  // Real upgrades can inherit an automatic library decision absent from legacy
  // metadata. The evidence can also arrive after a hidden preview is complete.
  for (const timing of ["before", "after", "omitted-after", "moved-after", "corrected-day"] as const) {
    const owner=randomUUID(),book=randomUUID(),asset=randomUUID(),clearAsset=randomUUID(),memory=randomUUID();
    await transaction(async tx=>{
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'migration-inherited',$1::uuid::text,'Inherited fixture',true)",[owner]);
      await tx.query("INSERT INTO project(id,owner,title,pipeline_version) VALUES($1,$2,'Inherited fixture',1)",[book,owner]);
      for (const id of [asset,clearAsset]) {
        await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$1::uuid::text,$1::uuid::text,100,'Inherited photo',4000,3000,'ready')",[id,owner]);
        await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES($1,2,$2,'{}')",[id,{"ExifIFD:DateTimeOriginal":"2025:02:01 10:00:00"}]);
        await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES($1,$2,$3)",[book,owner,id]);
      }
      await tx.query("INSERT INTO memory(id,project,title,title_manual,context_note,position,automatic_picks,included) VALUES($1,$2,'Previous title',true,'Previous note',1,false,$3)",[memory,book,timing!=="omitted-after"]);
      await tx.query("INSERT INTO memory_asset(memory,project,asset,stack,provenance,focal_x,focal_y) VALUES($1,$2,$3,$3,'confirmed',.71,.29)",[memory,book,asset]);
      await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES($1,$2,$2,1,true)",[memory,asset]);
      if(timing!=="omitted-after")await tx.query("UPDATE project SET cover_asset=$2,cover_focal_x=.24,cover_focal_y=.72 WHERE id=$1",[book,asset]);
      const clear={placeLabel:"",placeEvidence:"confirmed"};
      await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2",[book,clearAsset,clear]);
      await tx.query("INSERT INTO photo_metadata_change(owner,project,photos,automatic) VALUES($1,$2,$3,false)",[owner,book,JSON.stringify([{asset:clearAsset,before:{placeLabel:"Previous place"},after:clear}])]);
      if(timing==="corrected-day"){
        const correction={day:"2025-02-03"};
        await tx.query("UPDATE project_asset SET overrides=$3 WHERE project=$1 AND asset=$2",[book,asset,correction]);
        await tx.query("INSERT INTO photo_metadata_change(owner,project,photos,automatic) VALUES($1,$2,$3,false)",[owner,book,JSON.stringify([{asset,before:{},after:correction}])]);
      }
    });
    const inherit=()=>transaction(async tx=>{
      await refreshCaptureFacts(tx,owner,[asset,clearAsset]);
      const place=await canonicalPlace(tx,owner,{source:"gps-sign",label:"Inherited fixture place",kind:"private"});
      await tx.query(`INSERT INTO photo_place_decision(owner,asset,place_id,mode,source,confidence,input_fingerprint)
        SELECT $1,asset,$3,'automatic','gps-sign','high',fingerprint FROM photo_capture_fact WHERE asset=ANY($2::uuid[])`,[owner,[asset,clearAsset],place]);
    });
    if(timing==="before"||timing==="moved-after"||timing==="corrected-day")await inherit();
    const prepared=await prepareConversion(owner,book);
    const converted=await advanceConversion(owner,prepared.id);
    assert.ok(converted.draft);
    assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,converted.draft!)),[]);
    if(timing==="before"||timing==="moved-after"||timing==="corrected-day")assert.ok(!converted.report.unplaced.includes(asset));
    if(timing==="after"||timing==="omitted-after") {
      assert.ok(converted.report.unplaced.includes(asset));
      await inherit();
      assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,converted.draft!)),[asset]);
    }
    let movedPlace:string|undefined;
    if(timing==="moved-after"){
      movedPlace=await transaction(async tx=>{
        const place=await canonicalPlace(tx,owner,{source:"gps-sign",label:"New fixture place",kind:"private"});
        await tx.query("UPDATE photo_place_decision SET place_id=$3,revision=revision+1 WHERE owner=$1 AND project IS NULL AND asset=$2",[owner,asset,place]);
        return place;
      });
      assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,converted.draft!)),[asset]);
    }
    await migrateHistoricalBooks();
    await migrateHistoricalBooks();
    assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,book)),[]);
    const [actual]=await effectivePhotoPlacement(pool,owner,book,[asset]);
    assert.equal(actual.mode,"automatic");assert.equal(actual.local_day,timing==="corrected-day"?"2025-02-03":"2025-02-01");
    assert.equal((await effectivePhotoPlacement(pool,owner,book,[clearAsset]))[0].mode,"clear");
    const proof=await readBook(owner,book);assert.ok(proof);
    if(timing!=="omitted-after"){
      assert.equal(proof.book.cover_asset,asset);
      assert.deepEqual([proof.book.cover_focal_x,proof.book.cover_focal_y],[.24,.72]);
    }
    assert.equal(proof.scene.pages.some(page=>page.memory&&page.frames.some(frame=>frame.asset===asset)),timing!=="omitted-after");
    assert.ok(!proof.scene.pages.some(page=>page.frames.some(frame=>frame.asset===clearAsset)));
    const {rows:[crop]}=await pool.query("SELECT focal_x,focal_y FROM memory_asset WHERE project=$1 AND asset=$2",[book,asset]);
    assert.deepEqual(crop,{focal_x:.71,focal_y:.29});
    const {rows:[restoredMemory]}=await pool.query("SELECT m.title,m.context_note,m.included FROM memory m JOIN memory_asset ma ON ma.memory=m.id WHERE m.project=$1 AND ma.asset=$2",[book,asset]);
    assert.deepEqual(restoredMemory,{title:"Previous title",context_note:"Previous note",included:timing!=="omitted-after"});
    assert.equal((await pool.query("SELECT s.pinned FROM selection_item s JOIN memory m ON m.id=s.memory WHERE m.project=$1 AND s.asset=$2",[book,asset])).rows[0]?.pinned,true);
    const review=await readMigrationReview(owner,book);assert.ok(review?.reviewRequired);
    assert.ok(!review.report.unplaced.includes(asset));assert.ok(review.report.unplaced.includes(clearAsset));
    if(movedPlace)assert.ok(review.report.keys.some(key=>key.key===`${movedPlace}/2025-02-01`&&key.assets.includes(asset)));
    assert.ok(review.originalMemories.some(row=>row.id===memory&&row.title==="Previous title"&&row.context_note==="Previous note"));
  }
  // A formerly omitted memory receives an included photo from another old memory.
  // Arrival before or after preview must preserve the same printable former intent.
  for(const late of [false,true]){
    const owner=randomUUID(),book=randomUUID(),assets=[randomUUID(),randomUUID()],memories=[randomUUID(),randomUUID()];
    const mergeToken=randomUUID(),files=render?[...originals.values()]:[];
    if(render){
      await mkdir(storagePath(`fixtures/${owner}`),{recursive:true});
      for(const [index,id] of assets.entries())await writeFile(storagePath(`fixtures/${owner}/${id}.jpg`),await readFile(storagePath(files[index].key)));
    }
    const place=await transaction(async tx=>{
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'migration-merge',$1::uuid::text,'Merge fixture',true)",[owner]);
      if(render){
        await tx.query('INSERT INTO "user" VALUES($1,$2,$3,false,null,now(),now())',[owner,"Merge fixture",owner+"@example.test"]);
        await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())',[owner,mergeToken]);
      }
      await tx.query("INSERT INTO project(id,owner,title,pipeline_version,memory_order) VALUES($1,$2,'Merge fixture',1,'{\"kind\":\"manual\"}')",[book,owner]);
      for(const [index,id] of assets.entries()){
        const file=files[index],key=file?`fixtures/${owner}/${id}.jpg`:id;
        await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$4,$5,'Merge photo',$6,$7,'ready')",[id,owner,file?.digest??id,key,file?.bytes??100,file?.width??4000,file?.height??3000]);
        if(file)await tx.query(`INSERT INTO asset_derivative(asset,purpose,storage_key,width,height,checksum)
          SELECT $1,purpose,$2,$3,$4,$5 FROM (VALUES ('thumb'),('preview')) d(purpose)`,[id,key,file.width,file.height,file.digest]);
        await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES($1,2,$2,'{}')",[id,{"ExifIFD:DateTimeOriginal":"2025:02:01 10:00:00"}]);
        await tx.query("INSERT INTO project_asset(project,owner,asset) VALUES($1,$2,$3)",[book,owner,id]);
        await tx.query("INSERT INTO memory(id,project,title,title_manual,context_note,note_printable,position,included,automatic_picks) VALUES($1,$2,$3,true,$4,true,$5,$6,$7)",[memories[index],book,`Old title ${index}`,`Old note ${index}`,index+1,index===1,index===0]);
        await tx.query("INSERT INTO memory_asset(memory,project,asset,stack,provenance) VALUES($1,$2,$3,$3,'confirmed')",[memories[index],book,id]);
        await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES($1,$2,$2,1,true)",[memories[index],id]);
      }
      await refreshCaptureFacts(tx,owner,assets);
      const place=await canonicalPlace(tx,owner,{source:"gps-sign",label:"Joined place",kind:"private"});
      await tx.query(`INSERT INTO photo_place_decision(owner,asset,place_id,mode,source,confidence,input_fingerprint)
        SELECT $1,asset,$3,'automatic','gps-sign','high',fingerprint FROM photo_capture_fact WHERE asset=ANY($2::uuid[])`,[owner,late?[assets[0]]:assets,place]);
      return place;
    });
    const draft=await prepareConversion(owner,book);await advanceConversion(owner,draft.id);
    if(late)await pool.query(`INSERT INTO photo_place_decision(owner,asset,place_id,mode,source,confidence,input_fingerprint)
      SELECT $1,asset,$3,'automatic','gps-sign','high',fingerprint FROM photo_capture_fact WHERE asset=$2`,[owner,assets[1],place]);
    await migrateHistoricalBooks();
    assert.deepEqual(await transaction(tx=>auditPlaceDayMemories(tx,book)),[]);
    const {rows:[joined]}=await pool.query("SELECT m.id,m.title,m.context_note,m.included FROM memory m WHERE m.project=$1",[book]);
    assert.deepEqual({title:joined.title,note:joined.context_note,included:joined.included},{title:"Joined place",note:"",included:true});
    const {rows:members}=await pool.query("SELECT asset,excluded FROM memory_asset WHERE project=$1 ORDER BY asset",[book]);
    assert.equal(members.find(row=>row.asset===assets[0])?.excluded,true);
    assert.equal(members.find(row=>row.asset===assets[1])?.excluded,false);
    const proof=await readBook(owner,book);assert.ok(proof);
    assert.deepEqual(proof.book.memory_order,{kind:"date"});
    assert.ok(proof.scene.pages.some(page=>page.memory&&page.frames.some(frame=>frame.asset===assets[1])));
    assert.ok(!proof.scene.pages.some(page=>page.memory&&page.frames.some(frame=>frame.asset===assets[0])));
    const review=await readMigrationReview(owner,book);assert.ok(review?.reviewRequired);
    assert.ok(review.report.conflicts.some(issue=>issue.startsWith("Previous inclusion choices")));
    assert.equal(review.originalMemories.length,2);
    if(render&&late){
      const browser=await chromium.launch();
      try{
        const context=await browser.newContext({baseURL:origin,viewport:{width:390,height:844},reducedMotion:"reduce"});
        await authenticate(context,mergeToken);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
        const page=await context.newPage();await page.goto(`/projects/${book}?view=book&page=2`);
        await page.getByRole("heading",{name:"Review your updated book"}).waitFor();
        await page.getByText("What needs checking",{exact:true}).click();
        const explanation=page.getByText("Some joined photos were left out of your earlier book and remain left out.",{exact:false});
        await explanation.waitFor();await explanation.scrollIntoViewIfNeeded();await page.evaluate(()=>document.fonts.ready);
        await page.screenshot({path:".local/v2-browser-evidence/conversion-omission-review-390.png"});
        await context.tracing.stop({path:".local/v2-browser-evidence/conversion-omission-review-390.zip"});await context.close();
      }finally{await browser.close();}
    }
  }
  console.log("Historical migration dry-run, resume, provenance, merged edits, alias, preserved source identity, owner review, staged access denial, date-range preservation, inherited placement, explicit clears, and projection replay passed.");
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
