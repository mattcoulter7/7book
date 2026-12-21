import assert from "node:assert/strict";
import { createHash,randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir,readFile,stat,writeFile } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import archiver from "archiver";
import { pool,transaction } from "@7book/db";
import { lock } from "@7book/ai";
import { editorialVersion,rubric } from "@7book/ai/editorial";
import { storagePath } from "@7book/storage";
import { libraryImport } from "@7book/domain/account-gallery";
import { createProject } from "@7book/domain/projects";
import { registerPhotoUpload,expeditePhotoUpload } from "@7book/domain/photo-ingestion";
import { approveUploadReview,readUploadReview } from "@7book/domain/upload-review";
import { saveAssessmentPrice } from "@7book/domain/assessment-cost";
import { changePhotoPlacement } from "@7book/domain/photo-placement";
import { schedulePlaceEvidence } from "@7book/domain/place-work";
import { readBoard } from "@7book/domain/board";
import { editMemory } from "@7book/domain/memories";
import { editBook,readBook } from "@7book/domain/books";
import { readContextSources,removeContextSource } from "@7book/domain/context-source";

const evidence=".local/v21-ingestion-evidence";
const hash=(buffer:Buffer)=>createHash("sha256").update(buffer).digest("hex");
async function until<T>(read:()=>Promise<T>,accept:(value:T)=>boolean,message:string) {
  const deadline=Date.now()+180_000;
  while(Date.now()<deadline){const value=await read();if(accept(value))return value;await delay(400);}
  throw new Error(message);
}
async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const owner=randomUUID(),token=randomUUID();
  await transaction(async(tx)=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES($1::uuid,'fixture',$1::uuid::text,'Takeout fixture',true,'Australia/Sydney')",[owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,false,null,now(),now())',[owner,"Takeout fixture",owner+"@example.test"]);
    await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval '3 hours',now(),now())`,[owner,token]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
  });
  await saveAssessmentPrice(owner,{currency:"AUD",inputRate:0,outputRate:0});
  const library=await libraryImport(owner);
  await mkdir(storagePath("uploads"),{recursive:true});
  await mkdir(evidence,{recursive:true});
  async function upload(project:string,name:string,fill:(archive:archiver.Archiver)=>void,scope:"batch"|"book"){
    const id=randomUUID(),batchKey=randomUUID(),path=storagePath("uploads/"+id);
    const archive=archiver("zip",{store:true});
    const written=pipeline(archive,createWriteStream(path));
    fill(archive);await archive.finalize();await written;
    await registerPhotoUpload({upload:id,owner,project,batch:batchKey,name,bytes:(await stat(path)).size,device:true,context:{scope,activity:false}});
    await expeditePhotoUpload(id);
    const batch=(await pool.query("SELECT batch FROM upload_session WHERE id=$1",[id])).rows[0].batch as string;
    return {id,batch};
  }
  const mixed=await upload(library,"takeout-20250203T010203Z-001.zip",(archive)=>{
    for(let i=0;i<6;i++)archive.file(".local/v21-index/photos/photo-"+i+".jpg",{name:"Takeout/Google Photos/Album/photo-"+i+".jpg"});
    archive.append('item_title,item_content_url\nMarket Bakery,https://www.google.com/maps/place/Market+Bakery/\n',{name:"Takeout/Saved/Places.csv"});
    archive.append("private unrelated image",{name:"Takeout/Drive/image.jpg"});
  },"batch");
  const quote=await until(()=>readUploadReview(owner,mixed.batch),(value)=>Boolean(value.quote),"Mixed archive quote unavailable");
  assert.equal(quote.quote!.photos,6);assert.equal(quote.quote!.toProcess,6);assert.equal(quote.quote!.cost,0);
  await approveUploadReview(owner,mixed.batch,quote.key!);
  const assets=await until(async()=>(await pool.query<{id:string;name:string;sha256:string;raw:Record<string,unknown>}>(`SELECT a.id,a.name,a.sha256,m.raw FROM asset a
    JOIN asset_metadata m ON m.asset=a.id WHERE a.owner=$1 AND a.state='ready' ORDER BY a.name`,[owner])).rows,(rows)=>rows.length===6,"Real prepare worker failed");
  for(const [index,asset] of assets.entries())assert.equal(asset.sha256,hash(await readFile(".local/v21-index/photos/photo-"+index+".jpg")));
  const project=await createProject(owner,{title:"Market day",batches:[mixed.batch]});
  const other=await createProject(owner,{title:"Another book",batches:[mixed.batch]});
  await transaction(async(tx)=>{
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms)
      SELECT asset,$2,$3,checksum,$4,0 FROM asset_derivative WHERE asset=$1 AND purpose='analysis' AND preprocess_version=$5
      ON CONFLICT DO NOTHING`,[assets[2].id,rubric,editorialVersion,{venueText:"Market Bakery",observation:"A wide view of the bakery entrance and storefront.",shotType:"wide",score:88},lock.preprocessingVersion]);
    await schedulePlaceEvidence(tx,owner,assets.map((a)=>a.id));
  });
  await changePhotoPlacement(owner,project,{op:"namePlace",place:{label:"Morning lookout",point:{latitude:-37.81,longitude:145}},assets:[assets[0].id,assets[3].id,assets[4].id],request:randomUUID()});
  await changePhotoPlacement(owner,project,{op:"clearPlace",assets:[assets[5].id],request:randomUUID()});
  let board=await readBoard(owner,project);
  const original=board.memories.find((m)=>m.location==="Morning lookout")!;
  await editMemory(owner,project,original.id,{op:"selection",fields:{revision:original.revision,picks:[{asset:assets[0].id,pinned:true},{asset:assets[3].id,pinned:true}],hero:assets[0].id}});
  board=await readBoard(owner,project);
  await editMemory(owner,project,original.id,{op:"focal",revision:board.memories.find((m)=>m.id===original.id)!.revision,asset:assets[0].id,point:{x:.6,y:.4}});
  board=await readBoard(owner,project);
  await editMemory(owner,project,original.id,{op:"exclude",revision:board.memories.find((m)=>m.id===original.id)!.revision,asset:assets[4].id,excluded:true});
  const savedEditorial=(await pool.query("SELECT asset,pinned,excluded,focal_x,focal_y FROM photo_editorial_intent WHERE project=$1 ORDER BY asset",[project])).rows;
  async function render(){
    // Imported context is published by the worker. Keep the export gate closed
    // until the actual updated book is ready, including its membership tasks.
    const book=await until(()=>readBook(owner,project),value=>Boolean(value&&!value.blocked),"Book did not become exportable after context publication").catch(async error=>{
      const latest=await readBook(owner,project);console.error("Pending book issues",latest?.issues);throw error;
    });
    assert.ok(book);
    assert.equal(book.blocked,false);
    const job=await editBook(owner,project,{op:"export",revision:book.book.revision,request:randomUUID(),manualReview:true,acceptResolution:true,expectedCover:book.cover?.id??null,expectedPreview:book.previewHash});
    const result=await until(async()=>(await pool.query<{state:string;artifact:{key:string;pages:number;pageImages:boolean};issue:string}>("SELECT state,artifact,issue FROM export_job WHERE id=$1",[job])).rows[0],(r)=>r.state==="done"||r.state==="failed","Renderer timed out");
    assert.equal(result.state,"done",result.issue);assert.ok(result.artifact.pageImages);
    return {job,artifact:result.artifact,scene:book.scene};
  }
  const before=await render();
  const frozenPdf=hash(await readFile(storagePath(before.artifact.key+"/book.pdf")));
  const snapshot=(await pool.query("SELECT s.scene::text AS scene FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.id=$1",[before.job])).rows[0].scene;
  const timeline=JSON.stringify([
    {startTime:"2025-02-01T00:20:00Z",endTime:"2025-02-01T00:40:00Z",visit:{topCandidate:{placeLocation:{latLng:"-37.81,145"},probability:.99,accuracyMeters:75}}},
    {startTime:"2025-02-01T01:00:00Z",endTime:"2025-02-01T01:50:00Z",visit:{topCandidate:{placeLocation:{latLng:"-37.8,145"},probability:.99,accuracyMeters:100}}},
  ]);
  const context=await upload(project,"context-only.zip",(archive)=>archive.append(timeline,{name:"Takeout/Timeline/Timeline.json"}),"book");
  const result=await until(async()=>(await pool.query("SELECT state,context_result,approval FROM upload_session WHERE id=$1",[context.id])).rows[0],(r)=>r.state==="uploaded","Context-only worker failed");
  assert.equal(result.approval,null);assert.equal(result.context_result.status,"ready");
  board=await until(()=>readBoard(owner,project),(value)=>value.memories.some((m)=>m.location==="Market Bakery"),"Real local adapter did not place the bakery entrance");
  assert.equal(board.memories.find((m)=>m.location==="Morning lookout")!.id,original.id);
  assert.deepEqual((await pool.query("SELECT asset,pinned,excluded,focal_x,focal_y FROM photo_editorial_intent WHERE project=$1 ORDER BY asset",[project])).rows,savedEditorial);
  assert.ok(!(await readBoard(owner,other)).memories.some((m)=>m.location==="Market Bakery"));
  const after=await render();
  const bakery=board.memories.find((m)=>m.location==="Market Bakery")!;
  assert.ok(after.scene.pages.some((p)=>p.memory===bakery.id&&p.frames.length>0));
  assert.equal((await pool.query("SELECT s.scene::text AS scene FROM export_job e JOIN book_snapshot s ON s.id=e.snapshot WHERE e.id=$1",[before.job])).rows[0].scene,snapshot);
  assert.equal(hash(await readFile(storagePath(before.artifact.key+"/book.pdf"))),frozenPdf);
  const source=(await readContextSources(owner,project)).find((s)=>s.product==="timeline")!;
  assert.equal(source.placed,1);
  await writeFile(evidence+"/fixture.json",JSON.stringify({owner,token,project,other,source:source.id,assets:assets.map((a)=>a.id),before:before.job,after:after.job,afterArtifact:after.artifact,timeline}));
  await removeContextSource(owner,source.id);
  await until(()=>readBoard(owner,project),(value)=>!value.memories.some((m)=>m.location==="Market Bakery"),"Source removal did not retract automatic assignment");
  assert.equal(hash(await readFile(storagePath(before.artifact.key+"/book.pdf"))),frozenPdf);
  console.log(JSON.stringify({project,originals:assets.length,quotePhotos:quote.quote!.photos,contextOnlyApproval:result.approval,contextPlaced:source.placed,priorExport:before.job,updatedExport:after.job,frozenPdfUnchanged:true,placedPageCount:after.scene.pages.filter((p)=>p.memory&&p.frames.length).length,artifact:after.artifact}));
}
main().catch((error)=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
