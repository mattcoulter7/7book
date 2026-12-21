import { createHash, randomUUID } from "node:crypto";
import { pool, transaction, type Tx } from "@7book/db";
import { BookError } from "@7book/contracts";
import { normalizeMetadata, type RawMetadata } from "@7book/clustering/metadata";
import { applyPlacement, canonicalPlace } from "./photo-placement";
import { auditPlaceDayMemories, reliableCapture } from "./place-day";
import { refreshPlaceDayPicks } from "./memories";
import { readBook } from "./books";

type AssetInput = { asset: string; raw: RawMetadata; overrides: RawMetadata; included: boolean; memory: string | null;
  explicit: boolean; state: string; deleted: boolean };
type ReviewedRelation = { first_id: string; second_id: string; relation: "same" | "different" | "uncertain"; reviewed: boolean };
type Inventory = { source: { id: string; owner: string; title: string; revision: number }; assets: AssetInput[];
  memories: Record<string, unknown>[]; members: Record<string, unknown>[]; picks: Record<string, unknown>[];
  pairs: Record<string, unknown>[]; shares: Record<string, unknown>[]; exports: Record<string, unknown>[]; relations?: ReviewedRelation[] };
type Conversion = { id: string; source: string; source_revision: number; draft: string | null; owner: string;
  inventory: Inventory; report: { assets: number; keys: { key: string; assets: string[]; provenance: string[]; oldMemories: string[] }[];
    unplaced: string[]; conflicts: string[] }; cursor: number; state: string;
  reviewed_report_hash: string | null; reviewed_draft_revision: number | null };
const reportHash = (report: Conversion["report"]) => createHash("sha256").update(JSON.stringify(report)).digest("hex");

function reviewedAliases(inventory: Inventory) {
  const roots = new Map<string, string>();
  const root = (id: string): string => {
    let current = id;
    while (roots.has(current)) current = roots.get(current)!;
    if (current !== id) roots.set(id, current);
    return current;
  };
  const relations = inventory.relations?.filter(({ reviewed }) => reviewed) ?? [];
  for (const { first_id, second_id, relation } of relations) {
    if (relation !== "same") continue;
    const [a, b] = [root(first_id), root(second_id)].sort();
    if (a !== b) roots.set(b, a);
  }
  const conflicted = new Set(relations.filter(({ first_id, second_id, relation }) => relation === "different" && root(first_id) === root(second_id)).map(({ first_id }) => root(first_id)));
  const aliases = new Map<string, string>();
  for (const { first_id, second_id, relation } of relations) {
    if (relation === "same" && !conflicted.has(root(first_id))) {
      aliases.set(first_id, root(first_id)); aliases.set(second_id, root(second_id));
    }
  }
  return { aliases, conflicts: [...conflicted].map((id) => "Contradictory reviewed venue relations: " + id) };
}

function classify(row: AssetInput, aliases: ReadonlyMap<string, string>) {
  const meta = normalizeMetadata(row.raw ?? {}, row.overrides ?? {});
  const assigned = Boolean(meta.googlePlaceId || meta.label);
  const copied = Boolean(meta.automaticPlaceSource || meta.placeEvidence === "reference");
  const source = copied ? "copied" : row.explicit ? "explicit" : "unverified";
  const fact = reliableCapture(row.raw ?? {});
  const day = meta.dateSource === "Your correction" && !meta.dateConflict ? meta.localDate : fact.day;
  const coordinates = meta.venuePoint ?? (!meta.placeConflict ? meta.place : null);
  const alias = aliases.get(meta.placeIdentity ?? meta.googlePlaceId ?? "");
  const key = assigned && source !== "unverified" ? alias ? "reviewed:" + alias : meta.googlePlaceId ? "google:" + meta.googlePlaceId
    : meta.placeIdentity ? "legacy:" + meta.placeIdentity
    : coordinates ? JSON.stringify([meta.label, coordinates.latitude, coordinates.longitude])
      : JSON.stringify([meta.label, row.asset]) : null;
  const cleared = row.explicit && !assigned && !coordinates && meta.placeEvidence === "confirmed";
  return { meta, day, coordinates, key, source, alias, cleared };
}

export async function inventoryConversion(tx: Tx, owner: string, project: string): Promise<Inventory> {
  const { rows: [source] } = await tx.query<Inventory["source"]>("SELECT * FROM project WHERE id=$1 AND owner=$2 AND pipeline_version=1 AND NOT library_import", [project, owner]);
  if (!source) throw new BookError("BOOK_NOT_FOUND", "This original book is unavailable.", 404);
  const { rows: assets } = await tx.query<AssetInput>(`SELECT pa.asset,coalesce(md.raw,'{}')||jsonb_build_object('7book:Corrections',
      coalesce(md.raw->'7book:Corrections','{}')||coalesce(md.corrections,'{}')) AS raw,pa.overrides,pa.included,
    ma.memory,a.state,a.deleted_at IS NOT NULL AS deleted,EXISTS(SELECT 1 FROM photo_metadata_change c
      CROSS JOIN LATERAL jsonb_to_recordset(c.photos) item(asset uuid,before jsonb,after jsonb)
      WHERE c.owner=$2 AND (c.project=$1 OR c.project IS NULL) AND NOT c.automatic AND c.undone_at IS NULL
      AND item.asset=pa.asset AND NOT item.asset=ANY(c.undone_assets) AND
      EXISTS(SELECT 1 FROM unnest(ARRAY['placeLabel','googlePlaceId','latitude','longitude','placeDetails','placeEvidence','placeIdentity']) field
        WHERE item.before->field IS DISTINCT FROM item.after->field)) AS explicit
    FROM project_asset pa JOIN asset a ON a.id=pa.asset LEFT JOIN asset_metadata md ON md.asset=a.id
    LEFT JOIN memory_asset ma ON ma.project=pa.project AND ma.asset=pa.asset WHERE pa.project=$1 ORDER BY pa.asset`, [project, owner]);
  const [memories, members, picks, pairs, shares, exports, relations] = await Promise.all([
    tx.query("SELECT * FROM memory WHERE project=$1 ORDER BY id", [project]),
    tx.query("SELECT * FROM memory_asset WHERE project=$1 ORDER BY asset", [project]),
    tx.query("SELECT s.* FROM selection_item s JOIN memory m ON m.id=s.memory AND m.project=$1 ORDER BY s.memory,s.position", [project]),
    tx.query("SELECT s.* FROM stack_override s JOIN memory m ON m.id=s.memory AND m.project=$1 ORDER BY s.memory,s.left_asset,s.right_asset", [project]),
    tx.query("SELECT * FROM project_share WHERE project=$1 ORDER BY viewer", [project]),
    tx.query("SELECT id,snapshot,request_key,state FROM export_job WHERE project=$1 ORDER BY id", [project]),
    tx.query<ReviewedRelation>("SELECT first_id,second_id,relation,reviewed FROM project_venue_relation WHERE project=$1 ORDER BY first_id,second_id", [project]),
  ]);
  return { source, assets, memories: memories.rows, members: members.rows, picks: picks.rows, pairs: pairs.rows, shares: shares.rows, exports: exports.rows, relations: relations.rows };
}

function reportFor(inventory: Inventory): Conversion["report"] {
  const keys = new Map<string, Conversion["report"]["keys"][number]>();
  const unplaced: string[] = [];
  const { aliases, conflicts } = reviewedAliases(inventory);
  for (const row of inventory.assets) {
    if (!row.included || row.deleted) continue;
    const { key, day, source, alias, meta } = classify(row, aliases);
    if (alias && !meta.label) conflicts.push("Reviewed venue alias needs a durable place name: " + row.asset);
    if (!key || !day || row.state !== "ready") { unplaced.push(row.asset); continue; }
    const id = key + "/" + day;
    const group = keys.get(id) ?? { key: id, assets: [], provenance: [], oldMemories: [] };
    group.assets.push(row.asset);
    if (!group.provenance.includes(source)) group.provenance.push(source);
    if (row.memory && !group.oldMemories.includes(row.memory)) group.oldMemories.push(row.memory);
    keys.set(id, group);
  }
  for (const group of keys.values()) {
    if (group.oldMemories.length > 1) conflicts.push("Merged memories need editorial review: " + group.oldMemories.join(", "));
  }
  for (const memory of inventory.memories) {
    const children = [...keys.values()].filter((group) => group.oldMemories.includes(String(memory.id)));
    if (children.length > 1 && (memory.title_manual || memory.context_note || memory.protected)) conflicts.push("Split edited memory: " + memory.id);
    if (inventory.members.some((row) => row.memory === memory.id && unplaced.includes(String(row.asset))) &&
      (memory.title_manual || memory.context_note || memory.protected || inventory.picks.some((pick) => pick.memory === memory.id && pick.pinned))) {
      conflicts.push("Unplaced photo from edited memory: " + memory.id);
    }
  }
  return { assets: inventory.assets.filter(({ included, deleted }) => included && !deleted).length, keys: [...keys.values()], unplaced, conflicts };
}

export async function dryRunConversion(owner: string, project: string) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const inventory = await inventoryConversion(tx, owner, project);
    return { inventory, report: reportFor(inventory) };
  });
}

export async function prepareConversion(owner: string, source: string) {
  return transaction(async (tx) => {
    await tx.query("SELECT id FROM project WHERE id=$1 AND owner=$2 FOR UPDATE", [source, owner]);
    const inventory = await inventoryConversion(tx, owner, source);
    const report = reportFor(inventory);
    const { rows: [record] } = await tx.query<Conversion>(`INSERT INTO place_day_conversion(owner,source,source_revision,inventory,report)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT(source,source_revision) DO UPDATE SET source=excluded.source RETURNING *`,
    [owner, source, inventory.source.revision, JSON.stringify(inventory), JSON.stringify(report)]);
    if (record.draft) return record;
    const { rows: [draft] } = await tx.query<{ id: string }>(`INSERT INTO project(owner,title,timezone,timezone_confirmed,style,size,map,
      include_cover,include_closing,photo_fit,pick_count,pdf_limit_mb,audience,pipeline_version,conversion_draft)
      SELECT owner,title,timezone,timezone_confirmed,style,size,map,
        include_cover,include_closing,photo_fit,pick_count,pdf_limit_mb,audience,2,true FROM project WHERE id=$1 RETURNING id`, [source]);
    await tx.query(`INSERT INTO project_asset(project,owner,asset,included,overrides,board_position)
      SELECT $1,pa.owner,pa.asset,pa.included,pa.overrides,pa.board_position FROM project_asset pa
      JOIN asset a ON a.id=pa.asset AND a.deleted_at IS NULL WHERE pa.project=$2 AND pa.included`, [draft.id, source]);
    await tx.query("UPDATE place_day_conversion SET draft=$2,state='copying' WHERE id=$1", [record.id, draft.id]);
    return { ...record, draft: draft.id, state: "copying" };
  });
}

export async function advanceConversion(owner: string, conversion: string, limit = 100) {
  return transaction(async (tx) => {
    const { rows: [record] } = await tx.query<Conversion>("SELECT * FROM place_day_conversion WHERE id=$1 AND owner=$2 FOR UPDATE", [conversion, owner]);
    if (!record || !record.draft) throw new BookError("CONVERSION_UNAVAILABLE", "Conversion draft not found.", 404);
    if (record.state !== "copying") return record;
    const { rows: [source] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 FOR UPDATE", [record.source, owner]);
    if (source.revision !== record.source_revision) throw new BookError("CONVERSION_CHANGED", "The original book changed. Begin a new preview.", 409);
    const assets = record.inventory.assets.slice(record.cursor, record.cursor + Math.max(1, Math.min(250, limit)));
    const { aliases } = reviewedAliases(record.inventory);
    for (const row of assets) {
      const { key, day, meta, coordinates, source, alias, cleared } = classify(row, aliases);
      if (!row.included || row.deleted || row.state !== "ready") continue;
      if (day && meta.dateSource === "Your correction") await applyPlacement(tx, owner, record.draft, {
        op: "correctCapture", day, capture: meta.localDateTime ?? undefined, assets: [row.asset], request: randomUUID(),
      });
      if (!key) {
        if (cleared) await applyPlacement(tx, owner, record.draft, { op: "clearPlace", assets: [row.asset], request: randomUUID() }, "conversion-explicit");
        continue;
      }
      const place = await canonicalPlace(tx, owner, { label: meta.label, point: coordinates, kind: meta.googlePlaceId ? "venue" : "private",
        source: "conversion-" + source, namespace: !alias && meta.googlePlaceId ? "google" : "conversion:" + record.source,
        externalId: !alias && meta.googlePlaceId ? meta.googlePlaceId : key, live: !meta.label });
      await applyPlacement(tx, owner, record.draft, { op: "setPlace", place, assets: [row.asset], request: randomUUID() },
        source === "copied" ? "conversion-copied" : "conversion-explicit");
    }
    const cursor = record.cursor + assets.length;
    if (cursor < record.inventory.assets.length) {
      await tx.query("UPDATE place_day_conversion SET cursor=$2 WHERE id=$1", [conversion, cursor]);
      return { ...record, cursor };
    }
    const draft = record.draft;
    await tx.query(`INSERT INTO place_day_conversion_mapping(conversion,old_memory,new_memory)
      SELECT DISTINCT $1::uuid,old.memory,new.memory FROM memory_asset old JOIN memory_asset new ON new.asset=old.asset AND new.project=$2
      WHERE old.project=$3 ON CONFLICT DO NOTHING`, [conversion, draft, record.source]);
    // Only one-to-one memory keys inherit memory-level copy automatically.
    await tx.query(`WITH mappings AS (SELECT x.old_memory,x.new_memory FROM place_day_conversion_mapping x WHERE x.conversion=$1
      AND (SELECT count(*) FROM place_day_conversion_mapping WHERE conversion=$1 AND old_memory=x.old_memory)=1
      AND (SELECT count(*) FROM place_day_conversion_mapping WHERE conversion=$1 AND new_memory=x.new_memory)=1)
      UPDATE memory m SET title=old.title,description=old.description,title_manual=old.title_manual,context_note=old.context_note,
      note_printable=old.note_printable,context_revision=old.context_revision,included=old.included,protected=old.protected,
      pick_count=old.pick_count,position=old.position,accent=old.accent FROM mappings x JOIN memory old ON old.id=x.old_memory WHERE m.id=x.new_memory`, [conversion]);
    await tx.query(`INSERT INTO photo_editorial_intent(project,asset,excluded,focal_x,focal_y,stack_preferred_at,pinned,reviewed,was_hero,pick_position)
      SELECT $1,ma.asset,ma.excluded,ma.focal_x,ma.focal_y,ma.stack_preferred_at,coalesce(s.pinned,false),NOT m.automatic_picks AND s.asset IS NOT NULL,coalesce(m.hero=ma.asset,false),s.position
      FROM memory_asset ma JOIN memory m ON m.id=ma.memory LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
      JOIN project_asset pa ON pa.project=$1 AND pa.asset=ma.asset WHERE ma.project=$2
      ON CONFLICT(project,asset) DO UPDATE SET excluded=excluded.excluded,focal_x=excluded.focal_x,focal_y=excluded.focal_y,
        stack_preferred_at=excluded.stack_preferred_at,pinned=excluded.pinned,reviewed=excluded.reviewed,was_hero=excluded.was_hero,pick_position=excluded.pick_position`, [draft, record.source]);
    await tx.query(`UPDATE memory_asset ma SET excluded=i.excluded,focal_x=i.focal_x,focal_y=i.focal_y,stack_preferred_at=i.stack_preferred_at
      FROM photo_editorial_intent i WHERE ma.project=$1 AND i.project=ma.project AND i.asset=ma.asset`, [draft]);
    await tx.query(`INSERT INTO photo_pair_intent(project,left_asset,right_asset,together)
      SELECT $1,s.left_asset,s.right_asset,s.together FROM stack_override s JOIN memory m ON m.id=s.memory AND m.project=$2
      JOIN project_asset a ON a.project=$1 AND a.asset=s.left_asset JOIN project_asset b ON b.project=$1 AND b.asset=s.right_asset
      ON CONFLICT DO NOTHING`, [draft, record.source]);
    await tx.query(`INSERT INTO stack_override(memory,left_asset,right_asset,together)
      SELECT a.memory,i.left_asset,i.right_asset,i.together FROM photo_pair_intent i JOIN memory_asset a ON a.project=i.project AND a.asset=i.left_asset
      JOIN memory_asset b ON b.memory=a.memory AND b.asset=i.right_asset WHERE i.project=$1 ON CONFLICT DO NOTHING`, [draft]);
    const { rows: memories } = await tx.query<{ id: string }>("SELECT id FROM memory WHERE project=$1 ORDER BY id", [draft]);
    for (const { id } of memories) {
      await tx.query("SAVEPOINT conversion_picks");
      try {
        await refreshPlaceDayPicks(tx, id);
        const { rows: [memory] } = await tx.query<{ place_pick_conflict: string | null }>("SELECT place_pick_conflict FROM memory WHERE id=$1", [id]);
        if (memory.place_pick_conflict) record.report.conflicts.push("Photo choices require review in " + id + ": " + memory.place_pick_conflict);
        await tx.query("RELEASE SAVEPOINT conversion_picks");
      }
      catch (error) {
        await tx.query("ROLLBACK TO SAVEPOINT conversion_picks");
        await tx.query("RELEASE SAVEPOINT conversion_picks");
        record.report.conflicts.push("Photo choices require review in " + id + ": " + (error instanceof BookError ? error.message : "Saved choices conflict"));
      }
    }
    await tx.query(`UPDATE project p SET cover_asset=CASE WHEN EXISTS(SELECT 1 FROM memory_asset ma WHERE ma.project=p.id AND ma.asset=s.cover_asset AND NOT ma.excluded)
      THEN s.cover_asset ELSE NULL END,cover_focal_x=s.cover_focal_x,cover_focal_y=s.cover_focal_y,
      memory_order=CASE WHEN EXISTS(SELECT 1 FROM place_day_conversion_mapping WHERE conversion=$3 GROUP BY old_memory HAVING count(*)>1)
        OR EXISTS(SELECT 1 FROM place_day_conversion_mapping WHERE conversion=$3 GROUP BY new_memory HAVING count(*)>1) THEN p.memory_order ELSE s.memory_order END,
      revision=p.revision+1 FROM project s WHERE p.id=$1 AND s.id=$2`, [draft, record.source, conversion]);
    const audit = await auditPlaceDayMemories(tx, draft);
    if (audit.length) record.report.conflicts.push("Membership audit needs review: " + audit.length + " photos");
    const state = record.report.conflicts.length ? "conflict" : "preview";
    await tx.query("UPDATE place_day_conversion SET state=$2,cursor=$3,report=$4 WHERE id=$1", [conversion, state, cursor, record.report]);
    return { ...record, cursor, state };
  });
}

export async function activateConversion(owner: string, conversion: string) {
  return transaction(async (tx) => {
    const { rows: [record] } = await tx.query<Conversion>("SELECT * FROM place_day_conversion WHERE id=$1 AND owner=$2 FOR UPDATE", [conversion, owner]);
    if (!record?.draft || record.state !== "preview") throw new BookError("CONVERSION_REVIEW", "Review the conversion conflicts before using this draft.", 409);
    const { rows: [source] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 FOR UPDATE", [record.source]);
    if (source.revision !== record.source_revision) throw new BookError("CONVERSION_CHANGED", "The original book changed. Begin a new preview.", 409);
    const book = await readBook(owner, record.draft);
    if (!book || book.blocked || (await auditPlaceDayMemories(tx, record.draft)).length) throw new BookError("CONVERSION_REVIEW", "The draft needs attention before it can be used.", 409);
    const { rows: [draft] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 AND conversion_draft FOR UPDATE", [record.draft, owner]);
    if (!draft || draft.revision !== book.book.revision || record.report.conflicts.length &&
      (record.reviewed_report_hash !== reportHash(record.report) || record.reviewed_draft_revision !== draft.revision))
      throw new BookError("CONVERSION_REVIEW", "The conversion preview changed. Review the current pages and conflicts.", 409);
    await validateDraftAssets(tx, record);
    if ((await tx.query("SELECT 1 FROM project_share WHERE project=$1", [record.draft])).rowCount)
      throw new BookError("CONVERSION_SHARING", "Review access to the conversion draft.", 409);
    await tx.query("UPDATE project SET conversion_draft=false WHERE id=$1", [record.draft]);
    await tx.query("UPDATE place_day_conversion SET state='activated' WHERE id=$1", [conversion]);
    return record.draft;
  });
}

async function validateDraftAssets(tx: Tx, record: Conversion) {
  const expected = record.inventory.assets.filter(({ included, deleted }) => included && !deleted).map(({ asset }) => asset).sort();
  const { rows } = await tx.query<{ asset: string }>(`SELECT pa.asset FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner
    WHERE pa.project=$1 AND pa.included AND a.deleted_at IS NULL ORDER BY pa.asset`, [record.draft]);
  if (rows.length !== expected.length || rows.some(({ asset }, index) => asset !== expected[index]))
    throw new BookError("CONVERSION_CHANGED", "The draft's photo inventory changed. Review the original and begin a new preview.", 409);
}

export async function conversionReview(owner: string, conversion: string) {
  const { rows: [record] } = await pool.query<Conversion & { draft_revision: number }>(`SELECT c.*,p.revision AS draft_revision FROM place_day_conversion c
    JOIN project p ON p.id=c.draft AND p.owner=c.owner WHERE c.id=$1 AND c.owner=$2`, [conversion, owner]);
  if (!record) throw new BookError("CONVERSION_UNAVAILABLE", "Conversion draft not found.", 404);
  return { conversion, draft: record.draft, revision: record.draft_revision, state: record.state, report: record.report, reportHash: reportHash(record.report) };
}

export async function acknowledgeConversion(owner: string, conversion: string, expected: { revision: number; reportHash: string }) {
  return transaction(async (tx) => {
    const { rows: [record] } = await tx.query<Conversion>("SELECT * FROM place_day_conversion WHERE id=$1 AND owner=$2 FOR UPDATE", [conversion, owner]);
    if (!record?.draft || !["preview", "conflict"].includes(record.state) || reportHash(record.report) !== expected.reportHash)
      throw new BookError("CONVERSION_REVIEW", "Review the current conversion report.", 409);
    const { rows: [source] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 FOR UPDATE", [record.source, owner]);
    if (source?.revision !== record.source_revision) throw new BookError("CONVERSION_CHANGED", "The original book changed. Begin a new preview.", 409);
    const book = await readBook(owner, record.draft);
    const { rows: [draft] } = await tx.query<{ revision: number }>("SELECT revision FROM project WHERE id=$1 AND owner=$2 AND conversion_draft FOR UPDATE", [record.draft, owner]);
    if (!book || book.blocked || draft?.revision !== expected.revision || book.book.revision !== draft.revision || (await auditPlaceDayMemories(tx, record.draft)).length)
      throw new BookError("CONVERSION_REVIEW", "Review the current pages and resolve any unavailable or conflicting picks first.", 409);
    await validateDraftAssets(tx, record);
    await tx.query(`UPDATE place_day_conversion SET state='preview',reviewed_report_hash=$2,reviewed_draft_revision=$3,reviewed_at=now() WHERE id=$1`,
      [conversion, expected.reportHash, expected.revision]);
    return { draft: record.draft, revision: expected.revision, report: record.report };
  });
}

export async function rollbackConversion(owner: string, conversion: string) {
  return transaction(async (tx) => {
    const { rows: [record] } = await tx.query<Conversion>("SELECT * FROM place_day_conversion WHERE owner=$1 AND id=$2 FOR UPDATE", [owner, conversion]);
    if (!record?.draft) throw new BookError("CONVERSION_UNAVAILABLE", "Conversion draft not found.", 404);
    await tx.query("UPDATE project SET archived_at=now(),conversion_draft=true,revision=revision+1 WHERE id=$1 AND owner=$2", [record.draft, owner]);
    await tx.query("UPDATE place_day_conversion SET state='rolled_back' WHERE id=$1", [conversion]);
    return record.source;
  });
}
