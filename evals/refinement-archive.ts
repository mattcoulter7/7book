import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {dirname,resolve} from "node:path";
import {pool,transaction} from "@7book/db";
import {lock} from "@7book/ai";
import {storagePath,storageRoot} from "@7book/storage";
import {libraryImport} from "@7book/domain/account-gallery";
import {changePhotoPlacement} from "@7book/domain/photo-placement";
import {createProject,archiveProject} from "@7book/domain/projects";
import {readBook} from "@7book/domain/books";
import {trashLibraryPhotos} from "@7book/domain/asset-lifecycle";
import {photoRemovalImpact} from "@7book/domain/photo-removal";

type ArchiveAsset={id:string;original:string;hash:string};
type ArchiveFixture={width:number;account:{id:string;token:string;name:string};book:string;title:string;assets:ArchiveAsset[];validGroup:string;staleGroup:string;archivedBatch:string;partialBatch:string};

async function main(){
const root=process.cwd();
const folder=resolve(root,process.env.REFINEMENT_EVIDENCE_ROOT??".local/programme-evidence/stage1");
const url=new URL(process.env.DATABASE_URL!);
assert.equal(url.pathname,"/seven_stage1_matched","Use the dedicated synthetic archive review database.");
assert.ok(process.env.STORAGE_ROOT,"Use the isolated fixture blob storage.");
assert.equal(storageRoot,resolve(process.env.STORAGE_ROOT));
assert.ok(process.env.IMAGE_SERVICE_URL,"Use the isolated current image service.");
const imageOrigin=new URL(process.env.IMAGE_SERVICE_URL);
assert.ok(process.env.SEVEN_DEPLOYMENT_MODE!=="hosted","Archive fixtures must not use hosted billing.");
const matched=JSON.parse(await readFile(resolve(folder,"matched-fixture.json"),"utf8")) as {owner:string;photos:{id:string;name:string;width:number;height:number}[]};
const entries:ArchiveFixture[]=[];
const hash=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
try {
for(const width of [320,390,1440]){
  const account={id:randomUUID(),token:randomUUID(),name:`Archive review ${width}`};
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone,verified_email) VALUES($1::uuid,'archive-review',$1::uuid::text,$2,true,'Australia/Melbourne',$3)",[account.id,account.name,account.id+"@example.test"]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[account.id,account.name,account.id+"@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'24 hours\',now(),now())',[randomUUID(),account.token,account.id]);
  });
  const assets:ArchiveAsset[]=[];
  for(const photo of matched.photos.slice(0,4)){
    const id=randomUUID(),bytes=await readFile(storagePath(`fixtures/${matched.owner}/${photo.id}.jpg`));
    const original=`fixtures/${account.id}/${id}.jpg`;
    await mkdir(dirname(storagePath(original)),{recursive:true});await writeFile(storagePath(original),bytes);
    const prefix=`derivatives/${account.id}/${id}/v${lock.preprocessingVersion}`;
    const response=await fetch(new URL("/process",imageOrigin),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({original,prefix,operation:"prepare"}),signal:AbortSignal.timeout(90_000)});
    assert.ok(response.ok,`Current isolated image service prepare HTTP ${response.status}`);
    const prepared=await response.json() as {derivatives:Record<string,{key:string;width:number;height:number;checksum:string}>};
    await transaction(async tx=>{
      await tx.query("INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,mime,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'image/jpeg','ready')",[id,account.id,hash(bytes),original,bytes.length,`${photo.name}.jpg`,photo.width,photo.height]);
      for(const purpose of ["thumb","preview","analysis"]){
        const derivative=prepared.derivatives[purpose];assert.equal(hash(await readFile(storagePath(derivative.key))),derivative.checksum);
        await tx.query("INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum) VALUES($1,$2,$3,$4,$5,$6,$7)",[id,purpose,lock.preprocessingVersion,derivative.key,derivative.width,derivative.height,derivative.checksum]);
      }
    });
    assets.push({id,original,hash:hash(bytes)});
  }
  const sourceBatch=randomUUID(),archivedBatch=randomUUID(),partialBatch=randomUUID();
  const library=await libraryImport(account.id),title=`Archive fixture book ${width}`;
  await transaction(async tx=>{
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES($1::uuid,$2,$3,$1::uuid::text,now())",[sourceBatch,library,account.id]);
    await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'','Archive proof.jpg',$2)",[sourceBatch,assets[0].id]);
  });
  await changePhotoPlacement(account.id,null,{op:"correctCapture",day:"2026-10-04",capture:"2026-10-04T10:00:00+11:00",request:randomUUID(),assets:[assets[0].id]});
  await changePhotoPlacement(account.id,null,{op:"namePlace",place:{label:"Archive park"},request:randomUUID(),assets:[assets[0].id]});
  const book=await createProject(account.id,{title,batches:[sourceBatch],requestKey:randomUUID()});
  const before=await readBook(account.id,book);assert.ok(before);assert.ok(before.scene.pages.length>0);
  assert.ok(await archiveProject(account.id,book,true));
  await transaction(async tx=>{
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,closed_at) VALUES($1::uuid,$2,$3,$1::uuid::text,now())",[archivedBatch,book,account.id]);
    await tx.query("INSERT INTO imported_photo_name(batch,directory,filename,asset) VALUES($1,'','Archived upload.jpg',$2)",[archivedBatch,assets[0].id]);
    await tx.query("INSERT INTO import_approval(batch,quote,review_key) VALUES($1,$2,'historical')",[archivedBatch,{files:1,fileNames:["Archived upload.jpg"],photos:1,toProcess:0,paused:0,duplicates:1,model:null,rate:null,tokens:null,credits:0,cost:null}]);
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key,expected_files,registered_files,received_files) VALUES($1::uuid,$2,$3,$1::uuid::text,2,1,1)",[partialBatch,book,account.id]);
  });
  const valid=assets.slice(1,3).map(asset=>asset.id),stale=[assets[3].id];
  const restoredGroup=await trashLibraryPhotos(account.id,valid,(await photoRemovalImpact(account.id,valid)).key);
  const staleGroup=await trashLibraryPhotos(account.id,stale,(await photoRemovalImpact(account.id,stale)).key);
  entries.push({width,account,book,title,assets,validGroup:restoredGroup.change,staleGroup:staleGroup.change,archivedBatch,partialBatch});
  await writeFile(resolve(folder,"archive-review-fixture.json"),JSON.stringify(entries,null,2));
  console.log(`Archive ${width} isolated fixture: actual original/derivative hashes, eligible book, two removal receipts, archived import receipts prepared`);
}
}finally{await pool.end();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
