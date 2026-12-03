import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { withSystem, withTenant } from '../src/core/db/client.js';
import { setup, idOf } from './helpers.js';

let A: string, B: string, userA: string, studentB: string;

before(async () => {
  await setup();
  A = (await idOf(`select id from institutions where slug like 'mwangaza%'`))!;
  B = (await idOf(`select id from institutions where slug like 'lakeview%'`))!;
  userA = (await idOf(`select id from users where email = 'principal@mwangaza.test'`))!;
  studentB = (await idOf(`select id from students where institution_id = $1 limit 1`, [B]))!;
});

const asA = <T>(fn: Parameters<typeof withTenant<T>>[1]) => withTenant({ institutionId: A, userId: userA }, fn);

test('every tenant table has RLS enabled, forced, and a policy', async () => {
  const rows = await withSystem(async (tx) =>
    (
      await tx.query<any>(`
      select c.relname, c.relrowsecurity, c.relforcerowsecurity, (select count(*) from pg_policies p where p.tablename = c.relname and p.schemaname = current_schema() and 'app_user' = any(p.roles))::int as policies
      from pg_class c join information_schema.columns col on col.table_name = c.relname and col.column_name = 'institution_id'
      where c.relkind = 'r' and col.table_schema = current_schema() and c.relname <> 'sessions'`)
    ).rows,
  );
  assert.ok(rows.length >= 20, `expected many tenant tables, got ${rows.length}`);
  for (const r of rows) {
    assert.equal(r.relrowsecurity, true, `${r.relname} RLS not enabled`);
    assert.equal(r.relforcerowsecurity, true, `${r.relname} RLS not forced`);
    assert.ok(r.policies > 0, `${r.relname} has no app_user tenant policy`);
  }
});

test('tenant A only sees its own rows across core tables', async () => {
  for (const table of ['students', 'staff', 'classes', 'guardians', 'attendance_records', 'staff_attendance', 'roles', 'memberships', 'consents', 'institutions']) {
    const col = table === 'institutions' ? 'id' : 'institution_id';
    const foreign = await asA(async (tx) => (await tx.query<{ n: number }>(`select count(*)::int as n from ${table} where ${col} <> $1`, [A])).rows[0].n);
    assert.equal(foreign, 0, `${table} leaked rows from another institution`);
  }
  const own = await asA(async (tx) => (await tx.query<{ n: number }>('select count(*)::int as n from students')).rows[0].n);
  assert.ok(own > 100);
});

test('tenant A cannot read a tenant B learner by id', async () => {
  const rows = await asA(async (tx) => (await tx.query('select * from students where id = $1', [studentB])).rows);
  assert.equal(rows.length, 0);
});

test('tenant A cannot write into tenant B', async () => {
  await assert.rejects(
    asA((tx) => tx.query(`insert into students (institution_id, admission_no, first_name, last_name) values ($1,'X1','Eve','Intruder')`, [B])),
    /row-level security/,
  );
  const changed = await asA(async (tx) => (await tx.query(`update students set first_name = 'Hacked' where id = $1`, [studentB])).affectedRows);
  assert.equal(changed, 0);
  const deleted = await asA(async (tx) => (await tx.query(`delete from students where id = $1`, [studentB])).affectedRows);
  assert.equal(deleted, 0);
});

test('no tenant context means no data', async () => {
  const n = await withTenant({ institutionId: '', userId: userA }, async (tx) => (await tx.query<{ n: number }>('select count(*)::int as n from students')).rows[0].n);
  assert.equal(n, 0);
});

test('tenant role cannot touch sessions, change subscription, or rewrite the audit log', async () => {
  await assert.rejects(asA((tx) => tx.query('select * from sessions')), /permission denied/);
  await assert.rejects(asA((tx) => tx.query(`update subscriptions set status = 'active'`)), /permission denied/);
  await assert.rejects(asA((tx) => tx.query('delete from audit_log')), /permission denied/);
  await assert.rejects(asA((tx) => tx.query(`update institutions set status = 'active'`)), /permission denied/);
});

test('tenant cannot see users who are not members of the institution', async () => {
  const other = await asA(async (tx) => (await tx.query(`select 1 from users where email = 'principal@lakeview.test'`)).rows.length);
  assert.equal(other, 0);
});
