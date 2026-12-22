import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { normalizeMetadata } from "@7book/clustering/metadata";
import { pool, transaction } from "@7book/db";
import { bookSettingsSchema, readBook, readBookSettingsPreview } from "@7book/domain/books";
import { canonicalPlace, changePhotoPlacement } from "@7book/domain/photo-placement";
import { createBookFromPhotos } from "@7book/domain/projects";

async function run() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_programme_editorial_scale");
  const visitCount=Number(process.argv[2]??100);
  assert.ok([100,1000].includes(visitCount));
  const owner=randomUUID();
  const fixtures=Array.from({length:visitCount*2},(_,index)=>{
    const id=randomUUID();
    const day=new Date(Date.UTC(2022,0,1+Math.floor(index/2))).toISOString().slice(0,10).replaceAll("-",":");
    const raw={"ExifIFD:DateTimeOriginal":day+` 10:0${index%2}:00`};
    return {id,sha:createHash("sha256").update(id).digest("hex"),raw,normalized:normalizeMetadata(raw)};
  });
  const place=await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'editorial-scale',$1::uuid::text,'Scale fixture',true)",[owner]);
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,width,height,state)
      SELECT id,$1,sha,'fixture/'||id::text,100,'Scale fixture',4000,3000,'ready'
      FROM jsonb_to_recordset($2::jsonb) AS f(id uuid,sha text)`,[owner,JSON.stringify(fixtures)]);
    await tx.query(`INSERT INTO asset_metadata(asset,extractor_version,raw,technical,normalized)
      SELECT id,2,raw,'{}',normalized FROM jsonb_to_recordset($1::jsonb) AS f(id uuid,raw jsonb,normalized jsonb)`,[JSON.stringify(fixtures)]);
    return canonicalPlace(tx,owner,{source:"manual",label:"Scale fixture park",kind:"private"});
  });
  for(let start=0;start<fixtures.length;start+=500) await changePhotoPlacement(owner,null,{
    op:"setPlace",assets:fixtures.slice(start,start+500).map(f=>f.id),place,request:randomUUID(),
  });
  const project=await createBookFromPhotos(owner,fixtures.map(f=>f.id),randomUUID());
  const book=(await readBook(owner,project))!;
  assert.equal(book.visits.length,visitCount);
  const settings=bookSettingsSchema.parse({...book.book,size:"21x21",map:false,include_closing:false,include_cover:true,length_mode:"recommended"});
  const request={revision:book.book.revision,settings};
  const times:number[]=[];
  let digest="";
  let peakRss=0;
  for (let sample=0;sample<(visitCount===100?6:2);sample++){
    const started=performance.now();
    const proposal=await readBookSettingsPreview(owner,project,request);
    const time=performance.now()-started;
    peakRss=Math.max(peakRss,process.memoryUsage().rss);
    times.push(time);
    assert.equal(proposal.blocked,false,proposal.issues.join(" "));
    assert.equal(proposal.length.visits,visitCount);
    const stable=proposal.proposalHash.split(".")[1];
    if(digest) assert.equal(stable,digest);
    digest=stable;
  }
  assert.equal((await readBook(owner,project))!.book.revision,book.book.revision,"All preview runs must be read-only");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM photo_assessment_usage WHERE owner=$1",[owner])).rows[0].n,0);
  const warm=times.slice(1).sort((a,b)=>a-b);
  console.log(JSON.stringify({visits:visitCount,assets:fixtures.length,coldMs:Math.round(times[0]),warmMs:warm.map(Math.round),
    warmP95Ms:Math.round(warm[Math.ceil(warm.length*.95)-1]),peakRssMiB:Math.round(peakRss/1024/1024),
    coverage:true,noWrites:true,assessmentUsage:0,syntheticGeometry:true}));
}
run().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());
