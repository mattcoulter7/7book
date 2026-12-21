import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { pool, transaction } from "@7book/db";
import { selectivePlaceVision } from "@7book/domain/place-vision";
import type { IngestionTask } from "@7book/domain/task-state";
import type { ProviderPlace } from "@7book/domain/place-providers";

async function main() {
  assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/seven_v2_e2e");
  assert.equal(process.env.SEVEN_DEPLOYMENT_MODE, "self-hosted");
  const { owner, assets } = JSON.parse(await readFile(".local/v2-ingestion-evidence/fixture.json", "utf8"));
  const asset = assets[0];
  const candidate: ProviderPlace = { id: "geoapify:vision-fixture-" + randomUUID(), externalId: "vision-fixture", label: "Fixture Public Museum",
    point: { latitude: -37.8, longitude: 145 }, source: "geoapify", kind: "venue" };
  const privatePlace: ProviderPlace = { ...candidate, id: randomUUID(), source: "personal", label: "Private family reference" };
  const task = await transaction(async (tx) => {
    const { rows: [window] } = await tx.query<{ id: string }>("INSERT INTO place_resolution_window(owner,window_key) VALUES($1,$2) RETURNING id", [owner, "vision-fixture:" + randomUUID()]);
    const { rows: [task] } = await tx.query<IngestionTask>(`INSERT INTO processing_task(owner,kind,input_key,payload,state,lease_token,lease_until)
      VALUES($1,'resolve_places',$2::uuid::text,jsonb_build_object('window',$2::uuid),'running',gen_random_uuid(),now()+interval '5 minutes') RETURNING *`, [owner, window.id]);
    return task;
  });
  process.env.PLACE_SELECTIVE_VISION = "1";
  process.env.LITELLM_URL = "http://vision-fixture.test";
  process.env.LITELLM_KEY = "fixture-no-live-calls";
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).origin, "http://vision-fixture.test");
    const request = JSON.parse(String(init?.body));
    assert.equal(request.model, "photo-context-suggestion");
    const prompt = request.messages[0].content[0].text as string;
    assert.equal(prompt.includes(privatePlace.label), false);
    assert.equal(request.messages[0].content[1].type, "image_url");
    calls++;
    if (calls === 1) assert.equal(prompt.includes(candidate.label), false);
    else assert.ok(prompt.includes(candidate.label));
    if (calls === 2) return new Response("temporary fixture outage", { status: 503 });
    return Response.json({ choices: [{ message: { content: JSON.stringify(calls === 1 ? { sign: candidate.label } : { candidate: "1", evidence: "visible-sign" }) } }] });
  };
  try {
    const resolve = () => selectivePlaceVision(owner, asset, [candidate, privatePlace], task, new AbortController().signal);
    await pool.query(`INSERT INTO service_setting(key,value) VALUES('place_vision_consented_owners',jsonb_build_object($1::text,false))
      ON CONFLICT(key) DO UPDATE SET value=service_setting.value||excluded.value`, [owner]);
    assert.equal(await resolve(), null);
    assert.equal(calls, 0);
    await pool.query("UPDATE service_setting SET value=value||jsonb_build_object($1::text,true) WHERE key='place_vision_consented_owners'", [owner]);
    await assert.rejects(resolve());
    const result = await resolve();
    assert.equal(result?.candidate, candidate.id);
    assert.equal(result?.sign, candidate.label);
    assert.equal(result?.calls, 1);
    assert.equal((await resolve())?.calls, 0);
    assert.equal(calls, 3);
    await pool.query("UPDATE service_setting SET value=value-$1::text WHERE key='place_vision_consented_owners'", [owner]);
    assert.equal(await resolve(), null);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = original;
    await pool.query("UPDATE service_setting SET value=value-$1::text WHERE key='place_vision_consented_owners'", [owner]);
    await pool.query("UPDATE processing_task SET state='canceled',lease_token=NULL,lease_until=NULL WHERE id=$1", [task.id]);
  }
  console.log("Selective vision consent, separated transcription, private candidate exclusion, transient retry and cached replay passed against deterministic HTTP fixture.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
