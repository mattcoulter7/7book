import { Pool, type PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { integer, pgTable, text, uuid } from "drizzle-orm/pg-core";

const globalDb = globalThis as typeof globalThis & { sevenPool?: Pool };
export const pool = globalDb.sevenPool ?? new Pool({ connectionString: process.env.DATABASE_URL, max: 12 });
if (!globalDb.sevenPool) {
  pool.on("error", (error) => console.warn("An idle database connection closed", error.name));
}
if (process.env.NODE_ENV !== "production") globalDb.sevenPool = pool;
export const db = drizzle(pool);
export const projects = pgTable("project", {
  id: uuid().primaryKey(),
  owner: uuid().notNull(),
  title: text().notNull(),
  revision: integer().notNull(),
});

export type Tx = PoolClient;
export async function transaction<T>(run: (client: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
