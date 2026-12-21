import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir} from "node:fs/promises";
import {chromium} from "playwright";
import {pool,transaction} from "@7book/db";
import {beginContextReceipt,contextHistoryPageSize,listContextReceipts} from "@7book/domain/account-context-import";
import {authenticate,origin} from "./wave31-fixture";

async function main(){
  assert.equal(new URL(process.env.DATABASE_URL!).pathname,"/seven_v2_e2e");
  const owner=randomUUID(),token=randomUUID(),folder=".local/v23-ui-evidence/receipt-history";
  await mkdir(folder,{recursive:true});
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-history',$1::uuid::text,'History fixture',true)",[owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[owner,"History fixture",owner+"@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,owner]);
    await tx.query("INSERT INTO service_setting(key,value) VALUES('v2_enabled_owners',jsonb_build_object($1::text,true)) ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value",[owner]);
  });
  const ids=Array.from({length:contextHistoryPageSize+2},()=>randomUUID());
  for(const request of ids)await beginContextReceipt(owner,{request,files:1}); // actual recoverable, unconfirmed imports
  const first=await listContextReceipts(owner,undefined,0,contextHistoryPageSize),older=await listContextReceipts(owner,undefined,contextHistoryPageSize,contextHistoryPageSize);
  assert.equal(first.length,contextHistoryPageSize);assert.equal(older.length,2);assert.deepEqual(new Set([...first,...older].map(item=>item.id)),new Set(ids));
  const browser=await chromium.launch();
  try{
    const context=await browser.newContext({baseURL:origin,viewport:{width:390,height:844},hasTouch:true});await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
    const page=await context.newPage();await page.goto("/reports?period=all");
    const reportPages=page.getByRole("navigation",{name:"Place detail report pages"});await reportPages.getByRole("link",{name:"Older imports"}).click();
    const link=page.locator(`a[href*="receipt=${older[0].id}"]`);await link.waitFor();await page.screenshot({path:`${folder}/older-reports.png`,fullPage:true});
    await link.click();await page.getByRole("button",{name:"Resume with original files",exact:true}).waitFor();
    await page.getByRole("link",{name:"Back to Reports",exact:true}).click();await page.waitForURL(url=>url.searchParams.get("imports")==="2"&&url.searchParams.get("period")==="all");await link.waitFor();
    await page.goto("/place-details");await page.getByRole("navigation",{name:"Place detail import pages"}).getByRole("link",{name:"Older imports"}).click();
    await page.locator(`a.context-source-row[href*="receipt=${older[0].id}"]`).waitFor();
    await page.screenshot({path:`${folder}/older-management.png`,fullPage:true});
    await context.tracing.stop({path:`${folder}/trace.zip`});await context.close();
  }finally{await browser.close();}
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1",[owner])).rows[0].n,0);
  console.log(JSON.stringify({owner,receipts:ids.length,older:older.length,reportReturn:true,managementHistory:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
