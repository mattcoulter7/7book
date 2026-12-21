import { createHash, randomUUID } from "node:crypto";
import { pool, transaction, type Tx } from "@7book/db";
import { BookError } from "@7book/contracts";
import { normalizeMetadata, type RawMetadata } from "@7book/clustering/metadata";
import { applyPlacement, canonicalPlace } from "@7book/domain/photo-placement";
import { auditPlaceDayMemories, placeDayKey, reliableCapture, syncPlaceDayMemories } from "@7book/domain/place-day";
import { refreshPlaceDayPicks } from "@7book/domain/memories";

type AssetInput = { asset: string; raw: RawMetadata; overrides: RawMetadata; included: boolean; memory: string | null;
  explicit: boolean; date_explicit: boolean; state: string; deleted: boolean };
type ReviewedRelation = { first_id: string; second_id: string; relation: "same" | "different" | "uncertain"; reviewed: boolean };
type Inventory = { source: { id: string; owner: string; title: string; revision: number }; assets: AssetInput[];
  memories: Record<string, unknown>[]; members: Record<string, unknown>[]; picks: Record<string, unknown>[];
  pairs: Record<string, unknown>[]; shares: Record<string, unknown>[]; exports: Record<string, unknown>[]; relations?: ReviewedRelation[] };
export type ConversionReport = { assets: number; keys: { key: string; assets: string[]; provenance: string[]; oldMemories: string[] }[];
  unplaced: string[]; conflicts: string[] };
type Conversion = { id: string; source: string; source_revision: number; draft: string | null; owner: string;
  inventory: Inventory; report: ConversionReport; cursor: number; state: string;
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
  const unresolvedRange = Boolean(row.date_explicit && meta.dateRange && (meta.dateConflict || !fact.day));
  const correctedDay = row.date_explicit && meta.dateSource === "Your correction" && !meta.dateConflict ? meta.localDate : null;
  const day = unresolvedRange ? null : correctedDay ?? fact.day;
  const coordinates = meta.venuePoint ?? (!meta.placeConflict ? meta.place : null);
  const alias = aliases.get(meta.placeIdentity ?? meta.googlePlaceId ?? "");
  const key = assigned && source !== "unverified" ? alias ? "reviewed:" + alias : meta.googlePlaceId ? "google:" + meta.googlePlaceId
    : meta.placeIdentity ? "legacy:" + meta.placeIdentity
    : coordinates ? JSON.stringify([meta.label, coordinates.latitude, coordinates.longitude])
      : JSON.stringify([meta.label, row.asset]) : null;
  const cleared = row.explicit && !assigned && !coordinates && meta.placeEvidence === "confirmed";
  return { meta, day, coordinates, key, source, alias, cleared, captureCorrected: Boolean(correctedDay || unresolvedRange) };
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
        WHERE item.before->field IS DISTINCT FROM item.after->field)) AS explicit,
    EXISTS(SELECT 1 FROM photo_metadata_change c CROSS JOIN LATERAL jsonb_to_recordset(c.photos) item(asset uuid,before jsonb,after jsonb)
      WHERE c.owner=$2 AND (c.project=$1 OR c.project IS NULL) AND NOT c.automatic AND c.undone_at IS NULL
      AND item.asset=pa.asset AND NOT item.asset=ANY(c.undone_assets) AND EXISTS(SELECT 1 FROM unnest(ARRAY['capture','day','dateRange']) field
        WHERE item.before->field IS DISTINCT FROM item.after->field)) AS date_explicit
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
    const { rows: [existing] } = await tx.query<Conversion>(`SELECT * FROM place_day_conversion WHERE source=$1 AND source_revision=$2 AND purpose='preview'`, [source, inventory.source.revision]);
    // An activated or explicitly rolled-back historical copy remains untouched.
    const purpose = existing && !['activated','rolled_back'].includes(existing.state) && existing.inventory.assets.every(row => Object.hasOwn(row,'date_explicit')) ? 'preview' : 'migration';
    const { rows: [record] } = await tx.query<Conversion>(`INSERT INTO place_day_conversion(owner,source,source_revision,inventory,report,purpose)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(source,source_revision,purpose) DO UPDATE SET source=excluded.source RETURNING *`,
    [owner, source, inventory.source.revision, JSON.stringify(inventory), JSON.stringify(report), purpose]);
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

/** A hidden conversion can inherit current library decisions that the historical
 * metadata never contained, or that arrived after the preview was completed.
 * Project the effective decisions before installing the original book identity. */
export async function reconcileConversionProjection(tx: Tx, conversion: string, source: string, draft: string, report: ConversionReport) {
  const mismatches = await auditPlaceDayMemories(tx, draft);
  const { rows: before } = await tx.query<{ id: string; included: boolean; inherited: boolean | null; mixed: boolean | null; pick_count: number }>(`SELECT m.id,m.included,m.pick_count,
    (SELECT bool_or(old.included) FROM place_day_conversion_mapping x JOIN memory old ON old.id=x.old_memory
      WHERE x.conversion=$2 AND x.new_memory=m.id) AS inherited,
    (SELECT bool_or(old.included) AND bool_or(NOT old.included) FROM place_day_conversion_mapping x JOIN memory old ON old.id=x.old_memory
      WHERE x.conversion=$2 AND x.new_memory=m.id) AS mixed FROM memory m WHERE m.project=$1`, [draft, conversion]);
  const previousMemories = new Map(before.map(row => [row.id, row]));
  const projection = mismatches.length ? await syncPlaceDayMemories(tx, draft) : { memories: [] as string[] };
  if (mismatches.length && (await auditPlaceDayMemories(tx, draft)).length) throw new Error("Historical book projection failed its membership audit");

  const { rows: members } = await tx.query<{ asset: string; place_id: string; local_day: string; provenance: string; old_memory: string | null }>(`SELECT ma.asset,m.place_id,m.local_day::text,ma.provenance,old.memory AS old_memory
    FROM memory_asset ma JOIN memory m ON m.id=ma.memory LEFT JOIN memory_asset old ON old.project=$2 AND old.asset=ma.asset
    WHERE ma.project=$1 ORDER BY m.place_id,m.local_day,ma.asset`, [draft, source]);
  const groups = new Map<string, ConversionReport["keys"][number]>();
  for (const member of members) {
    const key = placeDayKey(member.place_id, member.local_day)!;
    const group = groups.get(key) ?? { key, assets: [], provenance: [], oldMemories: [] };
    group.assets.push(member.asset);
    if (!group.provenance.includes(member.provenance)) group.provenance.push(member.provenance);
    if (member.old_memory && !group.oldMemories.includes(member.old_memory)) group.oldMemories.push(member.old_memory);
    groups.set(key, group);
  }
  const priorByAsset = new Map(report.keys.flatMap(group => group.assets.map(asset => [asset, group] as const)));
  const changedAssets = new Set(mismatches);
  const keys = [...groups.values()].map(group => {
    const prior = priorByAsset.get(group.assets[0]);
    if (prior && prior.assets.length === group.assets.length && group.assets.every(asset => !changedAssets.has(asset) && priorByAsset.get(asset) === prior)) return prior;
    for (const asset of group.assets) changedAssets.add(asset);
    return group;
  });
  const { rows: unplacedRows } = await tx.query<{ asset: string }>(`SELECT pa.asset FROM project_asset pa JOIN asset a ON a.id=pa.asset
    WHERE pa.project=$1 AND pa.included AND a.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM memory_asset ma WHERE ma.project=pa.project AND ma.asset=pa.asset) ORDER BY pa.asset`, [draft]);
  const unplaced = unplacedRows.map(row => row.asset);
  const previouslyUnplaced = new Set(report.unplaced), currentlyUnplaced = new Set(unplaced);
  for (const asset of unplaced) if (!previouslyUnplaced.has(asset)) changedAssets.add(asset);
  for (const asset of report.unplaced) if (!currentlyUnplaced.has(asset)) changedAssets.add(asset);
  if (!changedAssets.size) return { report, newMemories: [] as string[], affectedMemories: [] as string[], inheritInclusion: [] as string[], existingMixed: [] as string[], changedMembership: [] as string[] };
  const { rows: edited } = await tx.query<{ id: string; unresolved: boolean }>(`SELECT DISTINCT m.id,EXISTS(SELECT 1 FROM memory_asset ma WHERE ma.memory=m.id AND ma.asset=ANY($3::uuid[])) AS unresolved
    FROM memory m JOIN memory_asset ma ON ma.memory=m.id WHERE m.project=$1 AND ma.asset=ANY($2::uuid[])
    AND (m.title_manual OR coalesce(m.context_note,'')<>'' OR m.protected OR EXISTS(SELECT 1 FROM selection_item s WHERE s.memory=m.id AND s.pinned)) ORDER BY m.id`, [source, [...changedAssets], unplaced]);
  const resolved = new Set(edited.filter(row => !row.unresolved).map(row => "Unplaced photo from edited memory: " + row.id));
  const conflicts = new Set(report.conflicts.filter(issue => !resolved.has(issue) && !issue.startsWith("Membership audit needs review:")));
  for (const { id, unresolved } of edited) conflicts.add((unresolved ? "Unplaced photo from edited memory: " : "Current library place details changed an edited memory: ") + id);
  for (const group of keys) if (group.oldMemories.length > 1) conflicts.add("Merged memories need editorial review: " + group.oldMemories.join(", "));
  // If a formerly one-to-one projection has become ambiguous, remove only the
  // memory-level settings still identical to the inherited source. Keep any
  // independently edited preview text and require the owner to review the merge.
  await tx.query(`WITH current_mapping AS (
    SELECT DISTINCT old.memory AS old_memory,new.memory AS new_memory FROM memory_asset old
    JOIN memory_asset new ON new.asset=old.asset AND new.project=$3 WHERE old.project=$2
  ), ambiguous AS (
    SELECT DISTINCT x.new_memory FROM current_mapping x WHERE
      (SELECT count(*) FROM current_mapping WHERE new_memory=x.new_memory)>1 OR
      (SELECT count(*) FROM current_mapping WHERE old_memory=x.old_memory)>1
  ), prior_unique AS (
    SELECT x.old_memory,x.new_memory FROM place_day_conversion_mapping x WHERE x.conversion=$1
      AND (SELECT count(*) FROM place_day_conversion_mapping WHERE conversion=$1 AND old_memory=x.old_memory)=1
      AND (SELECT count(*) FROM place_day_conversion_mapping WHERE conversion=$1 AND new_memory=x.new_memory)=1
  ) UPDATE memory m SET title=coalesce(nullif(m.location,''),'Saved place'), description='',title_manual=false,
    context_note='',note_printable=false,context_revision=1,pick_count=CASE WHEN EXISTS(
      SELECT 1 FROM jsonb_to_recordset($5::jsonb) b(id uuid,pick_count integer) WHERE b.id=m.id AND b.pick_count=old.pick_count) THEN p.pick_count ELSE m.pick_count END
    FROM prior_unique x JOIN memory old ON old.id=x.old_memory,project p
    WHERE m.id=x.new_memory AND m.project=$3 AND p.id=m.project AND m.id=ANY($4::uuid[])
      AND EXISTS(SELECT 1 FROM ambiguous WHERE new_memory=m.id)
      AND (m.title,m.description,m.title_manual,m.context_note,m.note_printable,m.context_revision)
        IS NOT DISTINCT FROM (old.title,old.description,old.title_manual,old.context_note,old.note_printable,old.context_revision)`, [conversion, source, draft, projection.memories, JSON.stringify(before)]);
  // A previously completed preview may have mappings to memories that have since split.
  // Rebuild them from actual membership; original memory rows and editorial intent survive.
  await tx.query("DELETE FROM place_day_conversion_mapping WHERE conversion=$1", [conversion]);
  await tx.query(`INSERT INTO place_day_conversion_mapping(conversion,old_memory,new_memory)
    SELECT DISTINCT $1::uuid,old.memory,new.memory FROM memory_asset old JOIN memory_asset new ON new.asset=old.asset AND new.project=$2
    WHERE old.project=$3 ON CONFLICT DO NOTHING`, [conversion, draft, source]);
  const { rows: after } = await tx.query<{ id: string }>("SELECT id FROM memory WHERE project=$1", [draft]);
  const affected = new Set(projection.memories);
  const affectedMemories = after.map(row => row.id).filter(id => affected.has(id));
  const newMemories = affectedMemories.filter(id => !previousMemories.has(id));
  const inheritInclusion = affectedMemories.filter(id => {
    const prior = previousMemories.get(id);
    return !prior || prior.inherited === null || prior.included === prior.inherited;
  });
  const existingMixed=affectedMemories.filter(id=>previousMemories.get(id)?.mixed);
  return { report: { ...report, keys, unplaced, conflicts: [...conflicts] }, newMemories, affectedMemories, inheritInclusion, existingMixed, changedMembership:mismatches };
}

/** Only an unambiguous mapping inherits memory-level text and ordering. A visit
 * originating solely from deliberately omitted memories stays omitted. */
export async function copyConversionMemorySettings(tx: Tx, conversion: string, memories?: string[]) {
  if (memories?.length === 0) return;
  await tx.query(`WITH mappings AS (SELECT x.old_memory,x.new_memory FROM place_day_conversion_mapping x WHERE x.conversion=$1
    AND (SELECT count(*) FROM place_day_conversion_mapping WHERE conversion=$1 AND old_memory=x.old_memory)=1
    AND (SELECT count(*) FROM place_day_conversion_mapping WHERE conversion=$1 AND new_memory=x.new_memory)=1)
    UPDATE memory m SET title=old.title,description=old.description,title_manual=old.title_manual,context_note=old.context_note,
    note_printable=old.note_printable,context_revision=old.context_revision,included=old.included,protected=old.protected,
    pick_count=old.pick_count,position=old.position,accent=old.accent FROM mappings x JOIN memory old ON old.id=x.old_memory
    WHERE m.id=x.new_memory AND ($2::uuid[] IS NULL OR m.id=ANY($2))`, [conversion, memories ?? null]);
}

/** A canonical visit can unite previously included and omitted material. Keep
 * the included portion printable and carry the old omission into its photos. */
export async function preserveConversionInclusion(tx: Tx, conversion: string, draft: string, source: string, memories?: string[], existingMixed: string[] = [], changedMembership: string[] = []) {
  if (memories?.length === 0) return [];
  const { rows: inclusion } = await tx.query<{ id: string; mixed: boolean }>(`WITH origins AS (SELECT x.new_memory,bool_or(old.included) AS included,bool_or(NOT old.included) AS omitted FROM place_day_conversion_mapping x
    JOIN memory old ON old.id=x.old_memory WHERE x.conversion=$1 GROUP BY x.new_memory)
    UPDATE memory m SET included=origins.included FROM origins WHERE m.id=origins.new_memory AND ($2::uuid[] IS NULL OR m.id=ANY($2))
    RETURNING m.id,origins.included AND origins.omitted AS mixed`, [conversion, memories ?? null]);
  await tx.query(`WITH mixed AS (SELECT x.new_memory FROM place_day_conversion_mapping x JOIN memory old ON old.id=x.old_memory
    WHERE x.conversion=$1 GROUP BY x.new_memory HAVING bool_or(old.included) AND bool_or(NOT old.included)), omitted AS (
      SELECT ma.asset FROM memory_asset ma JOIN mixed ON mixed.new_memory=ma.memory JOIN memory_asset old_ma ON old_ma.project=$3 AND old_ma.asset=ma.asset
      JOIN memory old ON old.id=old_ma.memory WHERE ma.project=$2 AND NOT old.included AND ($4::uuid[] IS NULL OR ma.memory=ANY($4))
      AND (NOT ma.memory=ANY($5::uuid[]) OR ma.asset=ANY($6::uuid[]))
    ), updated AS (UPDATE memory_asset ma SET excluded=true FROM omitted WHERE ma.project=$2 AND ma.asset=omitted.asset RETURNING ma.asset)
    UPDATE photo_editorial_intent i SET excluded=true FROM updated WHERE i.project=$2 AND i.asset=updated.asset`, [conversion, draft, source, memories ?? null, existingMixed, changedMembership]);
  // Manual ordering copied from the original is ambiguous after a merge or split.
  // Leave a separately edited preview order intact.
  await tx.query(`UPDATE project p SET memory_order='{"kind":"date"}'::jsonb FROM project old
    WHERE p.id=$2 AND old.id=$3 AND p.memory_order=old.memory_order AND (
      EXISTS(SELECT 1 FROM place_day_conversion_mapping WHERE conversion=$1 GROUP BY old_memory HAVING count(*)>1)
      OR EXISTS(SELECT 1 FROM place_day_conversion_mapping WHERE conversion=$1 GROUP BY new_memory HAVING count(*)>1))`, [conversion, draft, source]);
  return inclusion.filter(row => row.mixed).map(row => "Previous inclusion choices differed in joined memory: " + row.id);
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
      const { key, day, meta, coordinates, source, alias, cleared, captureCorrected } = classify(row, aliases);
      if (!row.included || row.deleted || row.state !== "ready") continue;
      if (captureCorrected) await applyPlacement(tx, owner, record.draft, {
        op: "correctCapture", day, capture: day ? meta.localDateTime ?? undefined : undefined, assets: [row.asset], request: randomUUID(),
      }, "conversion-explicit");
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
    record.report = (await reconcileConversionProjection(tx, conversion, record.source, draft, record.report)).report;
    await tx.query(`INSERT INTO place_day_conversion_mapping(conversion,old_memory,new_memory)
      SELECT DISTINCT $1::uuid,old.memory,new.memory FROM memory_asset old JOIN memory_asset new ON new.asset=old.asset AND new.project=$2
      WHERE old.project=$3 ON CONFLICT DO NOTHING`, [conversion, draft, record.source]);
    await copyConversionMemorySettings(tx, conversion);
    await tx.query(`INSERT INTO photo_editorial_intent(project,asset,excluded,focal_x,focal_y,stack_preferred_at,pinned,reviewed,was_hero,pick_position)
      SELECT $1,ma.asset,ma.excluded,ma.focal_x,ma.focal_y,ma.stack_preferred_at,coalesce(s.pinned,false),NOT m.automatic_picks AND s.asset IS NOT NULL,coalesce(m.hero=ma.asset,false),s.position
      FROM memory_asset ma JOIN memory m ON m.id=ma.memory LEFT JOIN selection_item s ON s.memory=ma.memory AND s.asset=ma.asset
      JOIN project_asset pa ON pa.project=$1 AND pa.asset=ma.asset WHERE ma.project=$2
      ON CONFLICT(project,asset) DO UPDATE SET excluded=excluded.excluded,focal_x=excluded.focal_x,focal_y=excluded.focal_y,
        stack_preferred_at=excluded.stack_preferred_at,pinned=excluded.pinned,reviewed=excluded.reviewed,was_hero=excluded.was_hero,pick_position=excluded.pick_position`, [draft, record.source]);
    await tx.query(`UPDATE memory_asset ma SET excluded=i.excluded,focal_x=i.focal_x,focal_y=i.focal_y,stack_preferred_at=i.stack_preferred_at
      FROM photo_editorial_intent i WHERE ma.project=$1 AND i.project=ma.project AND i.asset=ma.asset`, [draft]);
    record.report.conflicts.push(...await preserveConversionInclusion(tx, conversion, draft, record.source));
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
