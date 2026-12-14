import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { chromium, type BrowserContext } from "playwright";
import { pool, transaction } from "@7book/db";
import { authenticate, origin, seed } from "./wave31-fixture";

const evidence = ".local/v060-evidence";
const photo = (id: string) => `${origin}/api/photos/${id}/preview`;
const access = (context: BrowserContext, data: unknown) => context.request.post(origin + "/api/photo-access", { headers: { origin }, data });
const search = (context: BrowserContext, input: Record<string, unknown>) => context.request.post(origin + "/api/photo-search", {
  headers: { origin }, data: { text: "", facets: [], ...input },
});

async function main() {
  const fixture = await seed();
  const [first, privatePhoto, included] = fixture.assets;
  const guest = randomUUID(), token = randomUUID(), stranger = randomUUID(), strangerToken = randomUUID();
  const display = "Kate " + guest.slice(0, 4);
  const email = guest + "@example.test";
  const alias = "Kate <3";
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  await transaction(async (tx) => {
    for (const [id, name, mail, value] of [[guest, display, email, token], [stranger, "Uninvited", stranger + "@example.test", strangerToken]]) {
      await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email)
        VALUES ($1::uuid,'v060-photo-share',$1::text,$2,true,$3)`, [id, name, mail]);
      await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,true,null,now(),now())', [id, name, mail]);
      await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [id, value]);
    }
    await tx.query(`UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset=$1`, [first, {
      "7book:Sidecars": { "takeout.json": { source: "Google Photos", people: [alias], latitude: -37.812, longitude: 144.969 } },
    }]);
    await tx.query(`UPDATE asset SET context_note='Private example note' WHERE id=$1`, [first]);
  });
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch();
  try {
    const ownerBrowser = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const recipient = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const external = await browser.newContext();
    await Promise.all([authenticate(ownerBrowser, fixture.token), authenticate(recipient, token), authenticate(external, strangerToken)]);
    assert.equal((await recipient.request.get(photo(first))).status(), 404);

    const page = await ownerBrowser.newPage();
    await page.goto(origin + "/profile");
    await page.getByText("Photo sharing and linked people", { exact: true }).click();
    await page.getByRole("combobox", { name: "Google Photos person", exact: true }).selectOption(alias);
    await page.getByRole("combobox", { name: "Find someone", exact: true }).fill(display);
    await page.getByRole("option", { name: display, exact: true }).click();
    await page.screenshot({ path: evidence + "/link-person-1440.png", style: "nextjs-portal { display:none }" });
    await page.getByRole("button", { name: "Link and share photos", exact: true }).click();
    await page.getByText("Profile linked and photos shared.", { exact: true }).waitFor();
    assert.equal((await recipient.request.get(photo(first))).status(), 200);
    assert.equal((await recipient.request.get(photo(privatePhoto))).status(), 404);
    assert.equal((await external.request.get(photo(first))).status(), 404);
    assert.equal((await recipient.request.get(origin + "/api/library?asset=" + first)).status(), 404);
    assert.equal((await recipient.request.get(origin + "/api/photos/map?project=" + fixture.project)).status(), 404);
    const hits = await search(ownerBrowser, { text: display });
    assert.equal(hits.status(), 200);
    assert.deepEqual((await hits.json()).ids, [first]);

    const phone = await recipient.newPage();
    await phone.goto(origin + "/photos?view=shared");
    await phone.getByLabel("Photo search filters", { exact: true }).tap();
    await phone.getByRole("checkbox", { name: "Me", exact: true }).check();
    await phone.getByText("1 matching photo", { exact: true }).waitFor();
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await phone.screenshot({ path: evidence + "/shared-me-390.png", style: "nextjs-portal { display:none }" });
    const privateSearch = await search(recipient, { sharedLibrary: true, text: "Private example note" });
    assert.equal(privateSearch.status(), 200);
    assert.deepEqual((await privateSearch.json()).ids, []);
    const sharedName = await search(recipient, { sharedLibrary: true, text: display });
    assert.deepEqual((await sharedName.json()).ids, [first]);
    const prohibited = await access(recipient, { op: "sharePhotos", assets: [first], viewer: stranger, query: stranger + "@example.test" });
    assert.equal(prohibited.status(), 409);

    const grant = await access(ownerBrowser, { op: "sharePhotos", assets: [privatePhoto], viewer: guest, query: email });
    assert.equal(grant.status(), 200);
    assert.equal((await recipient.request.get(photo(privatePhoto))).status(), 200);
    assert.equal((await recipient.request.get(photo(included))).status(), 404);
    await pool.query("INSERT INTO project_share(project,viewer,role) VALUES ($1,$2,'view')", [fixture.sparse, guest]);
    assert.equal((await recipient.request.get(photo(included))).status(), 200);
    await pool.query("DELETE FROM project_share WHERE project=$1 AND viewer=$2", [fixture.sparse, guest]);
    assert.equal((await recipient.request.get(photo(included))).status(), 404);
    assert.equal((await access(ownerBrowser, { op: "shareLibrary", viewer: guest, query: email })).status(), 200);
    assert.equal((await recipient.request.get(photo(included))).status(), 200);
    assert.equal((await access(ownerBrowser, { op: "revokePerson", person: alias, viewer: guest })).status(), 200);
    assert.equal((await recipient.request.get(photo(first))).status(), 200);
    assert.deepEqual((await (await search(recipient, { sharedLibrary: true, me: true })).json()).ids, []);
    assert.equal((await access(ownerBrowser, { op: "linkPerson", person: alias, viewer: guest, query: email })).status(), 200);
    assert.equal((await access(ownerBrowser, { op: "revokeLibrary", viewer: guest })).status(), 200);
    assert.equal((await recipient.request.get(photo(included))).status(), 404);
    assert.equal((await access(ownerBrowser, { op: "revokePhotos", viewer: guest, assets: [privatePhoto] })).status(), 200);
    assert.equal((await recipient.request.get(photo(privatePhoto))).status(), 404);
    assert.equal((await access(ownerBrowser, { op: "revokePerson", person: alias, viewer: guest })).status(), 200);
    assert.equal((await recipient.request.get(photo(first))).status(), 404);
    assert.deepEqual((await (await search(recipient, { sharedLibrary: true, me: true })).json()).ids, []);
    await pool.query("UPDATE app_profile SET display_name=$2 WHERE id=$1", [stranger, display]);
    await pool.query(`UPDATE asset_metadata SET raw=raw||$2::jsonb WHERE asset=$1`, [first, {
      "7book:Sidecars": { "takeout.json": { source: "Google Photos", people: [alias, "Kate at work"] } },
    }]);
    assert.equal((await access(ownerBrowser, { op: "linkPerson", person: alias, viewer: guest, query: email })).status(), 200);
    assert.equal((await access(ownerBrowser, { op: "linkPerson", person: "Kate at work", viewer: stranger, query: stranger + "@example.test" })).status(), 200);
    const only = await search(ownerBrowser, { peopleMode: "only", facets: [{ kind: "person", label: display, personKey: guest }] });
    assert.deepEqual((await only.json()).ids, []);
    const both = await search(ownerBrowser, { peopleMode: "only", facets: [
      { kind: "person", label: display, personKey: guest }, { kind: "person", label: display, personKey: stranger },
    ] });
    assert.deepEqual((await both.json()).ids, [first]);
    assert.equal((await pool.query("SELECT 1 FROM asset WHERE owner=$1", [owner])).rowCount, 526);
    console.log("People linking, Me and profile search, private metadata, photo and library grants, book grants and live revocation passed.");
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
