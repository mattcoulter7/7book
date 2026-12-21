import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { storagePath } from "@7book/storage";
import { readBook } from "@7book/domain/books";
import { readMigrationReview } from "@7book/domain/place-day-conversion";
import { authenticate, origin } from "./wave31-fixture";

// This suite runs after the real historical upgrade fixture has been migrated.
// The fixture is an isolated copy and must still require review.
async function main() {
  const database = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  assert.ok(["seven_programme_upgrade_browser","seven_latest_upgrade_browser"].includes(database));
  const { rows: [history] } = await pool.query<{ project: string; owner: string; viewer: string; archived_project: string }>(
    `SELECT h.project,p.owner,s.viewer,h.archived_project FROM project_history h
      JOIN project p ON p.id=h.project JOIN project_share s ON s.project=p.id
      WHERE h.review_required AND s.role='edit' ORDER BY p.created_at LIMIT 1`);
  assert.ok(history, "The upgraded fixture must retain the original share and require owner review.");
  const review = await readMigrationReview(history.owner, history.project);
  assert.ok(review?.reviewRequired);
  assert.ok(review.originalMemories.length > 0);
  const {rows:[frozen]} = await pool.query<{id:string;artifact:{key:string}}>(
    "SELECT id,artifact FROM export_job WHERE project=$1 AND state='done' AND artifact IS NOT NULL ORDER BY created_at DESC LIMIT 1",[history.project]);
  assert.ok(frozen, "Historical upgrade fixture must contain a retained real export.");
  const frozenBytes = await readFile(storagePath(frozen.artifact.key+"/book.pdf"));
  assert.equal(frozenBytes.subarray(0,5).toString(),"%PDF-");
  const digest = createHash("sha256").update(frozenBytes).digest("hex");
  const downloadPath = `/api/projects/${history.project}/exports/${frozen.id}/book.pdf`;
  const stranger = randomUUID();
  const roles = [{ name: "owner", id: history.owner }, { name: "shared editor awaiting review", id: history.viewer }, { name: "empty unrelated owner", id: stranger }];
  const tokens = await transaction(async tx => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded) VALUES ($1::uuid,'latest-workspace',$1::uuid::text,'Empty fixture',true)",[stranger]);
    const result = new Map<string,string>();
    for (const role of roles) {
      const token = randomUUID();
      await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now()) ON CONFLICT DO NOTHING',
        [role.id,role.name,`${role.id}@example.test`]);
      await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$3,now()+interval \'2 hours\',now(),now())',
        [randomUUID(),token,role.id]);
      result.set(role.id,token);
    }
    return result;
  });
  const evidence = process.env.LATEST_WORKSPACE_EVIDENCE ?? ".local/latest-only-workspace";
  await mkdir(evidence,{ recursive: true });
  const results = [];
  const browser = await chromium.launch();
  try {
    for (const role of roles) {
      for (const viewport of [{width:1440,height:900},{width:390,height:844}]) {
        const context = await browser.newContext({ baseURL: origin, viewport, hasTouch: viewport.width === 390, reducedMotion: "reduce" });
        await authenticate(context,tokens.get(role.id)!);
        await context.tracing.start({ screenshots: true, snapshots: true });
        try {
          const page = await context.newPage();
          const projectPath = `/projects/${history.project}?view=book`;
          await page.goto(role.id === stranger ? "/photos" : projectPath);
          const nav = page.getByRole("navigation",{name:"Workspace",exact:true});
          assert.deepEqual((await nav.getByRole("link").allTextContents()).map(label => label.trim()), ["My books","All photos","Your places","Reports"]);
          assert.equal(await page.locator("header.site-header").count(),1);
          await page.getByRole("button",{name:/Account menu for .+/}).waitFor();
          if (role.id === history.owner) {
            const {rows:[beforeUpload]} = await pool.query<{total:number}>("SELECT count(*)::int AS total FROM project WHERE owner=$1 AND library_import",[history.owner]);
            const panel = page.getByRole("region",{name:"Book update review"});
            await panel.getByRole("heading",{name:"Review your updated book"}).waitFor();
            const proof = page.locator(".book-spread");
            await proof.waitFor();
            const bounds = await proof.boundingBox();
            const reviewBounds = await panel.boundingBox();
            await page.screenshot({path:`${evidence}/${role.id}-${viewport.width}-pending-proof.png`});
            assert.ok(bounds && reviewBounds && reviewBounds.y >= bounds.y + bounds.height,
              "Migration acknowledgement must follow the actual proof.");
            if (viewport.width === 390) assert.ok(bounds && bounds.y < viewport.height,
              "The updated proof must be visible on first entry at phone width.");
            await page.goto(`/projects/${history.project}?view=photos`);
            await page.getByRole("link",{name:"Review pages",exact:true}).waitFor();
            assert.equal(await page.getByRole("button",{name:"Keep this updated book",exact:true}).count(),0);
            await page.getByRole("link",{name:"Review pages",exact:true}).click();
            await panel.getByRole("heading",{name:"Review your updated book"}).waitFor();
            await panel.getByText("Previous memory titles and notes").click();
            for (const memory of review.originalMemories) await panel.getByRole("heading",{name:memory.title,exact:true}).waitFor();
            await page.locator(".proof-primary").getByRole("button").click();
            await panel.waitFor({state:"hidden"});
            const newExport = page.getByRole("button",{name:"Export book",exact:true});
            if (await newExport.count()) assert.ok(await newExport.isDisabled());
            const warning = page.getByText(/images? below 300 PPI after cropping/);
            await warning.click();
            const replacement = page.getByText("Upload a higher-resolution version",{exact:true}).first();
            await replacement.click();
            await page.getByLabel("Upload a higher-resolution version").first().waitFor();
            const {rows:[afterUpload]} = await pool.query<{total:number}>("SELECT count(*)::int AS total FROM project WHERE owner=$1 AND library_import",[history.owner]);
            assert.equal(afterUpload.total,beforeUpload.total,"Opening the print warning does not start an upload or create a library.");
            const book = await readBook(history.owner,history.project);
            assert.ok(book);
            const attempt = await page.request.post(`/api/projects/${history.project}/workspace`,{ headers:{origin}, data:{
              type:"book",input:{op:"export",revision:book.book.revision,request:randomUUID(),manualReview:true,acceptResolution:true,
                expectedCover:book.cover?.id??null,expectedPreview:book.previewHash}
            }});
            assert.equal(attempt.status(),409,"A migrated draft cannot produce a new export without review.");
            const download = await page.request.get(downloadPath);
            assert.equal(download.status(),200,"The original owner can still retrieve their frozen export.");
            assert.equal(createHash("sha256").update(await download.body()).digest("hex"),digest);
            await page.getByRole("link",{name:"Review your updated book",exact:true}).click();
            const reviewHeading = panel.getByRole("heading",{name:"Review your updated book"});
            await reviewHeading.waitFor();
            await page.waitForFunction(() => document.activeElement?.id === "book-update-heading");
            assert.equal(new URL(page.url()).searchParams.has("download"),false);
            assert.equal(new URL(page.url()).hash,"#book-update-review");
            await page.screenshot({path:`${evidence}/${role.id}-${viewport.width}-review-focus.png`});
            const stale = await page.request.post(`/api/projects/${history.project}/workspace`,{ headers:{origin}, data:{type:"reviewMigration", revision:review.revision, reportHash:"0".repeat(64)} });
            assert.equal(stale.status(),409,"A stale report cannot acknowledge the migration.");
          } else if (role.id === history.viewer) {
            await page.getByText("Shared with you. The owner is reviewing an update.",{exact:true}).waitFor();
            assert.equal(await page.getByRole("region",{name:"Book update review"}).count(),0);
            assert.equal(await page.getByRole("button",{name:"Export book",exact:true}).count(),0);
            const attempted = await page.request.post(`/api/projects/${history.project}/workspace`,{ headers:{origin}, data:{type:"reviewMigration",revision:review.revision,reportHash:review.reportHash} });
            assert.equal(attempted.status(),404);
            const prepare = await page.request.post(`/api/projects/${history.project}/workspace`,{ headers:{origin}, data:{type:"preparePrintReplacement"} });
            assert.equal(prepare.status(),404);
            assert.equal((await page.request.get(downloadPath)).status(),404,"An invitation does not grant access to the owner's export files.");
          } else {
            await page.getByRole("heading",{name:"All photos",exact:true}).waitFor();
            await page.getByRole("link",{name:"Add place details",exact:true}).click();
            await page.getByRole("heading",{name:"Add place details",exact:true}).waitFor();
            await page.getByRole("button",{name:"Choose files",exact:true}).waitFor();
            assert.equal((await page.request.get(`/api/projects/${history.project}/workspace?status=1`)).status(),404);
            assert.equal((await page.request.get(downloadPath)).status(),404);
            assert.equal((await page.request.get(`/api/projects/${history.archived_project}/workspace?status=1`)).status(),404);
          }
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({ path:`${evidence}/${role.id}-${viewport.width}-viewport.png` });
          await page.evaluate(() => window.scrollTo({top:0,behavior:"instant"}));
          await page.screenshot({ path:`${evidence}/${role.id}-${viewport.width}.png`,fullPage:true });
          await page.addScriptTag({path:process.env.WAVE31_AXE_SOURCE??".local/wave31-axe/package/axe.min.js"});
          const accessibility = await page.evaluate(async () => (await (window as any).axe.run()).violations.map((violation:any)=>({id:violation.id,nodes:violation.nodes.map((node:any)=>node.target)})));
          assert.deepEqual(accessibility,[],`${role.name} at ${viewport.width} accessibility`);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth+1),false);
          results.push({ role:role.name,viewport,result:"pass",accessibility,screenshot:`${role.id}-${viewport.width}.png`,trace:`${role.id}-${viewport.width}.zip` });
        } finally {
          await context.tracing.stop({path:`${evidence}/${role.id}-${viewport.width}.zip`});
          await context.close();
        }
      }
    }
  } finally { await browser.close(); await writeFile(`${evidence}/results.json`,JSON.stringify(results,null,2)); }
  assert.ok((await readMigrationReview(history.owner,history.project))?.reviewRequired,"Tests cannot acknowledge the source without its owner's current intent.");
  console.log(JSON.stringify({cases:results.length}));
}
main().catch(error => {console.error(error); process.exitCode=1;}).finally(() => pool.end());
