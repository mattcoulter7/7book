import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {pool,transaction} from "@7book/db";
import {normalizeMetadata} from "@7book/clustering/metadata";
import {parseCalendar,calendarOccurrences} from "@7book/domain/context-calendar";
import {contextHash} from "@7book/domain/context-types";
import {activateContextFiles} from "@7book/domain/context-source";
import {schedulePlaceEvidence} from "@7book/domain/place-work";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_test");process.env.SEVEN_V21_CONTEXT="1";
  const owner=randomUUID(),days=["2025-02-01","2025-02-08","2025-02-15","2025-05-01","2025-01-31"],assets=days.map(()=>randomUUID());
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-reexport',$1::uuid::text,'Re-export fixture',true)",[owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
    for(const [index,asset] of assets.entries()){
      const raw={"ExifIFD:DateTimeOriginal":`${days[index].replaceAll("-",":")} ${index===4?"17:30:00":"12:30:00"}`,"ExifIFD:OffsetTimeOriginal":index===4?"-08:00":"+11:00"};
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES($1,$2,$3,$1::uuid::text,100,'Re-export photo',4000,3000,'ready')",[asset,owner,contextHash(asset)]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES($1,2,$2,'{}',$3)",[asset,raw,normalizeMetadata(raw)]);
    }
    await schedulePlaceEvidence(tx,owner,assets);
  });
  const master=["BEGIN:VEVENT","UID:weekly","DTSTART:20250201T010000Z","DTEND:20250201T020000Z","RRULE:FREQ=WEEKLY;COUNT=2","LOCATION:Market","END:VEVENT"];
  const unrelated=["BEGIN:VEVENT","UID:other","DTSTART:20250501T010000Z","DTEND:20250501T020000Z","LOCATION:Lookout","END:VEVENT"];
  const exception=(moved:boolean)=>["BEGIN:VEVENT","UID:weekly","RECURRENCE-ID:20250208T010000Z",`SEQUENCE:${moved?1:0}`,`DTSTART:202502${moved?"15":"08"}T010000Z`,`DTEND:202502${moved?"15":"08"}T020000Z`,"LOCATION:Other branch","END:VEVENT"];
  const ics=(events:string[])=>["BEGIN:VCALENDAR","VERSION:2.0",...events,"END:VCALENDAR"].join("\r\n");
  async function activate(text:string){
    const receipt=randomUUID(),parsed=parseCalendar(text);
    return transaction(async tx=>{
      await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files,state,confirmed_at,consent) VALUES($1,$2,1,'active',now(),$3)",[receipt,owner,{scope:"library",products:["calendar"],activity:false}]);
      const [source]=await activateContextFiles(tx,owner,null,null,{scope:"library",activity:false,receipt},[{...parsed,path:"Calendar.ics",fingerprint:contextHash(text)}]);
      const {rows}=await tx.query<{asset:string}>("SELECT asset FROM context_receipt_member WHERE receipt=$1 ORDER BY asset",[receipt]);
      return {receipt,source:source.sourceId,members:rows.map(row=>row.asset)};
    });
  }
  const original=ics([...master,...exception(false),...unrelated]);
  const moved=ics([...master,...exception(true),...unrelated]);
  const first=await activate(original);assert.ok(first.members.includes(assets[4]),"A recurring master must include the earlier local capture day");
  const update=await activate(moved);
  assert.deepEqual(update.members,[assets[1],assets[2]].sort(),"A single moved occurrence must discover both windows without invalidating unchanged events");
  const occurrences=calendarOccurrences(parseCalendar(moved).observations,Date.parse("2025-02-01"),Date.parse("2025-02-19"));
  assert.deepEqual(occurrences.filter(row=>row.start).map(row=>row.start),["2025-02-01T01:00:00.000Z","2025-02-15T01:00:00.000Z"]);
  const partial=await activate(ics(exception(true)));assert.deepEqual(partial.members,[]);
  const stale=await activate(original);assert.deepEqual(stale.members,[]);
  const {rows:[stored]}=await pool.query<{n:number;moved:number}>(`SELECT count(*)::int AS n,count(*) FILTER(WHERE start_at='2025-02-15T01:00:00Z'::timestamptz)::int AS moved FROM context_observation WHERE source=$1`,[update.source]);
  assert.deepEqual(stored,{n:3,moved:1});
  const futureMaster=master.map(line=>line==="UID:weekly"?"UID:future-weekly":line==="RRULE:FREQ=WEEKLY;COUNT=2"?"RRULE:FREQ=WEEKLY":line);
  const futureException=exception(true).map(line=>line==="UID:weekly"?"UID:future-weekly":line.replace("RECURRENCE-ID:","RECURRENCE-ID;RANGE=THISANDFUTURE:"));
  await activate(ics(futureMaster));
  const future=await activate(ics(futureException));
  assert.deepEqual(future.members,[assets[1],assets[2],assets[3]].sort(),"A THISANDFUTURE exception must also invalidate later eligible days");
  const earlier=futureException.map(line=>line.replace("DTSTART:20250215","DTSTART:20250201").replace("DTEND:20250215","DTEND:20250201"));
  const shifted=calendarOccurrences(parseCalendar(ics([...futureMaster,...earlier])).observations,Date.parse("2025-02-08"),Date.parse("2025-02-09"));
  assert.ok(shifted.some(row=>row.start==="2025-02-08T01:00:00.000Z"&&row.name==="Other branch"),"A future range shifted earlier must include later original slots in the bounded resolver window");
  const floating=(lines:string[])=>lines.map(line=>line.replace("UID:weekly","UID:floating-weekly").replace(/(T\d{6})Z$/u,"$1"));
  await activate(ics([...floating(master),...floating(exception(false))]));
  const movedFloating=await activate(ics(floating(exception(true))));
  assert.deepEqual(movedFloating.members,[assets[1],assets[2]].sort(),"A floating exception must discover both wall-date windows without inventing an instant");
  console.log(JSON.stringify({owner,receipt:update.receipt,movedWindows:2,unchangedExcluded:true,partialPreserved:true,olderIgnored:true,futureRange:true,floatingWindows:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
