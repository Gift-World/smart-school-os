import type { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/**
 * Owlbrain Core · data access.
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
  /** Runs fn in a transaction. `setup` is a select-list run first (set_config calls). */
  transaction<T>(fn: (tx: Tx) => Promise<T>, setup: string): Promise<T>;
  /** A single privileged read outside a transaction: one round trip. */
  read<T>(sql: string, params: unknown[], setup: string): Promise<T[]>;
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
// Overridable for bundled deployments (e.g. Vercel), where the source tree is not next to the code.
const MIGRATIONS_DIR = process.env.EDUOS_MIGRATIONS_DIR || fileURLToPath(new URL('../../../migrations/', import.meta.url));

// ───── PGlite driver
// Keep DATE columns as 'YYYY-MM-DD' strings (no timezone drift), numerics as numbers.
const pgliteParsers = {
  1082: (v: string) => v,
  1700: (v: string) => Number(v),
  20: (v: string) => Number(v),
};

async function pgliteDriver(opts: { dataDir?: string; memory?: boolean }): Promise<Driver> {
  // Loaded only for local development and tests, so serverless bundles don't carry it.
  const { PGlite } = await import('@electric-sql/pglite');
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
    transaction: (fn, setup) =>
      db.transaction(async (tx) => {
        await tx.query(`select ${setup}`);
        return fn(tx as unknown as Tx);
      }),
    read: async (sql, params, setup) =>
      db.transaction(async (tx) => {
        await tx.query(`select ${setup}`);
        return (await tx.query(sql, params as any[])).rows as any[];
      }),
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
  // Transaction pooling (Supabase port 6543, PgBouncer/Supavisor transaction mode) hands each
  // transaction to any server connection, so nothing session-level may be relied on outside one.
  const transactionPooler = url.port === '6543' || process.env.DATABASE_POOL_MODE === 'transaction';
  const pool = new pg.Pool({
    connectionString: url.toString(),
    ssl: sslConfig(url),
    max: Number(process.env.DATABASE_POOL_MAX || 10),
    idleTimeoutMillis: 300_000, // keep connections warm: opening one to a remote database takes ~1 s
    connectionTimeoutMillis: Number(process.env.DATABASE_CONNECT_TIMEOUT_MS || 30_000), // also the wait for a free pooled client
    application_name: 'eduos-api',
  });
  pool.on('error', (e) => console.error('[db] idle client error', e.message));
  // Session default so single reads (read()) need no setup round trip. Transactions still set
  // it locally; this is queued before any other query on a new connection.
  pool.on('connect', (client) => void client.query(`set search_path to ${SEARCH_PATH.split(', ').map((x) => `"${x}"`).join(', ')}`).catch(() => {}));
  return {
    kind: 'postgres',
    async transaction(fn, setup) {
      const client = await pool.connect();
      const tx: Tx = {
        query: async (sql, params) => {
          const r = await client.query(sql, params as any[]);
          return { rows: r.rows, affectedRows: r.rowCount ?? 0 };
        },
        exec: (sql) => client.query(sql),
      };
      try {
        // One round trip for begin + all session settings: on a remote database every
        // round trip costs ~100-200 ms, so this matters more than anything else here.
        await client.query(`begin; select ${setup}`);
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
    read: async (sql, params, setup) => {
      if (!transactionPooler) return (await pool.query(sql, params as any[])).rows; // session default search_path
      const client = await pool.connect();
      try {
        await client.query(`begin; select ${setup}`);
        const r = await client.query(sql, params as any[]);
        await client.query('commit');
        return r.rows;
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
export async function initDb(opts: { dataDir?: string; memory?: boolean; databaseUrl?: string; migrate?: boolean } = {}) {
  const url = opts.memory ? undefined : (opts.databaseUrl ?? process.env.DATABASE_URL);
  driver = url ? await postgresDriver(url) : await pgliteDriver(opts);
  // A managed database (Supabase) is only changed on purpose: `npm run db:migrate` or the
  // SQL in supabase/. The local PGlite database migrates itself on start.
  if (driver.kind === 'pglite' || opts.migrate || process.env.DB_AUTO_MIGRATE === 'true') await migrate(driver);
  else await reportPending(driver);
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

const sqlLit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Every transaction runs with the Owlbrain schema first on the search path (transaction-local).
 * Extra settings (tenant context, role) ride along in the same statement.
 */
function inSchema<T>(fn: (tx: Tx) => Promise<T>, extra: [string, string][] = []): Promise<T> {
  const settings = [['search_path', SEARCH_PATH], ...extra].map(([k, v]) => `set_config(${sqlLit(k)}, ${sqlLit(v)}, true)`).join(', ');
  return requireDriver().transaction(fn, settings);
}

async function reportPending(d: Driver) {
  const applied = await inSchema((tx) => tx.query<{ name: string }>('select name from schema_migrations'))
    .then((r) => new Set(r.rows.map((x) => x.name)))
    .catch(() => new Set<string>());
  let pending: string[] = [];
  try {
    pending = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql') && !applied.has(f)).sort();
  } catch {
    return; // migrations folder not shipped with this deployment
  }
  if (pending.length)
    console.warn(`[db] ${pending.length} migration(s) not applied to this database: ${pending.join(', ')}. Run npm run db:migrate (or the SQL in supabase/).`);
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
  // Values are inlined into the setup statement, so only accept real UUIDs.
  // (An empty institution id is allowed: RLS then matches nothing.)
  const ok = (v: string) => v === '' || UUID.test(v);
  if (!ok(ctx.institutionId) || !ok(ctx.userId)) throw new Error('Invalid tenant context');
  // set_config('role', …, true) is SET LOCAL ROLE: the rest of the transaction runs as app_user under RLS.
  return inSchema(fn, [
    ['app.institution_id', ctx.institutionId],
    ['app.user_id', ctx.userId],
    ['role', 'app_user'],
  ]);
}

/** One privileged read in a single round trip (used on every request to load the session). */
export async function systemRead<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  return requireDriver().read<T>(sql, params, `set_config('search_path', ${sqlLit(SEARCH_PATH)}, true)`);
}

/** Privileged context: authentication, registration, invitations, platform console only. */
export async function withSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return inSchema(fn);
}
