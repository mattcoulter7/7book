import { setTimeout as delay } from "node:timers/promises";
import { pool, transaction } from "../packages/db";
import { OllamaVision } from "../packages/ai";
import { checkpointBlobs, copyBlobs } from "./blob-ops";
import { reextractMetadata } from "../packages/domain/metadata";
import { id } from "../packages/contracts";
import { collectTrash } from "../packages/domain/asset-lifecycle";

const issuer = process.env.AUTH_ISSUER ?? "http://auth.7book.localhost:8080/application/o/7book/";
const authority = new URL(issuer).origin;
const flowSlug = "7book-owner-enrollment";
const invitationName = "7book-first-owner";
const invitationPath = "/stages/invitation/invitations/";
const bootstrapTokenPath = "/core/tokens/authentik-bootstrap-token/";

async function authentik(path: string, init: RequestInit = {}) {
  const token = process.env.AUTHENTIK_BOOTSTRAP_TOKEN;
  if (!token) throw new Error("Initial owner setup requires the authentik bootstrap token.");
  return fetch(authority + "/api/v3" + path, {
    ...init, redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authentik(path, init);
  if (!response.ok) throw new Error(`authentik returned HTTP ${response.status} for ${path}`);
  return response.json() as Promise<T>;
}

async function discover() {
  const url = new URL(issuer);
  url.pathname = `${url.pathname.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok || (await response.json()).issuer !== issuer) throw new Error("The 7book authentik issuer is unavailable or does not match.");
}

type Invitation = { pk: string; name: string; expires: string; single_use: boolean };

async function enrollOwner() {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      await discover();
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await delay(2000);
    }
  }
  await transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(71862)");
    const { rowCount } = await tx.query("SELECT 1 FROM app_profile WHERE is_owner");
    if (rowCount) {
      console.log("The 7book owner is already enrolled.");
      return;
    }
    const { pk: flow } = await getJson<{ pk: string }>(`/flows/instances/${flowSlug}/`);
    const { results: invitations } = await getJson<{ results: Invitation[] }>(`${invitationPath}?search=${invitationName}`);
    let invitation = invitations.find(({ name }) => name === invitationName);
    const { rowCount: issued } = await tx.query("SELECT 1 FROM service_setting WHERE key='owner_invitation_issued'");
    if (!invitation && issued) throw new Error("The original invitation is unavailable. Sign in with the enrolled identity or recover it in authentik.");
    if (!invitation) {
      invitation = await getJson<Invitation>(invitationPath, { method: "POST", body: JSON.stringify({
        name: invitationName, flow, expires: new Date(Date.now() + 48 * 3600_000).toISOString(), fixed_data: {}, single_use: true,
      }) });
    }
    if (!invitation.pk || !invitation.single_use || Date.parse(invitation.expires) <= Date.now()) {
      throw new Error("The first-owner invitation is invalid or expired. Review it in authentik.");
    }
    await tx.query("INSERT INTO service_setting(key,value) VALUES ('owner_invitation_issued','true') ON CONFLICT DO NOTHING");
    const link = new URL(`/if/flow/${flowSlug}/`, authority);
    link.searchParams.set("itoken", invitation.pk);
    console.log(`Open this one-use owner enrollment link in your browser\n${link.href}`);
  });
}

async function finishEnrollment() {
  const { rowCount } = await pool.query("SELECT 1 FROM app_profile WHERE is_owner AND enabled");
  if (!rowCount) throw new Error("Sign in as the enrolled owner before revoking the bootstrap token.");
  const response = await authentik(bootstrapTokenPath, { method: "DELETE" });
  if (!response.ok) throw new Error(`Could not revoke the bootstrap token (HTTP ${response.status}).`);
  console.log("The authentik bootstrap token was revoked.");
}

async function doctor() {
  const { rows: [database] } = await pool.query<{ version: string }>("SELECT extversion AS version FROM pg_extension WHERE extname='vector'");
  if (!database) throw new Error("The pgvector migration has not been applied.");
  await pool.query("SELECT name FROM schema_migration LIMIT 1");
  console.log(`PostgreSQL is reachable and pgvector ${database.version} is installed.`);
  await discover();
  console.log("The authentik discovery issuer matches the configured URL.");
  try {
    await new OllamaVision().verifyModel();
    console.log("The pinned Ollama model is available.");
  } catch {
    console.log("Ollama or its pinned model is unavailable.");
  }
}

async function run() {
  switch (process.argv[2] ?? "doctor") {
    case "doctor": return doctor();
    case "blobs": return copyBlobs(process.argv.includes("--copy"));
    case "backup-objects": return checkpointBlobs(false);
    case "restore-objects": return checkpointBlobs(true);
    case "photo-trash": {
      const limit = Number(process.argv[3] ?? 20);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Choose a batch size between 1 and 100.");
      const report = await collectTrash(limit, process.argv.includes("--purge"));
      console.log(JSON.stringify(report));
      if (report.failed) process.exitCode = 1;
      return;
    }
    case "metadata": {
      const limit = Number(process.argv[3] ?? 20);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Choose a batch size between 1 and 100.");
      const cursor = process.argv.find((argument) => argument.startsWith("--after="));
      const after = cursor ? id.parse(cursor.slice(8)) : null;
      const report = await reextractMetadata(limit, after, process.argv.includes("--write"));
      console.log(JSON.stringify(report));
      if (report.failed) process.exitCode = 1;
      return;
    }
    case "processing": {
      const { rows } = await pool.query("SELECT kind,state,count(*)::int AS count,min(created_at) AS oldest FROM processing_task GROUP BY kind,state ORDER BY kind,state");
      console.table(rows);
      return;
    }
    case "wave4-report": {
      const { rows } = await pool.query(`SELECT
        (SELECT count(*) FROM stripe_event_inbox WHERE state='dead') AS stripe_needs_review,
        (SELECT count(*) FROM stripe_event_inbox WHERE state='pending') AS stripe_pending,
        (SELECT count(*) FROM notification_delivery WHERE state='dead') AS email_needs_review,
        (SELECT count(*) FROM notification_delivery WHERE state='pending') AS email_pending,
        (SELECT count(*) FROM photo_processing_request WHERE state='waiting') AS photos_waiting,
        (SELECT count(*) FROM account_data_request WHERE state='requested') AS data_requests,
        (SELECT count(*) FROM project WHERE NOT library_import AND archived_at<now()-interval '30 days') AS books_archived_over_30_days,
        (SELECT count(*) FROM credit_lot l WHERE reserved<>(SELECT count(*) FROM credit_allocation a
          JOIN credit_reservation r ON r.id=a.reservation AND r.owner=a.owner WHERE a.lot=l.id AND r.state='reserved')) AS ledger_drift`);
      console.table(rows);
      if (Number(rows[0].ledger_drift) > 0) process.exitCode = 1;
      return;
    }
    case "replay": {
      const target = process.argv[3];
      if (!target || !/^[0-9a-f-]{36}$/iu.test(target)) throw new Error("Provide a processing stage ID.");
      const result = await pool.query(`UPDATE processing_task SET state='pending',attempt=0,available_at=now(),
        dispatched_at=NULL,error=NULL WHERE id=$1 AND state IN ('failed','blocked')`, [target]);
      if (!result.rowCount) throw new Error("The stage is unavailable for replay.");
      return;
    }
    case "enroll-owner": return enrollOwner();
    case "finish-enrollment": return finishEnrollment();
    default: throw new Error("Unknown 7book operation.");
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}).finally(() => pool.end());
