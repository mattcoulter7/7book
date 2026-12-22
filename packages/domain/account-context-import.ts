import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { contextProducts, maxContextBytes, maxSmallContextBytes, standaloneContextProduct, type ContextProduct } from "@7book/contracts/takeout";
import { isPhotoArchive, maxArchiveBytes, uploadLifetimeMs } from "@7book/contracts/photos";
import { pool, transaction, type Tx } from "@7book/db";
import { checksum, storagePath } from "@7book/storage";
import { activateContextFiles, validateContextConsent, type ContextFile } from "./context-source";
import { contextHash } from "./context-types";
import { parseContextFile } from "./context-parsers";
import { InvalidPhotoArchive, scanPhotoArchive } from "./photo-archive";
import { finishIngestionTask, lockIngestionTask, releaseIngestionTask, type IngestionTask } from "./task-state";
import { runContextBackfill, runContextMembership } from "./context-backfill";
import { libraryImport } from "./account-gallery";
import { registerPhotoUpload } from "./photo-ingestion";

const staging = "uploads"; // The existing resumable upload store, without a photo upload session.
const maxParts = 256;
const maxObservations = 200_000;
const stagingLimit = 20 * 1024 ** 3;
const beginInput = z.object({ request: id, files: z.number().int().min(1).max(maxParts), project: id.optional(), mixed:z.boolean().optional(), intent:id.optional() });
const consentInput = z.object({ receipt: id, inspection: z.string().regex(/^[a-f0-9]{64}$/u), scope: z.enum(["library", "book"]),
  products: z.array(z.enum(contextProducts)).max(contextProducts.length), activity: z.boolean(), photos:z.boolean().optional() });
export const accountContextAction = z.discriminatedUnion("op", [
  beginInput.extend({ op: z.literal("begin") }), consentInput.extend({ op: z.literal("confirm") }), z.object({ op: z.literal("cancel"), receipt: id }),
  z.object({op:z.literal("promote"),source:id,request:id}),
]);

type Consent = z.infer<typeof consentInput>;
type ProductSummary = { product: ContextProduct; records: number; skipped: number; first: string | null; last: string | null };
type Summary = { products: ProductSummary[]; ignoredPhotos: number; unsupported: number };
type FileState = { id: string; name: string; bytes:string; fingerprint: string | null; state: string; summary: Summary | null; photo_issue:string|null };
type ReceiptState = { id: string; origin_project: string | null; expected_files: number; state: string; consent: Consent | null; confirmed_at: Date | null; allow_photos:boolean;book_intent:string|null;photo_project:string|null;
  result: { sources: { product: string; records: number; skipped: number; duplicate: boolean; sourceId?: string }[] } | null; created_at: Date };

async function requireAvailable(tx: Tx, owner: string, project: string | null = null) {
  if ((await tx.query("SELECT 1 FROM service_setting WHERE key='context_grants_disabled' AND value='true'::jsonb")).rowCount)
    throw new BookError("CONTEXT_UNAVAILABLE", "Adding place details is temporarily unavailable.", 409);
  await validateContextConsent(tx, owner, project, null, { scope: "library", activity: false });
}

export async function beginContextReceipt(owner: string, input: z.infer<typeof beginInput>) {
  return transaction(async (tx) => {
    await requireAvailable(tx, owner, input.project ?? null);
    await tx.query(`INSERT INTO context_import_receipt(id,owner,origin_project,expected_files,allow_photos,book_intent) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT DO NOTHING`, [input.request, owner, input.project ?? null, input.files,Boolean(input.mixed),input.intent??null]);
    const { rows: [existing] } = await tx.query<Pick<ReceiptState,"expected_files"|"origin_project"|"allow_photos"|"book_intent">>(
      "SELECT expected_files,origin_project,allow_photos,book_intent FROM context_import_receipt WHERE owner=$1 AND id=$2", [owner,input.request]);
    if (!existing || existing.expected_files !== input.files || existing.origin_project !== (input.project ?? null)||existing.allow_photos!==Boolean(input.mixed)||existing.book_intent!==(input.intent??null)) throw new BookError("CONTEXT_CHANGED", "Choose files again.", 409);
    return { receipt: input.request };
  });
}

/** Prepare a new consent decision without widening the existing grant. */
export async function prepareContextPromotion(owner:string,source:string,request:string) {
  return transaction(async tx=>{
    const {rows:[grant]}=await tx.query<{revision:string;source_key:string;fingerprint:string;product:ContextProduct;format:string;consent_version:string|null}>(`SELECT revision,source_key,fingerprint,product,format,consent_version FROM context_import
      WHERE id=$1 AND owner=$2 AND state='active' AND scope<>'library' FOR SHARE`,[source,owner]);
    if(!grant)throw new BookError("CONTEXT_NOT_FOUND","This source is unavailable.",404);
    await requireAvailable(tx,owner);
    if(grant.consent_version!=="v2.3")throw new BookError("CONTEXT_FILE","Choose the original or a newer export to allow use across your library.",409);
    const {rows}=await tx.query<{observation:ContextFile["observations"][number]}>(`SELECT jsonb_build_object(
      'recordKey',record_key,'kind',kind,'start',start_at,'end',end_at,'precision',precision,
      'point',CASE WHEN latitude IS NOT NULL THEN jsonb_build_object('latitude',latitude,'longitude',longitude) END,
      'radius',radius,'name',name,'address',address,'device',device,'status',status,'origin',origin_group,'details',details) AS observation
      FROM context_observation WHERE owner=$1 AND source=$2 ORDER BY record_key`,[owner,source]);
    if(!rows.length||rows.length>maxObservations)throw new BookError("CONTEXT_FILE","Choose a current export of these details.",409);
    const file:ContextFile={product:grant.product,format:grant.format,fingerprint:grant.fingerprint,path:grant.product,
      promotion:{source,revision:grant.revision,key:grant.source_key},observations:rows.map(row=>row.observation),skipped:0};
    const result=await tx.query("INSERT INTO context_import_receipt(id,owner,expected_files) VALUES($1,$2,1) ON CONFLICT(id) DO NOTHING",[request,owner]);
    if(result.rowCount) await tx.query(`INSERT INTO context_import_file(id,receipt,owner,name,bytes,state,fingerprint,inspection,summary)
      VALUES(gen_random_uuid(),$1,$2,$3,1,'inspected',$4,$5,$6)`,[request,owner,grant.product,grant.fingerprint,JSON.stringify([file]),summarize([file],0,0)]);
    else if(!(await tx.query("SELECT 1 FROM context_import_receipt WHERE owner=$1 AND id=$2",[owner,request])).rowCount)
      throw new BookError("CONTEXT_CHANGED","Choose the source again.",409);
    return {receipt:request};
  });
}

export async function registerContextTransfer(owner: string, receipt: string, upload: string, name: string, bytes: number) {
  const product = standaloneContextProduct(name);
  const limit = isPhotoArchive(name) ? maxArchiveBytes : product === "timeline" ? maxContextBytes : maxSmallContextBytes;
  if ((!product && !isPhotoArchive(name)) || !name || name.length > 255 || /[/\\\p{Cc}]/u.test(name) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > limit)
    throw new BookError("CONTEXT_FILE", "Choose a supported place-details file or ZIP.", 400);
  return transaction(async (tx) => {
    await requireAvailable(tx, owner);
    const { rows: [record] } = await tx.query<{ expected_files: number }>("SELECT expected_files FROM context_import_receipt WHERE owner=$1 AND id=$2 AND state='inspecting' FOR UPDATE", [owner, receipt]);
    if (!record) throw new BookError("CONTEXT_NOT_FOUND", "This import is unavailable.", 404);
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`context-staging:${owner}`]);
    const { rows: [totals] } = await tx.query<{ count: number; bytes: string }>(`SELECT count(*) FILTER(WHERE receipt=$2)::int AS count,
      coalesce(sum(bytes) FILTER(WHERE raw_purged_at IS NULL),0) AS bytes FROM context_import_file WHERE owner=$1`, [owner, receipt]);
    if (totals.count >= record.expected_files || Number(totals.bytes) + bytes > stagingLimit) throw new BookError("CONTEXT_LIMIT", "Choose a smaller group of files.", 413);
    // Prevent collisions with the existing photo transport's UUID namespace.
    if ((await tx.query("SELECT 1 FROM upload_session WHERE id=$1 UNION ALL SELECT 1 FROM context_import_file WHERE id=$1", [upload])).rowCount) throw new BookError("TRANSFER_EXISTS", "This transfer already exists.", 409);
    await tx.query("INSERT INTO context_import_file(id,receipt,owner,name,bytes) VALUES($1,$2,$3,$4,$5)", [upload,receipt,owner,name,bytes]);
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,owner,available_at) VALUES('context_import',$1,jsonb_build_object('receipt',$2::uuid,'file',$3::uuid),$4,now()+interval '30 seconds')`, [`inspect:${upload}`,receipt,upload,owner]);
  });
}

export async function expediteContextUpload(upload: string) {
  await pool.query("UPDATE processing_task SET available_at=now(),dispatched_at=NULL WHERE kind='context_import' AND input_key=$1 AND state='pending'", [`inspect:${upload}`]);
}

function inspectionKey(files: FileState[]) {
  return contextHash(files.map(({ id, fingerprint, state, summary }) => [id,fingerprint,state,summary]));
}

async function readFiles(db: Pick<Tx,"query">, owner: string, receipt: string) {
  return (await db.query<FileState>("SELECT id,name,bytes,fingerprint,state,summary,photo_issue FROM context_import_file WHERE owner=$1 AND receipt=$2 ORDER BY id", [owner,receipt])).rows;
}

function previewProducts(files: FileState[]) {
  return [...Map.groupBy(files.flatMap((file) => file.summary?.products ?? []), (product) => product.product)].map(([product,items]) => ({ product,
    records: items.reduce((n,item) => n+item.records,0), skipped: items.reduce((n,item) => n+item.skipped,0),
    first: items.flatMap(({ first }) => first ? [first] : []).sort()[0] ?? null,
    last: items.flatMap(({ last }) => last ? [last] : []).sort().at(-1) ?? null }));
}

export async function confirmContextReceipt(owner: string, input: Consent) {
  return transaction(async (tx) => {
    const { rows: [receipt] } = await tx.query<ReceiptState>("SELECT * FROM context_import_receipt WHERE owner=$1 AND id=$2 FOR UPDATE", [owner,input.receipt]);
    if (!receipt) throw new BookError("CONTEXT_NOT_FOUND", "This import is unavailable.", 404);
    const consent = { receipt: input.receipt, inspection: input.inspection, scope: input.scope, activity: input.activity, products: [...new Set(input.products)].sort(),photos:Boolean(input.photos) };
    if (receipt.state === "confirmed" || receipt.state === "active") {
      if (JSON.stringify(receipt.consent?.products) !== JSON.stringify(consent.products))
        throw new BookError("CONTEXT_CHANGED", "This import already has a consent decision.", 409);
      if (receipt.consent?.scope !== consent.scope || receipt.consent?.activity !== consent.activity || receipt.consent?.inspection !== consent.inspection || Boolean(receipt.consent?.photos)!==consent.photos)
        throw new BookError("CONTEXT_CHANGED", "This import already has a consent decision.", 409);
      return { receipt: receipt.id };
    }
    if (receipt.state !== "inspecting") throw new BookError("CONTEXT_NOT_FOUND", "This import is no longer available.", 404);
    await requireAvailable(tx, owner, consent.scope === "book" ? receipt.origin_project : null);
    if (consent.scope === "book" && !receipt.origin_project) throw new BookError("CONTEXT_SCOPE", "Choose an owned book for these details.", 409);
    const files = await readFiles(tx, owner, receipt.id);
    if (files.length !== receipt.expected_files || files.some(({ state }) => state === "transferring") || inspectionKey(files) !== input.inspection)
      throw new BookError("CONTEXT_CHANGED", "The files have changed. Check the import again.", 409);
    const supported = new Set(previewProducts(files).filter(({ records }) => records > 0).map(({ product }) => product));
    if (consent.products.some((product) => !supported.has(product) || product === "maps-activity" && !consent.activity)) throw new BookError("CONTEXT_CHANGED", "Choose the detected place details again.", 409);
    if(consent.photos&&(!receipt.allow_photos||!files.some(file=>(file.summary?.ignoredPhotos??0)>0))||!consent.photos&&!consent.products.length)
      throw new BookError("CONTEXT_CHANGED","Choose the photos or place details to add.",409);
    if(consent.photos)await tx.query(`UPDATE context_import_file SET photo_upload=gen_random_uuid() WHERE receipt=$1 AND (summary->>'ignoredPhotos')::int>0 AND raw_purged_at IS NULL`,[receipt.id]);
    await tx.query("UPDATE context_import_receipt SET state='confirmed',consent=$2,confirmed_at=now(),updated_at=now() WHERE id=$1", [receipt.id,consent]);
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,owner) VALUES('context_import',$1,jsonb_build_object('receipt',$2::uuid),$3) ON CONFLICT(kind,input_key) DO NOTHING`, [`activate:${receipt.id}`,receipt.id,owner]);
    return { receipt: receipt.id };
  });
}

async function clearFile(id: string) {
  await Promise.all(["", ".json"].map((suffix) => rm(storagePath(`${staging}/${id}${suffix}`), { force: true })));
  await pool.query("UPDATE context_import_file SET raw_purged_at=now() WHERE id=$1",[id]);
}

export async function cancelContextReceipt(owner: string, receipt: string) {
  const files = await transaction(async (tx) => {
    const canceled = await tx.query("UPDATE context_import_receipt SET state='canceled',updated_at=now() WHERE owner=$1 AND id=$2 AND state='inspecting'", [owner,receipt]);
    if (!canceled.rowCount) throw new BookError("CONTEXT_CHANGED", "These details have already been confirmed or removed.", 409);
    const { rows } = await tx.query<{ id: string }>("UPDATE context_import_file SET state='canceled',inspection=NULL,summary=NULL WHERE receipt=$1 AND owner=$2 RETURNING id", [receipt,owner]);
    await tx.query("UPDATE processing_task SET state='canceled',lease_token=NULL,lease_until=NULL WHERE kind='context_import' AND owner=$1 AND payload->>'receipt'=$2 AND state IN ('pending','running','blocked')", [owner,receipt]);
    return rows;
  });
  await Promise.all(files.map(({ id }) => clearFile(id)));
  return { canceled: true };
}

export async function readContextReceipt(owner: string, receipt: string,after?:string,includeChanges=true) {
  const { rows: [record] } = await pool.query<ReceiptState>("SELECT * FROM context_import_receipt WHERE owner=$1 AND id=$2", [owner,receipt]);
  if (!record) throw new BookError("CONTEXT_NOT_FOUND", "This import is unavailable.", 404);
  const files = await readFiles(pool, owner, receipt);
  const { rows: [outcomes] } = await pool.query<{ placed: number; moved: number; unplaced: number; books: number; checking: boolean }>(`SELECT
    count(DISTINCT asset) FILTER(WHERE project IS NOT DISTINCT FROM $2::uuid AND before_place IS NULL AND after_place IS NOT NULL)::int AS placed,
    count(DISTINCT asset) FILTER(WHERE project IS NOT DISTINCT FROM $2::uuid AND before_place IS NOT NULL AND after_place IS NOT NULL AND before_place<>after_place)::int AS moved,
    count(DISTINCT asset) FILTER(WHERE project IS NOT DISTINCT FROM $2::uuid AND before_place IS NOT NULL AND after_place IS NULL)::int AS unplaced,
    count(DISTINCT project) FILTER(WHERE before_place IS DISTINCT FROM after_place)::int AS books,
    (EXISTS(SELECT 1 FROM context_receipt_backfill WHERE receipt=$1)
      OR EXISTS(SELECT 1 FROM context_receipt_window rw JOIN place_resolution_window w ON w.id=rw.window_id WHERE rw.receipt=$1 AND w.completed_version<rw.requested_version)) AS checking
    FROM context_receipt_delta WHERE receipt=$1`, [receipt,record.consent?.scope==="book"?record.origin_project:null]);
  if(after&&outcomes.checking)throw new BookError("CONTEXT_CHANGED","Places are still updating. Open changes when the import finishes.",409);
  const cursor=after?.split(":");
  const { rows: changeRows } = includeChanges?await pool.query<{ asset: string; project: string | null; title:string|null;unused:boolean;attached:boolean;outcome: string }>(`SELECT d.asset,d.project,p.title,
    EXISTS(SELECT 1 FROM project_asset pa WHERE pa.project=d.project AND pa.asset=d.asset AND pa.owner=$2 AND pa.included) AS attached,
    NOT EXISTS(SELECT 1 FROM project_asset pa JOIN project b ON b.id=pa.project AND b.owner=$2 AND NOT b.library_import AND b.archived_at IS NULL
      WHERE pa.asset=d.asset AND pa.owner=$2 AND pa.included) AS unused,
    CASE WHEN d.before_place IS NULL THEN 'placed' WHEN d.after_place IS NULL THEN 'unplaced' ELSE 'moved' END AS outcome
    FROM context_receipt_delta d JOIN asset a ON a.id=d.asset AND a.owner=$2 AND a.deleted_at IS NULL
    LEFT JOIN project p ON p.id=d.project AND p.owner=$2 AND p.archived_at IS NULL
    WHERE d.receipt=$1 AND d.before_place IS DISTINCT FROM d.after_place AND (d.project IS NULL OR p.id IS NOT NULL)
      AND ($3::text IS NULL OR (coalesce(d.project::text,''),d.asset::text)>($3,$4::text))
    ORDER BY coalesce(d.project::text,''),d.asset::text LIMIT 81`, [receipt,owner,cursor?cursor[0]==="library"?"":cursor[0]:null,cursor?.[1]??null]):{rows:[]};
  const changes=changeRows.slice(0,80),lastChange=changes.at(-1);
  const nextChanges=!outcomes.checking&&changeRows.length>80&&lastChange?`${lastChange.project??"library"}:${lastChange.asset}`:null;
  const grantIds=record.result?.sources.flatMap(source=>source.sourceId?[source.sourceId]:[])??[];
  const {rows:[photo]}=await pool.query<{pending:boolean;batch:string|null;activeSources:string[]}>(`SELECT EXISTS(SELECT 1 FROM context_import_file f WHERE f.receipt=$1 AND f.photo_upload IS NOT NULL AND f.photo_handed_at IS NULL) AS pending,
    (SELECT b.id FROM import_batch b WHERE b.owner=$2 AND b.client_key=$1::uuid::text LIMIT 1) AS batch,
    ARRAY(SELECT c.id FROM context_import c WHERE c.owner=$2 AND c.id=ANY($3::uuid[]) AND c.state='active' ORDER BY c.id) AS "activeSources"`,[receipt,owner,grantIds]);
  return { id: record.id, project: record.origin_project, expectedFiles: record.expected_files, state: record.state, scope: record.consent?.scope ?? null,
    mixed:record.allow_photos,photos:files.reduce((sum,file)=>sum+(file.summary?.ignoredPhotos??0),0),addingPhotos:photo.pending,photoBatch:photo.batch,
    createdAt: record.created_at.toISOString(), confirmedAt: record.confirmed_at?.toISOString() ?? null,
    files: files.map(({ id,name,bytes,state,summary,photo_issue }) => ({ id,name,bytes:Number(bytes),state,summary,photoIssue:photo_issue })), products: previewProducts(files), inspection: inspectionKey(files),
    result: record.result, activeSources:photo.activeSources, ...outcomes, changes,nextChanges, credits: 0 };
}

export const contextHistoryPageSize=24;
export function contextHistoryPage(value:string|null|undefined){return Math.max(1,Math.min(10000,Number.parseInt(value??"1",10)||1));}

export async function listContextReceipts(owner: string, range?: {first:Date|null;last:Date|null}, offset=0, limit=contextHistoryPageSize) {
  const { rows } = await pool.query<{ id: string }>(`SELECT id FROM context_import_receipt WHERE owner=$1 AND state<>'canceled'
    AND ($2::timestamptz IS NULL OR created_at>=$2) AND ($3::timestamptz IS NULL OR created_at<$3) ORDER BY created_at DESC,id OFFSET $4 LIMIT $5`, [owner,range?.first??null,range?.last??null,offset,limit]);
  return Promise.all(rows.map(({ id }) => readContextReceipt(owner,id,undefined,false)));
}

function summarize(files: ContextFile[], ignoredPhotos: number, unsupported: number): Summary {
  const products = [...Map.groupBy(files, (file) => file.product)].map(([product,parts]) => {
    const observations = parts.flatMap(({ observations }) => observations);
    return { product,records:observations.length,skipped:parts.reduce((n,part)=>n+part.skipped,0),
      first:observations.flatMap(({start})=>start?[start.slice(0,10)]:[]).sort()[0]??null,
      last:observations.flatMap(({start,end})=>end||start?[(end??start)!.slice(0,10)]:[]).sort().at(-1)??null };
  });
  return { products,ignoredPhotos,unsupported };
}

async function inspectFile(task: IngestionTask, receipt: string, fileId: string, signal: AbortSignal) {
  const { rows: [file] } = await pool.query<{ owner:string;name:string;bytes:string;created_at:Date;allow_photos:boolean }>(`SELECT f.owner,f.name,f.bytes,f.created_at,r.allow_photos FROM context_import_file f JOIN context_import_receipt r ON r.id=f.receipt AND r.owner=f.owner
    WHERE f.id=$1 AND f.receipt=$2 AND f.state='transferring' AND r.state='inspecting'`, [fileId,receipt]);
  if (!file) return transaction((tx)=>finishIngestionTask(tx,task));
  const path = storagePath(`${staging}/${fileId}`);
  const size = await stat(path).then((value)=>value.size,(error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return 0;throw error});
  if (size !== Number(file.bytes)) {
    if (Date.now()-file.created_at.getTime()<uploadLifetimeMs) return releaseIngestionTask(task,30,false);
    await transaction(async(tx)=>{if(!await lockIngestionTask(tx,task))return;await tx.query("UPDATE context_import_file SET state='expired' WHERE id=$1 AND state='transferring'",[fileId]);await finishIngestionTask(tx,task)});
    await clearFile(fileId);return;
  }
  let parts: ContextFile[]=[];
  let ignoredPhotos=0,unsupported=0;
  const digest=await checksum(path);
  const inspect=async(product:ContextProduct,temporary:string,name:string,relative:string)=>{
    const fingerprint=await checksum(temporary);
    const parsed=await parseContextFile(product,temporary,name,contextHash([file.owner,product,relative]),signal);
    parts.push({...parsed,path:relative,fingerprint});
    if(parts.length>maxParts||parts.reduce((sum,part)=>sum+part.observations.length,0)>maxObservations)throw new InvalidPhotoArchive();
  };
  try {
    if(isPhotoArchive(file.name)){
      const catalog=await scanPhotoArchive(path,async(entry)=>{
        if(!entry.context)return;
        const temporary=storagePath(`${staging}/${randomUUID()}.context.part`);
        try{await entry.extract(temporary);await inspect(entry.context,temporary,entry.name,entry.relative)}
        catch(error){if(signal.aborted||error instanceof InvalidPhotoArchive)throw error;unsupported++}
        finally{await rm(temporary,{force:true})}
      },AbortSignal.any([signal,AbortSignal.timeout(10*60_000)]),undefined,true,file.name);
      ignoredPhotos=catalog.photos;unsupported+=catalog.skipped;
    }else{
      const product=standaloneContextProduct(file.name);if(product)await inspect(product,path,file.name,file.name);else unsupported++;
    }
  }catch(error){if(signal.aborted)throw error;parts=[];unsupported++}
  const summary=summarize(parts,ignoredPhotos,unsupported);
  const committed=await transaction(async(tx)=>{
    const valid=await tx.query(`SELECT 1 FROM context_import_receipt r JOIN app_profile a ON a.id=r.owner AND a.enabled
      WHERE r.id=$1 AND r.owner=$2 AND r.state='inspecting' AND NOT EXISTS(SELECT 1 FROM account_data_request q WHERE q.owner=r.owner AND q.kind='close' AND q.state='requested') FOR UPDATE OF r`,[receipt,file.owner]);
    if(!await lockIngestionTask(tx,task)||!(await tx.query("SELECT 1 FROM processing_task WHERE id=$1 AND lease_until>now()",[task.id])).rowCount)return false;
    if(valid.rowCount){
      await tx.query("UPDATE context_import_file SET state=$2,fingerprint=$3,inspection=$4,summary=$5 WHERE id=$1 AND state='transferring'",[fileId,parts.some(part=>part.observations.length)?'inspected':'unsupported',digest,JSON.stringify(parts),summary]);
      await tx.query("UPDATE context_import_receipt SET updated_at=now() WHERE id=$1",[receipt]);
    }
    await finishIngestionTask(tx,task);return true;
  });
  if(committed&&!(file.allow_photos&&ignoredPhotos>0))await clearFile(fileId);
}

async function activateReceipt(task:IngestionTask,receipt:string){
  await transaction(async(tx)=>{
    const {rows:[record]}=await tx.query<ReceiptState & {owner:string}>("SELECT * FROM context_import_receipt WHERE id=$1 AND state='confirmed' FOR UPDATE",[receipt]);
    if(!await lockIngestionTask(tx,task)||!(await tx.query("SELECT 1 FROM processing_task WHERE id=$1 AND lease_until>now()",[task.id])).rowCount)return;
    if(!record?.consent){await finishIngestionTask(tx,task);return}
    const consent=record.consent;
    // A rollback can pause new grants without reviving or modifying consent.
    if((await tx.query("SELECT 1 FROM service_setting WHERE key='context_grants_disabled' AND value='true'::jsonb")).rowCount){
      await tx.query("UPDATE processing_task SET state='pending',lease_token=NULL,lease_until=NULL,available_at=now()+interval '2 minutes',dispatched_at=NULL WHERE id=$1",[task.id]);return;
    }
    const project=consent.scope==='book'?record.origin_project:null;
    const {rows}=await tx.query<{inspection:ContextFile[]}>("SELECT inspection FROM context_import_file WHERE receipt=$1 AND owner=$2 AND state='inspected' ORDER BY id",[receipt,record.owner]);
    const files=rows.flatMap(row=>row.inspection??[]).filter(file=>consent.products.includes(file.product));
    if(files.reduce((n,part)=>n+part.observations.length,0)>maxObservations||consent.scope==='book'&&!project){
      await tx.query("UPDATE context_import_receipt SET state='failed',updated_at=now() WHERE id=$1",[receipt]);
    }else{
      const sources=await activateContextFiles(tx,record.owner,project,null,{scope:consent.scope,activity:consent.activity,receipt,confirmedAt:record.confirmed_at??undefined},files);
      await tx.query("UPDATE context_import_receipt SET state='active',result=$2,updated_at=now() WHERE id=$1",[receipt,{sources}]);
      if(consent.photos)await tx.query(`INSERT INTO processing_task(kind,input_key,payload,owner) VALUES('context_import',$1,jsonb_build_object('receipt',$2::uuid,'handoff',true),$3) ON CONFLICT DO NOTHING`,[`photos:${receipt}`,receipt,record.owner]);
    }
    await tx.query("UPDATE context_import_file SET inspection=NULL WHERE receipt=$1",[receipt]);
    await finishIngestionTask(tx,task);
  });
}

async function handoffPhotos(task:IngestionTask,receipt:string) {
  const {rows:[record]}=await pool.query<ReceiptState&{owner:string}>(`SELECT r.* FROM context_import_receipt r JOIN app_profile a ON a.id=r.owner AND a.enabled
    WHERE r.id=$1 AND r.state='active' AND r.consent->>'photos'='true' AND NOT EXISTS(SELECT 1 FROM account_data_request q WHERE q.owner=r.owner AND q.kind='close' AND q.state='requested')`,[receipt]);
  if(!record)return transaction(async tx=>{if(await lockIngestionTask(tx,task))await finishIngestionTask(tx,task)});
  const project=record.origin_project??record.photo_project??await libraryImport(record.owner);
  await pool.query("UPDATE context_import_receipt SET photo_project=$2 WHERE id=$1",[receipt,project]);
  const {rows:[expected]}=await pool.query<{n:number}>("SELECT count(*)::int AS n FROM context_import_file WHERE receipt=$1 AND photo_upload IS NOT NULL",[receipt]);
  const {rows:files}=await pool.query<{id:string;photo_upload:string;name:string;bytes:string;fingerprint:string}>(`SELECT id,photo_upload,name,bytes,fingerprint FROM context_import_file
    WHERE receipt=$1 AND photo_upload IS NOT NULL AND photo_handed_at IS NULL ORDER BY id`,[receipt]);
  const registered:typeof files=[];
  for(const file of files){
    if(!(await pool.query(`SELECT 1 FROM processing_task t JOIN app_profile a ON a.id=$3 AND a.enabled
      WHERE t.id=$1 AND t.lease_token=$2 AND t.lease_until>now() AND NOT EXISTS(SELECT 1 FROM account_data_request q WHERE q.owner=a.id AND q.kind='close' AND q.state='requested')`,
      [task.id,task.lease_token,record.owner])).rowCount)return;
    // A stable upload ID survives a restart between registration and handoff.
    try{
      if(!(await pool.query("SELECT 1 FROM upload_session WHERE id=$1 AND owner=$2 AND project=$3",[file.photo_upload,record.owner,project])).rowCount)
        await registerPhotoUpload({upload:file.photo_upload,project,owner:record.owner,batch:receipt,name:file.name,bytes:Number(file.bytes),device:true,
          expectedFiles:expected.n,review:true,bookIntent:record.book_intent??undefined});
      registered.push(file);
    }
    catch(error){
      if(!(error instanceof BookError)||error.status<400||error.status>=500)throw error;
      if(error.code==="TRANSFER_EXISTS"&&(await pool.query("SELECT 1 FROM upload_session WHERE id=$1 AND owner=$2 AND project=$3",[file.photo_upload,record.owner,project])).rowCount){registered.push(file);continue;}
      await pool.query("UPDATE context_import_file SET photo_issue=$2,photo_handed_at=now() WHERE id=$1 AND receipt=$3",[file.id,error.message,receipt]);
      await clearFile(file.id);continue;
    }
  }
  // Register every selected part and its declared count before the first
  // new part can enter photo preflight.
  for(const file of registered){
    const target=storagePath(`${staging}/${file.photo_upload}`);
    const temporary=randomUUID(),temp=storagePath(`${staging}/${temporary}`);
    let copied=false;
    const original=await pool.query("SELECT 1 FROM upload_session WHERE id=$1 AND owner=$2 AND state='transferring'",[file.photo_upload,record.owner]);
    if(original.rowCount){
      const size=await stat(target).then(value=>value.size,()=>0);
      if(size!==Number(file.bytes)||await checksum(target)!==file.fingerprint){
        await pool.query("INSERT INTO context_staging_cleanup(id,available_at) VALUES($1,now()+interval '1 hour')",[temporary]);
        await copyFile(storagePath(`${staging}/${file.id}`),temp);
        if((await stat(temp)).size!==Number(file.bytes)||await checksum(temp)!==file.fingerprint)throw new Error("Incomplete photo handoff");
        copied=true;
      }
    }
    const handed=await transaction(async tx=>{
      if(!await lockIngestionTask(tx,task)||!(await tx.query(`SELECT 1 FROM processing_task t JOIN app_profile a ON a.id=$2 AND a.enabled
        WHERE t.id=$1 AND t.lease_until>now() AND NOT EXISTS(SELECT 1 FROM account_data_request q WHERE q.owner=a.id AND q.kind='close' AND q.state='requested')`,[task.id,record.owner])).rowCount)return false;
      const {rows:[completion]}=await tx.query<{state:string}>("SELECT state FROM processing_task WHERE kind='complete' AND input_key=$1 FOR UPDATE",[file.photo_upload]);
      const {rows:[upload]}=await tx.query<{state:string}>("SELECT state FROM upload_session WHERE id=$1 AND owner=$2 FOR UPDATE",[file.photo_upload,record.owner]);
      if(!upload)return false;
      if(upload.state==="transferring"){
        if(copied&&completion?.state==="running")return false;
        if(copied)await rename(temp,target); // atomic visibility after checksum and length verification
        await tx.query("UPDATE processing_task SET available_at=now(),dispatched_at=NULL WHERE kind='complete' AND input_key=$1 AND state='pending'",[file.photo_upload]);
      }
      await tx.query("UPDATE context_import_file SET photo_handed_at=now() WHERE id=$1 AND receipt=$2",[file.id,receipt]);
      return true;
    });
    await rm(temp,{force:true});
    await pool.query("DELETE FROM context_staging_cleanup WHERE id=$1",[temporary]);
    if(!handed){await releaseIngestionTask(task,3,false);return;}
    await clearFile(file.id);
  }
  await transaction(async tx=>{if(await lockIngestionTask(tx,task))await finishIngestionTask(tx,task)});
}

export async function runContextImportTask(task:IngestionTask,signal:AbortSignal){
  const membership=z.object({owner:id,asset:id,project:id.nullable()}).safeParse(task.payload);
  if(membership.success){await runContextMembership(task,membership.data.owner,membership.data.asset,membership.data.project);return;}
  const payload=z.object({receipt:id,file:id.optional(),backfill:z.boolean().optional(),handoff:z.boolean().optional()}).parse(task.payload);
  if(payload.file)await inspectFile(task,payload.receipt,payload.file,signal);
  else if(payload.backfill)await runContextBackfill(task,payload.receipt);
  else if(payload.handoff)await handoffPhotos(task,payload.receipt);
  else try { await activateReceipt(task,payload.receipt); }
  catch(error){
    if(!(error instanceof BookError)||error.status!==409)throw error;
    await transaction(async tx=>{
      if(!await lockIngestionTask(tx,task))return;
      await tx.query("UPDATE context_import_receipt SET state='failed',updated_at=now() WHERE id=$1 AND state='confirmed'",[payload.receipt]);
      await tx.query("UPDATE context_import_file SET inspection=NULL WHERE receipt=$1",[payload.receipt]);
      await finishIngestionTask(tx,task);
    });
  }
}

export async function cleanContextImports(){
  const {rows}=await pool.query<{id:string}>(`UPDATE context_import_receipt r SET state='canceled',updated_at=now()
    WHERE state='inspecting' AND (created_at<now()-interval '1 day' OR EXISTS(SELECT 1 FROM account_data_request d WHERE d.owner=r.owner AND d.kind='close' AND d.state='requested')) RETURNING id`);
  if(rows.length)await pool.query("UPDATE context_import_file SET state='canceled',inspection=NULL,summary=NULL WHERE receipt=ANY($1::uuid[])",[rows.map(({id})=>id)]);
  const {rows:files}=await pool.query<{id:string}>(`SELECT f.id FROM context_import_file f JOIN context_import_receipt r ON r.id=f.receipt
    WHERE f.raw_purged_at IS NULL AND (f.state IN ('canceled','expired') OR f.state IN ('inspected','unsupported')
      AND (NOT r.allow_photos OR coalesce((f.summary->>'ignoredPhotos')::int,0)=0 OR r.state IN ('failed','canceled') OR r.state='active' AND (f.photo_upload IS NULL OR f.photo_handed_at IS NOT NULL)))
    AND f.created_at<now()-interval '1 hour' ORDER BY f.created_at LIMIT 100`);
  for(const {id} of files)await clearFile(id);
  const {rows:deleted}=await pool.query<{id:string}>("SELECT id FROM context_staging_cleanup WHERE available_at<now()-interval '1 hour' ORDER BY available_at LIMIT 100");
  for(const {id} of deleted){await clearFile(id);await pool.query("DELETE FROM context_staging_cleanup WHERE id=$1",[id]);}
}
