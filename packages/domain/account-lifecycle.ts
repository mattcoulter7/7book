import { BookError } from "@7book/contracts";
import { pool, transaction } from "@7book/db";
import { hosted, lockBilling } from "./credits";
import { notify } from "./notifications";
import { lockOwnerContext } from "./context-epoch";

export async function checkAccountInactivity() {
  if (!hosted) return;
  await transaction(async (tx) => {
    const { rows } = await tx.query<{ owner: string; last_active_at: Date; days: number; protected: boolean }>(`SELECT b.owner,b.last_active_at,
      extract(day FROM now()-b.last_active_at)::int AS days,
      EXISTS (SELECT 1 FROM subscription_projection s WHERE s.owner=b.owner AND
        (s.status IN ('active','past_due','unpaid','paused','incomplete') OR s.period_end>now()))
      OR EXISTS (SELECT 1 FROM credit_lot l WHERE l.owner=b.owner AND l.kind='pack' AND l.available+l.reserved>0)
      OR EXISTS (SELECT 1 FROM purchase_order o WHERE o.owner=b.owner AND o.state='pending') OR b.frozen AS protected
      FROM billing_account b JOIN app_profile p ON p.id=b.owner WHERE p.enabled AND p.verified_email IS NOT NULL
        AND b.inactive_at IS NULL AND b.last_active_at<=now()-interval '60 days'
        AND NOT EXISTS (SELECT 1 FROM account_data_request r WHERE r.owner=b.owner AND r.kind='close' AND r.state='requested')
      ORDER BY b.last_active_at FOR UPDATE OF b SKIP LOCKED LIMIT 100`);
    for (const row of rows) {
      const stage = row.days >= 90 ? 90 : row.days >= 83 ? 83 : 60;
      const key = `inactivity:${row.last_active_at.toISOString()}:${stage}`;
      if (stage === 90 && !row.protected) {
        await tx.query("UPDATE billing_account SET inactive_at=now() WHERE owner=$1", [row.owner]);
        await tx.query('DELETE FROM session WHERE "userId"=$1', [row.owner]);
        await notify(tx, row.owner, "inactive", key);
      } else if (stage === 90) {
        await notify(tx, row.owner, "paid_inactive", key);
      } else if (!row.protected) {
        await notify(tx, row.owner, "inactivity_warning", key, {
          deadline: new Date(row.last_active_at.getTime() + 90 * 86_400_000).toISOString(),
        });
      }
    }
  });
}

export async function requestAccountClosure(owner: string, confirm: string) {
  if (!hosted || confirm !== "close") throw new BookError("CONFIRM_CLOSURE", "Confirm the account closure request to continue.", 400);
  await transaction(async (tx) => {
    await lockOwnerContext(tx,owner);
    await lockBilling(tx, owner);
    const { rows: [request] } = await tx.query<{ id: string }>(`INSERT INTO account_data_request(owner,kind,execute_after)
      VALUES ($1,'close',now()) ON CONFLICT(owner,kind) WHERE state='requested' DO UPDATE
      SET owner=excluded.owner RETURNING id`, [owner]);
    await notify(tx, owner, "closure", "account-close:" + request.id);
  });
  await pool.query("UPDATE google_calendar_connection SET refresh_secret='retired',needs_reconnect=true WHERE owner=$1", [owner]);
}

export async function cancelAccountClosure(owner: string) {
  return transaction(async (tx) => {
    await lockOwnerContext(tx,owner);
    await lockBilling(tx, owner);
    await tx.query("UPDATE account_data_request SET state='canceled' WHERE owner=$1 AND kind='close' AND state='requested'", [owner]);
  });
}

export async function pendingAccountClosure(owner: string) {
  return Boolean((await pool.query("SELECT 1 FROM account_data_request WHERE owner=$1 AND kind='close' AND state='requested'", [owner])).rowCount);
}

export async function accountData(owner: string) {
  return transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [profile] } = await tx.query(`SELECT display_name,verified_email,timezone,created_at FROM app_profile WHERE id=$1`, [owner]);
    const { rows: books } = await tx.query(`SELECT id,title,timezone,created_at,updated_at,archived_at
      FROM project WHERE owner=$1 AND NOT library_import ORDER BY created_at,id`, [owner]);
    const { rows: photos } = await tx.query(`SELECT a.id,a.name,a.mime,a.width,a.height,a.bytes,a.created_at,a.deleted_at,a.context_note,m.normalized
      FROM asset a LEFT JOIN asset_metadata m ON m.asset=a.id WHERE a.owner=$1 ORDER BY a.created_at,a.id`, [owner]);
    const { rows: memories } = await tx.query(`SELECT m.id,m.project,m.title,m.description,m.location,m.start_date,m.end_date,m.context_note,m.included FROM memory m
      JOIN project p ON p.id=m.project WHERE p.owner=$1 ORDER BY m.project,m.id`, [owner]);
    const { rows: consents } = await tx.query("SELECT version,accepted_at FROM policy_acceptance WHERE owner=$1 ORDER BY accepted_at", [owner]);
    const { rows: credits } = await tx.query(`SELECT action,amount,photo_name,created_at FROM credit_entry
      WHERE owner=$1 AND action IN ('grant','consume','expire','reverse') ORDER BY id`, [owner]);
    return { exportedAt: new Date().toISOString(), profile, books, photos, memories, consents, credits };
  });
}
