import type { Tx } from "@7book/db";

/** Serialize source activation/revocation and final resolver writes, not retrieval. */
export async function lockOwnerContext(tx: Tx, owner: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`context-owner:${owner}`]);
}

export async function contextEpoch(db: Pick<Tx, "query">, owner: string) {
  return (await db.query<{ revision: string }>("SELECT revision FROM context_owner_epoch WHERE owner=$1", [owner])).rows[0]?.revision ?? "0";
}

export async function advanceContextEpoch(tx: Tx, owner: string) {
  await tx.query(`INSERT INTO context_owner_epoch(owner,revision) VALUES($1,1)
    ON CONFLICT(owner) DO UPDATE SET revision=context_owner_epoch.revision+1`, [owner]);
}
