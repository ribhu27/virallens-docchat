import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import pg from "pg";
import { SCHEMA_SQL } from "./schema.ts";

/** The subset of a database connection the app uses. Same shape for PGlite and node-postgres. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /** Runs fn in a transaction; rolls back if it throws. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Embedded Postgres (WASM). dataDir undefined = in-memory, used by tests. */
export async function createPgliteDb(dataDir?: string): Promise<Db> {
  const db = await PGlite.create(dataDir, { extensions: { vector } });
  const wrap = (q: { query: PGlite["query"] }): Queryable => ({
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await q.query<T>(sql, params);
      return res.rows;
    },
  });
  const base = wrap(db);
  const out: Db = {
    query: base.query,
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
    close: () => db.close(),
  };
  await migrate(out);
  return out;
}

/** Real Postgres with the pgvector extension available. */
export async function createPostgresDb(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Hosted Postgres closes idle connections; without this listener that would crash the process.
  pool.on("error", (err) => console.error("Postgres idle client error:", err.message));
  const out: Db = {
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return res.rows as T[];
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          async query<T>(sql: string, params: unknown[] = []) {
            const res = await client.query(sql, params);
            return res.rows as T[];
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
  await migrate(out);
  return out;
}

async function migrate(db: Db) {
  // Statements are idempotent (IF NOT EXISTS), so this runs on every start.
  for (const stmt of SCHEMA_SQL.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    await db.query(stmt);
  }
  // A crash or restart mid-ingest leaves versions stuck in "processing"; surface them as failed.
  await db.query(
    `UPDATE document_versions SET status = 'failed', error = 'Processing was interrupted. Please upload the file again.'
     WHERE status = 'processing'`,
  );
}

/** pgvector literal for a JS vector, passed as a parameter and cast with ::vector. */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}
