import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { BookError, id } from "@7book/contracts";
import { hasPhotoExtension, isPhotoArchive, takeoutMetadataGroup, maxArchiveBytes, maxPhotoBytes } from "@7book/contracts/photos";
import { pool, transaction } from "@7book/db";
import { storagePath } from "@7book/storage";
import { hosted, takeHostedUsage } from "./credits";
import { approvedPolicy } from "./hosted-policy";
import { googleOAuthClient } from "./google-oauth";
import { expeditePhotoUpload, photoStaging, registerPhotoUpload } from "./photo-ingestion";
import { registerBookIntent } from "./projects";

export const driveSelectionLimit = 20;
function encryptionKey() {
  const configured = process.env.GOOGLE_DRIVE_ENCRYPTION_KEY;
  if (configured) return Buffer.from(configured, "base64");
  const calendarKey = Buffer.from(process.env.GOOGLE_CALENDAR_ENCRYPTION_KEY ?? "", "base64");
  return calendarKey.length === 32 ? createHmac("sha256", calendarKey).update("7book:drive-picker:v1").digest() : Buffer.alloc(0);
}
const driveSecret = () => googleOAuthClient("DRIVE").clientSecret;
const driveScope = "https://www.googleapis.com/auth/drive.file";
const driveCallback = () => new URL("/api/drive/google/callback", process.env.APP_ORIGIN).href;
const stateDigest = (value: string) => createHash("sha256").update(value).digest("base64url");

export function googleDriveConfig() {
  const { clientId } = googleOAuthClient("DRIVE");
  const shared = Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());
  const mapsKey = process.env.GOOGLE_MAPS_BROWSER_KEY?.trim();
  const pickerKey = process.env.GOOGLE_DRIVE_PICKER_KEY?.trim();
  const projectNumber = /^(\d+)-/u.exec(clientId ?? "")?.[1];
  const apiKey = shared ? mapsKey || pickerKey : pickerKey || mapsKey;
  const appId = shared ? projectNumber || process.env.GOOGLE_DRIVE_PROJECT_NUMBER?.trim()
    : process.env.GOOGLE_DRIVE_PROJECT_NUMBER?.trim() || projectNumber;
  return clientId && apiKey && appId && /^\d+$/u.test(appId) && encryptionKey().length === 32 &&
    (!hosted || process.env.GOOGLE_DRIVE_APPROVED === "1" && approvedPolicy("privacy")) ? { clientId, apiKey, appId, redirect: Boolean(driveSecret() && process.env.APP_ORIGIN) } : null;
}

const fileId = z.string().regex(/^[\w-]{1,255}$/u);
export const driveImport = z.object({
  project: id, selection: id, bookIntent: id.optional(), token: z.string().regex(/^[\x21-\x7e]{1,4096}$/u),
  expiresIn: z.number().int().min(60).max(3600),
  files: z.array(z.object({ id: fileId, resourceKey: fileId.optional(), name: z.string().max(255).optional(), size: z.number().int().positive().max(maxArchiveBytes).optional() })).min(1).max(driveSelectionLimit),
});

function encrypt(token: string, selection: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv).setAAD(Buffer.from(selection));
  return Buffer.concat([iv, cipher.update(token), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

function decrypt(token: string, selection: string) {
  const sealed = Buffer.from(token, "base64");
  const cipher = createDecipheriv("aes-256-gcm", encryptionKey(), sealed.subarray(0, 12)).setAAD(Buffer.from(selection));
  cipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([cipher.update(sealed.subarray(12, -16)), cipher.final()]).toString();
}

export async function authorizeDrive(owner: string, project: string, bookIntent?: string) {
  const config = googleDriveConfig();
  if (!config?.redirect) throw new BookError("DRIVE_UNAVAILABLE", "Google Drive import is unavailable.", 503);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const inserted = await transaction(async (tx) => {
    if (bookIntent) await registerBookIntent(tx, owner, project, bookIntent);
    return tx.query(`INSERT INTO google_drive_authorization(owner,project,state,verifier,expires_at,book_intent)
      SELECT owner,id,$3,$4,now()+interval '10 minutes',$5 FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT conversion_draft`,
    [project, owner, stateDigest(state), verifier, bookIntent ?? null]);
  });
  if (!inserted.rowCount) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: driveCallback(), response_type: "code",
    scope: driveScope, state, code_challenge_method: "S256", code_challenge: stateDigest(verifier), prompt: "select_account" }).toString();
  return url.href;
}

export async function finishDriveAuthorization(owner: string, state: string, code: string) {
  const config = googleDriveConfig();
  if (!config?.redirect || !/^[\w-]{43}$/u.test(state) || !code || code.length > 8192) return null;
  const { rows: [session] } = await pool.query<{ id: string; project: string; verifier: string; book_intent: string | null }>(`WITH request AS (
      SELECT id,verifier FROM google_drive_authorization WHERE owner=$1 AND state=$2 AND verifier IS NOT NULL AND expires_at>now()
      FOR UPDATE
    ) UPDATE google_drive_authorization a SET verifier=NULL FROM request WHERE a.id=request.id
    RETURNING a.id,a.project,a.book_intent,request.verifier`, [owner, stateDigest(state)]);
  if (!session) return null;
  try {
    const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
      body: new URLSearchParams({ client_id: config.clientId, client_secret: driveSecret()!, redirect_uri: driveCallback(),
        grant_type: "authorization_code", code, code_verifier: session.verifier }) });
    if (!response.ok) return null;
    const token = z.object({ access_token: z.string().regex(/^[\x21-\x7e]{1,4096}$/u),
      expires_in: z.number().int().min(60).max(3600), scope: z.string() }).parse(await response.json());
    if (!token.scope.split(" ").includes(driveScope)) return null;
    await pool.query("UPDATE google_drive_authorization SET token=$2,expires_at=now()+$3*interval '1 second' WHERE id=$1",
      [session.id, encrypt(token.access_token, session.id), token.expires_in]);
    return { id: session.id, project: session.project, bookIntent: session.book_intent ?? undefined };
  } catch { return null; }
}

export async function readDriveAuthorization(owner: string, project: string, ticket: string) {
  const { rows: [session] } = await pool.query<{ token: string; expires_in: number }>(`SELECT a.token,
    floor(extract(epoch FROM a.expires_at-now()))::int AS expires_in FROM google_drive_authorization a
    JOIN project p ON p.id=a.project AND p.owner=a.owner AND p.archived_at IS NULL
    WHERE a.id=$1 AND a.owner=$2 AND a.project=$3 AND a.token IS NOT NULL AND a.expires_at>now()+interval '60 seconds'`,
  [ticket, owner, project]);
  return session ? { token: decrypt(session.token, ticket), expiresIn: session.expires_in } : null;
}

export async function pruneDriveAuthorizations() {
  await pool.query("DELETE FROM google_drive_authorization WHERE expires_at<now()");
}

export async function startDriveImport(owner: string, input: z.infer<typeof driveImport>) {
  if (!googleDriveConfig()) throw new BookError("DRIVE_UNAVAILABLE", "Google Drive import is unavailable.", 503);
  return transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["drive:" + owner]);
    const { rows: [existing] } = await tx.query<{ batch: string }>(`SELECT d.batch FROM google_drive_import d
      JOIN import_batch b ON b.id=d.batch WHERE coalesce(d.selection,d.id)=$1 AND b.owner=$2 ORDER BY (d.id=$1) DESC,b.created_at,b.id LIMIT 1`, [input.selection, owner]);
    if (existing) return existing.batch;
    const active = await tx.query(`SELECT 1 FROM google_drive_import d JOIN import_batch b ON b.id=d.batch
      WHERE b.owner=$1 AND b.canceled_at IS NULL AND d.state='importing' AND d.expires_at>now()`, [owner]);
    if (active.rowCount) throw new BookError("DRIVE_BUSY", "Wait for the current Google Drive transfer to finish.", 409);
    if (input.bookIntent) await registerBookIntent(tx, owner, input.project, input.bookIntent);
    if (hosted) await takeHostedUsage(tx, owner, "google_drive", 5);
    const files = [...new Map(input.files.map((file) => [file.id, file])).values()];
    const groups = files.filter((file) => file.name && isPhotoArchive(file.name)).map((file) => [file]);
    const photos = files.filter((file) => !file.name || !isPhotoArchive(file.name));
    if (photos.length) groups.push(photos);
    const batches: string[] = [];
    for (const [index, group] of groups.entries()) {
      const transfer = index === 0 ? input.selection : randomUUID();
      const name = group.length === 1 && group[0].name ? group[0].name : "Google Drive · " + group.length + " files";
      const { rows: [batch] } = await tx.query<{ id: string }>(`INSERT INTO import_batch(project,owner,client_key,archive_names,metadata_group,book_intent)
        SELECT id,owner,$3,ARRAY[$4::text],$5,$6 FROM project WHERE id=$1 AND owner=$2 AND archived_at IS NULL AND NOT conversion_draft RETURNING id`,
      [input.project, owner, transfer, name, group.length === 1 ? takeoutMetadataGroup(name) : null, input.bookIntent ?? null]);
      if (!batch) throw new BookError("BOOK_NOT_FOUND", "Book not found.", 404);
      batches.push(batch.id);
      await tx.query(`INSERT INTO google_drive_import(id,batch,token,expires_at,selection)
        VALUES ($1,$2,$3,now()+$4*interval '1 second',$5)`, [transfer, batch.id, encrypt(input.token, transfer), input.expiresIn - 30, input.selection]);
      for (const file of group) await tx.query(`INSERT INTO google_drive_item(import,file,resource_key,name,bytes)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [transfer, file.id, file.resourceKey ?? null, file.name ?? null, file.size ?? null]);
    }
    return batches[0];
  });
}

type Work = { id: string; owner: string; project: string; token: string; lease: string; attempts: number };
class DriveError extends Error {
  constructor(readonly status: number) { super("Google Drive transfer failed"); }
}

export async function processGoogleDrive(shutdown: AbortSignal) {
  if (!googleDriveConfig() || shutdown.aborted) return;
  await pool.query(`WITH expired AS (
      UPDATE google_drive_import d SET state='failed',token=NULL FROM import_batch b
      WHERE b.id=d.batch AND d.state='importing' AND (d.expires_at<=now() OR b.canceled_at IS NOT NULL)
        AND (d.lease_until IS NULL OR d.lease_until<now()) RETURNING d.id
    ) UPDATE upload_session u SET state='excluded',photo_hashes=ARRAY[]::text[],updated_at=now()
      FROM google_drive_item i JOIN expired ON expired.id=i.import
      WHERE u.id=i.upload AND i.state='pending' AND u.state='transferring' AND u.approval IS NULL`);
  const { rows: [work] } = await pool.query<Work>(`WITH next AS (
    SELECT d.id,b.owner,b.project FROM google_drive_import d JOIN import_batch b ON b.id=d.batch
    WHERE d.state='importing' AND d.expires_at>now() AND d.available_at<=now() AND b.canceled_at IS NULL
      AND (d.lease_until IS NULL OR d.lease_until<now())
    ORDER BY d.available_at LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  ) UPDATE google_drive_import d SET lease=gen_random_uuid(),lease_until=now()+interval '12 minutes'
    FROM next WHERE d.id=next.id RETURNING d.id,next.owner,next.project,d.token,d.lease,d.attempts`);
  if (!work) return;
  const { rows: [item] } = await pool.query<{ file: string; resource_key: string | null; upload: string }>(`
    SELECT file,resource_key,upload FROM google_drive_item WHERE import=$1 AND state='pending' ORDER BY file LIMIT 1`, [work.id]);
  if (!item) {
    await pool.query("UPDATE google_drive_import SET state='done',token=NULL,lease=NULL,lease_until=NULL WHERE id=$1 AND lease=$2", [work.id, work.lease]);
    return;
  }
  const target = storagePath(`${photoStaging}/${item.upload}`);
  const temp = target + "." + work.lease + ".part";
  const cancel = new AbortController();
  const signal = AbortSignal.any([shutdown, cancel.signal, AbortSignal.timeout(10 * 60_000)]);
  const watch = setInterval(() => {
    void pool.query(`SELECT 1 FROM google_drive_import d JOIN import_batch b ON b.id=d.batch
      WHERE d.id=$1 AND d.lease=$2 AND d.state='importing' AND b.canceled_at IS NULL AND b.owner=$3`,
    [work.id, work.lease, work.owner]).then((result) => { if (!result.rowCount) cancel.abort(); }).catch(() => cancel.abort());
  }, 3000);
  try {
    const auth = { Authorization: "Bearer " + decrypt(work.token, work.id),
      ...(item.resource_key ? { "X-Goog-Drive-Resource-Keys": item.file + "/" + item.resource_key } : {}) };
    const url = new URL("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(item.file));
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("fields", "name,size,capabilities(canDownload)");
    const get = async () => {
      const response = await fetch(url, { headers: auth, signal, redirect: "error" });
      if (!response.ok) throw new DriveError(response.status);
      return response;
    };
    const file = z.object({ name: z.string(), size: z.coerce.number().int().positive().optional(),
      capabilities: z.object({ canDownload: z.boolean().optional() }).optional() }).parse(await (await get()).json());
    const name = file.name.replace(/[/\\\p{Cc}]/gu, "").normalize("NFC").trim();
    const limit = isPhotoArchive(name) ? maxArchiveBytes : hasPhotoExtension(name) ? maxPhotoBytes : 0;
    if (name.length > 255 || !file.size || file.size > limit || file.capabilities?.canDownload === false) throw new DriveError(422);
    await pool.query("UPDATE google_drive_item SET name=$3,bytes=$4,transferred_bytes=0,started_at=now() WHERE import=$1 AND file=$2", [work.id,item.file,name,file.size]);
    const staged = await stat(target).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    // Reserve library quota before transferring bytes. Registration is idempotent on retries.
    await registerPhotoUpload({ owner: work.owner, project: work.project, batch: work.id, upload: item.upload, name, bytes: file.size, review: true });
    if (!staged || staged.size !== file.size) {
      url.searchParams.delete("fields");
      url.searchParams.set("alt", "media");
      const response = await get();
      if (!response.body) throw new DriveError(422);
      let bytes = 0;
      let lastProgress = 0;
      const meter = new Transform({ transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > file.size!) return done(new DriveError(422));
        if (Date.now() - lastProgress >= 2000) {
          lastProgress = Date.now();
          void pool.query("UPDATE google_drive_item i SET transferred_bytes=$3 FROM google_drive_import d WHERE i.import=d.id AND d.id=$1 AND i.file=$2 AND d.lease=$4", [work.id,item.file,bytes,work.lease]).then(() => done(null,chunk),done);
        } else done(null,chunk);
      } });
      await mkdir(dirname(target), { recursive: true });
      const reader = response.body.getReader();
      const input = Readable.from((async function* () {
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) return;
            yield part.value;
          }
        } finally { await reader.cancel().catch(() => {}); }
      })());
      await pipeline(input, meter, createWriteStream(temp, { flags: "wx", mode: 0o600 }), { signal });
      if (bytes !== file.size) throw new Error("Google Drive transfer was incomplete");
      signal.throwIfAborted();
      await rename(temp, target);
    }
    await expeditePhotoUpload(item.upload);
    await settle("done");
  } catch (error) {
    if (error instanceof DriveError && error.status === 401) {
      await pool.query("UPDATE google_drive_import SET expires_at=now(),lease=NULL,lease_until=NULL WHERE id=$1 AND lease=$2", [work.id, work.lease]);
    } else if (work.attempts >= 3 || error instanceof BookError || error instanceof DriveError && [403, 404, 422].includes(error.status)) {
      await settle("failed");
    } else {
      await pool.query(`UPDATE google_drive_import SET lease=NULL,lease_until=NULL,attempts=attempts+1,available_at=now()+interval '30 seconds'
        WHERE id=$1 AND lease=$2`, [work.id, work.lease]);
    }
  } finally {
    clearInterval(watch);
    await rm(temp, { force: true });
  }

  async function settle(state: "done" | "failed") {
    await transaction(async (tx) => {
      const updated = await tx.query("UPDATE google_drive_import SET lease=NULL,lease_until=NULL,attempts=0,available_at=now() WHERE id=$1 AND lease=$2", [work.id, work.lease]);
      if (!updated.rowCount) return;
      await tx.query("UPDATE google_drive_item SET state=$3,resource_key=NULL,transferred_bytes=CASE WHEN $3='done' THEN coalesce(bytes,transferred_bytes) ELSE transferred_bytes END WHERE import=$1 AND file=$2", [work.id, item.file, state]);
      if (state === "failed") await tx.query(`UPDATE upload_session SET state='excluded',photo_hashes=ARRAY[]::text[],updated_at=now()
        WHERE id=$1 AND state='transferring' AND approval IS NULL`, [item.upload]);
    });
  }
}
