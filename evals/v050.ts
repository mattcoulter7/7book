import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, firefox, webkit, type Page } from "playwright";
import { authenticate, origin, seed } from "./wave31-fixture";
import { pool, transaction } from "@7book/db";
import { embeddingSpace, lock } from "@7book/ai";
import { editorialVersion, previousEditorialVersion, rubric } from "@7book/ai/editorial";
import { regenerateNames, runStory } from "@7book/domain/stories";
import { runPhotoAnalysis } from "@7book/domain/photo-analysis";
import { applyPlacement } from "@7book/domain/photo-placement";
import { editMemory,readMemory as readMemoryDomain } from "@7book/domain/memories";
import { readBook } from "@7book/domain/books";
import type { IngestionTask } from "@7book/domain/task-state";

const evidence = ".local/v050-evidence";
const venue = "Royal Botanic Gardens Victoria - Melbourne Gardens";
const restaurant = "Fixture Garden Cafe";
const coordinate = { latitude: -37.8304, longitude: 144.9796 };

async function main() {
  await mkdir(evidence, { recursive: true });
  const fixture = await seed();
  let [memory] = fixture.memories;
  const assets = fixture.assets.slice(6, 13);
  const bookPath = `/projects/${fixture.project}`;
  const endpoint = `${bookPath.replace("/projects", "/api/projects")}/workspace`;
  const guest = randomUUID(), guestToken = randomUUID(), email = `${guest}@example.test`;
  const checksum = createHash("sha256").update(assets[0]).digest("hex");
  const { rows: [{ owner }] } = await pool.query<{ owner: string }>("SELECT owner FROM project WHERE id=$1", [fixture.project]);
  await transaction(async (tx) => {
    await tx.query(`INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,verified_email)
      VALUES ($1::uuid,'v050-fixture',$1::text,'Garden editor',true,$2)`, [guest, email]);
    await tx.query('INSERT INTO "user" VALUES ($1,$2,$3,true,null,now(),now())', [guest, "Garden editor", email]);
    await tx.query(`INSERT INTO session(id,token,"userId","expiresAt","createdAt","updatedAt") VALUES ($1,$2,$1,now()+interval '2 hours',now(),now())`, [guest, guestToken]);
    const { rows: members } = await tx.query<{asset:string}>("SELECT asset FROM memory_asset WHERE memory=$1", [memory]);
    await applyPlacement(tx, owner, fixture.project, { op: "namePlace", assets: members.map(({asset})=>asset), request: randomUUID(),
      place: { label: venue, point: coordinate } });
    memory = (await tx.query<{memory:string}>("SELECT memory FROM memory_asset WHERE project=$1 AND asset=$2", [fixture.project, assets[0]])).rows[0].memory;
    await tx.query("UPDATE memory SET automatic_picks=true,title_manual=false,selection_accepted=false,context_note='Private fixture note' WHERE id=$1", [memory]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      SELECT asset,'analysis',preprocess_version,storage_key,width,height,$2 FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [assets[0], checksum]);
    await tx.query(`INSERT INTO asset_analysis(asset,kind,version,input_checksum,result,elapsed_ms) VALUES ($1,$2,$3,$4,$5,0)`,
    [assets[0], rubric, previousEditorialVersion, checksum, { score: 64, shotType: "wide", sceneTags: ["garden"] }]);
    for (const [index, asset] of assets.entries()) {
      const key = index ? createHash("sha256").update(asset).digest("hex") : checksum;
      if (index) await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
        SELECT asset,'analysis',preprocess_version,storage_key,width,height,$2 FROM asset_derivative WHERE asset=$1 AND purpose='preview'`, [asset, key]);
      const vector = Array.from({ length: 768 }, (_, dimension) => Number(dimension === index));
      await tx.query("INSERT INTO asset_embedding(asset,space,preprocess_version,input_checksum,embedding) VALUES ($1,$2,$3,$4,$5::vector)",
        [asset, embeddingSpace, lock.preprocessingVersion, key, JSON.stringify(vector)]);
    }
  });
  const memoryPath = `${bookPath}?view=memories&memory=${memory}`;

  let providerCalls = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://localhost");
    const place = { name: venue, display_name: `${venue}, Melbourne`, category: "leisure", type: "garden",
      lat: String(coordinate.latitude), lon: String(coordinate.longitude), address: { city: "Melbourne" } };
    response.setHeader("Content-Type", "application/json");
    if (url.pathname === "/reverse") response.end(JSON.stringify(place));
    else if (url.pathname === "/search") response.end(JSON.stringify([{ ...place, name: restaurant, display_name: `${restaurant}, Melbourne`, category: "amenity", type: "cafe" }]));
    else if (url.pathname === "/model/info") response.end(JSON.stringify({ data: [{
      model_name: "photo-assessment", model_info: { input_cost_per_token: .000002, output_cost_per_token: .00001 },
    }] }));
    else {
      providerCalls++;
      response.setHeader("x-litellm-response-cost", "0.0123");
      const grade = { grade: 3, evidence: "Garden fixture" };
      const assessment = { axes: { impact: grade, composition: grade, lightColour: grade, technical: grade, timing: grade },
        positive: "Clear foreground.", limitation: null, tags: ["garden", "flower bed"], shotType: "wide", uncertainty: "low",
        technicalFlags: [], observation: "A garden bed surrounds the path.", venueText: null, period: "day" };
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(assessment) } }] }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(43150, "127.0.0.1", resolve);
  });
  process.env.MAP_REVERSE_GEOCODER_URL = "http://127.0.0.1:43150/reverse";
  process.env.LITELLM_URL = "http://127.0.0.1:43150";
  process.env.LITELLM_KEY = "v050-fixture";

  const browser = await chromium.launch();
  try {
    const ownerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await authenticate(ownerContext, fixture.token);
    await authenticate(guestContext, guestToken);
    const page = await ownerContext.newPage();
    const editor = await guestContext.newPage();
    const post = (tab: Page, data: unknown) => tab.request.post(origin + endpoint, { headers: { origin }, data });
    const readMemory = async (tab: Page) => (await tab.request.get(origin + endpoint + `?memory=${memory}`)).json();
    await page.goto(origin + memoryPath);
    await page.locator('summary[aria-label="Book actions"]').click();
    await page.getByRole("button", { name: "Manage access", exact: true }).click();
    await page.getByRole("combobox", { name: "Find someone" }).fill(email);
    await page.getByRole("option", { name: "Garden editor", exact: true }).click();
    await page.getByRole("button", { name: "Invite to book" }).click();
    await page.getByText("Access updated.", { exact: true }).waitFor();
    await editor.goto(origin + memoryPath);
    await editor.getByText("Shared with you · Can view").waitFor();
    const op = (revision: number, title: string) => ({ type: "memory", memory, input: { op: "story", fields: { revision, title } } });
    assert.equal((await post(editor, op(1, "Viewer draft"))).status(), 404);
    await page.getByLabel("Access for Garden editor", { exact: true }).selectOption("edit");
    await page.getByText("Access updated.").waitFor();
    await page.screenshot({ path: `${evidence}/sharing.png` });
    await editor.reload();
    await editor.getByText("Shared with you · Can edit").waitFor();
    const edited = await readMemory(editor);
    assert.equal(edited.memory.context_note, "");
    assert.equal((await editor.request.get(`${origin}/api/photos/${assets[0]}/preview`)).status(), 200);
    assert.equal((await editor.request.get(`${origin}/api/photos/${fixture.assets[525]}/preview`)).status(), 404);
    assert.equal((await post(editor, { type: "book", input: { op: "export", revision: 1, request: randomUUID(),
      expectedCover: null, manualReview: true, acceptResolution: true } })).status(), 404);
    await editor.screenshot({ path: `${evidence}/editor-mobile.png` });

    await page.keyboard.press("Escape");
    await page.goto(origin + bookPath + "?view=book");
    await page.locator("#book-settings").click();await page.getByRole("dialog",{name:"Book settings"}).waitFor();
    const beforeLimit = (await readBook(owner,fixture.project))!;
    const blockedPreview=page.waitForResponse(response=>response.url().includes("/workspace")&&response.request().method()==="POST"&&
      response.request().postDataJSON()?.type==="previewBookSettings"&&response.request().postDataJSON()?.settings?.pick_count===2);
    await page.getByLabel("Max photos per memory").selectOption("2");
    const response=await blockedPreview;
    assert.ok(response.ok());
    assert.equal((await response.json()).blocked,true);
    await page.getByText("Review these settings",{exact:true}).waitFor();
    await page.getByText(/photos you kept. Choose a higher maximum/).first().waitFor();
    assert.equal(await page.getByRole("button",{name:"Apply changes",exact:true}).isEnabled(),false);
    await page.getByRole("button",{name:"Cancel",exact:true}).click();
    assert.equal((await readBook(owner,fixture.project))!.book.revision,beforeLimit.book.revision);
    // This fixture also contains deliberately reviewed sets of up to seven.
    // Make a separate explicit editorial decision before changing the book-wide limit.
    for(const visit of fixture.memories){
      const detail=await readMemoryDomain(owner,fixture.project,visit);
      if(!detail||detail.memory.automatic_picks||detail.picks.length<=2)continue;
      const picks=detail.picks.slice(0,2);
      await editMemory(owner,fixture.project,visit,{op:"selection",fields:{revision:detail.memory.revision,picks,hero:picks.some(pick=>pick.asset===detail.memory.hero)?detail.memory.hero:picks[0].asset}});
    }
    await page.reload();
    await page.locator("#book-settings").click();await page.getByRole("dialog",{name:"Book settings"}).waitFor();
    await page.getByLabel("Max photos per memory").selectOption("2");await page.getByText("Preview ready",{exact:true}).waitFor();await page.getByRole("button",{name:"Apply changes",exact:true}).click();
    await page.waitForFunction((url) => fetch(url).then((response) => response.json()).then((data) => data.memory.pick_count === 2),
      origin + endpoint + "?memory=" + memory);
    await page.goto(origin + memoryPath);
    await page.getByText("2 picked", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("2 picked", { exact: true }).waitFor();
    assert.equal((await readMemory(page)).picks.length, 2);
    await page.getByText("How picks are suggested", { exact: true }).click();
    await page.getByText(/Suggested in round/).first().waitFor();
    await page.getByRole("button", { name: "Similar photos", exact: true }).click();
    const graph = page.getByRole("region", { name: "Photo similarity map" });
    const photoPoints = graph.locator(".similarity-bin");
    await graph.getByText("7 photos on the map", { exact: false }).waitFor();
    const position = () => photoPoints.evaluateAll((items) => items.map((item) => (item as HTMLElement).style.transform));
    const before = await position();
    await graph.getByRole("slider", { name: "Selection radius" }).press("End");
    await photoPoints.first().focus();
    assert.deepEqual(await position(), before);
    await graph.getByRole("button", { name: "Zoom in" }).click();
    assert.notDeepEqual(await position(), before);
    const map = graph.getByRole("group", { name: "Photos on the map" });
    await map.focus();
    const zoomed = await position();
    await page.keyboard.press("ArrowLeft");
    assert.notDeepEqual(await position(), zoomed);
    await page.keyboard.press("Home");
    assert.deepEqual(await position(), before);
    await map.scrollIntoViewIfNeeded();
    const bounds = (await map.boundingBox())!;
    await page.mouse.move(bounds.x + 12, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 70, bounds.y + bounds.height / 2 + 32, { steps: 6 });
    await page.waitForFunction((before) => Array.from(document.querySelectorAll<HTMLElement>(".similarity-bin"))
      .some((item, index) => item.style.transform !== before[index]), before);
    assert.notDeepEqual(await position(), before);
    await graph.screenshot({ path: `${evidence}/map-pan-in-flight.png` });
    await page.mouse.up();
    await graph.getByRole("button", { name: "Reset map view" }).click();
    for (const [width, height] of [[390, 844], [768, 1024], [1024, 768], [1440, 900], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 ?
        [...document.querySelectorAll<HTMLElement>("body *")].filter((item) => item.getBoundingClientRect().right > innerWidth + 1 &&
          !item.closest(".similarity-plot, [data-photo-strip]")).map((item) => `${item.tagName}.${item.className}`).slice(0, 15) : []);
      if (overflow.length) await page.screenshot({ path: `${evidence}/map-overflow-${width}.png` });
      assert.deepEqual(overflow, [], `Horizontal overflow at ${width} CSS pixels`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      await graph.screenshot({ path: `${evidence}/map-${width}.png` });
    }

    assert.equal((await regenerateNames(owner, fixture.project, [memory])).queued, 1);
    const { rows: [story] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid()
      WHERE id=(SELECT t.id FROM processing_task t JOIN memory_story_draft d ON d.id::text=t.input_key
        WHERE t.kind='story' AND d.memory=$1 AND t.state='pending' ORDER BY t.created_at DESC LIMIT 1) RETURNING *`, [memory]);
    await runStory(story);
    assert.equal((await readMemory(page)).memory.title, venue);
    assert.equal(providerCalls, 0);
    assert.equal((await post(editor, op((await readMemory(editor)).memory.revision, "Our garden day"))).status(), 200);
    assert.equal((await regenerateNames(owner, fixture.project, [memory])).queued, 0);
    await editor.goto(origin + memoryPath);
    assert.equal((await readMemory(editor)).memory.title, "Our garden day");
    await editor.getByRole("heading", { name: "Our garden day", exact: true }).waitFor();
    // Editors may use existing places in the book, but cannot introduce a private owner's place.
    const rejectedPlace = await post(editor, {type:"memory",memory,input:{op:"story",fields:{
      revision:(await readMemory(editor)).memory.revision,location:restaurant,coordinates:coordinate}}});
    assert.equal(rejectedPlace.status(),403);
    assert.equal((await readMemory(editor)).memory.location, venue);
    await editor.getByRole("heading", { name: "Our garden day", exact: true }).waitFor();
    await page.reload();
    await page.locator('summary[aria-label="Book actions"]').click();
    await page.getByRole("button", { name: "Manage access", exact: true }).click();
    await page.getByLabel("Access for Garden editor", { exact: true }).selectOption("view");
    await page.getByText("Access updated.").waitFor();
    assert.equal((await post(editor, op((await readMemory(page)).memory.revision, "Old editor draft"))).status(), 404);
    await page.getByLabel("Access for Garden editor", { exact: true }).selectOption("remove");
    await page.getByText("Access removed.", { exact: true }).waitFor();
    assert.equal((await editor.reload())?.status(), 404);

    const results = await page.request.get(`${origin}/api/map?q=Garden%20Cafe&lat=-37.8304&lon=144.9796`);
    assert.ok((await results.json()).some(({ placeLabel }: { placeLabel: string }) => placeLabel === restaurant));
    await page.goto(origin + `/photos?photo=${assets[0]}`);
    await page.getByRole("dialog", { name: "Photo viewer" }).waitFor();
    await page.keyboard.press("Escape");
    const tile = page.locator(`[data-gallery-photo="${assets[0]}"]`);
    await tile.hover();
    const check=tile.getByRole("button", { name: "Select photo" });
    assert.deepEqual(await check.evaluate(button=>({opacity:getComputedStyle(button).opacity,pointerEvents:getComputedStyle(button).pointerEvents})),{opacity:"1",pointerEvents:"auto"});
    await check.click();
    await page.getByRole("toolbar", { name: "Selected photo actions" }).locator('details > summary').click();
    await page.getByRole("button", { name: "Reassess photos", exact: true }).click();
    await page.getByRole("button", { name: "Reassess 1 photo", exact: true }).click();
    await page.getByText("1 queued for a new assessment.").waitFor();
    const activity = await page.request.get(`${origin}/api/activity`);
    assert.ok((await activity.json()).some((item: { reassess: boolean; link?: { href: string } }) => item.reassess && item.link?.href === `/photos?photo=${assets[0]}`));
    const { rows: [task] } = await pool.query<IngestionTask>(`UPDATE processing_task SET state='running',lease_token=gen_random_uuid()
      WHERE kind='vision' AND input_key=$1 AND state='pending' RETURNING *`, [`${assets[0]}:${editorialVersion}:${checksum}:reassess`]);
    await runPhotoAnalysis(task, "vision");
    assert.equal(providerCalls, 1);
    assert.equal((await pool.query("SELECT actual_cost_usd::float8 AS cost FROM photo_assessment_usage WHERE asset=$1", [assets[0]])).rows[0].cost, .0123);
    assert.equal((await pool.query("SELECT result->>'score' AS score FROM asset_analysis WHERE asset=$1 AND version=$2", [assets[0], editorialVersion])).rows[0].score, "75");

    for (const engine of [firefox, webkit]) {
      const other = await engine.launch();
      try {
        const context = await other.newContext({ viewport: { width: engine.name() === "webkit" ? 390 : 1440, height: 900 }, hasTouch: true });
        await authenticate(context, fixture.token);
        const sample = await context.newPage();
        await sample.goto(origin + memoryPath);
        await sample.getByRole("button", { name: "Similar photos", exact: true }).click();
        const map = sample.getByRole("region", { name: "Photo similarity map" });
        await map.getByRole("button", { name: "Zoom in" }).tap();
        await map.screenshot({ path: `${evidence}/map-${engine.name()}.png` });
      } finally { await other.close(); }
    }
    assert.ok((await readFile(`${evidence}/map-390.png`)).byteLength > 0);
    console.log("Share roles and revocation, persisted count, fixed map, verified venue title, custom title and bulk reassessment passed.");
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
