import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lock, embeddingSpace } from "@7book/ai";
import { pool, transaction } from "@7book/db";
import { correctPhotos } from "@7book/domain/account-gallery";
import { photoReview, processPhotoReviewWork, saveSuggestionPreference } from "@7book/domain/photo-review";
import { seed } from "./wave31-fixture";

async function main() {
  const fixture = await seed();
  const { project } = fixture;
  const owner = (await pool.query("SELECT owner FROM project WHERE id=$1", [project])).rows[0].owner;
  const photos = fixture.assets.slice(80, 396);
  const [rotatable, singleton, first, second] = fixture.assets.slice(400, 404);
  const [source, target, trip] = [randomUUID(), randomUUID(), randomUUID()];
  const plan = photos.map((asset, i) => ({ asset, lat: 41 + i % 18 / 100, lon: -73 }));
  const selected = [...photos, rotatable, singleton, first, second];
  await transaction(async (tx) => {
    await tx.query("UPDATE project_asset SET included=asset=ANY($2::uuid[]) WHERE project=$1", [project, selected]);
    await tx.query(`UPDATE asset_metadata md SET raw=jsonb_build_object('Composite:GPSLatitude',c.lat,'Composite:GPSLongitude',c.lon)
      FROM jsonb_to_recordset($1::jsonb) c(asset uuid,lat float8,lon float8) WHERE md.asset=c.asset`, [JSON.stringify(plan)]);
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Fixture trip','time')", [trip, project]);
    await tx.query(`INSERT INTO memory(id,project,trip,title,position,included,automatic_picks)
      VALUES ($1,$3,$4,'Source',30,true,true),($2,$3,$4,'Destination',31,true,true)`, [source, target, project, trip]);
    await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
      VALUES ($1,$3,$4,'suggested',$4),($2,$3,$5,'confirmed',$5),($2,$3,$6,'confirmed',$6)`,
    [source, target, project, singleton, first, second]);
    await tx.query(`UPDATE asset_metadata SET raw=$2 WHERE asset=ANY($1::uuid[])`, [[singleton, first, second], {
      "ExifIFD:DateTimeOriginal": "2025:06:01 12:00:00", "Composite:GPSLatitude": 40.75, "Composite:GPSLongitude": -73.99,
      "7book:Corrections": { placeLabel: "Booked venue" },
    }]);
    const rated = [rotatable, singleton, first, second];
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'analysis',$2,storage_key,width,height,checksum FROM asset_derivative
      WHERE asset=ANY($1::uuid[]) AND purpose='preview'`, [rated, lock.preprocessingVersion]);
    await tx.query(`INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding)
      SELECT asset,$3,$2,checksum,$4::vector FROM asset_derivative WHERE asset=ANY($1::uuid[]) AND purpose='analysis'`,
    [rated, lock.preprocessingVersion, embeddingSpace, JSON.stringify([1, ...Array(767).fill(0)])]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,'fixture','1',checksum,$2,1 FROM asset_derivative WHERE asset=$1 AND purpose='analysis'`,
    [rotatable, { score: 70, rotation: { confidence: .99, turn: 90, evidence: "Sideways horizon." } }]);
    await tx.query(`INSERT INTO photo_review_scan(project,scanned_at,revision)
      SELECT p.id,now(),p.revision FROM project p WHERE p.id<>$1 ON CONFLICT(project) DO UPDATE SET scanned_at=now(),revision=excluded.revision`, [project]);
  });
  process.env.MAP_PLACE_PROVIDER = "geoapify";
  process.env.GEOAPIFY_API_KEY = "fixture-review";
  process.env.GEOAPIFY_DAILY_LIMIT = "2500";
  let providerCalls = 0, edits = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === "https://api.geoapify.com") {
      providerCalls++;
      if (url.pathname === "/v1/geocode/reverse") {
        return Response.json({ results: [{ lat: Number(url.searchParams.get("lat")), lon: -73, city: "Fixture locality" }] });
      }
      const [, latitude] = url.searchParams.get("filter")!.slice(7).split(",");
      return Response.json({ features: Number(latitude) === 41 ? [] :
        [{ properties: { name: "Fixture venue " + Number(latitude), lat: Number(latitude), lon: -73 } }] });
    }
    assert.equal(url.pathname, "/process");
    edits++;
    const { prefix } = JSON.parse(String(init?.body));
    return Response.json({ width: 600, height: 800,
      derivatives: Object.fromEntries(["thumb", "preview", "analysis"].map((kind) => [kind,
        { key: prefix + "/" + kind + ".jpg", width: 600, height: 800, checksum: "a".repeat(64) }])) });
  };
  const signal = new AbortController().signal;
  const countApplied = async () => (await pool.query(`SELECT count(*)::int AS n FROM project_asset
    WHERE project=$1 AND asset=ANY($2::uuid[]) AND overrides ? 'placeLabel'`, [project, photos])).rows[0].n;
  try {
    const basic = await photoReview(owner, project);
    assert.ok(basic.settings.every(({ enabled }) => !enabled));
    await processPhotoReviewWork(signal);
    await saveSuggestionPreference(owner, project, { type: "gps", enabled: true });
    for (let i = 0; i < 60 && await countApplied() < photos.length; i++) await processPhotoReviewWork(signal);
    assert.equal(await countApplied(), 316);
    assert.equal(providerCalls, 19);
    assert.equal(edits, 0);
    assert.equal((await pool.query("SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [project, singleton])).rows[0].memory, source);
    const callsBeforeReview = providerCalls;
    await photoReview(owner, project, undefined, photos[0]);
    await photoReview(owner, project, undefined, photos[1]);
    assert.equal(providerCalls, callsBeforeReview);

    await saveSuggestionPreference(owner, project, { type: "rotation", enabled: true });
    await saveSuggestionPreference(owner, project, { type: "move", enabled: true });
    for (let i = 0; i < 8; i++) await processPhotoReviewWork(signal);
    assert.equal(edits, 1);
    assert.equal((await pool.query("SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [project, singleton])).rows[0].memory, target);

    await transaction((tx) => correctPhotos(tx, owner, { op: "correct", project, assets: [photos[0]], fields: { placeLabel: "Saved manually" } }));
    await saveSuggestionPreference(owner, project, { type: "gps", enabled: false, undo: true });
    await saveSuggestionPreference(owner, project, { type: "rotation", enabled: false, undo: true });
    await saveSuggestionPreference(owner, project, { type: "move", enabled: false, undo: true });
    for (let i = 0; i < 6; i++) await processPhotoReviewWork(signal);
    assert.equal(await countApplied(), 1);
    assert.equal((await pool.query("SELECT overrides->>'placeLabel' AS name FROM project_asset WHERE project=$1 AND asset=$2",
      [project, photos[0]])).rows[0].name, "Saved manually");
    assert.equal((await pool.query("SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [project, singleton])).rows[0].memory, source);
    assert.equal((await pool.query("SELECT visual_transform FROM asset WHERE id=$1", [rotatable])).rows[0].visual_transform, null);
    assert.equal(edits, 2);
    console.log("Worker applied 316 saved pin suggestions, reused 18 pins, and verified opt-in rotation, moves and protected undo.");
  } finally {
    globalThis.fetch = original;
  }
}

main().finally(() => pool.end()).catch((error) => { console.error(error); process.exitCode = 1; });
