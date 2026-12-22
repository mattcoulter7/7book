import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pool, transaction } from "@7book/db";
import { storagePath } from "@7book/storage";

const databases = ["seven_programme_upgrade", "seven_latest_upgrade", "seven_programme_legacy_upgrade", "seven_latest_upgrade_restore", "seven_programme_current_restore"];
const database = new URL(process.env.DATABASE_URL!).pathname.slice(1);
assert.ok(databases.includes(database), "Use an explicitly isolated upgrade fixture database");
const evidence = process.env.LATEST_UPGRADE_EVIDENCE ?? `.local/latest-only-upgrade/${database}`;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function rows(sql: string, args: unknown[] = []) {
  return (await pool.query(sql, args)).rows;
}

async function historicalRows(project: string) {
  // These rows were customer-editable on the historical source. The migration may
  // move them to a protected archive, but must preserve IDs, values and relationships.
  return {
    membership: hash(await rows("SELECT to_jsonb(pa)-'project' AS value FROM project_asset pa WHERE project=$1 ORDER BY asset", [project])),
    // The new columns have their own exact migration assertions below. Compare
    // every pre-existing field, excluding only the explicitly added attributes.
    memories: hash(await rows("SELECT to_jsonb(m)-'project'-'pick_limit_override' AS value FROM memory m WHERE project=$1 ORDER BY id", [project])),
    members: hash(await rows("SELECT to_jsonb(ma)-'project'-'crop_zoom' AS value FROM memory_asset ma WHERE project=$1 ORDER BY memory,asset", [project])),
    choices: hash(await rows("SELECT to_jsonb(s) AS value FROM selection_item s JOIN memory m ON m.id=s.memory WHERE m.project=$1 ORDER BY s.memory,s.asset", [project])),
    stacks: hash(await rows("SELECT to_jsonb(s) AS value FROM stack_override s JOIN memory m ON m.id=s.memory WHERE m.project=$1 ORDER BY s.memory,s.left_asset,s.right_asset", [project])),
    stories: hash(await rows("SELECT to_jsonb(s) AS value FROM memory_story_draft s JOIN memory m ON m.id=s.memory WHERE m.project=$1 ORDER BY s.id", [project])),
  };
}
async function frozenFiles() {
  const exports = await rows("SELECT id,artifact FROM export_job WHERE state='done' ORDER BY id");
  const result: Record<string, string> = {};
  for (const entry of exports) {
    assert.ok(entry.artifact?.key, `Finished export ${entry.id} must identify its stored files`);
    const digest = createHash("sha256");
    for await (const bytes of createReadStream(storagePath(entry.artifact.key + "/book.pdf"))) digest.update(bytes);
    result[entry.id] = digest.digest("hex");
  }
  return result;
}
async function invariant() {
  return {
    assets: hash(await rows("SELECT id,owner,sha256,original_key,bytes,deleted_at FROM asset ORDER BY id")),
    metadata: hash(await rows("SELECT asset,raw,corrections FROM asset_metadata ORDER BY asset")),
    shares: hash(await rows("SELECT * FROM project_share ORDER BY project,viewer")),
    completedExports: hash(await rows("SELECT * FROM export_job WHERE state='done' ORDER BY id")),
    snapshots: hash(await rows("SELECT * FROM book_snapshot ORDER BY id")),
    files: await frozenFiles(),
    assessments: (await rows("SELECT count(*)::int AS n FROM photo_assessment_usage"))[0].n,
  };
}
type Baseline = Awaited<ReturnType<typeof baseline>>;
async function baseline() {
  const projects = await rows("SELECT id,owner,title,revision,library_import,pick_count FROM project WHERE pipeline_version=1 ORDER BY id");
  const books = await Promise.all(projects.map(async project => ({
    ...project,
    archivedFacts: await historicalRows(project.id),
    members: (await rows("SELECT count(*)::int AS n FROM project_asset WHERE project=$1", [project.id]))[0].n,
    memories: (await rows("SELECT count(*)::int AS n FROM memory WHERE project=$1", [project.id]))[0].n,
  })));
  const settings = await rows("SELECT id,size,photo_fit,pick_count,map,include_cover,include_closing FROM project WHERE NOT conversion_draft ORDER BY id");
  return { books, settings, invariants: await invariant(), protectedChoices: await rows("SELECT to_jsonb(d) AS value FROM photo_place_decision d WHERE project IS NULL AND mode IN ('manual','clear') ORDER BY id") };
}

async function main() {
  await mkdir(evidence, { recursive: true });
  if (process.argv.includes("--before")) {
    const before = await baseline();
    assert.ok(before.books.some(book => !book.library_import && book.memories > 0), "Real populated historical book fixture required");
    assert.ok(before.books.some(book => !book.library_import && book.members === 0), "Empty historical book fixture required");
    assert.ok(Object.keys(before.invariants.files).length > 0, "A rendered historical PDF fixture is required");
    await writeFile(evidence + "/baseline.json", JSON.stringify(before, null, 2));
    console.log("Captured historical book inventory, protected choices and immutable export hashes", { books: before.books.length, files: Object.keys(before.invariants.files).length });
    return;
  }
  assert.ok(process.argv.includes("--after"));
  const before: Baseline = JSON.parse(await readFile(evidence + "/baseline.json", "utf8"));
  assert.deepEqual(await invariant(), before.invariants, "No original asset, metadata, sharing, completed export, snapshot, frozen PDF or assessment is lost or changed");
  assert.ok(Array.isArray(before.settings), "Capture the original print settings with the current verifier before migrating");
  for (const settings of before.settings) {
    const [current] = await rows("SELECT id,size,photo_fit,pick_count,map,include_cover,include_closing,page_layout,cover_color,captions,paper_style FROM project WHERE id=$1", [settings.id]);
    assert.deepEqual(current, { ...settings, page_layout: "auto", cover_color: "coral", captions: true, paper_style: "tinted" }, "Every existing book keeps its old print settings and appearance");
  }
  assert.equal((await rows("SELECT count(*)::int AS n FROM memory_asset WHERE crop_zoom IS DISTINCT FROM 1"))[0].n, 0, "Pre-existing crop geometry remains at 1×");
  assert.equal((await rows("SELECT count(*)::int AS n FROM photo_editorial_intent WHERE crop_zoom IS DISTINCT FROM 1"))[0].n, 0, "Pre-existing editorial crop intent remains at 1×");
  const { auditPlaceDayMemories } = await import("@7book/domain/place-day");
  const details = [];
  for (const source of before.books) {
    const [current] = await rows("SELECT id,owner,title,pipeline_version,historical_archive FROM project WHERE id=$1", [source.id]);
    assert.ok(current, "The original public project identity is retained");
    assert.deepEqual([current.owner,current.title,current.pipeline_version,current.historical_archive],[source.owner,source.title,2,false]);
    if (source.library_import) continue;
    const [history] = await rows("SELECT * FROM project_history WHERE project=$1", [source.id]);
    assert.ok(history, "Original choices must be accessible as durable prior history");
    assert.equal(history.original_project.id,source.id);
    assert.equal(history.original_project.owner,source.owner);
    assert.equal(history.original_project.title,source.title);
    const [archive] = await rows("SELECT historical_archive,owner,page_layout,cover_color,captions,paper_style FROM project WHERE id=$1", [history.archived_project]);
    assert.deepEqual(archive,{historical_archive:true,owner:source.owner,page_layout:"auto",cover_color:"coral",captions:true,paper_style:"tinted"});
    assert.deepEqual(await historicalRows(history.archived_project), source.archivedFacts, "Old membership, memories, picks, stacks and notes survive intact");
    assert.equal((await rows(`SELECT count(*)::int AS n FROM memory WHERE project=$1
      AND pick_limit_override IS DISTINCT FROM CASE WHEN pick_count<$2 THEN pick_count ELSE NULL END`, [history.archived_project,source.pick_count]))[0].n,0,"A smaller historical visit limit is preserved exactly; no other override is invented");
    if (source.memories) assert.ok(history.review_required, "Historical editorial choices require review before changed publication");
    assert.equal((await transaction(tx=>auditPlaceDayMemories(tx,source.id))).length,0,"Current place-day membership must audit cleanly");
    details.push({id:source.id,archive:history.archived_project,review:history.review_required,conflicts:history.report.conflicts.length});
  }
  for(const old of before.protectedChoices) {
    const [current]=await rows("SELECT to_jsonb(d) AS value FROM photo_place_decision d WHERE id=$1", [old.value.id]);
    assert.deepEqual(current,old,"Explicit library decision survives the upgrade");
  }
  assert.equal((await rows("SELECT count(*)::int AS n FROM project WHERE pipeline_version=1 AND NOT historical_archive"))[0].n,0);
  const checkpoint={details,projectCount:(await rows("SELECT count(*)::int AS n FROM project"))[0].n,historyCount:(await rows("SELECT count(*)::int AS n FROM project_history"))[0].n};
  const resultPath=evidence+"/after.json";
  let previous: unknown;
  try { previous=JSON.parse(await readFile(resultPath,"utf8")); } catch(error) { if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error; }
  if(previous)assert.deepEqual(checkpoint,previous,"Migration replay creates no extra projects or history rows");
  await writeFile(resultPath,JSON.stringify(checkpoint,null,2));
  console.log("Latest-only upgrade preservation and place-day audit passed",{converted:details.length,reviewRequired:details.filter(item=>item.review).length,frozenFiles:Object.keys(before.invariants.files).length,replay:!!previous});
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
