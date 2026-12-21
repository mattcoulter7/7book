import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { BookError } from "@7book/contracts";
import { hasPhotoExtension, maxPhotoBytes } from "@7book/contracts/photos";
import { pool, transaction } from "@7book/db";
import { storagePath } from "@7book/storage";
import { hosted, takeHostedUsage, termsVersion } from "./credits";
import { expeditePhotoUpload, photoStaging, registerPhotoUpload } from "./photo-ingestion";
import { registerBookIntent } from "./projects";
import { approvedPolicy } from "./hosted-policy";
import { googleOAuthClient } from "./google-oauth";
import { cancelActivity } from "./cancel-activity";

const api = "https://photospicker.googleapis.com/v1";
const scope = "https://www.googleapis.com/auth/photospicker.mediaitems.readonly";
const callback = () => new URL("/api/imports/google/callback", process.env.APP_ORIGIN).href;
const key = () => Buffer.from(process.env.GOOGLE_PICKER_ENCRYPTION_KEY ?? "", "base64");
const sha = (value: string) => createHash("sha256").update(value).digest("base64url");
export const googlePickerEnabled = hosted && process.env.GOOGLE_PICKER_APPROVED === "1"
  && process.env.AI_PRIVACY_MODE !== "external" && Boolean(termsVersion && approvedPolicy("privacy")) && key().length === 32
  && Boolean(googleOAuthClient("PICKER").clientId && googleOAuthClient("PICKER").clientSecret && process.env.APP_ORIGIN?.startsWith("https://"));

function seal(token: string, id: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce).setAAD(Buffer.from(id));
  return Buffer.concat([nonce, cipher.update(token, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

function unseal(value: string, id: string) {
  const bytes = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12)).setAAD(Buffer.from(id));
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString("utf8");
}

class PickerError extends Error {
  constructor(readonly status: number) { super("Google Photos import"); }
}

async function provider(url: string, init: RequestInit = {}, token?: string) {
  const response = await fetch(url, { ...init, redirect: "error", signal: init.signal ?? AbortSignal.timeout(15_000),
    headers: { ...init.headers, ...(token ? { Authorization: "Bearer " + token } : {}) } });
  if (!response.ok) throw new PickerError(response.status);
  return response;
}

export async function startGooglePicker(owner: string, project: string, bookIntent?: string) {
  if (!googlePickerEnabled) throw new BookError("IMPORT_UNAVAILABLE", "Google Photos import is currently unavailable.", 503);
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  await transaction(async (tx) => {
    if (bookIntent) await registerBookIntent(tx, owner, project, bookIntent);
    await takeHostedUsage(tx, owner, "google_picker", 5);
    const { rowCount } = await tx.query(`INSERT INTO google_photo_import(owner,project,state,claim,verifier,terms_version,expires_at,book_intent)
      SELECT owner,id,'authorization',$3,$4,$5,now()+interval '10 minutes',$6 FROM project
      WHERE owner=$1 AND id=$2 AND archived_at IS NULL AND NOT conversion_draft
      ON CONFLICT(owner) WHERE state IN ('authorization','connecting','picking','importing') DO NOTHING`,
    [owner, project, sha(state), verifier, termsVersion, bookIntent ?? null]);
    if (!rowCount) throw new BookError("IMPORT_ALREADY_OPEN", "Finish your open selection before starting another one.", 409);
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  Object.entries({ client_id: googleOAuthClient("PICKER").clientId!, response_type: "code", redirect_uri: callback(),
    scope, state, code_challenge: sha(verifier), code_challenge_method: "S256", access_type: "online", prompt: "select_account" })
    .forEach(([name, value]) => url.searchParams.set(name, value));
  return url.href;
}

const sessionShape = z.object({ id: z.string().min(1).max(4096), pickerUri: z.url().optional(), expireTime: z.iso.datetime().optional(),
  mediaItemsSet: z.boolean().optional(), pollingConfig: z.object({ pollInterval: z.string().optional(), timeoutIn: z.string().optional() }).optional() });
const seconds = (value?: string) => /^\d+(\.\d+)?s$/u.test(value ?? "") ? Number(value!.slice(0, -1)) : null;

export async function connectGooglePicker(owner: string, code: string | null, state: string) {
  if (!googlePickerEnabled || !/^[\w-]{43}$/u.test(state)) return null;
  const { rows: [entry] } = await pool.query<{ id: string; verifier: string }>(`UPDATE google_photo_import SET state='connecting'
    WHERE owner=$1 AND claim=$2 AND state='authorization' AND expires_at>now() RETURNING id,verifier`, [owner, sha(state)]);
  if (!entry) return null;
  try {
    if (!code) throw new PickerError(403);
    const response = await provider("https://oauth2.googleapis.com/token", { method: "POST", body: new URLSearchParams({
      client_id: googleOAuthClient("PICKER").clientId!, client_secret: googleOAuthClient("PICKER").clientSecret!,
      code, grant_type: "authorization_code", redirect_uri: callback(), code_verifier: entry.verifier,
    }) });
    const token = z.object({ access_token: z.string().max(8000), expires_in: z.number().positive(), scope: z.string() }).parse(await response.json());
    if (!token.scope.split(" ").includes(scope)) throw new PickerError(403);
    const opened = await provider(api + "/sessions", { method: "POST", body: JSON.stringify({ pickingConfig: { maxItemCount: "200" } }),
      headers: { "Content-Type": "application/json" } }, token.access_token);
    const session = sessionShape.parse(await opened.json());
    const uri = new URL(session.pickerUri!);
    if (uri.origin !== "https://photos.google.com" || uri.username || uri.password) throw new PickerError(400);
    const expiry = Math.min(Date.now() + Math.min(55 * 60, token.expires_in, seconds(session.pollingConfig?.timeoutIn) ?? 3300) * 1000,
      session.expireTime ? Date.parse(session.expireTime) : Infinity);
    const poll = Math.min(120, Math.max(1, Math.ceil(seconds(session.pollingConfig?.pollInterval) ?? 5)));
    await pool.query(`UPDATE google_photo_import SET state='picking',verifier=NULL,claim=NULL,token=$2,picker_session=$3,
      picker_uri=$4,poll_seconds=$5,expires_at=$6,available_at=now()+($5::int*interval '1 second')
      WHERE id=$1 AND owner=$7 AND state='connecting'`, [entry.id, seal(token.access_token, entry.id), session.id,
      uri.href, poll, new Date(expiry), owner]);
  } catch {
    await pool.query(`UPDATE google_photo_import SET state='failed',verifier=NULL,claim=NULL,token=NULL
      WHERE id=$1 AND owner=$2 AND state='connecting'`, [entry.id, owner]);
  }
  return entry.id;
}

const pageShape = z.object({
  mediaItems: z.array(z.object({ id: z.string().max(4096), type: z.string(), mediaFile: z.object({
    baseUrl: z.url(), filename: z.string().max(1024), mimeType: z.string(),
  }) })).max(100).optional(),
  nextPageToken: z.string().max(8192).optional(),
});
type Ticket = { id: string; owner: string; project: string; state: string; token: string; picker_session: string; book_intent: string | null;
  poll_seconds: number; cursor: string | null; lease: string; attempts: number };
type Media = NonNullable<z.infer<typeof pageShape>["mediaItems"]>[number];

async function importSelected(ticket: Ticket, media: Media, token: string) {
  const { rows: [item] } = await pool.query<{ upload: string; state: string }>(`INSERT INTO google_photo_import_item(import,source_hash)
    VALUES ($1,$2) ON CONFLICT(import,source_hash) DO UPDATE SET source_hash=excluded.source_hash RETURNING upload,state`,
  [ticket.id, sha(media.id)]);
  if (item.state !== "pending") return;
  const name = media.mediaFile.filename.replace(/[/\\\p{Cc}]/gu, "").normalize("NFC").trim();
  const url = new URL(media.mediaFile.baseUrl);
  if (media.type !== "PHOTO" || !media.mediaFile.mimeType.startsWith("image/") || !hasPhotoExtension(name) || name.length > 255 ||
    url.protocol !== "https:" || !/^lh[1-9]\.googleusercontent\.com$/u.test(url.hostname) || url.port || url.username ||
    url.password || !url.pathname.startsWith("/p/") || url.search || url.hash) {
    await pool.query("UPDATE google_photo_import_item SET state='skipped' WHERE upload=$1", [item.upload]);
    return;
  }
  const target = storagePath(`${photoStaging}/${item.upload}`);
  const temp = target + "." + randomUUID() + ".part";
  const signal = AbortSignal.timeout(45_000);
  try {
    const response = await provider(url.href + "=d", { signal }, token);
    if (!response.body || Number(response.headers.get("content-length")) > maxPhotoBytes) throw new PickerError(413);
    let bytes = 0;
    const reader = response.body.getReader();
    const input = Readable.from((async function* () {
      try {
        for (;;) { const part = await reader.read(); if (part.done) break; yield part.value; }
      } finally { await reader.cancel().catch(() => {}); }
    })());
    const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      done(bytes > maxPhotoBytes ? new PickerError(413) : null, chunk);
    } });
    await mkdir(dirname(target), { recursive: true });
    await pipeline(input, meter, createWriteStream(temp, { flags: "wx", mode: 0o600 }), { signal });
    if (!bytes) throw new PickerError(422);
    await registerPhotoUpload({ owner: ticket.owner, project: ticket.project, batch: ticket.id, upload: item.upload, name, bytes, review: true, bookIntent: ticket.book_intent ?? undefined });
    await rename(temp, target);
    await expeditePhotoUpload(item.upload);
    await pool.query("UPDATE google_photo_import_item SET state='queued' WHERE upload=$1", [item.upload]);
  } catch (error) {
    if (error instanceof BookError && [404, 409, 413, 429].includes(error.status) ||
      error instanceof PickerError && [404, 413, 422].includes(error.status)) {
      await pool.query("UPDATE google_photo_import_item SET state='skipped' WHERE upload=$1", [item.upload]);
      return;
    }
    throw error;
  } finally { await rm(temp, { force: true }); }
}

export async function processGooglePicker() {
  if (!googlePickerEnabled) return;
  await pool.query(`UPDATE google_photo_import SET state='failed',claim=NULL,verifier=NULL,token=NULL,picker_uri=NULL
    WHERE state IN ('authorization','connecting','picking','importing') AND expires_at<=now()
      AND (lease_until IS NULL OR lease_until<now())`);
  const { rows: [ticket] } = await pool.query<Ticket>(`UPDATE google_photo_import SET lease=gen_random_uuid(),lease_until=now()+interval '6 minutes'
    WHERE id=(SELECT id FROM google_photo_import WHERE state IN ('picking','importing') AND expires_at>now() AND available_at<=now()
      AND (lease_until IS NULL OR lease_until<now()) ORDER BY available_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
  if (!ticket) return;
  const token = unseal(ticket.token, ticket.id);
  const sessionUrl = api + "/sessions/" + encodeURIComponent(ticket.picker_session);
  try {
    if (ticket.state === "picking") {
      const status = sessionShape.parse(await (await provider(sessionUrl, {}, token)).json());
      const poll = Math.min(120, Math.max(1, Math.ceil(seconds(status.pollingConfig?.pollInterval) ?? ticket.poll_seconds)));
      await pool.query(`UPDATE google_photo_import SET state=$3,available_at=now()+($4::int*interval '1 second'),lease=NULL,lease_until=NULL,attempts=0
        WHERE id=$1 AND lease=$2`, [ticket.id, ticket.lease, status.mediaItemsSet ? "importing" : "picking", status.mediaItemsSet ? 0 : poll]);
      return;
    }
    const query = new URLSearchParams({ sessionId: ticket.picker_session, pageSize: "5" });
    if (ticket.cursor) query.set("pageToken", ticket.cursor);
    const result = pageShape.parse(await (await provider(api + "/mediaItems?" + query, {}, token)).json());
    for (const item of result.mediaItems ?? []) {
      if (!(await pool.query("SELECT 1 FROM google_photo_import WHERE id=$1 AND lease=$2 AND state='importing'", [ticket.id, ticket.lease])).rowCount) return;
      await importSelected(ticket, item, token);
    }
    if (!result.nextPageToken) await provider(sessionUrl, { method: "DELETE" }, token).catch(() => {});
    await pool.query(`UPDATE google_photo_import SET state=$3,cursor=$4,available_at=now(),lease=NULL,lease_until=NULL,attempts=0,
      token=CASE WHEN $4::text IS NULL THEN NULL ELSE token END,picker_uri=CASE WHEN $4::text IS NULL THEN NULL ELSE picker_uri END
      WHERE id=$1 AND lease=$2`, [ticket.id, ticket.lease, result.nextPageToken ? "importing" : "done", result.nextPageToken ?? null]);
  } catch (error) {
    const terminal = ticket.attempts >= 5 || error instanceof PickerError && [400, 401, 403, 404].includes(error.status);
    await pool.query(`UPDATE google_photo_import SET state=CASE WHEN $3 THEN 'failed' ELSE state END,attempts=attempts+1,
      token=CASE WHEN $3 THEN NULL ELSE token END,lease=NULL,lease_until=NULL,available_at=now()+interval '30 seconds'
      WHERE id=$1 AND lease=$2`, [ticket.id, ticket.lease, terminal]);
  }
}

export async function readGoogleImport(owner: string, id: string) {
  const { rows: [ticket] } = await pool.query<{ project: string; library: boolean; book_intent: string | null; draft: string | null; state: string; picker_uri: string | null; queued: number; skipped: number }>(
    `SELECT g.project,p.library_import AS library,g.book_intent,i.project AS draft,g.state,g.picker_uri,
      (SELECT count(*)::int FROM google_photo_import_item WHERE import=g.id AND state='queued') AS queued,
      (SELECT count(*)::int FROM google_photo_import_item WHERE import=g.id AND state='skipped') AS skipped
      FROM google_photo_import g JOIN project p ON p.id=g.project AND p.owner=g.owner
      LEFT JOIN book_import_intent i ON i.owner=g.owner AND i.request_key=g.book_intent WHERE g.owner=$1 AND g.id=$2`, [owner, id]);
  return ticket ?? null;
}

export async function cancelGoogleImport(owner: string, id: string) {
  const { rows: [ticket] } = await pool.query<{ project: string; token: string | null; picker_session: string | null }>(
    "SELECT project,token,picker_session FROM google_photo_import WHERE id=$1 AND owner=$2 AND state IN ('authorization','connecting','picking','importing')", [id, owner]);
  if (!ticket) return;
  await cancelActivity(owner, { project: ticket.project, batch: id });
  if (ticket?.picker_session && ticket.token) await provider(api + "/sessions/" + encodeURIComponent(ticket.picker_session),
    { method: "DELETE" }, unseal(ticket.token, id)).catch(() => {});
}
