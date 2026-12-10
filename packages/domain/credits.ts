import { BookError } from "@7book/contracts";
import { pool, transaction, type Tx } from "@7book/db";

export const hosted = process.env.SEVEN_DEPLOYMENT_MODE === "hosted";
export const creditPriceCents = 15;
export const termsVersion = process.env.HOSTED_TERMS_VERSION ?? "";

export function originalPhotoLimit() {
  const configured = Number(process.env.PHOTO_QUOTA_BYTES);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : (hosted ? 20 : 50) * 1024 ** 3;
}

type LotKind = "free" | "plus" | "pack" | "adjustment";
type Action = "grant" | "reserve" | "consume" | "release" | "expire" | "reverse";

export async function lockBilling(tx: Tx, owner: string) {
  await tx.query("INSERT INTO billing_account(owner) VALUES ($1) ON CONFLICT DO NOTHING", [owner]);
  const { rows: [account] } = await tx.query<{ stripe_customer: string | null; frozen: boolean; inactive_at: Date | null }>(
    `SELECT stripe_customer,frozen OR EXISTS (SELECT 1 FROM billing_dispute WHERE owner=$1
       AND status NOT IN ('won','warning_closed','prevented')) AS frozen,inactive_at FROM billing_account WHERE owner=$1 FOR UPDATE`, [owner]);
  return account;
}

type CreditPhoto = { id: string; name: string };
async function record(tx: Tx, owner: string, lot: string, action: Action, amount: number, key: string, photo?: CreditPhoto) {
  await tx.query("INSERT INTO credit_entry(owner,lot,action,amount,business_key,photo_asset,photo_name) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [owner, lot, action, amount, key, photo?.id ?? null, photo?.name ?? null]);
}

export async function grantCredit(tx: Tx, owner: string, kind: LotKind, source: string, amount: number, from: Date, until: Date | null) {
  const { rows: [lot] } = await tx.query<{ id: string }>(`INSERT INTO credit_lot(owner,kind,source,granted,available,effective_at,expires_at)
    VALUES ($1,$2,$3,$4,$4,$5,$6) ON CONFLICT (owner,source) DO NOTHING RETURNING id`, [owner, kind, source, amount, from, until]);
  if (lot) await record(tx, owner, lot.id, "grant", amount, "grant:" + source);
  return Boolean(lot);
}

async function expire(tx: Tx, owner: string, now: Date) {
  const { rows } = await tx.query<{ id: string; available: number }>(`WITH expired AS (
    SELECT id,available FROM credit_lot WHERE owner=$1 AND available>0 AND expires_at<=$2
  ) UPDATE credit_lot lot SET available=0,retired=lot.retired+expired.available FROM expired
    WHERE lot.id=expired.id RETURNING lot.id,expired.available`, [owner, now]);
  for (const lot of rows) await record(tx, owner, lot.id, "expire", lot.available, "expire:" + lot.id);
}

export async function reverseAllowance(tx: Tx, owner: string, source: string, refund: string, target: number) {
  const { rows: [lot] } = await tx.query<{ id: string; available: number; retired: number; reserved: number; refund_target: number }>(
    `UPDATE credit_lot SET refund_target=greatest(refund_target,least(granted,$3))
      WHERE owner=$1 AND source=$2 AND kind IN ('pack','plus') RETURNING id,available,retired,reserved,refund_target`, [owner, source, target]);
  if (!lot) return;
  const shortage = Math.max(0, lot.refund_target - lot.retired);
  const units = Math.min(shortage, lot.available);
  if (units) {
    await tx.query("UPDATE credit_lot SET available=available-$2,retired=retired+$2 WHERE id=$1", [lot.id, units]);
    await record(tx, owner, lot.id, "reverse", units, "reverse:" + refund);
  }
  if (shortage > units + lot.reserved) await tx.query("UPDATE billing_account SET frozen=true WHERE owner=$1", [owner]);
}

export async function reserveCredit(tx: Tx, owner: string, now = new Date()) {
  const account = await lockBilling(tx, owner);
  if (account.frozen || account.inactive_at || (await tx.query(`SELECT 1 FROM account_data_request
    WHERE owner=$1 AND kind='close' AND state='requested'`, [owner])).rowCount) return null;
  await expire(tx, owner, now);
  const { rows: [lot] } = await tx.query<{ id: string }>(`SELECT id FROM credit_lot
    WHERE owner=$1 AND effective_at<=$2 AND (expires_at IS NULL OR expires_at>$2) AND available>0
    ORDER BY expires_at NULLS LAST,effective_at,id LIMIT 1`, [owner, now]);
  if (!lot) return null;
  const { rows: [reservation] } = await tx.query<{ id: string }>(
    "INSERT INTO credit_reservation(owner) VALUES ($1) RETURNING id", [owner]);
  await tx.query("INSERT INTO credit_allocation(reservation,owner,lot) VALUES ($1,$2,$3)", [reservation.id, owner, lot.id]);
  await tx.query("UPDATE credit_lot SET available=available-1,reserved=reserved+1 WHERE id=$1", [lot.id]);
  await record(tx, owner, lot.id, "reserve", 1, "reserve:" + reservation.id);
  return reservation.id;
}

export async function settleCredit(tx: Tx, owner: string, reservation: string, consume: boolean, now = new Date(), photo?: CreditPhoto) {
  await lockBilling(tx, owner);
  const { rows: [lot] } = await tx.query<{ lot: string; expired: boolean; refunded: boolean }>(`SELECT a.lot,
    coalesce(l.expires_at<=$3,false) AS expired,l.refund_target>l.retired AS refunded
    FROM credit_allocation a JOIN credit_lot l ON l.id=a.lot WHERE a.reservation=$1 AND a.owner=$2`, [reservation, owner, now]);
  if (!lot) return;
  const spent = consume && !lot.refunded;
  const retire = !spent && (lot.refunded || lot.expired);
  const action = spent ? "consume" : "release";
  const { rowCount } = await tx.query("UPDATE credit_reservation SET state=$3 WHERE id=$1 AND owner=$2 AND state='reserved'",
    [reservation, owner, spent ? "consumed" : "released"]);
  if (!rowCount) return;
  await tx.query(`UPDATE credit_lot SET reserved=reserved-1,consumed=consumed+$2,available=available+$3,retired=retired+$4
    WHERE id=$1`, [lot.lot, Number(spent), Number(!spent && !retire), Number(retire)]);
  await record(tx, owner, lot.lot, action, 1, action + ":" + reservation, spent ? photo : undefined);
  if (retire) await record(tx, owner, lot.lot, lot.refunded ? "reverse" : "expire", 1, "retired-release:" + reservation);
  return spent;
}

export async function getCreditBalance(owner: string) {
  return transaction(async (tx) => {
    const now = new Date();
    const account = await lockBilling(tx, owner);
    await expire(tx, owner, now);
    const { rows: [balance] } = await tx.query<{
      available: number; reserved: number;
    }>(`SELECT coalesce(sum(available) FILTER (WHERE effective_at<=$2),0)::int AS available,
      coalesce(sum(reserved),0)::int AS reserved
      FROM credit_lot WHERE owner=$1`, [owner, now]);
    const { rows: [storage] } = await tx.query<{ bytes: string }>(
      "SELECT coalesce(sum(bytes),0)::bigint AS bytes FROM asset WHERE owner=$1", [owner]);
    return { ...balance, frozen: account.frozen, inactive: Boolean(account.inactive_at),
      storageBytes: Number(storage.bytes), storageLimitBytes: originalPhotoLimit() };
  });
}

export async function readCreditHistory(owner: string, before?: string) {
  const cursor = before && /^\d{1,18}$/u.test(before) ? before : null;
  const { rows } = await pool.query<{ id: string; action: "grant" | "consume" | "expire" | "reverse"; amount: number;
    created_at: Date; photo_name: string | null; photo_asset: string | null; current_photo: string | null; purchase: boolean }>(`
    SELECT e.id::text,e.action,e.amount,e.created_at,e.photo_name,e.photo_asset,a.id AS current_photo,l.kind='pack' AS purchase
    FROM credit_entry e JOIN credit_lot l ON l.id=e.lot AND l.owner=e.owner
    LEFT JOIN asset a ON a.id=e.photo_asset AND a.owner=e.owner AND a.deleted_at IS NULL
    WHERE e.owner=$1 AND ($2::bigint IS NULL OR e.id<$2) AND e.action IN ('grant','consume','expire','reverse')
    ORDER BY e.id DESC LIMIT 51`, [owner, cursor]);
  return { entries: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
}

export async function recordAccountActivity(owner: string) {
  await pool.query(`INSERT INTO billing_account(owner) VALUES ($1) ON CONFLICT(owner) DO UPDATE
    SET last_active_at=now(),inactive_at=NULL
    WHERE (billing_account.inactive_at IS NOT NULL OR billing_account.last_active_at<now()-interval '1 hour')
      AND NOT EXISTS (SELECT 1 FROM account_data_request WHERE owner=$1 AND kind='close' AND state='requested')`, [owner]);
}

export async function takeHostedUsage(tx: Tx, owner: string, kind: string, limit: number) {
  const account = await lockBilling(tx, owner);
  if (account.frozen || account.inactive_at || (await tx.query(`SELECT 1 FROM account_data_request
    WHERE owner=$1 AND kind='close' AND state='requested'`, [owner])).rowCount)
    throw new BookError("ACCOUNT_RESTRICTED", "New processing is paused for this account.", 409);
  const { rowCount } = await tx.query(`INSERT INTO usage_daily(owner,day,kind,count) VALUES ($1,(now() AT TIME ZONE 'UTC')::date,$2,1)
    ON CONFLICT(owner,day,kind) DO UPDATE SET count=usage_daily.count+1 WHERE usage_daily.count<$3 RETURNING count`, [owner, kind, limit]);
  if (!rowCount) throw new BookError("DAILY_LIMIT", "Today’s limit has been reached. Try again tomorrow.", 429);
}
