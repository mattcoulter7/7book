import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { pool, transaction } from "@7book/db";
import { editSharing } from "@7book/domain/sharing";
import { v22UxEnabled } from "@7book/domain/ux-version";
import { authenticate, origin } from "./wave31-fixture";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  assert.equal(process.env.SEVEN_V22_UX, "cohort");
  const allowed = JSON.parse(await readFile(".local/v22-ingestion-evidence/fixture.json", "utf8"));
  const excluded = JSON.parse(await readFile(`${process.env.SEVEN_V22_EVIDENCE ?? ".local/v22-final-evidence"}/fixture.json`, "utf8"));
  assert.ok(v22UxEnabled(allowed.owner));
  assert.equal(v22UxEnabled(excluded.owner), false);
  const viewer = randomUUID(), token = randomUUID(), email = `${viewer}@example.test`;
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email) VALUES($1::uuid,'v22-cohort-fixture',$1::uuid::text,'Cohort viewer',true,$2)", [viewer, email]);
    await tx.query('INSERT INTO "user" VALUES($1,$2,$3,true,null,now(),now())', [viewer, "Cohort viewer", email]);
    await tx.query('INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES($1,$2,$1,now()+interval \'2 hours\',now(),now())', [viewer, token]);
  });
  const browser = await chromium.launch();
  await mkdir(".local/v22-rollback-evidence", { recursive: true });
  try {
    for (const [fixture, modern] of [[allowed, true], [excluded, false]] as const) {
      const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 } });
      try {
        await authenticate(context, fixture.token);
        const page = await context.newPage();
        await page.goto(`/projects/${fixture.project}?view=book&page=2`);
        await page.locator("#book-pages").waitFor();
        assert.equal((await page.locator(".book-frame-select").count()) > 0, modern);
        await page.reload();
        await page.locator("#book-pages").waitFor();
        assert.equal((await page.locator(".book-frame-select").count()) > 0, modern);
        await page.screenshot({ path: `.local/v22-rollback-evidence/cohort-${modern ? "enabled" : "excluded"}.png` });
      } finally { await context.close(); }
      await editSharing(fixture.owner, fixture.project, { op: "grant", email, viewer, role: "view" });
    }
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 } });
    await authenticate(context, token);
    const page = await context.newPage();
    for (const [fixture, modern] of [[allowed, true], [excluded, false]] as const) {
      await page.goto(`/projects/${fixture.project}?view=book&page=2`);
      await page.getByText("Shared with you · Can view", { exact: true }).waitFor();
      assert.equal((await page.locator(".book-frame-select").count()) > 0, modern);
    }
    console.log(JSON.stringify({ includedOwner: true, excludedOwner: true, sharedViewerFollowsOwner: true, reloadConsistent: true }));
  } finally {
    await browser.close();
    for (const fixture of [allowed, excluded]) await editSharing(fixture.owner, fixture.project, { op: "revoke", viewer }).catch(() => undefined);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
