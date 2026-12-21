import { pool, transaction } from "@7book/db";
import { dirtyPlaceWindow } from "@7book/domain/place-work";
import { calendarRetired, disconnectGoogleCalendar } from "@7book/domain/google-calendar";
import { commitAutomaticPlaces,type AutomaticPlacePatch } from "@7book/domain/photo-placement";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import type { ResolutionRule } from "@7book/clustering/place-resolution";
import { z } from "zod";

async function inventory() {
  const { rows: [row] } = await pool.query(`SELECT
    (SELECT count(*)::int FROM google_calendar_connection) AS calendar_connections,
    (SELECT count(*)::int FROM google_calendar_authorization) AS authorizations,
    (SELECT count(*)::int FROM google_calendar_photo_place WHERE state='checking') AS legacy_checks,
    (SELECT count(*)::int FROM google_calendar_photo_place WHERE state='matched') AS legacy_matched,
    (SELECT count(*)::int FROM photo_place_decision WHERE source='calendar-sign') AS saved_calendar_decisions,
    (SELECT count(*)::int FROM photo_place_decision WHERE source='context-sign' AND mode='automatic') AS context_decisions,
    (SELECT count(*)::int FROM context_import WHERE state='active') AS active_context_sources`);
  return { ...row, fileOnly: await calendarRetired() };
}

async function main() {
  const [command, ownerArg] = process.argv.slice(2);
  if (command === "audit") { console.log(JSON.stringify(await inventory())); return; }
  if (command === "cutover") {
    // Operators must have stopped old binaries and drained active requests before
    // running cutover. The persistent setting also guards restarted workers.
    await transaction(async (tx) => {
      await tx.query("INSERT INTO service_setting(key,value) VALUES('v21_calendar_file_only','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
      await tx.query("DELETE FROM google_calendar_authorization");
      await tx.query("UPDATE google_calendar_photo_place SET lease=NULL WHERE state='checking'");
      const { rows } = await tx.query<{ id: string }>(`SELECT w.id FROM place_resolution_window w
        WHERE EXISTS(SELECT 1 FROM google_calendar_connection c WHERE c.owner=w.owner) ORDER BY w.id`);
      for (const { id } of rows) await dirtyPlaceWindow(tx,id);
    });
    console.log(JSON.stringify(await inventory()));
    return;
  }
  if (command === "retire-owner") {
    const owner = z.uuid().parse(ownerArg);
    if (!(await pool.query("SELECT 1 FROM service_setting WHERE key='v21_calendar_file_only' AND value='true'::jsonb")).rowCount) throw new Error("Apply and verify the persistent file-only cutover before retiring a connection.");
    // The existing disconnect flow retains durable decisions and drops the
    // local Calendar secret without revoking shared Google client access.
    await disconnectGoogleCalendar(owner);
    console.log(JSON.stringify(await inventory()));
    return;
  }
  if (command === "rollback") {
    await pool.query("INSERT INTO service_setting(key,value) VALUES('v21_context_writes_disabled','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
    const { rows: scopes }=await pool.query<{owner:string;project:string|null}>(`SELECT DISTINCT owner,project FROM photo_place_decision
      WHERE source='context-sign' AND mode='automatic' ORDER BY owner,project`);
    let restored=0;
    for(const scope of scopes) {
      await transaction(async(tx)=>{
        const {rows}=await tx.query<{asset:string;revision:string;fingerprint:string;previous:{mode:string;place_id:string|null;source:ResolutionRule;input_fingerprint:string;evidence:string[]}|null;
          label:string|null;latitude:number|null;longitude:number|null;kind:"venue"|"site"|"private"|null}>(`SELECT d.asset,d.revision,f.fingerprint,history.previous,p.label,p.latitude,p.longitude,p.kind
          FROM photo_place_decision d JOIN photo_capture_fact f ON f.asset=d.asset
          LEFT JOIN LATERAL(SELECT i.before_value AS previous FROM place_change_item i JOIN place_change c ON c.id=i.change_id
            WHERE c.owner=d.owner AND c.project IS NOT DISTINCT FROM d.project AND i.asset=d.asset AND i.after_value->>'source'='context-sign'
              AND coalesce(i.before_value->>'source','')<>'context-sign' ORDER BY c.created_at DESC,c.id DESC LIMIT 1) history ON true
          LEFT JOIN place p ON p.id=(history.previous->>'place_id')::uuid AND p.owner=d.owner
          WHERE d.owner=$1 AND d.project IS NOT DISTINCT FROM $2::uuid AND d.source='context-sign' AND d.mode='automatic'
          ORDER BY d.asset`,[scope.owner,scope.project]);
        const patches:AutomaticPlacePatch[]=rows.map((r)=>{
          const prior=r.previous?.mode==="automatic"&&r.previous.input_fingerprint===r.fingerprint&&r.previous.place_id&&r.label&&r.kind?r.previous:null;
          return {asset:r.asset,expectedRevision:r.revision,fingerprint:r.fingerprint,place:prior?{id:prior.place_id!,externalId:prior.place_id!,source:"personal",label:r.label!,kind:r.kind!,
            point:r.latitude!=null&&r.longitude!=null?{latitude:r.latitude,longitude:r.longitude}:null}:null,rule:prior?.source,evidence:prior?.evidence??[]};
        });
        const changed=await commitAutomaticPlaces(tx,scope.owner,patches,async()=>Boolean((await tx.query("SELECT 1 FROM service_setting WHERE key='v21_context_writes_disabled' AND value='true'::jsonb")).rowCount),scope.project);
        restored+=changed?.length??0;
        if(changed?.length)await schedulePlaceEvidence(tx,scope.owner,changed,true,scope.project);
      });
    }
    await transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(`SELECT DISTINCT w.id FROM place_resolution_window w
        WHERE EXISTS(SELECT 1 FROM place_resolution_input i JOIN photo_place_decision d ON d.asset=i.asset AND d.project IS NULL
          WHERE i.window_id=w.id AND d.owner=w.owner AND d.mode='automatic' AND (d.source='context-sign' OR EXISTS(SELECT 1 FROM context_decision_dependency e WHERE e.decision=d.id)))
        OR EXISTS(SELECT 1 FROM book_place_resolution_input i JOIN photo_place_decision d ON d.asset=i.asset AND d.project=i.project
          WHERE i.window_id=w.id AND d.owner=w.owner AND d.mode='automatic' AND (d.source='context-sign' OR EXISTS(SELECT 1 FROM context_decision_dependency e WHERE e.decision=d.id)))
        OR EXISTS(SELECT 1 FROM context_candidate_dependency e WHERE e.window_id=w.id)
        ORDER BY w.id`);
      for (const { id } of rows) await dirtyPlaceWindow(tx,id);
    });
    console.log(JSON.stringify({...await inventory(),restored}));
    return;
  }
  throw new Error("Use audit, cutover, retire-owner <owner UUID>, or rollback.");
}

main().catch((error) => { console.error(error); process.exitCode=1; }).finally(() => pool.end());
