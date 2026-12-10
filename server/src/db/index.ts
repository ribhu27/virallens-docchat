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

/**
 * Marks versions stuck in "processing" for longer than `minutes` as failed: a crash or restart
 * mid-ingest would otherwise leave them spinning forever. With one long-running server, 0 is
 * right at startup; on serverless hosts other instances may still be working, so use a margin.
 */
export async function failStaleIngestions(db: Queryable, minutes: number) {
  await db.query(
    `UPDATE document_versions SET status = 'failed', error = 'Processing was interrupted. Please upload the file again.'
     WHERE status = 'processing' AND created_at <= now() - make_interval(mins => $1)`,
    [minutes],
  );
}

export async function migrate(db: Db) {
  // Statements are idempotent (IF NOT EXISTS), so this runs on every start.
  for (const stmt of SCHEMA_SQL.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    await db.query(stmt);
  }
}

/** pgvector literal for a JS vector, passed as a parameter and cast with ::vector. */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}
