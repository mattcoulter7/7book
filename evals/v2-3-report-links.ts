import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdir,readFile} from "node:fs/promises";
import {chromium} from "playwright";
import {pool} from "@7book/db";
import {authenticate,checkScreenAccessibility,origin} from "./wave31-fixture";

async function main(){
  assert.ok(["/seven_v23_e2e","/seven_v2_e2e"].includes(new URL(process.env.DATABASE_URL!).pathname),"Use an isolated fixture database");
  const fixture=JSON.parse(await readFile(".local/v23-ingestion-evidence/result.json","utf8"));
  const token=randomUUID(),folder=".local/v23-ui-evidence/report-links";
  await pool.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',[randomUUID(),token,fixture.owner]);
  const browser=await chromium.launch();
  try{
    for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
      const context=await browser.newContext({baseURL:origin,viewport,hasTouch:viewport.width===390});
      await authenticate(context,token);await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      const page=await context.newPage();page.setDefaultTimeout(90_000);
      const path=`${folder}/${viewport.width}`;await mkdir(path,{recursive:true});
      await page.goto("/reports?period=all");
      const receipt=page.locator(`a[href*="receipt=${fixture.second}"]`);
      await receipt.waitFor();assert.match(await receipt.locator("..").innerText(),/0 credits/u);
      const first=page.locator(`a[href*="receipt=${fixture.first}"]`);assert.match(await first.locator("..").innerText(),/0 credits/u);
      await receipt.getByText("Removed",{exact:true}).waitFor();await first.getByText("Saved details",{exact:true}).waitFor();
      assert.ok(await page.locator(`a[href*="/exports/${fixture.prior}/book.pdf"]`).count());
      await receipt.scrollIntoViewIfNeeded();await page.screenshot({path:`${path}/reports.png`});
      await checkScreenAccessibility(page,`${path}/reports-axe.json`);
      await receipt.click();await page.getByRole("heading",{name:"Timeline removed",exact:true}).waitFor();
      const back=page.getByRole("link",{name:"Back to Reports",exact:true});
      const anchor=`#context-receipt-${fixture.second}`;
      assert.equal(await back.getAttribute("href"),`/reports?period=all${anchor}`);await back.click();
      await page.waitForURL(url=>url.pathname==="/reports"&&url.searchParams.get("period")==="all"&&url.hash===anchor);
      assert.equal(new URL(page.url()).searchParams.get("period"),"all");await receipt.waitFor();
      await first.click();await page.getByRole("heading",{name:"Calendar saved",exact:true}).waitFor();
      const firstAnchor=`#context-receipt-${fixture.first}`;
      assert.equal(await back.getAttribute("href"),`/reports?period=all${firstAnchor}`);await back.click();
      await page.waitForURL(url=>url.pathname==="/reports"&&url.searchParams.get("period")==="all"&&url.hash===firstAnchor);
      await context.tracing.stop({path:`${path}/trace.zip`});await context.close();
    }
    console.log(JSON.stringify({owner:fixture.owner,zeroCreditReceipts:2,periodRestored:true,earlierDownload:true}));
  }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
