import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { photoSearch } from "@7book/contracts/photo-search";
import { pool, transaction } from "@7book/db";
import { editBook, readBook, readBookOccurrences } from "@7book/domain/books";
import { changeDirectoryPreference, readPersonalPlaces, readPlaceDirectory } from "@7book/domain/personal-places";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { readPhotoSearch } from "@7book/domain/photo-search";
import { createBookFromPhotos } from "@7book/domain/projects";

async function main() {
  assert.ok(["/seven_programme_places", "/seven_stage1_matched"].includes(new URL(process.env.DATABASE_URL!).pathname), "Use the isolated place directory fixture database.");
  const owner = randomUUID(), other = randomUUID();
  const assets = Array.from({ length: 6 }, () => randomUUID());
  const imported = randomUUID(), removed = randomUUID(), source = randomUUID(), unrelatedSource = randomUUID();
  const venues = await transaction(async tx => {
    for (const profile of [owner, other]) await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded)
      VALUES($1::uuid,'place-directory-fixture',$1::uuid::text,'Directory fixture',true)`, [profile]);
    for (const [index, asset] of assets.entries()) {
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
        VALUES($1,$2,$3,$4,100,'Directory fixture photo',4000,3000,'ready')`,
      [asset, owner, createHash("sha256").update(asset).digest("hex"), `fixture/${asset}`]);
      const raw = index === 4 ? {} : { "ExifIFD:DateTimeOriginal": `2025:02:${index === 2 ? "02" : "01"} 10:0${index}:00` };
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)", [asset, raw, normalizeMetadata(raw)]);
    }
    return [await canonicalPlace(tx, owner, { source: "manual", label: "Same name market", kind: "private", point: { latitude: -37.8, longitude: 144.9 } }),
      await canonicalPlace(tx, owner, { source: "manual", label: "Same name market", kind: "private", point: { latitude: -37.81, longitude: 144.91 } })];
  });
  await changePhotoPlacement(owner, null, { op: "setPlace", place: venues[0], assets: [assets[0], assets[1], assets[2], assets[4]], request: randomUUID() });
  await changePhotoPlacement(owner, null, { op: "setPlace", place: venues[1], assets: [assets[3]], request: randomUUID() });
  const first = await createBookFromPhotos(owner, [assets[0], assets[1], assets[2]], randomUUID());
  const second = await createBookFromPhotos(owner, [assets[0]], randomUUID());
  await pool.query("UPDATE project SET map=false WHERE id=ANY($1::uuid[])", [[first, second]]);
  const proof = (await readBook(owner, first))!;
  const published = JSON.stringify(proof.scene);
  const exportId = await editBook(owner, first, { op: "export", revision: proof.book.revision, request: randomUUID(), manualReview: true,
    acceptResolution: true, expectedCover: proof.cover?.id ?? null, expectedPreview: proof.previewHash });
  const snapshot = (await pool.query("SELECT s.scene,s.content_hash FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1", [exportId])).rows[0];
  assert.ok(snapshot);
  await transaction(async tx => {
    for (const [sourceId, observation, name] of [[source, imported, "Imported garden"], [unrelatedSource, removed, "Unrelated details"]]) {
      await tx.query(`INSERT INTO context_import(id,owner,scope,product,source_key,fingerprint,parser_version,format)
        VALUES($1,$2,'library','saved',$1::uuid::text,$1::uuid::text,1,'json')`, [sourceId, owner]);
      await tx.query(`INSERT INTO context_observation(id,owner,source,record_key,revision,kind,precision,latitude,longitude,name,status,origin_group)
        VALUES($1,$2,$3,'place',1,'saved','untimed',-37,145,$4,'active',$1::uuid::text)`, [observation, owner, sourceId, name]);
    }
  });
  const evidence = async () => (await pool.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM photo_place_decision d WHERE d.owner=$1) AS decisions,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM place p WHERE p.owner=$1) AS places,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.namespace,a.external_id) FROM place_alias a WHERE a.owner=$1) AS aliases,
    (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM memory m JOIN project p ON p.id=m.project WHERE p.owner=$1) AS memories,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM project p WHERE p.owner=$1) AS books`, [owner])).rows[0];
  const before = await evidence();
  let directory = await readPlaceDirectory(owner);
  const market = directory.find(place => place.id === venues[0])!;
  assert.ok(market);
  assert.equal(directory.filter(place => place.name === "Same name market").length, 2);
  assert.equal(market.saved, false, "A new photo placement does not declare a favorite.");
  assert.deepEqual(market.days.map(day => day.day), ["2025-02-02", "2025-02-01", null]);
  const firstDay = market.days.find(day => day.day === "2025-02-01")!;
  assert.deepEqual(new Set(firstDay.assets), new Set([assets[0], assets[1]]));
  assert.deepEqual(new Set(firstDay.visits.map(visit => visit.project)), new Set([first, second]));
  assert.equal(market.days.find(day => day.day === null)?.visits.length, 0);
  assert.ok((await readBookOccurrences(owner, first))?.byMemory[firstDay.visits.find(visit => visit.project === first)!.memory]?.length);

  const saved = (await changeDirectoryPreference(owner, { op: "favorite", place: market.id, favorite: true, preference: null, revision: null }))!;
  assert.equal(saved.saved, true);
  const nickname = (await changeDirectoryPreference(owner, { op: "nickname", place: market.id, nickname: "Private market name", preference: saved.preferenceId, revision: saved.preferenceRevision }))!;
  assert.equal(nickname.nickname, "Private market name");
  assert.equal(nickname.name, market.name);
  await assert.rejects(changeDirectoryPreference(owner, { op: "favorite", place: market.id, favorite: false, preference: saved.preferenceId, revision: saved.preferenceRevision }), { code: "PLACE_CHANGED" });
  const unpinned = (await changeDirectoryPreference(owner, { op: "favorite", place: market.id, favorite: false, preference: nickname.preferenceId, revision: nickname.preferenceRevision }))!;
  assert.equal(unpinned.saved, false);
  const undone = (await changeDirectoryPreference(owner, { op: "favorite", place: market.id, favorite: true, preference: unpinned.preferenceId, revision: unpinned.preferenceRevision }))!;
  assert.equal(undone.saved, true);
  assert.equal((await readPlaceDirectory(owner)).find(place => place.id === market.id)?.nickname, "Private market name");
  assert.equal((await readPersonalPlaces(owner)).find(place => place.id === market.id)?.name, market.name);
  assert.deepEqual(await evidence(), before, "Preferences cannot modify placement, aliases, memories or project revision.");
  assert.equal(JSON.stringify((await readBook(owner, first))!.scene), published);
  assert.deepEqual((await pool.query("SELECT s.scene,s.content_hash FROM book_snapshot s JOIN export_job e ON e.snapshot=s.id WHERE e.id=$1", [exportId])).rows[0], snapshot);

  await assert.rejects(changeDirectoryPreference(other, { op: "favorite", place: market.id, favorite: true, preference: null, revision: null }), { code: "PLACE_NOT_FOUND" });
  await assert.rejects(changeDirectoryPreference(other, { op: "save", request: randomUUID(), canonical: market.id, label: "Foreign", point: null }), { code: "PLACE_NOT_FOUND" });
  assert.equal((await readPlaceDirectory(other)).length, 0);
  const scopedSearch = await readPhotoSearch(owner, photoSearch.parse({ place: market.id, text: "directory", facets: [], details: true }), AbortSignal.timeout(5000));
  assert.deepEqual(new Set(scopedSearch.ids), new Set(market.assets));
  assert.ok(scopedSearch.gallery?.photos.every(photo => market.assets.includes(photo.id)));
  await assert.rejects(readPhotoSearch(other, { place: market.id, text: "directory", facets: [] }, AbortSignal.timeout(5000)), { code: "PHOTO_SEARCH_SCOPE" });
  assert.equal(photoSearch.safeParse({ place: market.id, batch: randomUUID(), text: "", facets: [] }).success, false);

  const importedPlace = directory.find(place => place.id === imported)!;
  assert.equal(importedPlace.origin, "imported");
  assert.equal(importedPlace.saved, false);
  const chosen = (await changeDirectoryPreference(owner, { op: "favorite", place: imported, favorite: true, preference: null, revision: null }))!;
  assert.equal(chosen.saved, true);
  await pool.query("UPDATE context_import SET state='removed' WHERE id=$1", [unrelatedSource]);
  directory = await readPlaceDirectory(owner);
  assert.equal(directory.some(place => place.id === removed), false);
  assert.equal(directory.find(place => place.id === imported)?.saved, true);
  const returned = (await changeDirectoryPreference(owner, { op: "favorite", place: imported, favorite: false, preference: chosen.preferenceId, revision: chosen.preferenceRevision }))!;
  assert.equal(returned.origin, "imported");
  assert.equal(returned.saved, false);
  await pool.query("UPDATE context_import SET state='removed' WHERE id=$1", [source]);
  assert.equal((await readPlaceDirectory(owner)).some(place => place.id === imported), false);
  assert.equal((await pool.query("SELECT 1 FROM place_directory_preference WHERE owner=$1 AND id=$2", [owner, imported])).rowCount, 0);

  const request = randomUUID();
  const newPlace = (await changeDirectoryPreference(owner, { op: "save", request, label: "Unvisited station", point: null, google: "directory-fixture-" + owner }))!;
  assert.equal(newPlace.saved, true);
  assert.equal(newPlace.assets.length, 0);
  assert.equal((await changeDirectoryPreference(owner, { op: "save", request, label: "Unvisited station", point: null, google: "directory-fixture-" + owner }))?.id, newPlace.id);
  const linked = await transaction(tx => canonicalPlace(tx, owner, { source: "manual", label: "Station", kind: "venue", namespace: "google", externalId: "directory-fixture-" + owner }));
  await changePhotoPlacement(owner, null, { op: "setPlace", place: linked, assets: [assets[5]], request: randomUUID() });
  directory = await readPlaceDirectory(owner);
  const station = directory.find(place => place.id === linked)!;
  assert.equal(station.saved, true);
  assert.ok(station.aliasIds.includes(newPlace.id));
  assert.equal(directory.some(place => place.id === newPlace.id), false);
  const privateStation = await changeDirectoryPreference(owner, { op: "nickname", place: newPlace.id, nickname: "My station", preference: station.preferenceId, revision: station.preferenceRevision });
  assert.equal(privateStation?.id, linked);
  assert.equal(privateStation?.nickname, "My station");
  assert.equal((await readPersonalPlaces(owner)).find(place => place.id === linked)?.name, "Station");
  // Two independently saved entries can converge through a verified canonical
  // alias. The old selected preference and newer one can have equal revisions.
  const convergence = (await changeDirectoryPreference(owner, { op: "favorite", place: venues[1], favorite: true, preference: null, revision: null }))!;
  const independent = (await changeDirectoryPreference(owner, { op: "save", request: randomUUID(), label: "Market bookmark", point: null, google: "converged-fixture-" + owner }))!;
  await pool.query("INSERT INTO place_alias(owner,place_id,namespace,external_id) VALUES($1,$2,'google',$3)", [owner, venues[1], "converged-fixture-" + owner]);
  const winner = (await readPlaceDirectory(owner)).find(place => place.id === venues[1])!;
  assert.equal(winner.preferenceId, independent.preferenceId);
  assert.equal(winner.preferenceRevision, convergence.preferenceRevision);
  assert.notEqual(winner.preferenceId, convergence.preferenceId);
  await assert.rejects(changeDirectoryPreference(owner, { op: "nickname", place: venues[1], nickname: "Stale alias edit", preference: convergence.preferenceId, revision: convergence.preferenceRevision }), { code: "PLACE_CHANGED" });
  const persisted = (await pool.query("SELECT id,nickname,favorite FROM place_directory_preference WHERE owner=$1 AND id=ANY($2::uuid[])", [owner, [convergence.preferenceId, independent.preferenceId]])).rows;
  assert.equal(persisted.length, 2);
  assert.ok(persisted.every(row => row.nickname === null && row.favorite));
  console.log("Place directory favorites, aliases, imported provenance, unvisited places, canonical day groups, exact rendered occurrences, scoped search, Undo and frozen scene checks passed.");
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
