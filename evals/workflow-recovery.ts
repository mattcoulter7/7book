import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Kafka, logLevel } from "kafkajs";
import { pool, transaction } from "../packages/db";
import { immutableOriginal, storagePath } from "../packages/storage";
import { lock } from "../packages/ai";

type State = { state: string; attempt: number; generation: number; lease_token: string | null; wait: number };
const grade = { grade: 2, evidence: "Visible detail in the fixture" };
const assessment = { axes: { impact: grade, composition: grade, lightColour: grade, technical: grade, timing: grade },
  positive: "Visible detail", limitation: null, sceneTags: [], shotType: "wide", uncertainty: "medium",
  technicalFlags: [], observation: "A fixture photograph", period: "unknown" };
const version = "recovery-fixture-" + randomUUID();
let mode: "limit" | "hold" | "denied" | "unavailable" | "ready" = "limit";
let calls = 0;
const server = createServer((request, response) => {
  request.resume();
  calls++;
  if (mode === "hold") return;
  if (mode === "limit") {
    mode = "ready";
    response.writeHead(429, { "Retry-After": "18" }).end();
    return;
  }
  if (mode === "denied") { response.writeHead(401).end(); return; }
  if (mode === "unavailable") { response.writeHead(503).end(); return; }
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    model: "fixture", choices: [{ message: { content: JSON.stringify(assessment) } }],
  }));
});

async function awaitStage(stage: string, name: string, accept: (state: State) => boolean, timeout = 65_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const { rows: [row] } = await pool.query<State>(`SELECT state,attempt,generation,lease_token,
      extract(epoch FROM available_at-now())::float AS wait FROM processing_task WHERE id=$1`, [stage]);
    if (row && accept(row)) return row;
    await delay(300);
  }
  throw new Error("Timed out waiting for " + name);
}

async function fixture(attempts = 5) {
  const asset = randomUUID(), owner = randomUUID(), stage = randomUUID();
  const photo = ".local/fixtures/scene-1.jpg";
  const original = await immutableOriginal(owner, photo);
  const derivative = `derivatives/${owner}/${asset}/v${lock.preprocessingVersion}/analysis.jpg`;
  await mkdir(dirname(storagePath(derivative)), { recursive: true });
  await copyFile(photo, storagePath(derivative));
  await transaction(async (tx) => {
    await tx.query("INSERT INTO app_profile(id,issuer,subject,display_name,onboarded,timezone) VALUES ($1::uuid,'recovery-fixture',$1::text,'Recovery fixture',true,'UTC')", [owner]);
    await tx.query(`INSERT INTO asset(id,owner,sha256,original_key,bytes,name,state) VALUES ($1,$2,$3,$4,1,'Recovery fixture','ready')`,
      [asset, owner, original.sha, original.key]);
    await tx.query(`INSERT INTO asset_derivative(asset,purpose,preprocess_version,storage_key,width,height,checksum)
      VALUES ($1,'analysis',$2,$3,100,100,$4)`, [asset, lock.preprocessingVersion, derivative, original.sha]);
    await tx.query("INSERT INTO processing_task(id,kind,input_key,payload,max_attempts) VALUES ($1,'vision',$2,$3,$4)",
      [stage, `${asset}:${version}:${original.sha}`, { asset, checksum: original.sha }, attempts]);
  });
  return { stage, asset };
}

async function replayDelivery(stage: string, asset: string) {
  const { rows } = await pool.query<{ id: string; generation: number }>(`SELECT id,generation FROM workflow_outbox WHERE stage=$1
    AND event_type='stage.requested' ORDER BY generation`, [stage]);
  assert.equal(rows.length, 2);
  const topic = "7book.stage.requests.v1";
  const kafka = new Kafka({ brokers: (process.env.KAFKA_BROKERS ?? "127.0.0.1:9092").split(","), logLevel: logLevel.NOTHING });
  const admin = kafka.admin(), producer = kafka.producer();
  await Promise.all([admin.connect(), producer.connect()]);
  try {
    const messages = [rows[1], rows[0], rows[1]].map(({ id, generation }) => ({ key: asset,
      value: JSON.stringify({ eventId: id, schemaVersion: 1, type: "stage.requested", stageId: stage, generation, occurredAt: new Date().toISOString() }) }));
    const [sent] = await producer.send({ topic, messages });
    const committed = BigInt(sent.baseOffset!) + BigInt(messages.length);
    for (let count = 0; count < 40; count++) {
      const [received] = await admin.fetchOffsets({ groupId: version, topics: [topic] });
      const partition = received?.partitions.find((item) => item.partition === sent.partition);
      if (partition && BigInt(partition.offset) >= committed) return;
      await delay(250);
    }
    throw new Error("The consumer did not acknowledge the replayed messages.");
  } finally { await Promise.all([producer.disconnect(), admin.disconnect()]); }
}

async function run() {
  const { rows: [{ current_database: database }] } = await pool.query("SELECT current_database()");
  assert.match(database, /^wave3_faults(?:_[a-z0-9_]+)?$/u, "Use a fresh isolated recovery database and broker.");
  assert.equal(process.env.BLOB_BACKEND ?? "local", "local");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const listening = server.address();
  assert.ok(listening && typeof listening !== "string");
  const launch = () => spawn(process.execPath, ["--import", "tsx", "apps/worker/main.ts"], { stdio: "inherit", env: {
    ...process.env, LITELLM_URL: `http://127.0.0.1:${listening.port}`, LITELLM_KEY: "fixture", ASSESSMENT_ROUTE_VERSION: version, KAFKA_GROUP_ID: version,
  } });
  let worker: ChildProcess | undefined;
  async function stop() {
    if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
    const exit = new Promise<void>((resolve) => worker?.once("exit", () => resolve()));
    worker.kill("SIGKILL");
    await exit;
  }
  async function singleResult(asset: string) {
    const { rows: [{ count }] } = await pool.query(`SELECT count(*)::int AS count FROM asset_analysis WHERE asset=$1 AND kind='instagram_worthiness_v3'`, [asset]);
    assert.equal(count, 1);
  }
  try {
    worker = launch();
    const retry = await fixture();
    const pending = await awaitStage(retry.stage, "provider backoff", (row) => row.state === "pending" && row.attempt === 1);
    assert.ok(pending.wait > 16);
    assert.equal(calls, 1);
    const retried = await awaitStage(retry.stage, "provider retry", (row) => row.state === "done");
    assert.equal(retried.attempt, 2);
    await singleResult(retry.asset);
    console.log("HTTP 429 honored Retry-After and committed one result after automatic retry");
    await replayDelivery(retry.stage, retry.asset);
    await singleResult(retry.asset);
    assert.equal(calls, 2);
    console.log("The consumer acknowledged duplicate and out-of-order messages with no repeated execution");

    mode = "hold";
    const calledBefore = calls;
    const crashed = await fixture();
    const running = await awaitStage(crashed.stage, "held provider request", (row) => row.state === "running");
    assert.ok(running.lease_token);
    for (let count = 0; calls === calledBefore && count < 30; count++) await delay(100);
    assert.equal(calls, calledBefore + 1);
    await stop();
    await pool.query("UPDATE processing_task SET lease_until=now()-interval '1 second' WHERE id=$1", [crashed.stage]);
    mode = "ready";
    worker = launch();
    const recovered = await awaitStage(crashed.stage, "worker crash recovery", (row) => row.state === "done");
    assert.ok(recovered.generation > running.generation);
    const stale = await pool.query("UPDATE processing_task SET state='failed' WHERE id=$1 AND lease_token=$2", [crashed.stage, running.lease_token]);
    assert.equal(stale.rowCount, 0);
    await singleResult(crashed.asset);
    console.log("A replacement worker recovered an expired lease and rejected the stale token");

    mode = "denied";
    const blocked = await fixture();
    await awaitStage(blocked.stage, "blocked provider configuration", (row) => row.state === "blocked" && row.attempt === 0);
    mode = "ready";
    await pool.query("UPDATE processing_task SET available_at=now() WHERE id=$1", [blocked.stage]);
    await awaitStage(blocked.stage, "blocked provider resumed", (row) => row.state === "done");
    await singleResult(blocked.asset);
    console.log("An authorization failure blocked the stage and a healthy provider resumed it");

    mode = "unavailable";
    const exhausted = await fixture(1);
    await awaitStage(exhausted.stage, "finite retry budget", (row) => row.state === "failed");
    for (let count = 0; count < 40; count++) {
      const delivery = await pool.query(`SELECT 1 FROM workflow_outbox WHERE stage=$1 AND event_type='stage.deadletter' AND published_at IS NOT NULL`, [exhausted.stage]);
      if (delivery.rowCount) { console.log("Exhausting the retry budget published an operator dead letter"); return; }
      await delay(250);
    }
    throw new Error("The dead letter was not published.");
  } finally {
    await stop();
    server.closeAllConnections();
    server.close();
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
