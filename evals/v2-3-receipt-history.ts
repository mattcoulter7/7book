import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {pool,transaction} from "@7book/db";
import {beginContextReceipt,contextHistoryPageSize,listContextReceipts} from "@7book/domain/account-context-import";
import {authenticate,checkScreenAccessibility,origin} from "./wave31-fixture";

async function historyFixture(){
  const owner=randomUUID(),token=randomUUID();
  await transaction(async tx=>{
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES($1::uuid,'v23-history',$1::uuid::text,'History fixture',true)",[owner]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())',[owner,"History fixture",owner+"@example.test"]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,owner]);

  });
  const ids=Array.from({length:contextHistoryPageSize+2},()=>randomUUID());
  for(const request of ids)await beginContextReceipt(owner,{request,files:1}); // actual recoverable, unconfirmed imports
  await pool.query("UPDATE context_import_receipt SET created_at='2025-02-02T02:00:00Z' WHERE owner=$1",[owner]);
  const first=await listContextReceipts(owner,undefined,0,contextHistoryPageSize),older=await listContextReceipts(owner,undefined,contextHistoryPageSize,contextHistoryPageSize);
  assert.equal(first.length,contextHistoryPageSize);assert.equal(older.length,2);assert.deepEqual(new Set([...first,...older].map(item=>item.id)),new Set(ids));
  return {owner,token,ids,first,older};
}

async function main(){
  assert.ok(["/seven_v2_e2e","/seven_stage1_matched"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use the isolated fixture database");
  const folder=".local/v23-ui-evidence/receipt-history";
  await mkdir(folder,{recursive:true});
  const browser=await chromium.launch();
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
    const {owner,token,ids,first,older}=await historyFixture();
    const evidence=`${folder}/${viewport.width}`;await mkdir(evidence,{recursive:true});
    const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390});await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
    const page=await context.newPage();await page.goto("/reports?period=custom&from=2025-02-01&through=2025-02-03&uploads=2&downloads=2");
    const reportPages=page.getByRole("navigation",{name:"Place detail report pages"});await reportPages.getByRole("link",{name:"Older imports"}).click();
    const link=page.locator(`a[href*="receipt=${older[0].id}"]`);await link.waitFor();await link.scrollIntoViewIfNeeded();
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});
    assert.ok(await link.isVisible());assert.equal(new URL(page.url()).searchParams.get("imports"),"2");
    assert.notEqual(await link.innerText(),await page.locator(`a[href*="receipt=${older[1].id}"]`).innerText(),"Same-minute sources need an identifying detail");
    assert.ok(await reportPages.getByText("Page 2",{exact:true}).isVisible());
    assert.ok(await page.locator("#report-context-history").getByText("1 Feb 2025 – 3 Feb 2025",{exact:true}).isVisible());
    await page.screenshot({path:`${evidence}/older-reports.png`});await page.screenshot({path:`${evidence}/older-reports-full.png`,fullPage:true});
    await checkScreenAccessibility(page,`${evidence}/older-reports-axe.json`);
    await link.click();await page.getByRole("button",{name:"Resume with original files",exact:true}).waitFor();
    await page.reload();await page.getByRole("button",{name:"Resume with original files",exact:true}).waitFor();
    await page.getByRole("link",{name:"Back to Reports",exact:true}).click();await page.waitForURL(url=>url.searchParams.get("imports")==="2"&&url.searchParams.get("period")==="custom"&&url.hash===`#context-receipt-${older[0].id}`);await link.waitFor();
    await page.waitForFunction(id=>{const row=document.getElementById(`context-receipt-${id}`);if(!row)return false;const rect=row.getBoundingClientRect(),header=document.querySelector(".site-header")?.getBoundingClientRect();return rect.top>=(header?.bottom??0)-1&&rect.bottom<=innerHeight+1;},older[0].id);
    const returned=new URL(page.url()).searchParams;assert.equal(returned.get("from"),"2025-02-01");assert.equal(returned.get("through"),"2025-02-03");assert.equal(returned.get("uploads"),"2");assert.equal(returned.get("downloads"),"2");
    await reportPages.getByRole("link",{name:"Newer imports"}).click();await page.locator(`a[href*="receipt=${first[0].id}"]`).waitFor();
    await page.goto("/place-details");await page.getByRole("navigation",{name:"Place detail import pages"}).getByRole("link",{name:"Older imports"}).click();
    const managementLink=page.locator(`a.context-source-row[href*="receipt=${older[0].id}"]`);await managementLink.waitFor();await managementLink.scrollIntoViewIfNeeded();
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});
    assert.equal(new URL(page.url()).searchParams.get("imports"),"2");
    assert.notEqual(await managementLink.innerText(),await page.locator(`a.context-source-row[href*="receipt=${older[1].id}"]`).innerText(),"Indistinguishable imports need a visible identifying detail");
    await page.screenshot({path:`${evidence}/older-management.png`});await page.screenshot({path:`${evidence}/older-management-full.png`,fullPage:true});
    await checkScreenAccessibility(page,`${evidence}/older-management-axe.json`);
    await page.locator(`a.context-source-row[href*="receipt=${older[0].id}"]`).click();await page.getByRole("button",{name:"Resume with original files",exact:true}).waitFor();
    await page.getByRole("link",{name:"Back to imports",exact:true}).click();await page.waitForURL(url=>url.searchParams.get("imports")==="2"&&!url.searchParams.has("receipt"));
    await page.locator(`a.context-source-row[href*="receipt=${older[0].id}"]`).waitFor();
    await page.waitForFunction(id=>(document.activeElement as HTMLElement|null)?.dataset.contextReceipt===id,older[0].id);
    await managementLink.click();await page.getByRole("button",{name:"Resume with original files",exact:true}).waitFor();
    await page.goBack();await page.waitForURL(url=>url.searchParams.get("imports")==="2"&&!url.searchParams.has("receipt"));
    await page.waitForFunction(id=>(document.activeElement as HTMLElement|null)?.dataset.contextReceipt===id,older[0].id);
    await managementLink.click();await page.getByRole("button",{name:"Resume with original files",exact:true}).waitFor();
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    await page.waitForURL(url=>url.searchParams.get("imports")==="2"&&!url.searchParams.has("receipt"));
    await managementLink.waitFor({state:"detached"});
    await page.locator(`a.context-source-row[href*="receipt=${older[1].id}"]`).waitFor();
    assert.equal((await pool.query("SELECT state FROM context_import_receipt WHERE owner=$1 AND id=$2",[owner,older[0].id])).rows[0].state,"canceled");
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM credit_entry WHERE owner=$1",[owner])).rows[0].n,0);
    await page.screenshot({path:`${evidence}/older-management-after-cancel.png`});
    await checkScreenAccessibility(page,`${evidence}/older-management-after-cancel-axe.json`);
    await page.getByRole("navigation",{name:"Place detail import pages"}).getByRole("link",{name:"Newer imports"}).click();
    await page.locator(`a.context-source-row[href*="receipt=${first[0].id}"]`).waitFor();
    const previousSetting=(await pool.query("SELECT value FROM service_setting WHERE key='context_grants_disabled'")).rows[0];
    try{
      await pool.query("INSERT INTO service_setting(key,value) VALUES('context_grants_disabled','true'::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value");
      await page.goto("/place-details?manage=1&imports=2");
      await page.locator(`a.context-source-row[href*="receipt=${older[1].id}"]`).waitFor();
      assert.equal(await page.getByRole("button",{name:"Add place details",exact:true}).count(),0);
      assert.ok(await page.getByText("Adding new details is paused. You can still view and remove saved details.",{exact:true}).isVisible());
      await page.screenshot({path:`${evidence}/older-management-paused.png`});
      await checkScreenAccessibility(page,`${evidence}/older-management-paused-axe.json`);
    }finally{
      if(previousSetting)await pool.query("UPDATE service_setting SET value=$1::jsonb WHERE key='context_grants_disabled'",[JSON.stringify(previousSetting.value)]);
      else await pool.query("DELETE FROM service_setting WHERE key='context_grants_disabled'");
    }
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM project WHERE owner=$1",[owner])).rows[0].n,0);
    await writeFile(`${evidence}/result.json`,JSON.stringify({revision:process.env.GITHUB_SHA??process.env.STAGE1_COMMIT,viewport,receipts:ids.length,olderReceipts:older.map(item=>item.id),reportReturn:true,managementReturn:true,reportPeriod:"custom",managementNewer:true,canceled:true,pausedManagement:true}));
    await context.tracing.stop({path:`${evidence}/trace.zip`});await context.close();
    }
  }finally{await browser.close();}
  console.log(JSON.stringify({receiptsPerViewport:contextHistoryPageSize+2,older:2,reportReturn:true,managementHistory:true,canceled:true,pausedManagement:true}));
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
