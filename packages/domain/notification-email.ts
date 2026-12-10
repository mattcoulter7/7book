import nodemailer from "nodemailer";
import { pool } from "@7book/db";
import { describeNotification } from "./notifications";

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
let transport: ReturnType<typeof nodemailer.createTransport> | undefined;

export async function deliverNotificationEmail() {
  const smtp = process.env.NOTIFICATION_SMTP_URL;
  const from = process.env.NOTIFICATION_FROM;
  const origin = process.env.APP_ORIGIN;
  if (!smtp || !from || !origin) return;
  transport ??= nodemailer.createTransport(smtp, { disableFileAccess: true, disableUrlAccess: true });
  const { rows: [delivery] } = await pool.query<Parameters<typeof describeNotification>[0] & {
    recipient: string; lease: string; attempts: number;
  }>(`WITH picked AS (
      SELECT event FROM notification_delivery WHERE state='pending' AND recipient IS NOT NULL
        AND available_at<=now() AND (lease_until IS NULL OR lease_until<now())
      ORDER BY available_at,event LIMIT 1 FOR UPDATE SKIP LOCKED
    ), claim AS (
      UPDATE notification_delivery d SET lease=gen_random_uuid(),lease_until=now()+interval '5 minutes',attempts=attempts+1
      FROM picked WHERE d.event=picked.event RETURNING d.*
    ) SELECT e.id,e.kind,e.details,e.created_at,e.read_at,claim.recipient,claim.lease,claim.attempts
      FROM claim JOIN notification_event e ON e.id=claim.event`);
  if (!delivery) return;
  try {
    const event = describeNotification(delivery);
    const url = new URL(event.url, origin);
    const support = new URL("/contact", origin);
    const info = await transport.sendMail({
      to: delivery.recipient, from, subject: event.title, messageId: `<notification.${event.id}@${url.hostname}>`,
      text: [event.title, event.text, `${event.action} ${url.href}`, `7book support ${support.href}`].filter(Boolean).join("\n\n"),
      html: `<main><h1>${escape(event.title)}</h1>${event.text ? `<p>${escape(event.text)}</p>` : ""}
        <p><a href="${escape(url.href)}">${escape(event.action)}</a></p><p><a href="${escape(support.href)}">7book support</a></p></main>`,
    });
    if (!info.accepted.length) throw new Error("Email not accepted");
    await pool.query(`UPDATE notification_delivery SET state='sent',lease=NULL,lease_until=NULL,recipient=NULL,sent_at=now(),provider_id=$3
      WHERE event=$1 AND lease=$2`, [delivery.id, delivery.lease, info.messageId]);
  } catch {
    await pool.query(`UPDATE notification_delivery SET state=CASE WHEN attempts>=8 THEN 'dead' ELSE 'pending' END,
      recipient=CASE WHEN attempts>=8 THEN NULL ELSE recipient END,lease=NULL,lease_until=NULL,
      available_at=now()+($3::int*interval '1 second') WHERE event=$1 AND lease=$2`,
    [delivery.id, delivery.lease, Math.min(86400, 30 * 2 ** delivery.attempts)]);
  }
}
