import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { BookError } from "@7book/contracts";
import { pool, type Tx } from "@7book/db";
import { googleOAuthClient } from "./google-oauth";
import { scheduleOwnerCalendar } from "./place-work";
import { calendarFileOnly, contextEnabled } from "./context-types";

const scope = "https://www.googleapis.com/auth/calendar.readonly";
const hash = (text: string) => createHash("sha256").update(text).digest("base64url");
const key = () => Buffer.from(process.env.GOOGLE_CALENDAR_ENCRYPTION_KEY ?? "", "base64");
const callback = () => new URL("/api/calendar/google/callback", process.env.APP_ORIGIN).href;
const sharedProject = () => process.env.GOOGLE_CALENDAR_SHARED_PROJECT === "1" ||
  Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim());

async function withConnectionLock<T>(owner: string, run: (client: Tx) => Promise<T>) {
  const client = await pool.connect();
  const lock = `calendar:${owner}`;
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [lock]);
    return await run(client);
  } finally {
    try { await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [lock]); }
    finally { client.release(); }
  }
}

export function googleCalendarEnabled() {
  return !calendarFileOnly() && Boolean(googleOAuthClient("CALENDAR").clientId && googleOAuthClient("CALENDAR").clientSecret && key().length === 32 &&
    /^https:\/\/|^http:\/\/(?:localhost|127\.0\.0\.1)(?=[:/]|$)/u.test(process.env.APP_ORIGIN ?? ""));
}

export async function calendarRetired() {
  return calendarFileOnly() || Boolean((await pool.query("SELECT 1 FROM service_setting WHERE key='v21_calendar_file_only' AND value='true'::jsonb")).rowCount);
}

function encryptRefreshToken(token: string, owner: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce).setAAD(Buffer.from(`calendar:${owner}`));
  return Buffer.concat([nonce, cipher.update(token, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
}

function decryptRefreshToken(value: string, owner: string) {
  const bytes = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12)).setAAD(Buffer.from(`calendar:${owner}`));
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString("utf8");
}

export async function googleCalendarStatus(owner: string) {
  const { rows: [connection] } = await pool.query<{ needs_reconnect: boolean }>("SELECT needs_reconnect FROM google_calendar_connection WHERE owner=$1", [owner]);
  const fileOnly = await calendarRetired();
  return { enabled: googleCalendarEnabled() && !contextEnabled() && !fileOnly, connected: Boolean(connection), needsReconnect: Boolean(connection?.needs_reconnect), sharedProject: sharedProject(), imports: contextEnabled() || fileOnly, fileOnly };
}

export async function startGoogleCalendar(owner: string) {
  if (contextEnabled() || await calendarRetired() || !googleCalendarEnabled()) throw new BookError("CALENDAR_UNAVAILABLE", "Calendar connection is unavailable.", 503);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  await withConnectionLock(owner, (client) => client.query(`INSERT INTO google_calendar_authorization(owner,state_hash,verifier,expires_at)
    VALUES ($1,$2,$3,now()+interval '10 minutes') ON CONFLICT(owner) DO UPDATE SET
    state_hash=excluded.state_hash,verifier=excluded.verifier,expires_at=excluded.expires_at,exchanging=false`, [owner, hash(state), verifier]));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: googleOAuthClient("CALENDAR").clientId!, redirect_uri: callback(), response_type: "code",
    scope, state, code_challenge: hash(verifier), code_challenge_method: "S256", access_type: "offline", prompt: "consent select_account" }).toString();
  return url.href;
}

class CalendarError extends Error {
  constructor(readonly status: number) { super("Calendar service unavailable"); }
}

async function googleFetch(url: string | URL, init?: RequestInit) {
  if (await calendarRetired()) throw new CalendarError(410);
  const timeout = AbortSignal.timeout(12_000);
  return fetch(url, { ...init, redirect: "error", signal: init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout });
}

async function exchange(parameters: Record<string, string>, signal?: AbortSignal) {
  const result = await googleFetch("https://oauth2.googleapis.com/token", { method: "POST", signal, body: new URLSearchParams({
    client_id: googleOAuthClient("CALENDAR").clientId!, client_secret: googleOAuthClient("CALENDAR").clientSecret!, ...parameters,
  }) });
  if (!result.ok) throw new CalendarError(result.status);
  return z.object({ access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(8192).optional(),
    expires_in: z.number().positive(), scope: z.string().optional() }).parse(await result.json());
}

async function revoke(token: string) {
  if (sharedProject()) return;
  await googleFetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }) }).catch(() => null);
}

export async function connectGoogleCalendar(owner: string, code: string | null, state: string) {
  if (contextEnabled() || await calendarRetired() || !googleCalendarEnabled() || !/^[\w-]{43}$/u.test(state) || !code || code.length > 8192) return false;
  return withConnectionLock(owner, (client) => finishCalendarConnection(client, owner, code, state));
}

async function finishCalendarConnection(client: Tx, owner: string, code: string, state: string) {
  const stateHash = hash(state);
  const { rows: [entry] } = await client.query<{ verifier: string }>(`UPDATE google_calendar_authorization SET exchanging=true
    WHERE owner=$1 AND state_hash=$2 AND NOT exchanging AND expires_at>now() RETURNING verifier`, [owner, stateHash]);
  if (!entry) return false;
  let newToken: string | undefined;
  try {
    const token = await exchange({ code, grant_type: "authorization_code", redirect_uri: callback(), code_verifier: entry.verifier });
    newToken = token.refresh_token;
    if (!newToken || !token.scope?.split(" ").includes(scope)) return false;
    const sealed = encryptRefreshToken(newToken, owner);
    await client.query("BEGIN");
    try {
      const removed = await client.query(`DELETE FROM google_calendar_authorization WHERE owner=$1 AND state_hash=$2 AND exchanging
        AND EXISTS (SELECT 1 FROM app_profile WHERE id=$1 AND enabled AND onboarded)
        AND NOT EXISTS (SELECT 1 FROM service_setting WHERE key='v21_calendar_file_only' AND value='true'::jsonb)
        AND NOT EXISTS (SELECT 1 FROM account_data_request WHERE owner=$1 AND kind='close' AND state='requested')`, [owner, stateHash]);
      const connected = Boolean(removed.rowCount);
      if (connected) {
        await client.query("DELETE FROM google_calendar_connection WHERE owner=$1", [owner]);
        await client.query("INSERT INTO google_calendar_connection(owner,refresh_secret) VALUES ($1,$2)", [owner, sealed]);
        await scheduleOwnerCalendar(client, owner);
      }
      await client.query("COMMIT");
      if (connected) newToken = undefined;
      return connected;
    } catch (error) { await client.query("ROLLBACK"); throw error; }
  } catch { return false; }
  finally {
    await client.query("DELETE FROM google_calendar_authorization WHERE owner=$1 AND state_hash=$2", [owner, stateHash]);
    if (newToken && !await calendarRetired()) await revoke(newToken);
  }
}

export async function disconnectGoogleCalendar(owner: string) {
  await withConnectionLock(owner, async (client) => {
    await client.query("BEGIN");
    let connection: { id: string; refresh_secret: string } | undefined;
    try {
    await client.query("DELETE FROM google_calendar_authorization WHERE owner=$1", [owner]);
    const { rows } = await client.query<{ id: string; refresh_secret: string }>(
      "DELETE FROM google_calendar_connection WHERE owner=$1 RETURNING id,refresh_secret", [owner]);
    connection = rows[0];
    await client.query("DELETE FROM place_resolution_candidate WHERE owner=$1", [owner]);
    await client.query("DELETE FROM book_place_resolution_candidate WHERE owner=$1", [owner]);
    await scheduleOwnerCalendar(client, owner);
    await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    if (connection) {
      accessTokens.delete(connection.id);
      for (const [key, cached] of eventWindows) if (cached.connection === connection.id) eventWindows.delete(key);
      if (!sharedProject() && !await calendarRetired()) {
        try { await revoke(decryptRefreshToken(connection.refresh_secret, owner)); } catch { /* The connection has been removed locally. */ }
      }
    }
  });
}

const eventTime = z.object({ dateTime: z.string().optional(), timeZone: z.string().optional() });
const calendarEvent = z.object({ summary: z.string().max(512).optional().catch(undefined), location: z.string().max(512).optional().catch(undefined),
  status: z.string().optional(), start: eventTime.optional(), end: eventTime.optional(),
  attendees: z.array(z.object({ self: z.boolean().optional(), responseStatus: z.string().optional() })).optional() });
const calendarPage = z.object({ items: z.array(calendarEvent).default([]), nextPageToken: z.string().optional() });
export type CalendarEvent = z.infer<typeof calendarEvent>;
export type CalendarConnection = { owner: string; connection: string; refresh_secret: string };

const accessTokens = new Map<string, { until: number; access: string; calendars?: string[] }>();
const eventWindows = new Map<string, { connection: string; until: number; result: Promise<CalendarEvent[]> }>();
const calendarListPage = z.object({ items: z.array(z.object({ id: z.string() })).default([]), nextPageToken: z.string().optional() });

export async function calendarEvents(connection: CalendarConnection, from: number, to: number, signal?: AbortSignal,
  stillConnected?: () => Promise<boolean>) {
  if (await calendarRetired()) return [];
  try {
    let token = accessTokens.get(connection.connection);
    if (!token || token.until < Date.now()) {
      const refresh = decryptRefreshToken(connection.refresh_secret, connection.owner);
      const result = await exchange({ grant_type: "refresh_token", refresh_token: refresh }, signal);
      token = { until: Date.now() + Math.max(0, result.expires_in - 60) * 1000, access: result.access_token };
      if (accessTokens.size >= 64) accessTokens.delete(accessTokens.keys().next().value!);
      accessTokens.set(connection.connection, token);
    }
    const headers = { Authorization: `Bearer ${token.access}` };
    if (!token.calendars) {
      const url = new URL("https://www.googleapis.com/calendar/v3/users/me/calendarList");
      url.search = new URLSearchParams({ minAccessRole: "reader", showHidden: "true", maxResults: "250", fields: "nextPageToken,items(id)" }).toString();
      const ids = new Set<string>();
      for (;;) {
        if (await calendarRetired() || stillConnected && !await stillConnected()) return [];
        const response = await googleFetch(url, { signal, headers });
        if (!response.ok) throw new CalendarError(response.status);
        const { items, nextPageToken } = calendarListPage.parse(await response.json());
        items.forEach(({ id }) => ids.add(id));
        if (!nextPageToken) break;
        url.searchParams.set("pageToken", nextPageToken);
      }
      token.calendars = [...ids];
    }
    const found: CalendarEvent[] = [];
    for (const calendar of token.calendars) {
      const url = new URL("https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(calendar) + "/events");
      url.search = new URLSearchParams({ timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
        singleEvents: "true", eventTypes: "default", showDeleted: "false", maxResults: "250",
        fields: "nextPageToken,items(summary,location,status,start(dateTime,timeZone),end(dateTime,timeZone),attendees(self,responseStatus))" }).toString();
      for (;;) {
        if (await calendarRetired() || stillConnected && !await stillConnected()) return [];
        const response = await googleFetch(url, { signal, headers });
        if ([403, 404, 410].includes(response.status)) break;
        if (!response.ok) throw new CalendarError(response.status);
        const { items, nextPageToken } = calendarPage.parse(await response.json());
        found.push(...items);
        if (!nextPageToken) break;
        url.searchParams.set("pageToken", nextPageToken);
      }
    }
    return found;
  } catch (error) {
    if (error instanceof CalendarError && [400, 401, 403].includes(error.status)) {
      await pool.query("UPDATE google_calendar_connection SET needs_reconnect=true WHERE id=$1 AND owner=$2", [connection.connection, connection.owner]);
      accessTokens.delete(connection.connection);
    }
    throw error;
  }
}

/** Share an authorised local-day lookup between legacy and place-day work in the worker. */
export async function calendarEventsForDay(connection: CalendarConnection, day: string, signal?: AbortSignal) {
  const stillConnected = async () => !await calendarRetired() && Boolean((await pool.query(`SELECT 1 FROM google_calendar_connection c
    JOIN app_profile p ON p.id=c.owner AND p.enabled WHERE c.id=$1 AND c.owner=$2 AND NOT c.needs_reconnect
    AND NOT EXISTS(SELECT 1 FROM account_data_request WHERE owner=c.owner AND kind='close' AND state='requested')`,
  [connection.connection, connection.owner])).rowCount);
  signal?.throwIfAborted();
  const key = `${connection.owner}:${connection.connection}:${day}`;
  if (!await stillConnected()) {
    eventWindows.delete(key);
    return [];
  }
  let cached = eventWindows.get(key);
  if (!cached || cached.until < Date.now()) {
    if (eventWindows.size >= 64) eventWindows.delete(eventWindows.keys().next().value!);
    const hour = 3_600_000;
    const from = Date.parse(day + "T00:00:00Z") - 16 * hour;
    const result = calendarEvents(connection, from, from + 56 * hour, AbortSignal.timeout(60_000), stillConnected);
    cached = { connection: connection.connection, until: Date.now() + 300_000, result };
    eventWindows.set(key, cached);
    result.catch(() => { if (eventWindows.get(key)?.result === result) eventWindows.delete(key); });
    setTimeout(() => { if (eventWindows.get(key)?.result === result) eventWindows.delete(key); }, 300_000).unref();
  }
  const events = await cached.result;
  signal?.throwIfAborted();
  if (await stillConnected()) return events;
  eventWindows.delete(key);
  return [];
}
