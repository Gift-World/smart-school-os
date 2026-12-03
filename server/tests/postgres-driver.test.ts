/**
 * Exercises the node-postgres driver (the one used with Supabase) over the real
 * Postgres wire protocol, using PGlite's socket server as a stand-in database.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { initDb, closeDb, dbKind, withSystem, withTenant, SCHEMA } from '../src/core/db/client.js';
import { seedDemo, DEMO_PASSWORD } from '../src/core/db/seed.js';
import { createApp } from '../src/app.js';
import { Client } from './helpers.js';

process.env.NODE_ENV = 'test';
process.env.DATABASE_POOL_MAX = '1'; // the stand-in server is a single Postgres backend
const PORT = 55432;
let pgl: PGlite;
let server: PGLiteSocketServer;

before(async () => {
  pgl = await PGlite.create();
  server = new PGLiteSocketServer({ db: pgl, port: PORT, host: '127.0.0.1' });
  await server.start();
  await initDb({ databaseUrl: `postgres://postgres@127.0.0.1:${PORT}/postgres`, migrate: true });
  await seedDemo();
});

after(async () => {
  await closeDb();
  await server.stop();
  await pgl.close();
});

test('uses the postgres driver and keeps every table out of the public schema', async () => {
  assert.equal(dbKind(), 'postgres');
  const r = await withSystem(async (tx) =>
    (await tx.query<{ schema: string; n: number }>(
      `select table_schema as schema, count(*)::int as n from information_schema.tables
       where table_name in ('institutions','students','sessions','users') group by table_schema`,
    )).rows,
  );
  assert.deepEqual(r, [{ schema: SCHEMA, n: 4 }]);
});

test('tenant context over the wire sees only its own institution', async () => {
  const [a, b] = await withSystem(async (tx) =>
    (await tx.query<{ id: string }>(`select id from institutions order by name`)).rows.map((x) => x.id),
  );
  const user = await withSystem(async (tx) => (await tx.query<{ id: string }>(`select id from users where email = 'principal@mwangaza.test'`)).rows[0].id);
  const seen = await withTenant({ institutionId: b, userId: user }, async (tx) =>
    (await tx.query<{ n: number }>(`select count(*)::int as n from students where institution_id <> $1`, [b])).rows[0].n,
  );
  assert.equal(seen, 0);
  const role = await withTenant({ institutionId: a, userId: user }, async (tx) => (await tx.query<{ r: string }>('select current_user as r')).rows[0].r);
  assert.equal(role, 'app_user');
});

test('a full API flow works on the postgres driver', async () => {
  const c = new Client(createApp());
  await c.login('principal@mwangaza.test', DEMO_PASSWORD);
  const d = await c.get('/api/dashboard/principal');
  assert.equal(d.status, 200);
  assert.ok(JSON.stringify(d.body).includes('Grade'), 'dashboard returned class data');
  assert.ok(Array.isArray(d.body.insights));
});
