import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { authenticate, origin, seed } from "./wave31-fixture";

async function main() {
  const fixture=await seed();
  const evidence=".local/wave31-evidence/activity-cancellation";
  await mkdir(evidence,{recursive:true});
  const {rows:[{owner}]}=await pool.query<{owner:string}>("SELECT owner FROM project WHERE id=$1",[fixture.project]);
  const [quick,slow,other]=fixture.assets.slice(450,453);
  const batch=randomUUID();
  const keys=[quick,other,slow].map(asset=>"activity-pending:"+asset);
  await transaction(async tx=>{
    await tx.query("INSERT INTO import_batch(id,project,owner,client_key) VALUES ($1,$2,$3,$4)",[batch,fixture.project,owner,randomUUID()]);
    await tx.query(`INSERT INTO upload_session(id,owner,project,batch,name,bytes,state,asset,started_processing)
      SELECT gen_random_uuid(),a.owner,$2,$3,a.name,a.bytes,'uploaded',a.id,true FROM asset a WHERE a.id=ANY($1::uuid[])`,[[quick,slow],fixture.project,batch]);
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,created_at,available_at,accepted_generation)
      SELECT 'vision','activity-pending:'||id,jsonb_build_object('asset',id),now()-idx*interval '1 second',
      now()-(4-idx)*interval '20 minutes',1 FROM unnest($1::text[]) WITH ORDINALITY a(id,idx)`,[[quick,other,slow]]);
    await tx.query(`INSERT INTO processing_task(kind,input_key,payload,state,finished_at)
      SELECT kind,'activity-finished:'||kind||':'||id,jsonb_build_object('asset',id),'done',now()
      FROM unnest($1::text[]) a(id) CROSS JOIN unnest(ARRAY['vision','embedding']) t(kind)`,[fixture.assets.slice(460,466)]);
  });
  const browser=await chromium.launch();
  try {
    const context=await browser.newContext({baseURL:origin,viewport:{width:1440,height:900}});
    await authenticate(context,fixture.token);
    const page=await context.newPage();
    await page.goto("/projects/"+fixture.project+"?view=photos");
    await page.getByRole("button",{name:/^Activity/}).click();
    const activity=page.getByRole("complementary",{name:"Activity",exact:true});
    await activity.getByText(/^About /).first().waitFor();
    const estimates=(await activity.getByText(/^About /).allTextContents()).map(value=>Number(/About (\d+)/u.exec(value)?.[1]));
    assert.ok(estimates.length>=3&&estimates.every(Number.isFinite));
    assert.deepEqual(estimates,[...estimates].sort((a,b)=>a-b));
    const stop=activity.getByRole("button",{name:"Cancel processing for Coast photo 450.jpg",exact:true});
    assert.equal(await stop.innerText(),"");
    await activity.getByText("Manage uploads",{exact:true}).click();
    const cancelBatch=activity.getByRole("button",{name:/^Cancel entire upload containing /});
    assert.equal(await cancelBatch.count(),1);
    await cancelBatch.press("Enter");
    const confirm=activity.getByRole("group",{name:"Confirm upload cancellation"});
    await confirm.getByRole("button",{name:"Keep upload"}).press("Escape");
    assert.ok(await cancelBatch.evaluate(node=>document.activeElement===node));
    await page.setViewportSize({width:390,height:844});
    assert.ok(await activity.getByRole("button",{name:"Close activity"}).evaluate(node=>{
      const rect=node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    }));
    await page.screenshot({path:evidence+"/activity.png",animations:"disabled"});
    await stop.click();
    await activity.getByText("Cancellation requested.",{exact:true}).waitFor();
    await cancelBatch.click();
    await confirm.getByRole("button",{name:"Cancel upload",exact:true}).click();
    await confirm.waitFor({state:"hidden"});
    const {rows}=await pool.query<{asset:string;state:string}>(`SELECT payload->>'asset' AS asset,state FROM processing_task WHERE input_key=ANY($1::text[])`,[keys]);
    const states=new Map(rows.map(({asset,state})=>[asset,state]));
    assert.equal(states.get(quick),"canceled");
    assert.equal(states.get(slow),"canceled");
    assert.equal(states.get(other),"pending");
    console.log("Activity estimate, cancellation focus, single photo and batch scope passed.");
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
