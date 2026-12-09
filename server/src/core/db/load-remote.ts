import { initDb, closeDb, withSystem, SCHEMA } from './client.js';
import { seedDemo } from './seed.js';

/**
 * Fresh start on the database in DATABASE_URL (e.g. Supabase): deletes the Owlbrain schema,
 * recreates every table and loads the demo schools. Same result as running
 * supabase/00-reset-eduos.sql + eduos-schema.sql + every demo-data part, in one command.
 *
 *   npm run db:load-demo -- --yes
 */
if (!process.env.DATABASE_URL) {
  console.error('[db] Set DATABASE_URL in .env first (Supabase → Connect → Direct → Session pooler).');
  process.exit(1);
}
if (!process.argv.includes('--yes')) {
  console.error(`[db] This DELETES all Owlbrain data in schema "${SCHEMA}" on ${new URL(process.env.DATABASE_URL).host} and loads the demo schools.`);
  console.error('[db] Run again with --yes to confirm:  npm run db:load-demo -- --yes');
  process.exit(1);
}

const { default: pg } = await import('pg');
const url = new URL(process.env.DATABASE_URL);
url.searchParams.delete('sslmode');
const mode = process.env.DATABASE_SSL;
const admin = new pg.Client({ connectionString: url.toString(), ssl: mode === 'disable' ? false : { rejectUnauthorized: mode !== 'no-verify' } });
await admin.connect();
console.log(`[db] dropping schema ${SCHEMA}…`);
await admin.query(`drop schema if exists "${SCHEMA}" cascade`);
await admin.end();

const t = Date.now();
await initDb({ migrate: true });
console.log('[db] tables created; loading demo schools (a few minutes on a remote database)…');
await seedDemo();
const n = await withSystem(async (tx) => (await tx.query<{ n: number }>('select count(*)::int as n from institutions')).rows[0].n);
await closeDb();
console.log(`[db] done: ${n} institutions loaded in ${Math.round((Date.now() - t) / 1000)} s. Sign in as charles@eduos.test (demo password SchoolDemo2026).`);
