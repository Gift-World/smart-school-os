import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * EduOS Core · data access.
 *
 * Two drivers sit behind one tiny interface:
 *   - PGlite (real Postgres compiled to WASM) for local development and tests. Zero setup.
 *   - node-postgres for managed Postgres (Supabase, RDS, Neon…), chosen when DATABASE_URL is set.
 *
 * All tables live in a dedicated schema (`eduos` by default). On Supabase that schema is not
 * exposed through the auto-generated REST/GraphQL APIs, so the only way to the data is this API,
 * where Row Level Security enforces the tenant boundary on every statement.
 */
export interface Tx {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
  exec(sql: string): Promise<unknown>;
}

export interface TenantContext {
  institutionId: string;
  userId: string;
}

interface Driver {
  kind: 'pglite' | 'postgres';
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<unknown>;
  close(): Promise<void>;
}

export const SCHEMA = (() => {
  const s = process.env.DB_SCHEMA || 'eduos';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) throw new Error(`DB_SCHEMA must be a plain lowercase identifier, got "${s}"`);
  return s;
})();
const SEARCH_PATH = `${SCHEMA}, public`;

let driver: Driver | null = null;
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations/', import.meta.url));

// ───── PGlite driver
// Keep DATE columns as 'YYYY-MM-DD' strings (no timezone drift), numerics as numbers.
const pgliteParsers = {
  1082: (v: string) => v,
  1700: (v: string) => Number(v),
  20: (v: string) => Number(v),
};

async function pgliteDriver(opts: { dataDir?: string; memory?: boolean }): Promise<Driver> {
  let db: PGlite;
  if (opts.memory) db = new PGlite({ parsers: pgliteParsers });
  else {
    const dir = opts.dataDir || path.resolve(process.cwd(), '.data/eduos');
    mkdirSync(dir, { recursive: true });
    db = new PGlite(dir, { parsers: pgliteParsers });
  }
  await db.waitReady;
  return {
    kind: 'pglite',
    transaction: (fn) => db.transaction(async (tx) => fn(tx as unknown as Tx)),
    exec: (sql) => db.exec(sql),
    close: () => db.close(),
  };
}

// ───── node-postgres driver (Supabase and any managed Postgres)
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => Number(v));
pg.types.setTypeParser(20, (v) => Number(v));

function sslConfig(url: URL): pg.PoolConfig['ssl'] {
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  const mode = process.env.DATABASE_SSL ?? (local ? 'disable' : 'verify');
  if (mode === 'disable') return false;
  const caFile = process.env.DATABASE_SSL_CA;
  if (caFile) return { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true };
  // Explicit opt-in only: encrypts the connection but does not verify the server certificate.
  if (mode === 'no-verify') return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

async function postgresDriver(connectionString: string): Promise<Driver> {
  const url = new URL(connectionString);
  // TLS is configured explicitly below; a sslmode in the URL would silently override it.
  url.searchParams.delete('sslmode');
  const pool = new pg.Pool({
    connectionString: url.toString(),
    ssl: sslConfig(url),
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: 'eduos-api',
  });
  pool.on('error', (e) => console.error('[db] idle client error', e.message));
  return {
    kind: 'postgres',
    async transaction(fn) {
      const client = await pool.connect();
      const tx: Tx = {
        query: async (sql, params) => {
          const r = await client.query(sql, params as any[]);
          return { rows: r.rows, affectedRows: r.rowCount ?? 0 };
        },
        exec: (sql) => client.query(sql),
      };
      try {
        await client.query('begin');
        const out = await fn(tx);
        await client.query('commit');
        return out;
      } catch (e) {
        await client.query('rollback').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    exec: (sql) => pool.query(sql),
    close: () => pool.end(),
  };
}

// ───── lifecycle
export async function initDb(opts: { dataDir?: string; memory?: boolean; databaseUrl?: string } = {}) {
  const url = opts.memory ? undefined : (opts.databaseUrl ?? process.env.DATABASE_URL);
  driver = url ? await postgresDriver(url) : await pgliteDriver(opts);
  await migrate(driver);
  return driver.kind;
}

export function dbKind() {
  return requireDriver().kind;
}

function requireDriver(): Driver {
  if (!driver) throw new Error('Database not initialised');
  return driver;
}

export async function closeDb() {
  if (driver) await driver.close();
  driver = null;
}

/** Every transaction runs with the EduOS schema first on the search path (transaction-local). */
function inSchema<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return requireDriver().transaction(async (tx) => {
    await tx.query(`select set_config('search_path', $1, true)`, [SEARCH_PATH]);
    return fn(tx);
  });
}

async function migrate(d: Driver) {
  await d.exec(`create schema if not exists "${SCHEMA}"`);
  await inSchema((tx) =>
    tx.exec(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`),
  );
  const applied = new Set(
    (await inSchema((tx) => tx.query<{ name: string }>('select name from schema_migrations'))).rows.map((r) => r.name),
  );
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    await inSchema(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into schema_migrations(name) values ($1)', [file]);
    });
    if (process.env.NODE_ENV !== 'test') console.log(`[db] applied migration ${file} (${d.kind}, schema ${SCHEMA})`);
  }
}

/**
 * Run fn inside a transaction as the restricted `app_user` role with the tenant
 * context set. Postgres RLS confines every statement to ctx.institutionId.
 */
export async function withTenant<T>(ctx: TenantContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inSchema(async (tx) => {
    await tx.query(`select set_config('app.institution_id', $1, true), set_config('app.user_id', $2, true)`, [
      ctx.institutionId,
      ctx.userId,
    ]);
    await tx.exec('set local role app_user');
    return fn(tx);
  });
}

/** Privileged context: authentication, registration, invitations, platform console only. */
export async function withSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inSchema(fn);
}
