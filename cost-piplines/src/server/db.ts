import pg from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Ensure .env is loaded before reading DATABASE_URL
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

// ---------------------------------------------------------------------------
// Type parsers: make Postgres return JS-friendly values.
//   NUMERIC / DECIMAL (1700) -> number   (was Prisma Decimal; callers use Number())
//   INT8 / BIGINT / BIGSERIAL (20) -> number
// DATE (1082) and TIMESTAMP(TZ) are left as the pg default (JS Date).
// ---------------------------------------------------------------------------
pg.types.setTypeParser(1700, (v: string) => parseFloat(v));
pg.types.setTypeParser(20, (v: string) => Number(v));

let poolInstance: pg.Pool | null = null;

function buildConnectionString(raw: string): string {
  // Strip Prisma/pgbouncer-only params that the pg driver would forward to the server.
  try {
    const u = new URL(raw);
    u.searchParams.delete('pgbouncer');
    u.searchParams.delete('connection_limit');
    u.searchParams.delete('schema');
    return u.toString();
  } catch {
    return raw;
  }
}

export function isDbConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

export function getPool(): pg.Pool | null {
  if (!poolInstance) {
    const raw = process.env.DATABASE_URL;
    if (!raw) {
      console.warn('⚠️ [Postgres] DATABASE_URL not found in environment.');
      return null;
    }
    const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(raw);
    poolInstance = new pg.Pool({
      connectionString: buildConnectionString(raw),
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: Number(process.env.DB_POOL_MAX || 10),
      connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS || 30000),
      statement_timeout: Number(process.env.DB_REQUEST_TIMEOUT_MS || 60000),
    });
    poolInstance.on('error', (err) => console.error('❌ [Postgres] Idle client error:', err.message));
    console.log('🗄️ [Postgres] Pool created for Cost Intelligence');
  }
  return poolInstance;
}

function requirePool(): pg.Pool {
  const p = getPool();
  if (!p) throw new Error('DB_NOT_CONNECTED: DATABASE_URL is not set');
  return p;
}

/** Anything that can run a query: the pool itself or a transaction client. */
export interface Queryable {
  query<T = any>(text: string, params?: any[]): Promise<T[]>;
  queryOne<T = any>(text: string, params?: any[]): Promise<T | null>;
  /** Runs a statement and returns the affected row count. */
  execute(text: string, params?: any[]): Promise<number>;
}

function wrap(runner: { query: (text: string, params?: any[]) => Promise<pg.QueryResult> }): Queryable {
  return {
    async query<T = any>(text: string, params: any[] = []) {
      const res = await runner.query(text, params);
      return res.rows as T[];
    },
    async queryOne<T = any>(text: string, params: any[] = []) {
      const res = await runner.query(text, params);
      return (res.rows[0] as T) ?? null;
    },
    async execute(text: string, params: any[] = []) {
      const res = await runner.query(text, params);
      return res.rowCount ?? 0;
    },
  };
}

/** Run a parameterised query ($1, $2, ...) and return rows (column names as in the DB, snake_case). */
export async function query<T = any>(text: string, params: any[] = []): Promise<T[]> {
  return wrap(requirePool()).query<T>(text, params);
}

/** Run a query and return the first row or null. */
export async function queryOne<T = any>(text: string, params: any[] = []): Promise<T | null> {
  return wrap(requirePool()).queryOne<T>(text, params);
}

/** Run INSERT/UPDATE/DELETE and return the affected row count. */
export async function execute(text: string, params: any[] = []): Promise<number> {
  return wrap(requirePool()).execute(text, params);
}

/** Run several statements atomically. Throwing inside `fn` rolls back. */
export async function withTransaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const client = await requirePool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(wrap(client));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Bulk insert helper (replaces createMany). Chunks rows to stay under the
 * 65535-parameter Postgres limit. `columns` are DB column names (snake_case);
 * each row is an array of values in the same order.
 * Optional `suffix` is appended to each statement, e.g. 'ON CONFLICT DO NOTHING'.
 * Returns the number of rows inserted.
 */
export async function insertMany(
  runner: Queryable,
  table: string,
  columns: string[],
  rows: any[][],
  suffix = ''
): Promise<number> {
  if (rows.length === 0) return 0;
  const perChunk = Math.max(1, Math.floor(60000 / columns.length));
  const colList = columns.map((c) => `"${c}"`).join(', ');
  let total = 0;
  for (let i = 0; i < rows.length; i += perChunk) {
    const chunk = rows.slice(i, i + perChunk);
    const params: any[] = [];
    const tuples = chunk.map((row) => {
      const ph = row.map((v) => {
        params.push(v);
        return `$${params.length}`;
      });
      return `(${ph.join(', ')})`;
    });
    total += await runner.execute(`INSERT INTO "${table}" (${colList}) VALUES ${tuples.join(', ')} ${suffix}`, params);
  }
  return total;
}

/** Same Queryable interface bound to the pool (useful to pass into helpers that take a tx). */
export const db: Queryable = {
  query: (t, p) => query(t, p),
  queryOne: (t, p) => queryOne(t, p),
  execute: (t, p) => execute(t, p),
};

export async function closeDb(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}

export default db;
