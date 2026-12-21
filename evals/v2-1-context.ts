import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import archiver from "archiver";
import { pool, transaction } from "@7book/db";
import { lock } from "@7book/ai";
import { editorialVersion, rubric } from "@7book/ai/editorial";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { createProject,addBatchToBook } from "@7book/domain/projects";
import { registerPhotoUpload, runIngestionTask } from "@7book/domain/photo-ingestion";
import { effectivePhotoPlacement } from "@7book/domain/place-day";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { activateContextFiles, removeContextSource, readContextSources,type ContextConsent } from "@7book/domain/context-source";
import { observation } from "@7book/domain/context-types";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { runPlaceResolution } from "@7book/domain/resolve-places";
import { type PlaceProvider, type ProviderPlace } from "@7book/domain/place-providers";
import { type IngestionTask } from "@7book/domain/task-state";
import { readBoard } from "@7book/domain/board";
import { storagePath } from "@7book/storage";
import { distanceKm } from "@7book/clustering";
import { calendarEvents, connectGoogleCalendar, startGoogleCalendar } from "@7book/domain/google-calendar";
import { readPlaceQuestions,decidePlaceGroup,readProofOpportunity } from "@7book/domain/place-questions";

const signal = new AbortController().signal;
const center = { latitude: -37.8, longitude: 145 };
const venues: ProviderPlace[] = ["A","B","C","D","E","F","G","H"].map((id,index) => ({
  id: "overture:" + id, externalId: id, source: "overture", kind: "venue", label: ["C","G","H"].includes(id) ? "Market Bakery" : "Tenant " + id,
  point: { latitude: center.latitude, longitude: center.longitude + (index < 6 ? index * .00006 : index * .001) },
  address: id === "C" ? "4 Market Street" : "Other address",
}));
const visit = { startTime: "2025-02-01T01:00:00Z", endTime: "2025-02-01T01:50:00Z",
  visit: { topCandidate: { placeLocation: { latLng: "-37.8,145" }, probability: 0.99, accuracyMeters: 100 } } };
const priorVisit = { startTime:"2025-02-01T00:20:00Z",endTime:"2025-02-01T00:40:00Z",
  visit:{topCandidate:{placeLocation:{latLng:"-37.81,145"},probability:.99,accuracyMeters:75}} };
const timeline = JSON.stringify([priorVisit,visit]);
let lookupCalls = 0;
let ambiguous = false;
const provider: PlaceProvider = { async lookup(q) {
  lookupCalls++;
  return venues.filter((v) => (!q.point || v.point && distanceKm(q.point,v.point) <= (q.radius ?? 75)/1000) &&
    (!q.sign || v.label.toLowerCase().includes(q.sign.toLowerCase())) && (!q.address || v.address?.includes(q.address)))
    .concat(ambiguous && q.context && q.sign === "Market Bakery" && q.point ? [{ ...venues[2], id: "overture:competing", externalId: "competing" }] : []);
}};

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_test");
  process.env.SEVEN_V21_CONTEXT = "1";
  process.env.SEVEN_V21_CONTEXT_AUTOMATIC = "1";
  process.env.SEVEN_V21_CALENDAR_FILE_ONLY = "1";
  const owner = randomUUID(), library = randomUUID(), batch = randomUUID();
  const assets = Array.from({ length: 14 }, () => randomUUID());
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'fixture',$1::uuid::text,'Context fixture',true)", [owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES ('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value", [owner]);
    await tx.query("INSERT INTO project(id,owner,title,library_import) VALUES ($1,$2,'Context fixture library',true)", [library,owner]);
    await tx.query("INSERT INTO import_batch(id,owner,project,client_key,closed_at) VALUES ($1,$2,$3,'photos',now())", [batch,owner,library]);
    for (const [index,asset] of assets.entries()) {
      const minute = index < 2 ? 4 + index*5 : 12 + (index-2)*2;
      const raw = { "ExifIFD:DateTimeOriginal": index===0 ? "2025:02:01 11:30:00" : "2025:02:01 12:" + String(minute).padStart(2,"0") + ":00",
        "ExifIFD:OffsetTimeOriginal": "+11:00", "ExifIFD:BodySerialNumber": index === 13 ? "other-camera" : "camera-one",
        ...(index < 2 ? { "Composite:GPSLatitude": index===0 ? -37.81 : center.latitude, "Composite:GPSLongitude": center.longitude } : {}) };
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state) VALUES ($1,$2,$3,$1::uuid::text,100,$4,4000,3000,'ready')", [asset,owner,digest(asset),"Photo "+index]);
      await tx.query("INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized) VALUES ($1,2,$2,'{}',$3)", [asset,raw,normalizeMetadata(raw)]);
      await tx.query("INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum) VALUES($1,'analysis',$2,$1::uuid::text,4000,3000,$3)", [asset,lock.preprocessingVersion,digest(asset+":analysis")]);
      await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES ($1,'',$2,$3)", [batch,"Photo "+index,asset]);
    }
  });
  const book = await createProject(owner,{ title: "Market", batches:[batch] });
  const copy = await createProject(owner,{ title: "Other book", batches:[batch] });
  const collaborator=randomUUID();
  await pool.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'fixture',$1::uuid::text,'Context collaborator',true)",[collaborator]);
  await pool.query("INSERT INTO project_share(project,viewer,role) VALUES($1,$2,'edit')",[book,collaborator]);
  const rules = new Set(["gps-sign","context-sign"] as const);
  async function claim(project: string | null) {
    return (await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',attempt=attempt+1,lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes'
      WHERE id=(SELECT t.id FROM processing_task t JOIN place_resolution_window w ON w.id::text=t.input_key
      WHERE w.owner=$1 AND w.project IS NOT DISTINCT FROM $2::uuid AND t.kind='resolve_places' AND t.state='pending'
      ORDER BY w.local_day,w.hour_bucket LIMIT 1) RETURNING *`,[owner,project])).rows[0];
  }
  async function drain(project: string | null, p=provider, shadow=false) {
    for(let i=0;i<25;i++) {
      const task=await claim(project);
      if(!task) return;
      await runPlaceResolution(task,signal,{providers:[p],rules,shadow});
    }
    throw new Error("Context work did not settle");
  }
  async function sign(value: string | null, observation="The entrance and storefront of the bakery.") {
    await transaction(async (tx) => {
      for (const asset of [assets[2],assets[13]]) {
        await tx.query("DELETE FROM asset_analysis WHERE asset=$1 AND kind=$2",[asset,rubric]);
        if(value) await tx.query("INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES($1,$2,$3,$4,$5,0)",[asset,rubric,editorialVersion,digest(asset+":analysis"),{venueText:value,observation,shotType:"wide"}]);
      }
      await schedulePlaceEvidence(tx,owner,[assets[2],assets[13]]);
    });
  }
  async function upload(project: string, filename: string, entries: Record<string,string> | string, beforeComplete?:()=>Promise<unknown>,consent:ContextConsent={scope:"book",activity:false}) {
    const upload = randomUUID();
    await mkdir(storagePath("uploads"),{recursive:true});
    const path=storagePath("uploads/"+upload);
    if(typeof entries==="string") await writeFile(path,entries);
    else {
      const archive=archiver("zip",{store:true});
      const written=pipeline(archive,createWriteStream(path));
      for(const [name,data] of Object.entries(entries)) archive.append(data,{name});
      await archive.finalize(); await written;
    }
    await registerPhotoUpload({upload,owner,project,batch:randomUUID(),name:filename,bytes:(await stat(path)).size,device:true,context:consent});
    if(beforeComplete)await beforeComplete();
    const task=(await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid(),lease_until=now()+interval '5 minutes',attempt=attempt+1
      WHERE kind='complete' AND input_key=$1 RETURNING *`,[upload])).rows[0];
    await runIngestionTask(task,signal);
    const row=(await pool.query("SELECT state,context_result,approval FROM upload_session WHERE id=$1",[upload])).rows[0];
    assert.equal(row.state,"uploaded",JSON.stringify(row));
    assert.equal(row.approval,null);
    return row.context_result;
  }
  const activity=JSON.stringify([{header:"Maps",title:"Directions to Market Bakery",time:"2025-02-01T00:50:00Z"}]);
  const zip = {"Takeout/Timeline/Timeline.json":timeline,"Takeout/Mail/unrelated.jpg":"private","Takeout/My Activity/Maps/MyActivity.json":activity};
  const placed = async (project:string) => {
    const rows=await effectivePhotoPlacement(pool,owner,project,assets);
    return assets.map((asset)=>rows.find((row)=>row.asset===asset)?.place_id??null);
  };
  await transaction((tx)=>schedulePlaceEvidence(tx,owner,assets,true));
  await drain(null);
  assert.ok((await placed(book)).every((p)=>!p));
  const wrongYear=timeline.replaceAll("2025-02-01","2024-02-01");
  await upload(book,"Timeline.json",wrongYear);await drain(book);
  assert.ok((await placed(book)).every((p)=>!p));
  await removeContextSource(owner,(await readContextSources(owner,book))[0].id);
  await upload(book,"Timeline.json",JSON.stringify([{startTime:visit.startTime,endTime:visit.endTime,activity:{start:"-37.8,145"}}]));
  await drain(book);assert.ok((await placed(book)).every((p)=>!p));
  await removeContextSource(owner,(await readContextSources(owner,book))[0].id);
  const optedOut=await upload(book,"takeout-context.zip",zip);
  assert.equal(optedOut.status,"ready");
  assert.deepEqual(optedOut.excludedProducts,["maps-activity"]);
  assert.ok(!(await readContextSources(owner,book)).some((s)=>s.product==="maps-activity"));
  assert.equal((await upload(book,"MyActivity.json",activity,undefined,{scope:"book",activity:true})).status,"ready");
  assert.ok((await readContextSources(owner,book)).some((s)=>s.product==="maps-activity"));
  await removeContextSource(owner,(await readContextSources(owner,book)).find((s)=>s.product==="maps-activity")!.id);
  await drain(book);
  assert.ok((await placed(book)).every((p)=>!p),"stop alone must abstain");
  assert.ok((await pool.query(`SELECT count(*)::int AS n FROM context_candidate_dependency e JOIN place_resolution_window w ON w.id=e.window_id
    WHERE w.owner=$1 AND w.project=$2`,[owner,book])).rows[0].n>0,"unresolved candidates retain reverse context dependencies");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM asset WHERE owner=$1",[owner])).rows[0].n,14);
  await sign("Market Bakery"); await drain(null); await drain(book,provider,true);
  assert.ok((await placed(book)).every((p)=>!p),"comparison run must not write");
  assert.equal((await pool.query("SELECT decision->>'rule' AS rule FROM book_place_resolution_candidate WHERE project=$1 AND asset=$2",[book,assets[2]])).rows[0].rule,"context-sign");
  await transaction((tx)=>schedulePlaceEvidence(tx,owner,assets,true,book));await drain(book);
  const combined=await placed(book);
  assert.ok(combined[2],"matching stop and entrance must identify branch C");
  assert.equal(combined[13],null,"wrong camera must abstain");
  assert.equal(combined.filter(Boolean).length,1);
  const variants=assets.slice(2,4);
  await transaction(async(tx)=>{
    await tx.query(`UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset=ANY($1::uuid[])`,[variants,{"7book:Sidecars":{fixture:{source:"Google Photos",variantKey:"market-entrance-version"}}}]);
    await schedulePlaceEvidence(tx,owner,variants);
  });
  await drain(null);await drain(book);
  assert.equal((await placed(book))[3],combined[2],"compatible same-capture version can inherit independently identified stop");
  await transaction(async(tx)=>{
    await tx.query("UPDATE asset_metadata SET raw=raw-'7book:Sidecars' WHERE asset=ANY($1::uuid[])",[variants]);
    await schedulePlaceEvidence(tx,owner,variants);
  });
  await drain(null);await drain(book);
  assert.deepEqual(await placed(book),combined);
  assert.ok((await placed(copy)).every((p)=>!p),"separate book must not receive context");
  assert.equal((await readBoard(owner,book)).memories.length,1);
  assert.equal((await readContextSources(owner,book))[0].placed,1);
  const duplicate=await upload(book,"takeout-split.zip",zip);
  assert.equal(duplicate.sources[0].duplicate,true);
  assert.equal((await upload(book,"Timeline.json",timeline)).sources[0].duplicate,true);
  const source=(await readContextSources(owner,book))[0].id;
  assert.deepEqual(await readContextSources(collaborator,book),[]);
  await assert.rejects(removeContextSource(collaborator,source),{code:"CONTEXT_NOT_FOUND"});
  const sharedBoard=await readBoard(collaborator,book,true);
  assert.ok(sharedBoard.memories.some((m)=>m.location==="Market Bakery"));
  assert.ok(!JSON.stringify(sharedBoard).includes(source));
  const correction=await changePhotoPlacement(owner,book,{op:"correctCapture",day:"2025-02-02",capture:"2025-02-02T11:30:00+11:00",assets:[assets[0]],request:randomUUID()});
  await drain(book);assert.equal((await placed(book))[2],null,"corrected anchor must no longer align to old stop");
  await changePhotoPlacement(owner,book,{op:"undoPlacement",change:correction.change,request:randomUUID()});
  await drain(book);assert.equal((await placed(book))[2],combined[2]);
  await removeContextSource(owner,source); await drain(book);
  assert.ok((await placed(book)).every((p)=>!p),"removal must retract automatic place");
  // Reverse order: the sign is already indexed before the context-only file arrives.
  assert.equal((await upload(book,"Timeline.json",timeline)).status,"ready");
  await drain(book);
  assert.deepEqual(await placed(book),combined);
  ambiguous=true;
  await transaction((tx)=>schedulePlaceEvidence(tx,owner,assets,true,book)); await drain(book);
  assert.equal((await placed(book))[2],null,"second branch must cause abstention");
  ambiguous=false;
  await sign("Market Bakery","The logo on a takeaway bag beside the entrance."); await drain(null); await drain(book);
  assert.equal((await placed(book))[2],null,"branding on a takeaway bag cannot identify the premises");
  await sign(null); await drain(null); await drain(book);
  assert.equal((await placed(book))[2],null,"without verified entrance text only area is known");
  await sign("Market Bakery"); await drain(null); await drain(book);
  assert.equal((await placed(book))[2],combined[2]);
  const clear=await changePhotoPlacement(owner,book,{op:"clearPlace",assets:[assets[2]],request:randomUUID()});
  await transaction((tx)=>schedulePlaceEvidence(tx,owner,assets,true,book)); await drain(book);
  assert.equal((await placed(book))[2],null);
  assert.equal((await effectivePhotoPlacement(pool,owner,book,[assets[2]]))[0].mode,"clear");
  await removeContextSource(owner,(await readContextSources(owner,book)).find((s)=>s.product==="timeline")!.id);
  await changePhotoPlacement(owner,book,{op:"undoPlacement",change:clear.change,request:randomUUID()});
  assert.equal((await placed(book))[2],null,"Undo cannot restore evidence removed during manual override");
  await drain(book);
  await upload(book,"Timeline.json",timeline);
  let entered!:()=>void,release!:()=>void;
  const enteredPromise=new Promise<void>((resolve)=>entered=resolve);
  const waiting=new Promise<void>((resolve)=>release=resolve);
  const slow:PlaceProvider={async lookup(q,s){entered();await waiting;return provider.lookup(q,s);}};
  const leased=await claim(book);
  assert.ok(leased);
  const running=runPlaceResolution(leased,signal,{providers:[slow],rules,shadow:false});
  await enteredPromise;
  await removeContextSource(owner,(await readContextSources(owner,book)).find((s)=>s.product==="timeline")!.id);
  release();await running;
  assert.equal((await pool.query("SELECT state FROM processing_task WHERE id=$1",[leased.id])).rows[0].state,"pending");
  await drain(book);
  assert.equal((await placed(book))[2],null);

  // The local directory cannot find either fragment by itself. A joined
  // name/address lookup recovers C as a candidate without claiming attendance.
  await sign("Bakery");await drain(null);await drain(book);
  const calendarFile=["BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:market-plan","DTSTART:20250201T011000Z","DTEND:20250201T014000Z","LOCATION:Market Bak","END:VEVENT","END:VCALENDAR"].join("\r\n");
  await upload(book,"Calendar.ics",calendarFile);
  let joined=0;
  const jointProvider:PlaceProvider={async lookup(q){
    if(q.context&&q.sign&&q.address==="4 Market Street"){joined++;return [venues[2]];}
    return [];
  }};
  await drain(book,jointProvider);
  assert.equal(joined,0);
  const booking=JSON.stringify([{uniqueId:"reservation",address:"4 Market Street",startTime:"2025-02-01T01:10:00Z",endTime:"2025-02-01T01:40:00Z",lastModifiedTime:"2025-01-31T00:00:00Z"}]);
  await upload(book,"Reservations.json",booking);
  await drain(book,jointProvider);assert.ok(joined>0);
  const candidate=(await pool.query("SELECT decision FROM book_place_resolution_candidate WHERE project=$1 AND asset=$2",[book,assets[2]])).rows[0].decision;
  assert.ok(candidate.options.some((option:ProviderPlace)=>option.externalId==="C"));
  assert.equal((await placed(book))[2],null);
  const staleQuestion=(await readPlaceQuestions(owner,book)).find((group)=>group.assets.includes(assets[2]))!;
  assert.ok(staleQuestion);
  const opportunity=await readProofOpportunity(owner,book);
  assert.ok(opportunity,"A settled missing visit should produce one voluntary opportunity");
  await decidePlaceGroup(owner,book,{group:opportunity.group.id,proofKey:opportunity.key,request:randomUUID(),excluded:[],decision:"skip"});
  assert.equal(await readProofOpportunity(owner,book),null,"Skip must persist across reads for the current evidence");
  await removeContextSource(owner,(await readContextSources(owner,book)).find((s)=>s.product==="reservations")!.id);
  await assert.rejects(decidePlaceGroup(owner,book,{group:staleQuestion.id,request:randomUUID(),excluded:[],decision:"use",candidate:staleQuestion.options[0].id}),{code:"PLACE_CHANGED"});
  await upload(book,"Reservations.json",booking);
  await drain(book,jointProvider);
  // A synthetic ticket observation derived from the same planned visit remains
  // correlated evidence, even when its source file and record ID differ.
  const {rows:[reservation]}=await pool.query<{origin_group:string}>(`SELECT o.origin_group FROM context_observation o JOIN context_import c ON c.id=o.source
    WHERE c.project=$1 AND o.kind='reservation' AND o.status='active' LIMIT 1`,[book]);
  const ticket=observation("reservation","synthetic-ticket",{start:"2025-02-01T01:10:00Z",end:"2025-02-01T01:40:00Z",name:"Market Bak",address:"4 Market Street",precision:"interval",details:{modified:"2025-01-31T00:00:00Z"}});
  ticket.origin=reservation.origin_group;
  const directBatch=(await pool.query("SELECT id FROM import_batch WHERE project=$1 ORDER BY created_at DESC LIMIT 1",[book])).rows[0].id;
  await transaction((tx)=>activateContextFiles(tx,owner,book,directBatch,{scope:"book",activity:false},[{path:"synthetic-ticket",fingerprint:digest("ticket"),product:"reservations",format:"synthetic ticket",observations:[ticket],skipped:0}]));
  await drain(book,jointProvider);
  const repeated=(await pool.query("SELECT decision FROM book_place_resolution_candidate WHERE project=$1 AND asset=$2",[book,assets[2]])).rows[0].decision;
  assert.deepEqual(repeated.candidates,candidate.candidates);assert.equal(repeated.outcome,candidate.outcome);
  // A cancelled revision wins over older copies with the same reservation ID.
  const cancellation=JSON.stringify([{uniqueId:"reservation",lastModifiedTime:"2025-02-01T00:00:00Z",canceled:true}]);
  await upload(book,"Reservations.json",cancellation);
  await upload(book,"Reservations-copy.json",JSON.stringify([{uniqueId:"reservation",merchantName:"Market Bak",address:"4 Market Street",startTime:"2025-02-01T01:10:00Z",endTime:"2025-02-01T01:40:00Z",lastModifiedTime:"2025-01-31T00:00:00Z"}]));
  await drain(book,jointProvider);
  assert.equal((await pool.query("SELECT decision FROM book_place_resolution_candidate WHERE project=$1 AND asset=$2",[book,assets[2]])).rows[0].decision.options.length,0);
  assert.equal((await placed(book))[2],null);
  await sign("Market Bakery");await drain(null);
  const contextFirst=await createProject(owner,{title:"Context before attachment"});
  await upload(contextFirst,"Timeline.json",timeline);
  assert.equal((await readBoard(owner,contextFirst)).memories.length,0);
  await addBatchToBook(owner,contextFirst,batch,randomUUID());
  await drain(contextFirst);
  assert.equal((await placed(contextFirst))[2],combined[2]);
  await upload(library,"Timeline.json",timeline,undefined,{scope:"batch",target:batch,activity:false});
  await drain(null);await drain(copy);
  assert.equal((await placed(copy))[2],combined[2],"batch context must follow the selected batch");
  const separateBatch=randomUUID();
  await pool.query("INSERT INTO import_batch(id,owner,project,client_key,closed_at) VALUES($1,$2,$3,$1::uuid::text,now())",[separateBatch,owner,library]);
  await pool.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) SELECT $1,directory,filename,asset FROM imported_photo_name WHERE batch=$2",[separateBatch,batch]);
  const unrelatedBook=await createProject(owner,{title:"Same files in different batch",batches:[separateBatch]});
  await drain(unrelatedBook);
  assert.equal((await placed(unrelatedBook))[2],null);
  await removeContextSource(owner,(await readContextSources(owner,copy)).find((s)=>s.scope==="batch")!.id);
  await drain(copy);await drain(contextFirst);
  assert.equal((await placed(copy))[2],null);
  assert.equal((await placed(contextFirst))[2],combined[2]);
  const deletionSource=(await pool.query<{id:string}>(`INSERT INTO context_import(owner,scope,product,source_key,fingerprint,parser_version,format)
    VALUES($1,'library','saved','deletion-fixture','deletion-fixture',1,'fixture') RETURNING id`,[collaborator])).rows[0].id;
  await pool.query(`INSERT INTO context_observation(owner,source,record_key,revision,kind,precision,status,origin_group)
    VALUES($1,$2,'fixture',1,'saved','untimed','active','fixture')`,[collaborator,deletionSource]);
  await pool.query("DELETE FROM app_profile WHERE id=$1",[collaborator]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_observation WHERE source=$1",[deletionSource])).rows[0].n,0);
  const beforeClosing=(await pool.query("SELECT count(*)::int AS n FROM context_import WHERE owner=$1",[owner])).rows[0].n;
  const discarded=await upload(book,"Timeline.json",timeline,()=>pool.query("INSERT INTO account_data_request(owner,kind,execute_after) VALUES($1,'close',now()+interval '1 day')",[owner]));
  assert.equal(discarded.status,"discarded");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM context_import WHERE owner=$1",[owner])).rows[0].n,beforeClosing);
  await assert.rejects(startGoogleCalendar(owner),{code:"CALENDAR_UNAVAILABLE"});
  assert.equal(await connectGoogleCalendar(owner,"a","a".repeat(43)),false);
  assert.deepEqual(await calendarEvents({owner,connection:randomUUID(),refresh_secret:"invalid"},0,1),[]);
  console.log(JSON.stringify({owner,book,copy,photos:14,stopOnly:0,signOnly:0,combined:1,wrongDevice:0,reverseOrder:1,contextBeforePhotos:true,batchIsolation:true,duplicate:true,removed:true,manualClear:true,staleWorker:true,undoAfterRemoval:true,joined,cancelledPlan:true,accountClosure:true,accountCascade:true,contextOnlyCharges:0,lookupCalls}));
}

run().catch((error)=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
