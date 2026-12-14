import { buffer } from "node:stream/consumers";
import { lock } from "@7book/ai";
import { normalizeMetadata, type Place, type RawMetadata } from "@7book/clustering/metadata";
import { distanceKm } from "@7book/clustering";
import { pool, transaction } from "@7book/db";
import { readBlob } from "@7book/storage";
import { calendarCandidates, calendarWindow, corroborateCalendarPlace, expectedScene, sameVenue } from "./calendar-place-evidence";
import { calendarEvents, googleCalendarEnabled, type CalendarConnection } from "./google-calendar";
import { hosted } from "./credits";
import { queueGrouping } from "./memory-grouping";
import { searchPhotoPlaces } from "./photo-place";

type Ticket = CalendarConnection & { asset: string; lease: string; raw: RawMetadata; image: string; sign: string | null };
type Outcome = { state: "matched" | "suggested"; name: string; point: Place | null; regions: string[] } | null;

async function activeTicket(ticket: Ticket) {
  const result = await pool.query(`SELECT 1 FROM google_calendar_photo_place work
    JOIN google_calendar_connection c ON c.id=work.connection AND NOT c.needs_reconnect
    JOIN asset a ON a.id=work.asset AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL
    WHERE work.asset=$1 AND work.lease=$2 AND NOT EXISTS(
      SELECT 1 FROM account_data_request WHERE owner=work.owner AND kind='close' AND state='requested')`, [ticket.asset, ticket.lease]);
  return Boolean(result.rowCount);
}

async function claim() {
  const { rows: [ticket] } = await pool.query<Ticket>(`WITH candidate AS (
    SELECT a.id AS asset,c.owner,c.id AS connection,c.refresh_secret,m.raw,d.storage_key AS image,
      vision.result->>'venueText' AS sign
    FROM google_calendar_connection c JOIN app_profile actor ON actor.id=c.owner AND actor.enabled AND actor.onboarded
    JOIN asset a ON a.owner=c.owner AND a.deleted_at IS NULL AND a.processing_canceled_at IS NULL AND a.state='ready'
    JOIN asset_metadata m ON m.asset=a.id
    JOIN asset_derivative d ON d.asset=a.id AND d.purpose='analysis' AND d.preprocess_version=$1
    LEFT JOIN google_calendar_photo_place prior ON prior.asset=a.id
    LEFT JOIN LATERAL (SELECT result FROM asset_analysis WHERE asset=a.id AND input_checksum=d.checksum AND result ? 'venueText'
      ORDER BY created_at DESC LIMIT 1) vision ON true
    WHERE NOT c.needs_reconnect AND (prior.asset IS NULL OR prior.state='checking' AND prior.checked_at<now()-interval '5 minutes')
    AND NOT EXISTS (SELECT 1 FROM account_data_request r WHERE r.owner=c.owner AND r.kind='close' AND r.state='requested')
    ORDER BY a.created_at DESC,a.id LIMIT 1 FOR UPDATE OF m SKIP LOCKED
  ), reserved AS (
    INSERT INTO google_calendar_photo_place(asset,owner,connection,state,lease)
    SELECT asset,owner,connection,'checking',gen_random_uuid() FROM candidate
    ON CONFLICT(asset) DO UPDATE SET checked_at=now(),lease=excluded.lease WHERE google_calendar_photo_place.state='checking'
      AND google_calendar_photo_place.checked_at<now()-interval '5 minutes' RETURNING asset,lease
  ) SELECT candidate.*,reserved.lease FROM candidate JOIN reserved USING(asset)`, [lock.preprocessingVersion]);
  return ticket;
}

async function takeCalendarBudget(owner: string) {
  if (!hosted) return true;
  const maximum = Number(process.env.HOSTED_MAX_EDITORIAL_ATTEMPTS_PER_DAY);
  if (!Number.isSafeInteger(maximum) || maximum < 1) return false;
  const { rowCount } = await pool.query(`INSERT INTO provider_usage_daily(day,kind,count)
    SELECT (now() AT TIME ZONE 'UTC')::date,'calendar-place',1 FROM billing_account
    WHERE owner=$1 AND NOT frozen AND inactive_at IS NULL AND NOT EXISTS(
      SELECT 1 FROM account_data_request WHERE owner=$1 AND kind='close' AND state='requested')
    ON CONFLICT(day,kind) DO UPDATE SET count=provider_usage_daily.count+1 WHERE provider_usage_daily.count<$2 RETURNING count`, [owner, maximum]);
  return Boolean(rowCount);
}

export async function matchCalendarPhoto(ticket: Ticket, signal?: AbortSignal): Promise<Outcome> {
  const photo = normalizeMetadata(ticket.raw);
  if (photo.label || photo.placeConflict || photo.placeSource === "Your correction") return null;
  const window = calendarWindow(photo);
  if (!window) return null;
  if (!await activeTicket(ticket)) return null;
  const events = calendarCandidates(await calendarEvents(ticket, window.from, window.to, signal, () => activeTicket(ticket)), window, photo.localDateTime);
  const chosen = events.length === 1 ? events[0] : events.find((event) => ticket.sign && sameVenue(event.location.split(",")[0], ticket.sign));
  if (!chosen) return null;
  if (!await activeTicket(ticket)) return null;
  const venueHint = chosen.location.split(",")[0].trim();
  const venues = await searchPhotoPlaces(chosen.location, photo.place ?? undefined, signal, true);
  const possible = venues.filter((place) => place.specific && sameVenue(place.placeLabel, venueHint)
    && (!photo.place || distanceKm(photo.place, place) <= .25));
  const venue = possible.length === 1 ? possible[0] : undefined;
  if (photo.place && !venue) return null;
  const signMatches = ticket.sign && sameVenue(ticket.sign, venue?.placeLabel ?? venueHint);
  const scene = chosen.scene ?? expectedScene(venue?.category ?? "");
  const publicName = venue?.placeLabel;
  const name = (publicName || venueHint).slice(0, 100);
  if (!/\p{L}/u.test(name) || /[<>\p{Cc}]/u.test(name) || !publicName && !signMatches && /^\d/u.test(name)
    || !scene && !publicName && !signMatches) return null;
  const suggestion = { state: "suggested" as const, name, point: venue ?? null, regions: venue?.regions ?? [] };
  if (signMatches) return { ...suggestion, state: venue ? "matched" : "suggested" };
  if (!venue || !scene || !chosen.inside) return suggestion;
  if (!await activeTicket(ticket)) return null;
  if (!await takeCalendarBudget(ticket.owner)) throw new Error("Place matching will try again later.");
  const image = await buffer(await readBlob(ticket.image));
  if (!await activeTicket(ticket)) return null;
  const proof = await corroborateCalendarPlace(image, { publicName, scene }, signal);
  if (proof === "contradiction") return null;
  const gpsMatches = Boolean(photo.place && window.explicit && distanceKm(photo.place, venue) <= .15);
  return proof === "venue-sign" || proof === "venue-scene" && gpsMatches ? { ...suggestion, state: "matched" } : suggestion;
}

export async function processGoogleCalendarPlaces(signal?: AbortSignal) {
  if (!googleCalendarEnabled() || signal?.aborted) return;
  const ticket = await claim();
  if (!ticket) return;
  const revoked = new AbortController();
  const watch = setInterval(() => {
    void activeTicket(ticket).then((active) => { if (!active) revoked.abort(); }).catch(() => revoked.abort());
  }, 500);
  const combined = signal ? AbortSignal.any([signal, revoked.signal]) : revoked.signal;
  let result: Outcome;
  try { result = await matchCalendarPhoto(ticket, combined); }
  catch (error) { if (combined.aborted) return; throw error; }
  finally { clearInterval(watch); }
  if (combined.aborted) return;
  await transaction(async (tx) => {
    const { rowCount } = await tx.query(`UPDATE google_calendar_photo_place SET lease=NULL,checked_at=now(),
      state=$4,name=$5,latitude=$6,longitude=$7,regions=$8
      WHERE asset=$1 AND connection=$2 AND lease=$3 AND NOT EXISTS(
        SELECT 1 FROM account_data_request WHERE owner=$9 AND kind='close' AND state='requested')`,
    [ticket.asset, ticket.connection, ticket.lease, result?.state ?? "none", result?.name ?? null,
      result?.point?.latitude ?? null, result?.point?.longitude ?? null, JSON.stringify(result?.regions ?? []), ticket.owner]);
    if (!rowCount || result?.state !== "matched") return;
    const { rows: books } = await tx.query<{ project: string }>(`SELECT pa.project FROM project_asset pa JOIN project p ON p.id=pa.project
      WHERE pa.asset=$1 AND pa.included AND p.archived_at IS NULL AND NOT p.library_import`, [ticket.asset]);
    for (const book of books) await queueGrouping(tx, book.project, ticket.asset);
    await tx.query(`UPDATE memory m SET automatic_title_attempted=false WHERE NOT m.title_manual AND m.title='Untitled memory'
      AND EXISTS (SELECT 1 FROM memory_asset WHERE memory=m.id AND asset=$1)`, [ticket.asset]);
  });
}
