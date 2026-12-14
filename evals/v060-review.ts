import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { pool, transaction } from "@7book/db";
import { rubric, editorialVersion } from "@7book/ai/editorial";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/v060-evidence";
const workspace = (project: string) => `${origin}/api/projects/${project}/workspace`;

async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
  await page.screenshot({ path: `${evidence}/${name}.png`, animations: "disabled" });
}

async function main() {
  await mkdir(evidence, { recursive: true });
  const fixture = await seed();
  const [firstMemory, secondMemory] = fixture.memories;
  const [first, next, couple, standout] = [fixture.assets[6], fixture.assets[7], fixture.assets[24], fixture.assets[0]];
  const recipient = randomUUID();
  const recipientName = "Taylor Sample " + recipient.slice(0, 4);
  await transaction(async (tx) => {
    const { rows: [{ owner }] } = await tx.query("SELECT owner FROM project WHERE id=$1", [fixture.project]);
    const trip = randomUUID();
    await tx.query("INSERT INTO memory_trip(id,project,title,source) VALUES ($1,$2,'Coast weekend','time')", [trip, fixture.project]);
    await tx.query("UPDATE memory SET trip=$1 WHERE id=ANY($2::uuid[])", [trip, [firstMemory, secondMemory]]);
    await tx.query("UPDATE project_asset SET included=false WHERE project=$1 AND NOT (asset=ANY($2::uuid[]))",
      [fixture.project, fixture.assets.slice(0, 45)]);
    await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email)
      VALUES ($1::uuid,'v060-fixture',$1::text,$3,true,$2)`, [recipient, recipient + "@example.test", recipientName]);
    for (const [asset, people, score] of [[first, ["Matt Sample"], 92], [next, ["Matt Sample"], 87],
      [couple, ["Matt Sample", "Taylor Sample"], 89], [standout, [], 97]] as const) {
      const checksum = createHash("sha256").update(asset).digest("hex");
      await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',preprocess_version,storage_key,width,height,$2 FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, checksum]);
      await tx.query(`UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset=$1`, [asset, {
        "7book:Sidecars": { fixture: { source: "Google Photos", people } },
      }]);
      await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES ($1,$2,$3,$4,$5,0)`,
      [asset, rubric, editorialVersion, checksum, { score, tags: ["kayak", "coast"], shotType: asset === first ? "wide" : "detail",
        rotation: asset === first ? { evidence: "The horizon and lettering appear sideways.", confidence: .97, turn: 90 } : null }]);
    }
    await tx.query(`INSERT INTO google_calendar_connection(owner,refresh_secret) VALUES ($1,'fixture')`, [owner]);
    await tx.query(`INSERT INTO google_calendar_photo_place(asset,owner,connection,state,name,latitude,longitude)
      SELECT $2,$1,id,'matched','Coastal Coffee',-38.312,144.93 FROM google_calendar_connection WHERE owner=$1`, [owner, first]);
    await tx.query(`UPDATE asset SET width=650,height=450 WHERE id=$1`, [first]);
  });
  const path = `${origin}/projects/${fixture.project}`;
  const reviewPath = path + "?view=review";
  const browser = await chromium.launch();
  try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await Promise.all([authenticate(desktop, fixture.token), authenticate(mobile, fixture.token)]);
    const page = await desktop.newPage();
    const phone = await mobile.newPage();
    page.setDefaultTimeout(15000);
    phone.setDefaultTimeout(15000);
    await page.goto(path);
    const photos = (assets: string[]) => page.locator(assets.map((asset) => `[data-gallery-photo="${asset}"]`).join(","));
    await photos([first]).getByRole("img", { name: "Assessment 92 out of 100" }).waitFor();
    await page.getByLabel("Photo search filters", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Matt Sample", exact: true }).check();
    await page.getByLabel("People", { exact: true }).selectOption("only");
    await page.getByText("2 matching photos", { exact: true }).waitFor();
    assert.equal(await photos([couple]).count(), 0);
    await capture(page, "people-only-1440");
    await page.getByRole("checkbox", { name: "Taylor Sample", exact: true }).check();
    await page.getByText("1 matching photo", { exact: true }).waitFor();
    assert.equal(await photos([couple]).count(), 1);

    await page.goto(path + "?view=memories");
    await page.getByRole("button", { name: "Collapse all trips" }).click();
    await page.locator(`[data-memory-card="${firstMemory}"]`).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Expand all trips" }).click();
    const start = page.locator(`[data-memory-card="${firstMemory}"] [data-board-photo] .tile-select`).last();
    const end = page.locator(`[data-memory-card="${secondMemory}"] [data-board-photo] .tile-select`).first();
    await start.click();
    await end.click({ modifiers: ["Shift"] });
    await page.getByText(/\d+ selected/, { exact: false }).last().waitFor();
    const checked = page.locator("[data-board-photo] .tile-select[aria-pressed=true]");
    assert.ok(await checked.count() > 1);
    await capture(page, "memory-range-1440");

    await phone.goto(reviewPath);
    await phone.getByRole("heading", { name: "Rotate right" }).waitFor();
    await capture(phone, "photo-review-390");
    await phone.getByRole("button", { name: "Dismiss suggestion", exact: true }).tap();
    await phone.getByRole("heading", { name: "Coastal Coffee", exact: true }).waitFor();
    const before = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [fixture.project, first]);
    assert.equal(before.rows[0].overrides.placeLabel, undefined);
    await phone.getByRole("button", { name: "Apply suggestion", exact: true }).tap();
    await phone.getByText("Change applied.", { exact: true }).waitFor();
    await phone.reload();
    const after = await pool.query("SELECT overrides FROM project_asset WHERE project=$1 AND asset=$2", [fixture.project, first]);
    assert.equal(after.rows[0].overrides.placeLabel, "Coastal Coffee");
    const privateReply = await browser.newContext();
    assert.equal((await privateReply.request.get(workspace(fixture.project) + "?review=1")).status(), 401);
    await privateReply.close();

    await page.goto(path + "?view=book");
    await page.getByText("Cover photo", { exact: false }).first().click();
    await page.locator(".cover-option").first().waitFor();
    await page.locator(".cover-picker").scrollIntoViewIfNeeded();
    await capture(page, "book-cover-1440");
    await page.getByText(/images below 300 PPI after cropping/).click();
    const warning = page.locator(".print-warning-photos a").first();
    assert.match((await warning.getAttribute("href")) ?? "", /view=memories&memory=.*&photo=/);
    await warning.click();
    await page.getByRole("dialog", { name: "Photo viewer" }).waitFor();
    await page.getByRole("button", { name: "Photo information", exact: true }).click();
    await page.getByText(/Tags · kayak, coast/).waitFor();
    await page.getByRole("button", { name: "Crop and rotate photo" }).click();
    await page.getByRole("button", { name: "Resize crop from top left" }).press("Shift+ArrowRight");
    await capture(page, "photo-crop-1440");
    if (process.argv.includes("--image-service")) {
      const save = page.waitForResponse((response) => response.url().endsWith("/edit") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Apply edit" }).click();
      assert.equal((await save).status(), 200);
      assert.equal((await pool.query("SELECT visual_revision FROM asset WHERE id=$1", [first])).rows[0].visual_revision, 2);
    }

    await page.goto(path);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await page.getByRole("combobox", { name: "Find someone" }).fill(recipientName.slice(0, -1));
    await page.getByRole("option", { name: recipientName, exact: true }).click();
    await page.getByLabel("Access for " + recipientName, { exact: true }).selectOption("edit");
    await capture(page, "share-role-1440");
    await page.getByRole("button", { name: "Share book" }).click();
    await page.getByText("Access updated.", { exact: true }).waitFor();
    assert.equal((await pool.query("SELECT role FROM project_share WHERE project=$1 AND viewer=$2", [fixture.project, recipient])).rows[0].role, "edit");

    await phone.goto(origin + "/profile");
    await phone.getByRole("button", { name: "Change profile photo" }).tap();
    await phone.getByText("Choose from library", { exact: true }).tap();
    await phone.locator(".avatar-library button").first().tap();
    await phone.getByText("Profile photo updated.", { exact: true }).waitFor();
    await phone.reload();
    await phone.locator(".profile-avatar img").waitFor();
    await phone.getByRole("button", { name: "Change profile photo" }).tap();
    await capture(phone, "profile-photo-390");
    console.log("People matching, memory ranges, review decisions, cover and print links, crop controls, sharing and profile selection passed.");
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
