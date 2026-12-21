import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pool,transaction } from "@7book/db";
import { googleOAuthClient } from "@7book/domain/google-oauth";
import { calendarEvents,calendarEventsForDay,calendarRetired,connectGoogleCalendar,googleCalendarStatus,startGoogleCalendar } from "@7book/domain/google-calendar";
import { processGoogleCalendarPlaces } from "@7book/domain/google-calendar-places";
import { createProject } from "@7book/domain/projects";
import { refreshCaptureFacts,effectivePhotoPlacement } from "@7book/domain/place-day";
import { commitAutomaticPlaces,changePhotoPlacement } from "@7book/domain/photo-placement";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v21_cutover");
  delete process.env.SEVEN_V21_CALENDAR_FILE_ONLY;
  process.env.SEVEN_V21_CONTEXT="1";
  process.env.GOOGLE_CLIENT_ID="fixture-shared.apps.googleusercontent.com";
  process.env.GOOGLE_CLIENT_SECRET="fixture-shared-secret";
  process.env.GOOGLE_CALENDAR_ENCRYPTION_KEY=Buffer.alloc(32).toString("base64");
  const owner=randomUUID(),project=randomUUID(),batch=randomUUID(),asset=randomUUID(),connection=randomUUID();
  await transaction(async(tx)=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'fixture',$1::uuid::text,'Cutover fixture',true)",[owner]);
    await tx.query("INSERT INTO project(id,owner,title) VALUES($1,$2,'Legacy book')",[project,owner]);
    await tx.query("INSERT INTO import_batch(id,owner,project,client_key) VALUES($1,$2,$3,'cutover')",[batch,owner,project]);
    await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,state) VALUES($1,$2,$1::uuid::text,$1::uuid::text,10,'Fixture','ready')",[asset,owner]);
    await tx.query("INSERT INTO google_calendar_connection(id,owner,refresh_secret) VALUES($1,$2,'fixture-sealed-calendar-only')",[connection,owner]);
    await tx.query("INSERT INTO google_calendar_photo_place(asset,owner,connection,state,lease) VALUES($1,$2,$3,'checking',gen_random_uuid())",[asset,owner,connection]);
    await tx.query("INSERT INTO google_calendar_authorization(owner,state_hash,verifier,expires_at) VALUES($1,$2,'fixture',now()+interval '1 day')",[owner,randomUUID()]);
    await tx.query("INSERT INTO google_drive_import(id,batch,token,expires_at,state) VALUES($1,$2,'fixture-drive',now()+interval '1 day','done')",[randomUUID(),batch]);
    await tx.query("INSERT INTO google_photo_import(owner,project,state,token,expires_at,terms_version) VALUES($1,$2,'done','fixture-photos',now()+interval '1 day','fixture')",[owner,project]);
    await tx.query("INSERT INTO memory(project,position,title,location,location_confirmed,start_date,end_date) VALUES($1,1,'Saved memory','Saved venue',true,'2025-02-01','2025-02-01')",[project]);
  });
  const originalStatus=await googleCalendarStatus(owner);
  assert.equal(originalStatus.connected,true);assert.equal(originalStatus.enabled,false);
  const grants=async()=> (await pool.query(`SELECT (SELECT token FROM google_drive_import WHERE batch=$1) drive,
    (SELECT token FROM google_photo_import WHERE owner=$2) photos,(SELECT location FROM memory WHERE project=$3) memory`,[batch,owner,project])).rows[0];
  const before=await grants();
  const cli=async(...args:string[])=>JSON.parse((await promisify(execFile)(process.execPath,["--import","tsx","scripts/v2-1-context.ts",...args],{env:process.env})).stdout);
  const audit=await cli("audit");assert.ok(audit.calendar_connections>0);
  const cutover=await cli("cutover");assert.equal(cutover.fileOnly,true);
  assert.ok(await calendarRetired());
  assert.equal((await pool.query("SELECT lease FROM google_calendar_photo_place WHERE asset=$1",[asset])).rows[0].lease,null);
  assert.equal((await googleCalendarStatus(owner)).connected,true,"cutover preserves connection until retirement");
  const originalFetch=globalThis.fetch;
  let requests=0;
  globalThis.fetch=async()=>{requests++;throw new Error("External network disabled for cutover fixture");};
  try{
    await assert.rejects(startGoogleCalendar(owner),{code:"CALENDAR_UNAVAILABLE"});
    assert.equal(await connectGoogleCalendar(owner,"fixture","a".repeat(43)),false);
    assert.deepEqual(await calendarEvents({owner,connection,refresh_secret:"fixture"},0,3600),[]);
    assert.deepEqual(await calendarEventsForDay({owner,connection,refresh_secret:"fixture"},"2025-02-01"),[]);
    await processGoogleCalendarPlaces();
    assert.equal(requests,0);
  } finally { globalThis.fetch=originalFetch; }
  const retired=await cli("retire-owner",owner);assert.equal(retired.fileOnly,true);
  assert.equal((await googleCalendarStatus(owner)).connected,false);
  assert.deepEqual(await grants(),before);
  for(const service of ["DRIVE","PICKER"] as const)assert.equal(googleOAuthClient(service).clientId,process.env.GOOGLE_CLIENT_ID);
  const second=randomUUID();
  await transaction(async(tx)=>{
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,state) VALUES($1,$2,$1::uuid::text,$1::uuid::text,10,'Fixture 2','ready')",[second,owner]);
    for(const id of [asset,second]){
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical) VALUES($1,2,$2,'{}')",[id,{"ExifIFD:DateTimeOriginal":"2025:02:01 12:15:00","ExifIFD:OffsetTimeOriginal":"+11:00"}]);
      await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'',$2,$3)",[batch,id+".jpg",id]);
    }
    await refreshCaptureFacts(tx,owner,[asset,second]);
  });
  const draft=await createProject(owner,{title:"Rollback fixture",batches:[batch]});
  const facts=(await pool.query<{asset:string;fingerprint:string}>("SELECT asset,fingerprint FROM photo_capture_fact WHERE asset=ANY($1::uuid[])",[[asset,second]])).rows;
  const local=(id:string,label:string)=>({id,externalId:id,label,source:"overture" as const,kind:"venue" as const,point:{latitude:-37.8,longitude:145}});
  await transaction((tx)=>commitAutomaticPlaces(tx,owner,facts.map((f)=>({asset:f.asset,fingerprint:f.fingerprint,expectedRevision:null,place:local("rollback-original","Original matching venue"),rule:"gps-sign",evidence:[]})),async()=>true,draft));
  const expected=(await effectivePhotoPlacement(pool,owner,draft,[asset]))[0].place_id;
  const revisions=(await pool.query<{asset:string;revision:string;input_fingerprint:string}>("SELECT asset,revision,input_fingerprint FROM photo_place_decision WHERE project=$1",[draft])).rows;
  await transaction((tx)=>commitAutomaticPlaces(tx,owner,revisions.map((r)=>({asset:r.asset,fingerprint:r.input_fingerprint,expectedRevision:r.revision,place:local("rollback-context","Context-derived venue"),rule:"context-sign",evidence:[]})),async()=>true,draft));
  await changePhotoPlacement(owner,draft,{op:"clearPlace",assets:[second],request:randomUUID()});
  const rolledBack=await cli("rollback");assert.equal(rolledBack.fileOnly,true);
  assert.ok(rolledBack.restored>=1);
  assert.equal((await effectivePhotoPlacement(pool,owner,draft,[asset]))[0].place_id,expected);
  assert.equal((await effectivePhotoPlacement(pool,owner,draft,[second]))[0].mode,"clear");
  assert.equal((await cli("audit")).fileOnly,true);
  assert.equal((await pool.query("SELECT value FROM service_setting WHERE key='v21_context_writes_disabled'")).rows[0].value,true);
  assert.deepEqual(await grants(),before);
  console.log(JSON.stringify({cutover:true,retired:true,rollback:true,restored:rolledBack.restored,manualClearPreserved:true,persistentRestartGate:true,calendarRequests:requests,driveAndPhotosPreserved:true,savedMemoryPreserved:true}));
}
main().catch((error)=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
