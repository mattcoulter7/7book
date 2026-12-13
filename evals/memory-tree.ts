import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool, transaction } from "../packages/db";
import { boardAction, editBoard, readBoard } from "../packages/domain/board";
import { readBook } from "../packages/domain/books";
import { refreshAutomaticPicks } from "../packages/domain/memories";
import { groupPhoto, newTrip } from "../packages/domain/memory-grouping";
import { editStory } from "../packages/domain/stories";
import { placeFromReverseResult } from "../packages/domain/photo-place";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_tree_eval", "Use a dedicated UX fixture database.");
  const owner = randomUUID(), project = randomUUID(), previous = randomUUID(), reviewed = randomUUID();
  const times = ["2025:10:04 10:00", "2025:10:04 15:00", "2025:10:05 09:00", "2025:10:05 13:00"];
  const records = times.flatMap((time) => Array.from({ length: 13 }, (_, index) =>
    ({ id: randomUUID(), capture: time + ":" + String(index).padStart(2, "0") })));
  const outlier = randomUUID(), pinned = randomUUID();
  try {
    await transaction(async (tx) => {
      await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'memory-tree-fixture',$1::text,'Tree fixture',true)", [owner]);
      await tx.query("INSERT INTO project(id,owner,title) VALUES ($1,$2,'Daylesford weekend')", [project, owner]);
      await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,mime,state)
        SELECT id,$1,replace(id::text,'-',''),id::text,1000,'Fixture photo.jpg',3200,2400,'image/jpeg','ready' FROM unnest($2::uuid[]) a(id)`,
      [owner, [...records.map((item) => item.id), outlier, pinned]]);
      await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical)
        SELECT id,2,jsonb_build_object('ExifIFD:DateTimeOriginal',capture,'Composite:GPSLatitude',-37.35,'Composite:GPSLongitude',144.15),'{}'
        FROM jsonb_to_recordset($1::jsonb) a(id uuid,capture text)`, [JSON.stringify(records)]);
      await tx.query("INSERT INTO project_asset(project,owner,asset) SELECT $1,$2,id FROM unnest($3::uuid[]) a(id)",
        [project, owner, [...records.map((item) => item.id), outlier, pinned]]);
      await tx.query(`INSERT INTO memory(id,project,title,description,context_note,position,protected,automatic_picks,selection_accepted)
        VALUES ($1,$3,'Previously one spread','','',1,false,true,false),
               ($2,$3,'Our stops','Old description','An older private note',2,true,false,true)`, [previous, reviewed, project]);
      await tx.query(`INSERT INTO memory_asset(memory,project,asset,provenance,stack)
        SELECT $1,$2,id,'suggested',id FROM unnest($3::uuid[]) a(id)`, [previous, project, records.map((item) => item.id)]);
      await tx.query("INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'confirmed',$3)", [reviewed, project, pinned]);
      await tx.query("INSERT INTO selection_item(memory,asset,stack,position,pinned) VALUES ($1,$2,$2,1,true)", [reviewed, pinned]);
      await tx.query("UPDATE memory SET hero=$2 WHERE id=$1", [reviewed, pinned]);
    });
    const initial = await readBoard(owner, project);
    const preview = await editBoard(owner, project, boardAction.parse({ op: "regroupPreview", revision: initial.revision }));
    assert.deepEqual(pickSummary(preview), { trips: 1, memories: 5, photos: 53, preserved: 1, review: 1 });
    assert.ok("planKey" in preview && typeof preview.planKey === "string");
    assert.equal((await readBoard(owner, project)).memories.find((item) => item.id === previous)?.photos.length, 52);
    await assert.rejects(() => editBoard(owner, project, boardAction.parse({ op: "regroup", revision: initial.revision, planKey: "0".repeat(64) })),
      { code: "BOARD_CHANGED" });
    await editBoard(owner, project, boardAction.parse({ op: "regroup", revision: initial.revision, planKey: preview.planKey }));
    await refreshAutomaticPicks();
    const result = await readBoard(owner, project);
    const children = result.memories.filter((memory) => memory.trip);
    assert.equal(new Set(children.map((memory) => memory.trip?.id)).size, 1);
    assert.deepEqual(children.map((memory) => memory.photos.length), [13, 13, 13, 13]);
    assert.ok(children.every((memory) => memory.photos.filter((item) => item.position).length === 7));
    assert.equal(result.memories.find((item) => item.id === reviewed)?.photos[0].pinned, true);
    assert.ok(result.tray.some((item) => item.id === outlier));

    await transaction(async (tx) => {
      for (const [index, child] of children.slice(0, 2).entries()) {
        const trip = await newTrip(tx, project, "Kept trip " + (index + 1), "place");
        await tx.query("UPDATE memory SET trip=$2,protected=true WHERE id=$1", [child.id, trip]);
      }
    });
    const withFixedTrips = await editBoard(owner, project, boardAction.parse({ op: "regroupPreview", revision: result.revision }));
    assert.ok("trips" in withFixedTrips && withFixedTrips.trips === 3);

    const legacy = randomUUID();
    await transaction(async (tx) => {
      const raw = { "ExifIFD:DateTimeOriginal": "2025:11:07 14:12:12" };
      await tx.query("INSERT INTO memory(id,project,title,position) VALUES ($1,$2,'Undated photos',20)", [legacy, project]);
      await tx.query("INSERT INTO memory_asset(memory,project,asset,provenance,stack) VALUES ($1,$2,$3,'suggested',$3)", [legacy, project, outlier]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES ($1,2,$2,'{}')", [outlier, raw]);
      assert.equal(await groupPhoto(tx, { id: project, timezone: "Australia/Melbourne", timezone_confirmed: true },
        { asset: outlier, raw, overrides: {}, currentMemory: legacy }), true);
      const { rows: [assignment] } = await tx.query("SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [project, outlier]);
      assert.ok(assignment && assignment.memory !== legacy);
    });

    const memory = result.memories.find((item) => item.id === reviewed)!;
    const book = await readBook(owner, project);
    const text = book?.scene?.pages.flatMap((page) => page.text.map((entry) => entry.text)) ?? [];
    assert.ok(!text.includes("Old description") && !text.includes("An older private note"));
    await editStory(owner, project, memory.id, { op: "note", noteRevision: 1, text: "A new note to keep" });
    const next = await readBook(owner, project);
    assert.ok(next?.scene?.pages.some((page) => page.text.some((entry) => entry.text === "A new note to keep")));
    assert.deepEqual(placeFromReverseResult({ name: "Lake Daylesford", category: "natural", address: { town: "Daylesford" } }),
      { name: "Lake Daylesford", locality: "Daylesford" });
    console.log("Memory tree: preview, stale plan protection, four sets of seven, manual pick preservation, notes and venue naming verified");
  } finally {
    await pool.end();
  }
}

function pickSummary(value: object) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => ["trips", "memories", "photos", "preserved", "review"].includes(key)));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
