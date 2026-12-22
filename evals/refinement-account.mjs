import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, sep } from "node:path";
import { chromium } from "playwright";
import yauzl from "yauzl";
import pg from "pg";

const repoRoot=process.cwd();
const root=pathToFileURL(resolve(repoRoot,process.env.REFINEMENT_EVIDENCE_ROOT??".local/programme-evidence/stage1")+sep);
const output = new URL((process.env.REVIEW_OUTPUT??"final-places-account")+"/", root);
await mkdir(output, { recursive: true });
const fixture = JSON.parse(await readFile(new URL("matched-fixture.json", root), "utf8"));
assert.ok(process.env.STORAGE_ROOT,"Use the isolated fixture blob storage.");
const fixtureStorage=resolve(repoRoot,process.env.STORAGE_ROOT);
const origin = process.env.APP_ORIGIN ?? "http://127.0.0.1:5335";
const secret=process.env.BETTER_AUTH_SECRET;
assert.ok(secret,"Use the authorised synthetic Better Auth fixture secret.");
const axe=resolve(repoRoot,process.env.WAVE31_AXE_SOURCE??".local/wave31-axe/package/axe.min.js");
assert.ok(existsSync(axe),"Axe source is required for the actual accessibility matrix.");
const browser = await chromium.launch();
const records = [];
const failures = [];
const production = process.env.STAGE1_EXPECT_PRODUCTION !== "0";
const walkthrough=pathToFileURL(resolve(repoRoot,"7book-v2.2-walkthrough.html"));

async function contextFor(viewport, role, traceName,account=fixture.accounts[role],fixtureId=fixture.bayside) {
  const context = await browser.newContext({ baseURL: origin, viewport, hasTouch: viewport.width <= 390, reducedMotion: "reduce", timezoneId: "Australia/Melbourne", acceptDownloads: true });
  const token = account.token;
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  await context.addCookies([{ name: "better-auth.session_token", value: encodeURIComponent(token + "." + signature), url: origin }]);
  const trace = `${viewport.width}/${traceName}.zip`;
  await mkdir(new URL(`${viewport.width}/`, output), { recursive: true });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const writes=[];
  context.on('request',request=>{
    const method=request.method(),path=new URL(request.url()).pathname;
    if(['GET','HEAD','OPTIONS'].includes(method))return;
    if(method==='POST'&&path==='/api/photo-search')return;
    // A book open records its authorised viewed timestamp, without changing its composition.
    if(method==='POST'&&/^\/api\/projects\/[a-f0-9-]{36}\/opened$/i.test(path))return;
    if(method==='POST'&&path==='/api/library')try{
      if(['browseResults','reuseDestinations','removalImpact','snapshotImpact'].includes(request.postDataJSON()?.op))return;
    }catch{}
    writes.push({method,path});
  });
  return { context, trace, page: await context.newPage(), role, viewport,writes,fixtureId };
}
function confirmReadOnly(run,start,ids,states){
  const writes=run.writes.slice(start);
  assert.deepEqual(writes,[],'Read-only journey issued an unexpected browser write request');
  for(const record of records.filter(item=>item.viewport.width===run.viewport.width&&item.role===run.role&&ids.includes(item.id)&&item.observed&&(!states||states.includes(item.state)))){
    record.checks.persistence='PASS';record.evidence={...record.evidence,unexpectedMutationRequests:0};
  }
}
async function finish(run) {
  await run.context.tracing.stop({ path: fileURLToPath(new URL(run.trace, output)) });
  await run.context.close();
}
async function settle(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for(let cycle=0;cycle<3;cycle++){
      for (const img of document.querySelectorAll("img")) {
        const box = img.getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight) {
          await img.decode(); if(!img.complete||img.naturalWidth<1)throw new Error("Visible image failed to decode");
        }
      }
      for (const svg of document.querySelectorAll(".book-leaf svg image")) {
        const box = svg.getBoundingClientRect();
        if (!box.width || !box.height || box.bottom <= 0 || box.top >= innerHeight) continue;
        const image = new Image(); image.src = svg.getAttribute("href"); await image.decode();
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
  });
}
async function capture(run, id, state, expected, extra = {}) {
  const { page, viewport, role, trace } = run;
  let decodeIssue;
  try { await settle(page); } catch (error) { decodeIssue = error.message; failures.push(`${id} ${viewport.width}: ${decodeIssue}`); }
  const geometry = await page.evaluate(() => {
    const box = node => { if (!node) return null; const r = node.getBoundingClientRect(),css=getComputedStyle(node); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom,font:css.fontFamily,fontSize:css.fontSize,weight:css.fontWeight,background:css.backgroundColor }; };
    const active = document.activeElement;
    return { route: location.pathname + location.search + location.hash, documentTitle:document.title,
      documentTitleCount:document.head.querySelectorAll('title').length,
      headings: [...document.querySelectorAll('h1,h2')].filter(node => node.getBoundingClientRect().width > 0).map(node => node.innerText),
      header: box(document.querySelector('.horizontal-header')), menu: box(document.querySelector('#profile-menu')),
      dialog: box(document.querySelector('dialog[open]')), selected: [...document.querySelectorAll('[data-frame-asset][aria-pressed="true"]')].map(node => ({ asset: node.dataset.frameAsset, page: node.dataset.framePage })),
      active: active?.getAttribute('aria-label') ?? active?.id ?? active?.tagName, scrollY,
      title:box(document.querySelector('h1')),firstPlace:box(document.querySelector('.personal-place-card')),firstUpload:box(document.querySelector('[data-upload-receipt]')),
      viewport: { width: innerWidth, height: innerHeight, document: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, documentHeight:document.documentElement.scrollHeight },
      dev: Boolean(document.querySelector('nextjs-portal')),
    };
  });
  const checks = { state: "PASS", interaction: "PASS", persistence: extra.persistence ?? "BLOCKED", accessibility: "BLOCKED", visual: "BLOCKED" };
  if (decodeIssue) checks.visual = "FAIL";
  if (geometry.viewport.document > geometry.viewport.client + 1) { checks.visual = "FAIL"; failures.push(`${id} ${viewport.width}: document overflow`); }
  if (production && geometry.dev) { checks.state = "FAIL"; failures.push(`${id} ${viewport.width}: dev overlay`); }
  if (geometry.menu && (geometry.menu.y < geometry.header.bottom || geometry.menu.x < 0 || geometry.menu.right > geometry.viewport.client + 1)) { checks.visual = "FAIL"; failures.push(`${id} ${viewport.width}: account menu overlaps header`); }
  const screenshot = `${viewport.width}/${id}-${state}.png`;
  await page.screenshot({ path: fileURLToPath(new URL(screenshot, output)) });
  let fullScreenshot;
  if(geometry.viewport.documentHeight>geometry.viewport.height+40&&!geometry.dialog){
    fullScreenshot=`${viewport.width}/${id}-${state}-full.png`;
    await page.screenshot({fullPage:true,path:fileURLToPath(new URL(fullScreenshot,output))});
  }
  let violations = [];
  if (existsSync(axe)) {
    try {
      if (!await page.evaluate(() => Boolean(window.axe))) await page.addScriptTag({ path: axe });
      violations = await page.evaluate(async () => (await window.axe.run({ runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21aa'] } })).violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) })));
      checks.accessibility = violations.length ? "FAIL" : "PASS";
      if (violations.length) failures.push(`${id} ${viewport.width}: ${violations.map(item => item.id).join(', ')}`);
    } catch (error) { failures.push(`${id} ${viewport.width}: accessibility check blocked (${error.message})`); }
  }
  if (!geometry.documentTitle.trim() || geometry.documentTitleCount!==1) {
    checks.accessibility="FAIL";
    failures.push(`${id} ${viewport.width}: missing or duplicate document title`);
  }
  records.push({ id, state, role, viewport, fixture: run.fixtureId, origin, commit: process.env.STAGE1_COMMIT ?? "working-tree", expected,
    observed: geometry, screenshot, fullScreenshot, trace, checks, violations, decodeIssue, evidence: extra });
  console.log(`${viewport.width} ${role} ${id}-${state}: ${geometry.route}`);
}
async function openMenu(page) {
  const trigger = page.getByRole("button", { name: /^Account menu for/ });
  await trigger.focus(); await trigger.press("Enter");
  await page.locator('#profile-menu').waitFor();
  return trigger;
}
async function menuLink(page, label, path, heading) {
  await openMenu(page);
  await page.getByRole('link', { name: label, exact: true }).click();
  await page.waitForURL(url => url.pathname === path);
  await page.getByRole('heading', { name: heading, exact: true }).waitFor();
}
async function back(page, path) {
  await page.getByRole('link', { name: 'Back', exact: true }).click();
  await page.waitForURL(url => url.pathname === path);
}
async function visibleForwardHeading(page){
  await page.waitForFunction(()=>{
    const heading=document.querySelector('h1'),header=document.querySelector('.horizontal-header');
    return Math.abs(scrollY)<=2&&heading&&header&&heading.getBoundingClientRect().top>=header.getBoundingClientRect().bottom;
  },undefined,{timeout:5000});
}
function sameURL(actual,expected){
  const left=new URL(actual,origin),right=new URL(expected,origin);
  left.searchParams.sort();right.searchParams.sort();
  return left.href===right.href;
}
async function preference(page, control) {
  const [response] = await Promise.all([page.waitForResponse(res => res.url().endsWith('/api/place-directory') && res.request().method() === 'POST'), control.click()]);
  assert.ok(response.ok(), 'Place preference request failed');
  return response.json();
}
async function preferenceRequest(context, payload) {
  const response = await context.request.post('/api/place-directory', { headers: { Origin: origin }, data: payload });
  assert.ok(response.ok(), 'Place preference cleanup failed');
  return response.json();
}

async function referenceSaved(viewport) {
  const bytes = await readFile(walkthrough);
  const checkoutHash=createHash("sha256").update(bytes).digest("hex");
  const canonicalHash=createHash("sha256").update(Buffer.from(bytes.toString('utf8').replaceAll('\r\n','\n'),'utf8')).digest('hex');
  assert.equal(canonicalHash, "edcf3c5d6c284537fa490d083c8bb1cca3025659b0f73d33f4bbb036b56e2696");
  const context = await browser.newContext({ viewport, hasTouch: viewport.width === 390, reducedMotion: "reduce" });
  await context.route('**/*',route=>['http:','https:'].includes(new URL(route.request().url()).protocol)?route.abort():route.continue());
  const page = await context.newPage();
  await context.tracing.start({ screenshots: true, snapshots: true });
  const folder = new URL(`reference/${viewport.width}/`, output);
  await mkdir(folder, { recursive: true });
  try {
    await page.goto(walkthrough.href);
    await page.getByRole('button', { name: 'Try 9 sample photos' }).click();
    await page.getByRole('button', { name: /Approve up to|Make book for free/ }).click();
    await page.getByRole('button', { name: 'Export book', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Your places', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Your places', exact: true }).click();
    await page.getByRole('button', { name: 'Save Brighton Beach', exact: true }).click();
    await page.getByRole('button', { name: 'Saved', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: 'Saved', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.ok(await page.locator('.placeTile').count() >= 2);
    await settle(page);
    await page.screenshot({ path: fileURLToPath(new URL('29-saved.png', folder)) });
    await writeFile(new URL('reference-hash.json',folder),JSON.stringify({checkoutHash,canonicalHash},null,2));
  } finally {
    await context.tracing.stop({ path: fileURLToPath(new URL('29-saved.zip', folder)) });
    await context.close();
  }
}

async function places(run) {
  const { page, context } = run;
  const initialWrites=run.writes.length;
  await page.goto('/places');
  await page.getByRole('heading', { name: 'Your places' }).waitFor();
  const targetId = fixture.visits.find(visit => visit.id === fixture.primary.memory).placeId;
  const card = page.locator(`[data-place-id="${targetId}"]`);
  await card.waitFor();
  await capture(run, 28, 'directory', 'Actual owner directory with distinct photo, visit and book counts');
  confirmReadOnly(run,initialWrites,[28]);
  const all = page.locator('[data-place-id]');
  assert.ok(await all.count() >= 3);
  const otherCard = page.locator(`[data-place-id]:not([data-place-id="${targetId}"])`).first();
  const ids = [targetId, await otherCard.getAttribute('data-place-id')].filter((item, index, list) => item && list.indexOf(item) === index);
  const originals = new Map(), current = new Map();
  let originalNickname = null, nicknameTouched = false;
  try {
    for (const id of ids) {
      const heart = page.locator(`[data-place-id="${id}"] .place-favorite`);
      const was = await heart.getAttribute('aria-pressed') === 'true'; originals.set(id, was);
      if (!was) current.set(id, await preference(page, heart));
    }
    await page.getByRole('button', { name: 'Saved', exact: true }).click();
    for (const id of ids) await page.locator(`[data-place-id="${id}"]`).waitFor();
    const firstHeart = page.locator(`[data-place-id="${targetId}"] .place-favorite`);
    current.set(targetId, await preference(page, firstHeart));
    await card.waitFor({ state: 'hidden' });
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    current.set(targetId, await preference(page, undo));
    await card.waitFor();
    await page.reload();
    assert.equal(await firstHeart.getAttribute('aria-pressed'), 'true');
    await capture(run, 29, 'saved', 'Saved-only directory after unpin, actual Undo and reload', { persistence: 'PASS' });

    const opener = card.getByRole('link');
    const listWrites=run.writes.length;
    await opener.focus();
    await page.evaluate(node => node.scrollIntoView({ block: 'nearest' }), await opener.elementHandle());
    const sourceScroll = await page.evaluate(() => scrollY);
    await opener.click();
    await page.waitForURL(url => url.pathname === '/places' && url.searchParams.get('place') === targetId);
    await visibleForwardHeading(page);
    await page.locator('.place-directory-title').getByRole('link', { name: 'Back', exact: true }).click();
    await page.waitForURL(url => url.pathname === '/places' && !url.searchParams.has('place') && url.searchParams.get('saved') === '1');
    await card.waitFor();
    await page.waitForFunction(({id,top})=>{
      const link=document.querySelector(`[data-place-id="${id}"] .personal-place-link`);
      return link===document.activeElement&&Math.abs(scrollY-top)<=2;
    },{id:targetId,top:sourceScroll},{timeout:5000});
    const listReturn = await opener.evaluate(node => ({ focus: document.activeElement === node, scroll: scrollY, visible: node.getBoundingClientRect().top < innerHeight && node.getBoundingClientRect().bottom > 0 }));
    await capture(run, 29, 'directory-return', 'Back restores the Saved directory and original place card', { listReturn, sourceScroll });
    if (!listReturn.focus || !listReturn.visible || Math.abs(listReturn.scroll - sourceScroll) > 2) failures.push(`${run.viewport.width} directory Back lost original place focus/scroll`);
    confirmReadOnly(run,listWrites,[29],['directory-return']);

    await card.getByRole('link').click();
    await page.waitForURL(url => url.pathname === '/places' && url.searchParams.get('place') === targetId);
    await visibleForwardHeading(page);
    await page.locator('.place-day-card').first().waitFor();
    assert.ok(await page.locator('.place-day-card').count() >= 2);
    await capture(run, 30, 'dated-place-default', 'Ordinary dated place with real photos, explicit private-name and rendered-page actions');
    confirmReadOnly(run,listWrites,[30],['dated-place-default']);
    await page.getByRole('button', { name: 'Private name', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Private name' });
    originalNickname = await field.inputValue() || null;
    await field.fill('Fixture private place name');
    current.set(targetId, await preference(page, page.getByRole('button', { name: 'Save name' })));
    nicknameTouched = true;
    await page.getByRole('heading', { name: 'Fixture private place name', exact: true }).waitFor();
    await capture(run, 30, 'dated-place', 'Private nickname and real dated visits across the owning place', { persistence: 'PASS' });
    const navigationWrites=run.writes.length;
    const sunday = page.locator('#place-day-2026-02-15');
    const occurrence = sunday.getByRole('link', { name: /Page \d+ in/ }).last();
    const href = new URL(await occurrence.getAttribute('href'), origin);
    assert.equal(href.searchParams.get('return').split('#')[1], 'place-day-2026-02-15');
    await occurrence.click();
    await page.waitForURL(url => url.pathname === href.pathname && url.searchParams.get('page') === href.searchParams.get('page'));
    const selected = page.locator(`[data-frame-asset="${href.searchParams.get('photo')}"][data-frame-page="${href.searchParams.get('page')}"][aria-pressed=true]`);
    await selected.waitFor();
    assert.ok(!((await page.locator('.book-spread').textContent()) ?? '').includes('Fixture private place name'));
    await capture(run, 30, 'exact-occurrence', 'Date card opens the actual printed occurrence with unchanged canonical caption');
    await page.getByRole('link', { name: 'Back to Your places' }).click();
    await page.waitForURL(url => url.pathname === '/places' && url.hash === '#place-day-2026-02-15');
    await sunday.waitFor();
    await page.getByRole('heading',{name:'Fixture private place name',exact:true}).waitFor({state:'attached'});
    assert.ok(await sunday.evaluate(node => node.getBoundingClientRect().top >= 0 && node.getBoundingClientRect().top < innerHeight));
    const returnFocus = await sunday.evaluate(node => document.activeElement === node || node.contains(document.activeElement));
    await capture(run, 30, 'returned-visit', 'Back returns to Sunday’s dated card', { focus: returnFocus });
    if (!returnFocus) failures.push(`${run.viewport.width} account place Back did not restore focus to returned card`);
    await page.getByRole('link', { name: /^View \d+ photos?$/ }).click();
    await page.waitForURL(url => url.pathname === '/photos' && url.searchParams.get('place') === targetId);
    await page.getByText(/^Fixture private place name · \d+ photos?$/).waitFor();
    await visibleForwardHeading(page);
    await capture(run, 30, 'filtered-library', 'View photos opens the owner-scoped place library');
    await back(page, '/places');
    confirmReadOnly(run,navigationWrites,[30],['exact-occurrence','returned-visit','filtered-library']);
  } finally {
    const last = current.get(targetId);
    if (nicknameTouched && last) current.set(targetId, await preferenceRequest(context, { op: 'nickname', place: targetId, nickname: originalNickname, preference: last.preferenceId, revision: last.preferenceRevision }));
    for (const [id, saved] of originals) {
      const last = current.get(id);
      if (last && last.saved !== saved) current.set(id, await preferenceRequest(context, { op: 'favorite', place: id, favorite: saved, preference: last.preferenceId, revision: last.preferenceRevision }));
    }
  }
}

async function utilities(run) {
  const { page } = run;
  const initialWrites=run.writes.length;
  await page.goto('/reports');
  const trigger = await openMenu(page);
  await capture(run, 45, 'menu', 'Account menu below both navigation rows');
  await page.keyboard.press('Tab');
  assert.ok(await page.getByRole('link', { name: 'Profile', exact: true }).evaluate(node => node === document.activeElement));
  await page.keyboard.press('Escape'); await page.locator('#profile-menu').waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  await menuLink(page, 'Privacy & data', '/privacy', 'Privacy & data');
  await capture(run, 46, 'privacy', 'Actual Privacy & data route with distinct download choices');
  if(run.viewport.width===390)await privacyDownloads(run,fixture.photos.map(photo=>photo.id));
  await page.getByRole('link', { name: 'Manage place details' }).click();
  await page.waitForURL(url => url.pathname === '/place-details');
  await page.getByRole('link', { name: 'Back to Privacy & data' }).click();
  await page.waitForURL(url => url.pathname === '/privacy'); await back(page, '/reports');
  for (const item of [{ id: 47, label: 'Profile', path: '/profile', title: 'Your profile' }, { id: 48, label: 'Archive', path: '/archive', title: 'Archive' },
    { id: 49, label: 'Connected accounts', path: '/connected-accounts', title: 'Connected accounts' }]) {
    await menuLink(page, item.label, item.path, item.title);
    await capture(run, item.id, item.label.toLowerCase().replaceAll(' ', '-'), `Actual ${item.title} route and correct Back`);
    await back(page, '/reports');
  }
  await openMenu(page); await page.getByRole('button', { name: 'How it works', exact: true }).click();
  await page.getByRole('dialog', { name: 'How it works' }).waitFor();
  await capture(run, 50, 'guide-dialog', 'Focused short guide over the invoking report');
  await page.keyboard.press('Escape'); await page.getByRole('dialog', { name: 'How it works' }).waitFor({ state: 'hidden' });
  assert.ok(await trigger.evaluate(node => node === document.activeElement));
  await openMenu(page); await page.getByRole('button', { name: 'How it works', exact: true }).click();
  await page.getByRole('link', { name: 'Read the full guide' }).click();
  await page.waitForURL(url => url.pathname === '/how-it-works');
  const titleWaitStarted=performance.now();
  await page.getByRole('heading',{name:'How it works',exact:true,level:1}).waitFor();
  let titleReady=true;
  try{await page.waitForFunction(()=>document.title.trim().length>0,undefined,{timeout:5000});}
  catch{titleReady=false;failures.push(`${run.viewport.width} full guide: document title absent after 5 seconds`);}
  await capture(run, 50, 'full-guide', 'The full guide has a reachable safe return',{titleReady,documentTitle:await page.title(),titleWaitMs:Math.round(performance.now()-titleWaitStarted)});
  await back(page, '/reports');
  await menuLink(page, 'Help', '/help', 'Help');
  await capture(run, 51, 'help', 'Practical Help topics and direct actions');
  const topic = page.locator('#help-places'); await topic.locator('summary').click();
  await topic.getByRole('link', { name: 'Your place details' }).click();
  await page.waitForURL(url => url.pathname === '/place-details');
  await page.getByRole('link', { name: 'Back to Help' }).click();
  await page.waitForURL(url => url.pathname === '/help' && url.searchParams.get('topic') === 'places');
  assert.equal(await topic.evaluate(node => node.open), true);
  await capture(run, 51, 'returned-topic', 'Help returns to the same expanded answer');
  await back(page, '/reports');
  await page.goto('/profile?return=https%3A%2F%2Fexample.invalid');
  assert.equal(await page.getByRole('link', { name: 'Back', exact: true }).getAttribute('href'), '/');
  confirmReadOnly(run,initialWrites,[45,46,47,48,49,50,51]);
}

async function zipNames(bytes){
  return new Promise((resolve,reject)=>yauzl.fromBuffer(bytes,{lazyEntries:true},(error,archive)=>{
    if(error){reject(error);return;}
    const entries=[];
    archive.on('error',reject);archive.on('end',()=>resolve(entries));
    archive.on('entry',entry=>{entries.push(entry.fileName);archive.readEntry();});
    archive.readEntry();
  }));
}
async function privacyDownloads(run,expectedAssets){
  for(const item of [{label:/Download account information/,type:'json'},{label:/original photos \(ZIP\)/,type:'zip'}]){
    const [download]=await Promise.all([run.page.waitForEvent('download'),run.page.getByRole('link',{name:item.label}).click()]);
    const bytes=await readFile(await download.path());
    let count;
    if(item.type==='json'){
      const data=JSON.parse(bytes.toString());const ids=new Set(data.photos.map(photo=>photo.id));count=ids.size;
      for(const id of expectedAssets)assert.ok(ids.has(id),'Expected an owned original in the data manifest');
    }else{
      assert.equal(bytes.subarray(0,2).toString(),'PK');
      const names=await zipNames(bytes);assert.ok(names.includes('7book-account.json'));
      const photos=names.filter(name=>name.startsWith('photos/'));count=photos.length;
      for(const id of expectedAssets)assert.ok(photos.some(name=>name.startsWith(`photos/${id}-`)),'Expected an owned original in the actual ZIP');
    }
    if(expectedAssets.length===0)assert.equal(count,0,'Received/shared photos must not leak into the recipient’s data export');
    records.push({id:46,state:`download-${item.type}`,role:run.role,viewport:run.viewport,proof:{bytes:bytes.length,filename:download.suggestedFilename(),ownedPhotos:count,expectedAssets:expectedAssets.length},checks:{persistence:'PASS'}});
  }
}

let previousExport;
async function reportReview(run){
  const {page,context}=run;
  previousExport=undefined;
  await page.goto('/reports?period=all');
  await page.getByRole('heading',{name:'Reports',exact:true}).waitFor();
  let createdReceipt;
  try{
  if(!await page.locator('.report-context-card').count()){
    // Create a real, unconfirmed intake for this synthetic owner. It carries no
    // photos, grants, external source activation or credits; cancel it after the review.
    const request=randomUUID();
    const begin=await context.request.post('/api/place-details',{headers:{Origin:origin},data:{op:'begin',request,files:1}});
    assert.ok(begin.ok(),'Could not begin the synthetic place-details intake');
    createdReceipt=request;assert.equal((await begin.json()).receipt,request);
    await page.reload();
    await page.locator('.report-context-card').waitFor();
  }
  const initialWrites=run.writes.length;
  assert.equal(await page.getByRole('combobox',{name:'Reporting period'}).inputValue(),'all');
  const uploads=page.locator('.report-upload-card [data-upload-receipt]');
  assert.ok(await uploads.count()>=2,'Reports should list actual earlier uploads');
  const order=await page.locator('.reports-page').evaluate(node=>[...node.querySelectorAll('h2')].map(heading=>heading.innerText));
  assert.ok(order.indexOf('Uploads')>=0&&order.indexOf('Uploads')<order.indexOf('Place details'));
  assert.equal(await page.locator('.report-processing-card .usage-chart').count(),1);
  await capture(run,31,'overview','All-time owner report with real upload identity, date, counts, cost status and a single usage series',{headingOrder:order,rows:await uploads.count()});
  const row=page.locator(`[data-upload-receipt="${fixture.batches.bayside}"]`);
  for(let visited=1;!await row.count()&&visited<20;visited++){
    const older=page.getByRole('navigation',{name:'Upload report pages'}).getByRole('link',{name:'Older uploads'});
    assert.equal(await older.count(),1,'The exact Bayside upload was absent from retained report history');
    const href=await older.getAttribute('href');
    await older.click();
    await page.waitForURL(url=>sameURL(url,href));
    await uploads.first().waitFor();
  }
  await row.waitFor();
  assert.match(await row.ariaSnapshot(),/Bayside weekend[\s\S]*9 photos[\s\S]*Upload details/);
  assert.ok(await row.locator('img').count(),'Expected an authorised thumbnail representative');
  assert.equal(await row.locator('..').locator('progress').count(),0,'Settled uploads must not show transfer progress');
  const reportURL=page.url();
  await row.focus();
  const reportScroll=await page.evaluate(()=>scrollY);
  await row.click();
  const receipt=page.getByRole('dialog',{name:'Upload details'}); await receipt.waitFor();
  assert.match(await receipt.innerText(),/Photos in this upload\s*9/);
  const receiptURL=page.url();
  const photoLink=receipt.getByRole('link',{name:'View 9 photos',exact:true});
  const bookLink=receipt.getByRole('link',{name:'View book',exact:true});
  const href=await photoLink.getAttribute('href');
  const galleryURL=new URL(href,origin);
  assert.equal(galleryURL.searchParams.get('batch'),fixture.batches.bayside);
  assert.ok(sameURL(galleryURL.searchParams.get('return'),receiptURL),'Gallery return must preserve the exact receipt path and every query parameter');
  assert.ok(await photoLink.evaluate(node=>node.classList.contains('coral')),'View photos must be the primary receipt action');
  assert.ok(await bookLink.evaluate(node=>node.classList.contains('quiet')),'View book must be the quiet receipt action');
  const photoBox=await photoLink.boundingBox(),bookBox=await bookLink.boundingBox();
  assert.ok(photoBox&&bookBox&&Math.abs(photoBox.y-bookBox.y)<=2,'The two receipt actions fit on one row at the required viewport');
  await capture(run,32,'receipt-linked','Whole upload row opens its exact owner receipt, with photos primary and book secondary',{persistence:'PASS',receipt:await receipt.innerText(),photoBox,bookBox});
  await photoLink.click(); await page.waitForURL(url=>sameURL(url,galleryURL));
  await page.getByText('Bayside weekend · 9 photos',{exact:true}).waitFor();
  await visibleForwardHeading(page);
  await capture(run,33,'receipt-photos','Actual nine-photo upload scope, visible fresh gallery header and exact receipt Back',{persistence:'PASS',galleryURL:galleryURL.toString(),receiptURL});
  await page.getByRole('link',{name:'Back',exact:true}).click();
  await page.waitForURL(url=>sameURL(url,receiptURL)); await receipt.waitFor();
  assert.match(await receipt.innerText(),/Photos in this upload\s*9/);
  await receipt.getByRole('button',{name:'Close upload details'}).click();
  await page.waitForURL(url=>sameURL(url,reportURL));
  await page.waitForFunction(batch=>document.activeElement?.getAttribute('data-upload-receipt')===batch,fixture.batches.bayside,{timeout:5000});
  await page.waitForFunction(top=>Math.abs(scrollY-top)<=2,reportScroll,{timeout:5000});
  await capture(run,31,'receipt-return','Receipt close returns to exact upload row, all-time period, scroll and focus',{persistence:'PASS',reportScroll});
  const downloads=page.locator('.report-download');
  assert.ok(await downloads.count()>0,'No real frozen export options were present');
  const saved=downloads.filter({has:page.locator(`a[href^="/api/projects/${fixture.bayside}/exports/"][href$="/book.pdf"]`)}).last();
  assert.equal(await saved.count(),1,'Expected an earlier export from the shared Bayside book');
  const summary=saved.locator('summary');
  await summary.scrollIntoViewIfNeeded();
  assert.ok(await summary.evaluate(node=>Math.abs(node.getBoundingClientRect().width-node.parentElement.getBoundingClientRect().width)<=2),'Whole export row must be actionable');
  assert.match(await summary.innerText(),/Revision \d+/);
  assert.match(await summary.innerText(),/\d+(?:\.\d+)? × \d+(?:\.\d+)? (?:cm|inches)/);
  await summary.click();
  const pdf=saved.getByRole('link',{name:'Download PDF',exact:true});
  const print=saved.getByRole('link',{name:'Print files',exact:true});
  await pdf.waitFor(); await print.waitFor();
  const pdfHref=await pdf.getAttribute('href'),printHref=await print.getAttribute('href');
  assert.match(pdfHref,/\/api\/projects\/[^/]+\/exports\/[^/]+\/book\.pdf$/);
  assert.ok(printHref.startsWith(pdfHref.slice(0,-8)));
  previousExport=pdfHref;
  await capture(run,42,'frozen-export-options','Actual frozen revision and dimensions disclose PDF and print files',{pdfHref,printHref,revision:await summary.innerText(),editions:await downloads.count()});
  const [download]=await Promise.all([page.waitForEvent('download'),pdf.click()]);
  const bytes=await readFile(await download.path());
  assert.equal(bytes.subarray(0,4).toString(),'%PDF');
  records.push({id:42,state:'download-frozen',role:run.role,viewport:run.viewport,proof:{bytes:bytes.length,filename:download.suggestedFilename(),sha256:createHash('sha256').update(bytes).digest('hex'),pdfHref},checks:{persistence:'PASS'}});
  confirmReadOnly(run,initialWrites,[31,32,33,42]);
  }finally{
    if(createdReceipt){
      const cancel=await context.request.post('/api/place-details',{headers:{Origin:origin},data:{op:'cancel',receipt:createdReceipt}});
      assert.ok(cancel.ok(),'Could not cancel the synthetic unconfirmed context intake');
    }
  }
}

async function sharedRole(run) {
  const { page, role } = run;
  const initialWrites=run.writes.length;
  await page.goto(`/projects/${fixture.bayside}?view=book&page=2`);
  await page.locator(`[data-project-role="${role}"]`).waitFor();
  await page.locator('.book-frame-select[aria-pressed=true]').waitFor();
  assert.equal(await page.locator('.proof-primary').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Book actions' }).count(), 0);
  const labels = await page.locator('[data-project-role] .project-tabs a').allInnerTexts();
  assert.deepEqual(labels.map(label => label.trim()), role === 'editor' ? ['Memories', 'Book'] : []);
  await capture(run, role === 'editor' ? 54 : 55, 'shared-interior', `Actual ${role} proof with role-authorized controls`);
  if (role === 'editor') {
    await page.getByRole('link', { name: 'Memories', exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('view') === 'memories');
    await capture(run, 54, 'shared-memories', 'Shared editor can reach scoped memory browse');
  } else {
    assert.equal(await page.getByRole('button', { name: 'Swap', exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Crop', exact: true }).count(), 0);
    assert.ok(previousExport,'The genuine earlier export URL must be captured before testing viewer access');
    const denied=await run.context.request.get(previousExport);
    assert.ok(!denied.ok(),'Viewer must not retrieve an owner-only frozen export URL');
    records.at(-1).evidence.frozenExportDenial={href:previousExport,status:denied.status()};
  }
  confirmReadOnly(run,initialWrites,[role==='editor'?54:55]);
}

async function emptyAccount(run, ownerRun) {
  const { page, context } = run;
  const initialWrites=run.writes.length;
  await page.goto('/photos?view=shared');
  await page.getByText('Photos other people share with you will appear here.').waitFor();
  assert.equal(await page.getByRole('heading',{name:'All photos',exact:true}).count(),1);
  await page.getByRole('link',{name:'My photos',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/photos'&&!url.searchParams.has('view'));
  await page.getByRole('link',{name:'Shared with me',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/photos'&&url.searchParams.get('view')==='shared');
  await page.getByText('Photos other people share with you will appear here.').waitFor();
  await capture(run, 52, 'shared-empty', 'Empty received library with no search or owner edit controls');
  const asset = fixture.photos[0].id;
  const shareData = { op: 'sharePhotos', query: fixture.accounts.empty.name, viewer: fixture.accounts.empty.id, assets: [asset] };
  const post = data => ownerRun.context.request.post('/api/photo-access', { headers: { Origin: origin }, data });
  const grant = await post(shareData);
  assert.ok(grant.ok(), 'Synthetic photo share grant failed');
  try {
    await page.reload();
    const tile = page.getByRole('button', { name: 'Open shared photo 1' }); await tile.waitFor();
    await capture(run, 52, 'shared-populated', 'One actually shared fixture photo with receipt-only access');
    await tile.click(); await page.getByRole('dialog', { name: 'Photo viewer' }).waitFor();
    await capture(run, 52, 'shared-photo', 'Shared photo detail within recipient scope');
    await page.getByRole('button', { name: 'Close photo' }).click();
  } finally {
    const revoke = await post({ op: 'revokePhotos', viewer: fixture.accounts.empty.id, assets: [asset] });
    assert.ok(revoke.ok(), 'Synthetic photo share cleanup failed');
  }
  await page.reload(); await page.getByText('Photos other people share with you will appear here.').waitFor();
  assert.ok(!(await context.request.get(`/api/photos/${asset}/thumbnail`)).ok());
  await capture(run, 52, 'shared-revoked', 'Revoked photo disappears and image authorization fails', { persistence: 'PASS' });
  await page.goto('/place-details?return=%2Fphotos');
  await page.getByRole('heading', { name: 'Add place details' }).waitFor();
  await capture(run, 53, 'empty-intake', 'First independent context intake with actual file chooser and zero-credit scope');
  assert.equal(await page.getByRole('heading', { name: 'Imports', exact: true }).count(), 0);
  assert.equal(await page.getByText('No place details added yet.').count(), 0);
  confirmReadOnly(run,initialWrites,[52,53]);
  if(run.viewport.width===390)await profileAndPrivacy(run);
}

async function profileAndPrivacy(run){
    const {page}=run;
    await page.goto('/profile');
    const field = page.getByRole('textbox', { name: 'Display name' });
    const name = await field.inputValue();
    try {
      await field.fill('Temporary fixture profile'); await page.getByRole('button', { name: 'Save profile' }).click();
      await page.getByText('Profile saved.', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Account menu for Temporary fixture profile' }).waitFor();
      await capture(run, 47, 'profile-saved', 'Actual profile save updates the account header', { persistence: 'PASS' });
    } finally {
      await page.goto('/profile'); await field.fill(name); await page.getByRole('button', { name: 'Save profile' }).click();
      await page.getByText('Profile saved.', { exact: true }).waitFor();
    }
    const avatar = page.getByRole('button', { name: 'Change profile photo' });
    assert.equal(await avatar.locator('img').count(), 0, 'Do not replace an existing avatar');
    await avatar.click();
    const [preview]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/profile/avatar?preview=1')&&response.request().method()==='POST'),page.getByLabel('Upload photo').setInputFiles(resolve(fixtureStorage,`fixtures/${fixture.owner}/${fixture.photos[0].id}.jpg`))]);
    if(!preview.ok())throw new Error(`Avatar preview HTTP ${preview.status()}: ${(await preview.json().catch(()=>null))?.message??'no detail'}`);
    const crop = page.getByRole('group', { name: 'Square crop with circular preview' }); await crop.waitFor();
    await page.waitForFunction(() => document.querySelector('.profile-crop-frame img')?.naturalWidth > 0);
    await capture(run, 47, 'profile-crop', 'Actual profile crop with uploaded fixture photograph',{previewStatus:preview.status()});
    let avatarSaved=false;
    try {
      const [save]=await Promise.all([page.waitForResponse(response=>response.url().endsWith('/api/profile/avatar')&&response.request().method()==='POST'),page.getByRole('button',{name:'Use profile photo'}).click()]);
      if(!save.ok())throw new Error(`Avatar save HTTP ${save.status()}: ${(await save.json().catch(()=>null))?.message??'no detail'}`);
      avatarSaved=true;
      await page.getByText('Profile photo updated.', { exact: true }).waitFor();
      await page.reload();
      assert.deepEqual(await avatar.locator('img').evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), [256, 256]);
      await capture(run, 47, 'profile-photo-saved', 'Saved avatar decodes at 256×256 and reaches header', { persistence: 'PASS' });
    } finally {
      if(avatarSaved){
        await page.goto('/profile');await avatar.click(); await page.getByRole('button', { name: 'Remove profile photo' }).click();
        await page.getByText('Profile photo updated.', { exact: true }).waitFor(); await page.reload();
        assert.equal(await avatar.locator('img').count(), 0);
        await capture(run,47,'profile-photo-removed','Synthetic avatar removed and initial state restored',{persistence:'PASS'});
      }
    }
    await page.goto('/privacy');
    await privacyDownloads(run,[]);
}

async function withArchiveClock(db,fixture,action){
  const client=await db.connect();let original,aged;
  try{
    await client.query('BEGIN');
    const {rows:[group]}=await client.query('SELECT removed_at::text AS removed,assets FROM library_removal WHERE id=$1 AND owner=$2 AND undone_at IS NULL FOR UPDATE',[fixture.staleGroup,fixture.account.id]);
    assert.ok(group);assert.deepEqual(group.assets,[fixture.assets[3].id]);original=group.removed;
    const {rows:[expired]}=await client.query("UPDATE library_removal SET removed_at=now()-interval '31 days' WHERE id=$1 AND owner=$2 RETURNING removed_at::text AS removed",[fixture.staleGroup,fixture.account.id]);
    aged=expired.removed;
    const changed=await client.query('UPDATE asset SET deleted_at=$3 WHERE owner=$1 AND id=$2 AND deleted_at=$4',[fixture.account.id,fixture.assets[3].id,aged,original]);
    assert.equal(changed.rowCount,1);await client.query('COMMIT');
    await action();
  }finally{
    await client.query('ROLLBACK').catch(()=>{});
    if(original&&aged){
      await client.query('BEGIN');
      try{
        const group=await client.query('UPDATE library_removal SET removed_at=$3 WHERE id=$1 AND owner=$2 AND removed_at=$4 AND undone_at IS NULL',[fixture.staleGroup,fixture.account.id,original,aged]);
        if(group.rowCount){
          const asset=await client.query('UPDATE asset SET deleted_at=$3 WHERE owner=$1 AND id=$2 AND deleted_at=$4',[fixture.account.id,fixture.assets[3].id,original,aged]);
          assert.equal(asset.rowCount,1);
        }
        await client.query('COMMIT');
      }catch(error){await client.query('ROLLBACK');throw error;}
    }
    client.release();
  }
}

async function archiveReview(run,archive,other,db){
  const {page,context}=run;
  const restore=change=>context.request.post('/api/library',{headers:{Origin:origin},data:{op:'undoTrash',change}});
  await page.goto('/reports?period=all');
  for(const [batch,state] of [[archive.archivedBatch,'archived-complete'],[archive.partialBatch,'archived-partial']]){
    const row=page.locator(`[data-upload-receipt="${batch}"]`);await row.waitFor();
    assert.match(await row.ariaSnapshot(),/Archived upload details/);
    await row.click();const receipt=page.getByRole('dialog',{name:'Upload details'});await receipt.waitFor();
    await receipt.getByText('The source book is archived.',{exact:false}).waitFor();
    assert.equal(await page.getByRole('button',{name:/Approve processing|Continue with received files|Confirm rejection/}).count(),0);
    if(batch===archive.partialBatch)await receipt.getByText('1 of 2 selected files received.',{exact:true}).waitFor();
    else assert.match(await receipt.innerText(),/Photos in this upload\s*1/);
    await capture(run,32,state,'Owner archived upload history remains readable without processing approval or continuation',{persistence:'PASS'});
    await receipt.getByRole('button',{name:'Close upload details'}).click();
    await page.waitForURL(url=>!url.searchParams.has('batch'));
  }
  const foreign=await context.request.get(`/reports?period=all&batch=${other.archivedBatch}`);
  assert.equal(foreign.status(),404);
  const forbidden=await restore(other.validGroup);assert.equal(forbidden.status(),409);
  await page.goto('/archive');await page.getByRole('heading',{name:'Archive',exact:true}).waitFor();
  const book=page.getByRole('button',{name:`Restore ${archive.title}`,exact:true});await book.waitFor();
  const valid=page.getByRole('listitem').filter({has:page.getByText('2 photos',{exact:true})});
  const stale=page.getByRole('listitem').filter({has:page.getByText('1 photo',{exact:true})});
  await valid.waitFor();await stale.waitFor();
  await capture(run,48,'archive-populated','Actual archived book and two independently removable photo groups with real restore deadlines');
  await withArchiveClock(db,archive,async()=>{
    // Observe the actual document throughout the stale restore's server refresh,
    // rather than waiting for a late metadata response before checking axe.
    await page.evaluate(()=>{
      const initial=document.title;
      const invalid=[];
      let frames=0,frame;
      const sample=()=>{
        const title=document.title,count=document.head.querySelectorAll('title').length;
        if(!title.trim()||title!==initial||count!==1)invalid.push({title,count});
      };
      const observer=new MutationObserver(sample);
      observer.observe(document.head,{childList:true,subtree:true,characterData:true});
      const tick=()=>{frames++;sample();frame=requestAnimationFrame(tick);};
      tick();
      window.finishArchiveTitleCheck=()=>{
        observer.disconnect();cancelAnimationFrame(frame);sample();
        delete window.finishArchiveTitleCheck;
        return {initial,frames,invalid};
      };
    });
    const [response]=await Promise.all([page.waitForResponse(result=>result.url().endsWith('/api/library')&&result.request().method()==='POST'),stale.getByRole('button',{name:'Restore',exact:true}).click()]);
    assert.equal(response.status(),409);const failure=await response.json();assert.equal(failure.message,'This removal can no longer be undone.');
    const notice=page.getByRole('heading',{name:'Recently removed photos',exact:true}).locator('..').getByRole('status');await notice.waitFor();
    const message=await notice.innerText();
    await capture(run,48,'archive-expiry-failure','Actual expiry during open view safely rejects stale restore',{responseStatus:response.status(),serverMessage:failure.message,message});
    assert.equal(message,failure.message,'Expired restore must show the actual authoritative response');
    await stale.waitFor({state:'hidden'});
    const documentTitleContinuity=await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return window.finishArchiveTitleCheck();
    });
    records.at(-1).evidence.documentTitleContinuity=documentTitleContinuity;
    assert.equal(documentTitleContinuity.initial,'7book');
    assert.ok(documentTitleContinuity.frames>1);
    assert.deepEqual(documentTitleContinuity.invalid,[],'Document title must remain available exactly once throughout the stale restore refresh');
    await page.reload();await page.getByRole('heading',{name:'Archive',exact:true}).waitFor();
    assert.equal(await stale.count(),0);await valid.waitFor();
    const direct=await restore(archive.staleGroup);assert.equal(direct.status(),409);
    assert.equal((await direct.json()).message,'This removal can no longer be undone.');
    await capture(run,48,'archive-expired-hidden','Expired photo removal absent after reload and direct stale action denied',{persistence:'PASS'});
  });
  const [response]=await Promise.all([page.waitForResponse(result=>result.url().endsWith('/api/library')&&result.request().method()==='POST'),valid.getByRole('button',{name:'Restore',exact:true}).click()]);
  assert.ok(response.ok());await page.getByText('Photos restored.',{exact:true}).waitFor();await valid.waitFor({state:'hidden'});
  await page.reload();assert.equal(await valid.count(),0);
  // The expiry simulation is over. Restore the original timestamp and the synthetic
  // third photo so no artificially aged original is left eligible for purge.
  assert.ok((await restore(archive.staleGroup)).ok());
  await capture(run,48,'archive-photos-restored','Actual two-photo group remains restored after reload',{persistence:'PASS'});
  await book.click();await page.waitForURL(url=>url.pathname===`/projects/${archive.book}`);
  await verifyRestoredArchive(run,archive,other,db);
}

async function verifyRestoredArchive(run,archive,other,db){
  const {page,context}=run;
  assert.equal(new URL(page.url()).pathname,`/projects/${archive.book}`);
  const editTitle=page.getByRole('button',{name:`Edit book title, ${archive.title}`,exact:true});
  await editTitle.waitFor();assert.equal(await editTitle.innerText(),archive.title);
  await capture(run,48,'archive-book-restored','Restore opens the actual original synthetic book',{persistence:'PASS'});
  await menuLink(page,'Archive','/archive','Archive');
  await page.getByText('No archived books.',{exact:true}).waitFor();await page.getByText('No recently removed photos.',{exact:true}).waitFor();
  await capture(run,48,'archive-after-restore','Both actual restore groups and original book persist after returning',{persistence:'PASS'});
  await page.goto('/photos');
  const foreign=await context.request.get(`/reports?period=all&batch=${other.archivedBatch}`);assert.equal(foreign.status(),404);
  const forbidden=await context.request.post('/api/library',{headers:{Origin:origin},data:{op:'undoTrash',change:other.validGroup}});assert.equal(forbidden.status(),409);
  for(const asset of archive.assets){
    const thumb=await context.request.get(`/api/photos/${asset.id}/thumbnail`);assert.ok(thumb.ok());assert.equal((await thumb.body()).subarray(0,2).toString('hex'),'ffd8');
    const actualOriginal=await readFile(resolve(fixtureStorage,asset.original));
    assert.equal(createHash('sha256').update(actualOriginal).digest('hex'),asset.hash);
  }
  const {rows:[persisted]}=await db.query(`SELECT p.archived_at,(SELECT count(*)::int FROM asset a WHERE a.owner=$2 AND a.deleted_at IS NULL AND a.id=ANY($3::uuid[])) AS photos,
    (SELECT count(*)::int FROM library_removal r WHERE r.owner=$2 AND r.undone_at IS NOT NULL AND r.id=ANY($4::uuid[])) AS restored FROM project p WHERE p.id=$1 AND p.owner=$2`,[archive.book,archive.account.id,archive.assets.map(asset=>asset.id),[archive.validGroup,archive.staleGroup]]);
  assert.deepEqual(persisted,{archived_at:null,photos:4,restored:2});
  await capture(run,48,'archive-restored-gallery','Restored account has the original four fixture photographs, actual thumbnails and unchanged original bytes',{persistence:'PASS',originalHashesVerified:4});
  records.push({id:48,state:'archive-verification',role:run.role,viewport:run.viewport,proof:{...persisted,originalHashesVerified:4,foreignUploadStatus:foreign.status(),foreignRestoreStatus:forbidden.status()},checks:{persistence:'PASS'}});
}

try {
  const check = async (name, fn) => { try { await fn(); } catch (error) { failures.push(`${name}: ${error.message}`); console.error(`${name} failed: ${error.message}`); } };
  const archiveMode=['archive','archive-post'].includes(process.env.REVIEW_ONLY??'');
  const widths=archiveMode?[{width:1440,height:900},{width:390,height:844},{width:320,height:844}]:[{width:1440,height:900},{width:390,height:844}];
  for (const viewport of widths) {
    if (process.env.REVIEW_WIDTH && viewport.width !== Number(process.env.REVIEW_WIDTH)) continue;
    if(process.env.REVIEW_ONLY==='reference'){
      await check(`${viewport.width} reference Saved`,()=>referenceSaved(viewport));
      continue;
    }
    if(archiveMode){
      const fixtureData=JSON.parse(await readFile(new URL('archive-review-fixture.json',root),'utf8'));
      const archive=fixtureData.find(item=>item.width===viewport.width),other=fixtureData.find(item=>item.width!==viewport.width);
      const url=new URL(process.env.DATABASE_URL??'');assert.equal(url.pathname,'/seven_stage1_matched','Use the dedicated synthetic archive fixture database.');
      const db=new pg.Pool({connectionString:url.toString()});
      const run=await contextFor(viewport,'archive','archive',archive.account,archive.book);
      try{await check(`${viewport.width} archive and archived receipt`,async()=>{
        if(process.env.REVIEW_ONLY==='archive-post'){await run.page.goto(`/projects/${archive.book}`);await verifyRestoredArchive(run,archive,other,db);}
        else await archiveReview(run,archive,other,db);
      });}finally{await finish(run);await db.end();}
      continue;
    }
    if(process.env.REVIEW_ONLY==='avatar'){
      const run=await contextFor(viewport,'empty','profile-avatar');
      try{await check(`${viewport.width} avatar and recipient files`,()=>profileAndPrivacy(run));}finally{await finish(run);}
      continue;
    }
    if (process.env.REVIEW_ONLY === 'places') {
      const run = await contextFor(viewport, 'owner', 'owner-places');
      try { await check(`${viewport.width} places`, () => places(run)); } finally { await finish(run); }
      continue;
    }
    await check(`${viewport.width} reference Saved`, () => referenceSaved(viewport));
    const ownerRun = await contextFor(viewport, 'owner', 'owner-places-account');
    try {
      await check(`${viewport.width} places`, () => places(ownerRun));
      await check(`${viewport.width} reports`, () => reportReview(ownerRun));
      await check(`${viewport.width} account`, () => utilities(ownerRun));
      await ownerRun.page.close();
      const emptyRun = await contextFor(viewport, 'empty', 'empty-account');
      try { await check(`${viewport.width} empty/shared account`, () => emptyAccount(emptyRun, ownerRun)); } finally { await finish(emptyRun); }
    } finally { await finish(ownerRun); }
    for (const role of ['editor','viewer']) {
      const run = await contextFor(viewport, role, `${role}-proof`);
      try { await check(`${viewport.width} ${role}`, () => sharedRole(run)); } finally { await finish(run); }
    }
  }
  if (failures.length) throw new Error(failures.join('\n'));
} finally {
  await browser.close();
  await writeFile(new URL('results.json', output), JSON.stringify({ imageService:process.env.STAGE1_IMAGE_COMMIT??null,records, failures }, null, 2));
}
