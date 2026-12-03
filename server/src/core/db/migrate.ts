import { initDb, closeDb, withSystem, SCHEMA } from './client.js';

/**
 * Applies pending migrations to the database in DATABASE_URL (e.g. Supabase) and
 * prints a short health check of the tenant boundary. Safe to run repeatedly.
 */
if (!process.env.DATABASE_URL) {
  console.error('[db] Set DATABASE_URL in .env (Supabase → Connect → Session pooler) and run again.');
  process.exit(1);
}
const kind = await initDb({ migrate: true });
const report = await withSystem(async (tx) => {
  const migrations = (await tx.query<{ name: string }>('select name from schema_migrations order by name')).rows.map((r) => r.name);
  const unprotected = (
    await tx.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
       join information_schema.columns col on col.table_schema = n.nspname and col.table_name = c.relname and col.column_name = 'institution_id'
       where n.nspname = current_schema() and c.relkind = 'r' and c.relname not in ('sessions') and not (c.relrowsecurity and c.relforcerowsecurity)`,
    )
  ).rows.map((r) => r.relname);
  const exposed = (
    await tx.query<{ grantee: string; n: number }>(
      `select grantee, count(*)::int as n from information_schema.role_table_grants
       where table_schema = current_schema() and grantee in ('anon','authenticated','PUBLIC') group by grantee`,
    )
  ).rows;
  return { migrations, unprotected, exposed };
});
console.log(`[db] ${kind} · schema ${SCHEMA} · ${report.migrations.length} migrations applied`);
console.log(report.unprotected.length ? `[db] ✖ tables without forced RLS: ${report.unprotected.join(', ')}` : '[db] ✔ every tenant table has forced RLS');
console.log(report.exposed.length ? `[db] ✖ public API roles hold grants: ${JSON.stringify(report.exposed)}` : '[db] ✔ no grants to anon/authenticated/PUBLIC');
await closeDb();
