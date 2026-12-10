import { pool, type Tx } from "@7book/db";

export const notificationKinds = {
  payment: ["Payment received", "Billing & credits", "/billing"],
  payment_issue: ["Payment needs attention", "Billing & credits", "/billing"],
  refund: ["Refund updated", "Billing & credits", "/billing"],
  dispute: ["Payment dispute updated", "Billing & credits", "/billing"],
  credits_waiting: ["Photo processing is waiting for credits", "See credits", "/billing"],
  archived: ["Book moved to Archive", "See Archive", "/archive"],
  photos_archived: ["Photos moved to Archive", "See Archive", "/archive"],
  inactive: ["Your account has been inactive for 90 days", "Open your account", "/profile"],
  inactivity_warning: ["Your account will pause after 90 days of inactivity", "Open your account", "/profile"],
  paid_inactive: ["You last used 7book 90 days ago", "Open your account", "/profile"],
  closure: ["Account closure requested", "Privacy & data", "/privacy"],
  book_ready: ["Your book is ready to download", "See your books", "/"],
  book_export_failed: ["Your book export couldn’t finish", "See your books", "/"],
  book_created: ["Book created", "See your books", "/"],
  archive_import_scanned: ["ZIP scan complete", "See your photos", "/photos"],
  archive_import_failed: ["This ZIP could not be opened safely", "See import help", "/help"],
} as const;

type Kind = keyof typeof notificationKinds;
type Details = { amount?: number; currency?: string; reference?: string; imported?: number; skipped?: number; deadline?: string };

export async function notify(tx: Tx, owner: string, kind: Kind, key: string, details: Details = {}) {
  await tx.query(`WITH event AS (
    INSERT INTO notification_event(owner,kind,business_key,details) VALUES ($1,$2,$3,$4)
    ON CONFLICT(owner,business_key) DO NOTHING RETURNING id
  ) INSERT INTO notification_delivery(event,recipient,state)
    SELECT event.id,p.verified_email,CASE WHEN p.verified_email IS NULL THEN 'suppressed' ELSE 'pending' END
    FROM event CROSS JOIN app_profile p WHERE p.id=$1`, [owner, kind, key, details]);
}

type EventRow = { id: string; kind: Kind; details: Details; created_at: Date; read_at: Date | null };

export function describeNotification(event: EventRow) {
  const [title, action, url] = notificationKinds[event.kind];
  const amount = event.details.amount;
  const currency = event.details.currency;
  const text = typeof amount === "number" && currency === "aud"
    ? new Intl.NumberFormat("en-AU", { style: "currency", currency, currencyDisplay: "code" }).format(amount / 100)
    : event.kind === "archive_import_scanned" ? `${event.details.imported} files queued or matched. ${event.details.skipped} skipped.`
    : event.details.deadline ? `${event.kind === "inactivity_warning" ? "Pauses from" : "Restore until"}
      ${new Date(event.details.deadline).toISOString().slice(0, 10)} UTC.` : null;
  return { id: event.id, title, action, url, text, createdAt: event.created_at, readAt: event.read_at };
}

export async function readNotifications(owner: string, before?: string) {
  const { rows } = await pool.query<EventRow>(`SELECT id,kind,details,created_at,read_at FROM notification_event
    WHERE owner=$1 AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 30`, [owner, before ?? null]);
  return rows.map(describeNotification);
}

export async function notificationSnapshot(owner: string) {
  const [latest, count] = await Promise.all([readNotifications(owner),
    pool.query<{ unread: number }>("SELECT count(*)::int AS unread FROM notification_event WHERE owner=$1 AND read_at IS NULL", [owner])]);
  return { latest, unread: count.rows[0].unread, hasOlder: latest.length === 30 };
}

export async function markNotificationsRead(owner: string, id?: string) {
  await pool.query("UPDATE notification_event SET read_at=now() WHERE owner=$1 AND read_at IS NULL AND ($2::bigint IS NULL OR id=$2)",
    [owner, id ?? null]);
}
