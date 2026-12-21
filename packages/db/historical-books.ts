import { pool, transaction, type Tx } from './index';
import { prepareConversion, advanceConversion, reconcileConversionProjection, copyConversionMemorySettings, preserveConversionInclusion, type ConversionReport } from './legacy-place-conversion';
import { auditPlaceDayMemories, reliableCapture } from '@7book/domain/place-day';
import { refreshPlaceDayPicks } from '@7book/domain/memories';
import { scheduleRestoredBookEvidence } from '@7book/domain/place-work';
import { canonicalPlace, applyPlacement } from '@7book/domain/photo-placement';
import { normalizeMetadata } from '@7book/clustering/metadata';
import { randomUUID } from 'node:crypto';

/** One-time import of explicit owner choices made before place decisions existed. */
async function importLibraryChoices(tx: Tx, owner: string) {
  const { rows } = await tx.query<{ asset: string; raw: Record<string, unknown>; corrections: Record<string, unknown>; explicit: boolean; date_explicit: boolean; has_decision: boolean; capture_override: boolean }>(`SELECT
    a.id AS asset,md.raw,md.corrections,EXISTS(SELECT 1 FROM photo_metadata_change c
      CROSS JOIN LATERAL jsonb_to_recordset(c.photos) item(asset uuid,before jsonb,after jsonb)
      WHERE c.owner=a.owner AND c.project IS NULL AND NOT c.automatic AND c.undone_at IS NULL
      AND item.asset=a.id AND NOT item.asset=ANY(c.undone_assets) AND EXISTS(SELECT 1 FROM unnest(
        ARRAY['placeLabel','googlePlaceId','latitude','longitude','placeDetails','placeEvidence','placeIdentity']) field
        WHERE item.before->field IS DISTINCT FROM item.after->field)) AS explicit,
    EXISTS(SELECT 1 FROM photo_metadata_change c CROSS JOIN LATERAL jsonb_to_recordset(c.photos) item(asset uuid,before jsonb,after jsonb)
      WHERE c.owner=a.owner AND c.project IS NULL AND NOT c.automatic AND c.undone_at IS NULL AND item.asset=a.id AND NOT item.asset=ANY(c.undone_assets)
      AND EXISTS(SELECT 1 FROM unnest(ARRAY['capture','day','dateRange']) field WHERE item.before->field IS DISTINCT FROM item.after->field)) AS date_explicit,
    decision.asset IS NOT NULL AS has_decision,coalesce(decision.capture_override,false) AS capture_override
    FROM asset a JOIN asset_metadata md ON md.asset=a.id LEFT JOIN photo_place_decision decision ON decision.owner=a.owner AND decision.asset=a.id AND decision.project IS NULL WHERE a.owner=$1 AND a.deleted_at IS NULL AND a.state='ready'
    AND (decision.asset IS NULL OR NOT decision.capture_override)
    AND (md.corrections<>'{}'::jsonb OR md.raw->'7book:Corrections' IS NOT NULL) ORDER BY a.id`, [owner]);
  for (const row of rows) {
    const metadata = normalizeMetadata({...row.raw,'7book:Corrections':{...(row.raw['7book:Corrections'] as object ?? {}),...row.corrections}});
    const copied = Boolean(metadata.automaticPlaceSource || metadata.placeEvidence === 'reference');
    const chosen = row.explicit || copied;
    const coordinates = metadata.venuePoint ?? (!metadata.placeConflict ? metadata.place : null);
    if (!row.has_decision && chosen && (metadata.label || metadata.googlePlaceId)) {
      const place = await canonicalPlace(tx, owner,{ label:metadata.label,point:coordinates,kind:metadata.googlePlaceId?'venue':'private',
        source:copied?'conversion-copied':'conversion-explicit',namespace:metadata.googlePlaceId?'google':'migration:library',
        externalId:metadata.googlePlaceId ?? metadata.placeIdentity ?? JSON.stringify([metadata.label,coordinates??row.asset]),live:!metadata.label });
      await applyPlacement(tx,owner,null,{op:'setPlace',place,assets:[row.asset],request:randomUUID()},copied?'conversion-copied':'conversion-explicit');
    } else if (!row.has_decision && row.explicit && !metadata.label && !metadata.googlePlaceId && !coordinates && metadata.placeEvidence==='confirmed') {
      await applyPlacement(tx,owner,null,{op:'clearPlace',assets:[row.asset],request:randomUUID()},'conversion-explicit');
    }
    if (row.date_explicit && !row.capture_override) {
      const manualDay=metadata.dateSource==='Your correction' && !metadata.dateConflict ? metadata.localDate : null;
      const unresolvedRange=metadata.dateRange && (metadata.dateConflict || !reliableCapture(row.raw).day);
      if (manualDay || unresolvedRange) await applyPlacement(tx,owner,null,{op:'correctCapture',day:unresolvedRange?null:manualDay,
        capture:unresolvedRange?undefined:metadata.localDateTime??undefined,assets:[row.asset],request:randomUUID()},'conversion-explicit');
    }
  }
}

/** Transplant the checked place-day projection onto the original book identity. Old rows
 * move to an immutable archived project, preserving memory IDs and dependent selections,
 * history, drafts, and comparisons. The source's shares, snapshots, jobs and links stay put. */
async function installProjection(owner:string,source:string,draft:string,conversion:string) {
  await transaction(async tx=>{
    const {rows:[original]}=await tx.query<{revision:number;pipeline_version:number;archived_at:Date|null;cover_asset:string|null}>("SELECT revision,pipeline_version,archived_at,cover_asset FROM project WHERE id=$1 AND owner=$2 FOR UPDATE",[source,owner]);
    if(!original || original.pipeline_version!==1)return;
    const {rows:[staged]}=await tx.query<{source_revision:number;report:ConversionReport;state:string}>("SELECT source_revision,report,state FROM place_day_conversion WHERE id=$1 AND owner=$2 AND source=$3 AND draft=$4 FOR UPDATE",[conversion,owner,source,draft]);
    if(!staged || staged.source_revision!==original.revision || !['preview','conflict'].includes(staged.state)) throw new Error('Historical book changed during migration');
    await tx.query("SELECT id FROM project WHERE id=$1 AND owner=$2 FOR UPDATE",[draft,owner]);
    const {rows:[existing]}=await tx.query<{same:boolean}>(`SELECT NOT EXISTS(
       (SELECT pa.asset FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=$1 AND pa.included AND a.deleted_at IS NULL
        EXCEPT SELECT pa.asset FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=$2 AND pa.included AND a.deleted_at IS NULL)
       UNION ALL (SELECT pa.asset FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=$2 AND pa.included AND a.deleted_at IS NULL
        EXCEPT SELECT pa.asset FROM project_asset pa JOIN asset a ON a.id=pa.asset WHERE pa.project=$1 AND pa.included AND a.deleted_at IS NULL)) AS same`,[source,draft]);
    if(!existing.same)throw new Error('Historical book photos changed during migration');
    const {report:reconciled,newMemories,affectedMemories,inheritInclusion,existingMixed,changedMembership}=await reconcileConversionProjection(tx,conversion,source,draft,staged.report);
    await copyConversionMemorySettings(tx,conversion,newMemories);
    const inclusionConflicts=await preserveConversionInclusion(tx,conversion,draft,source,inheritInclusion,existingMixed,changedMembership);
    for(const issue of inclusionConflicts)if(!reconciled.conflicts.includes(issue))reconciled.conflicts.push(issue);
    for(const memory of affectedMemories)await refreshPlaceDayPicks(tx,memory);
    if(original.cover_asset&&staged.report.unplaced.includes(original.cover_asset)&&!reconciled.unplaced.includes(original.cover_asset)){
      await tx.query(`UPDATE project d SET cover_asset=s.cover_asset,cover_focal_x=s.cover_focal_x,cover_focal_y=s.cover_focal_y FROM project s
        WHERE d.id=$1 AND s.id=$2 AND d.cover_asset IS NULL AND EXISTS(SELECT 1 FROM memory_asset ma WHERE ma.project=d.id AND ma.asset=s.cover_asset AND NOT ma.excluded)`,[draft,source]);
    }
    if(reconciled!==staged.report)await tx.query("UPDATE place_day_conversion SET report=$2,state=$3 WHERE id=$1",[conversion,reconciled,reconciled.conflicts.length?'conflict':'preview']);
    if((await auditPlaceDayMemories(tx,draft)).length)throw new Error('Historical book projection failed its membership audit');
    const archive=randomUUID();
    await tx.query('SET CONSTRAINTS ALL DEFERRED');
    await tx.query("SELECT set_config('seven.place_projection','on',true)");
    await tx.query(`INSERT INTO project SELECT (jsonb_populate_record(NULL::project,to_jsonb(p)||jsonb_build_object('id',$2::uuid,'historical_archive',true,'archived_at',now(),'conversion_draft',true))).* FROM project p WHERE id=$1`,[source,archive]);
    await tx.query(`INSERT INTO project_asset SELECT (jsonb_populate_record(NULL::project_asset,to_jsonb(pa)||jsonb_build_object('project',$2::uuid))).* FROM project_asset pa WHERE project=$1`,[source,archive]);
    const {rows:[prior]}=await tx.query<{scene:unknown}>(`SELECT s.scene FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.project=$1 AND e.state='done' AND s.revision=$2 AND NOT EXISTS(SELECT 1 FROM snapshot_asset sa WHERE sa.snapshot=s.id AND NOT EXISTS(SELECT 1 FROM project_asset pa JOIN asset a ON a.id=pa.asset AND a.owner=pa.owner AND a.deleted_at IS NULL WHERE pa.project=e.project AND pa.asset=sa.asset AND pa.included)) ORDER BY e.created_at DESC,e.id LIMIT 1`,[source,original.revision]);
    const {rows:[originalScene]}=await tx.query<{had_memories:boolean;cover_loss:boolean}>(`SELECT EXISTS(SELECT 1 FROM memory WHERE project=$1) AS had_memories,
      EXISTS(SELECT 1 FROM project a JOIN project b ON b.id=$2 WHERE a.id=$1 AND a.cover_asset IS NOT NULL AND b.cover_asset IS DISTINCT FROM a.cover_asset) AS cover_loss`,[source,draft]);
    const report={...reconciled,conflicts:[...reconciled.conflicts,...(originalScene.cover_loss?['The original cover needs review.']:[])]};
    const reviewRequired=originalScene.had_memories||report.conflicts.length>0;
    await tx.query(`INSERT INTO project_history(project,archived_project,conversion,source_revision,report,original_project,review_required,prior_scene)
      SELECT id,$2,$3,revision,$4,to_jsonb(p),$5,$6 FROM project p WHERE id=$1`,[source,archive,conversion,report,reviewRequired,prior?.scene??null]);
    // The archive keeps old memories physically intact. Dependent rows keyed by memory
    // ID remain untouched. The extra project_asset rows only hold their original scope.
    await tx.query('UPDATE memory_trip SET project=$2 WHERE project=$1',[source,archive]);
    await tx.query('UPDATE clustering_exception SET project=$2 WHERE project=$1',[source,archive]);
    await tx.query('UPDATE memory_asset SET project=$2 WHERE project=$1',[source,archive]);
    await tx.query('UPDATE memory SET project=$2 WHERE project=$1',[source,archive]);
    // Existing old project-scoped place decisions (unusual but possible after a retry)
    // remain in the previous book rather than being silently overwritten.
    for(const table of ['photo_place_decision','photo_editorial_intent','photo_pair_intent','place_change'])
      await tx.query(`UPDATE ${table} SET project=$2 WHERE project=$1`,[source,archive]);
    await tx.query(`UPDATE project p SET pipeline_version=2,conversion_draft=false,cover_asset=d.cover_asset,
      cover_focal_x=d.cover_focal_x,cover_focal_y=d.cover_focal_y,memory_order=d.memory_order,
      revision=p.revision+1,place_audited_at=NULL,place_audit_cursor=NULL,updated_at=now()
      FROM project d WHERE p.id=$1 AND d.id=$2`,[source,draft]);
    for(const table of ['photo_place_decision','photo_editorial_intent','photo_pair_intent','place_change','memory','memory_asset'])
      await tx.query(`UPDATE ${table} SET project=$2 WHERE project=$1`,[draft,source]);
    await tx.query('UPDATE project SET historical_archive=true,conversion_draft=true,archived_at=now(),cover_asset=NULL WHERE id=$1',[draft]);
    // Pending work against the old membership must not regain a lease after migration.
    await tx.query(`UPDATE processing_task SET state='canceled',finished_at=now(),lease_until=NULL,lease_token=NULL
      WHERE state IN ('pending','running','blocked','failed') AND (
        kind='suggest' AND payload->>'memory' IN (SELECT id::text FROM memory WHERE project=$1)
        OR kind='story' AND payload->>'draft' IN (SELECT d.id::text FROM memory_story_draft d JOIN memory m ON m.id=d.memory WHERE m.project=$1))`,[archive]);
    if((await auditPlaceDayMemories(tx,source)).length)throw new Error('Migrated book failed its membership audit');
    if(!original.archived_at)await scheduleRestoredBookEvidence(tx,owner,source);
  });
}

/** Idempotent, serialized upgrade. Each projection is checkpointed by existing conversion
 * cursor rows and committed atomically onto its original identity. No old writer can run
 * once deployment finishes the migration. */
export async function migrateHistoricalBooks(){
  const lock=await pool.connect();
  try{
    await lock.query('SELECT pg_advisory_lock(71862)');
    await lock.query(`INSERT INTO historical_library_choice_upgrade(owner) SELECT DISTINCT owner FROM project
      WHERE pipeline_version=1 AND NOT historical_archive ON CONFLICT DO NOTHING`);
    const {rows:owners}=await lock.query<{id:string}>(`SELECT owner AS id FROM historical_library_choice_upgrade WHERE completed_at IS NULL ORDER BY owner`);
    const {rows:books}=await lock.query<{id:string;owner:string}>(`SELECT id,owner FROM project WHERE pipeline_version=1 AND NOT library_import AND NOT historical_archive ORDER BY id`);
    for(const {id:source,owner} of books){
      const prepared=await prepareConversion(owner,source);
      let record=prepared;
      while(record.state==='copying')record=await advanceConversion(owner,record.id,250);
      if(!record.draft)throw new Error('Historical book has no conversion projection');
      await installProjection(owner,source,record.draft,record.id);
    }
    // Library-only projects have no editable memory grouping. They still use the
    // current upload and scope model and do not require a book review.
    await lock.query(`UPDATE project SET pipeline_version=2 WHERE pipeline_version=1 AND library_import AND NOT historical_archive
      AND NOT EXISTS(SELECT 1 FROM memory WHERE project=project.id)`);
    for(const {id:owner} of owners)await transaction(async tx=>{
      await importLibraryChoices(tx,owner);
      await tx.query('UPDATE historical_library_choice_upgrade SET completed_at=now() WHERE owner=$1',[owner]);
    });
    if((await lock.query('SELECT 1 FROM project WHERE pipeline_version=1 AND NOT historical_archive LIMIT 1')).rowCount)
      throw new Error('A historical project could not be safely migrated');
    // Stale previews from a superseded revision remain inaccessible historical facts.
    await lock.query(`UPDATE project p SET historical_archive=true,archived_at=coalesce(p.archived_at,now())
      WHERE p.conversion_draft AND EXISTS(SELECT 1 FROM place_day_conversion c JOIN project_history h ON h.project=c.source WHERE c.draft=p.id)`);
  }finally{await lock.query('SELECT pg_advisory_unlock(71862)').finally(()=>lock.release())}
}
