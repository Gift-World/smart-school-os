import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { withSystem, withTenant } from '../src/core/db/client.js';
import { setup, Client, idOf, type App } from './helpers.js';

let app: App;
before(async () => {
  app = await setup();
});

const q = async <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const inst = (key: string) => idOf(`select id from institutions where email = $1`, [`info@${key}.test`]);
const SAMPLES: [key: string, type: string][] = [['hekima', 'primary'], ['imara', 'senior'], ['kisima', 'secondary'], ['mlima', 'tvet'], ['kilele', 'university']];
const SUPPORT: Record<string, string[]> = {
  mwangaza: ['driver', 'cook', 'security', 'nurse', 'librarian'],
  hekima: ['driver', 'cook', 'security', 'nurse', 'librarian'],
  imara: ['driver', 'cook', 'security', 'nurse', 'librarian'],
  kisima: ['driver', 'cook', 'security', 'nurse', 'librarian'],
  mlima: ['driver', 'cook', 'security', 'nurse', 'librarian'],
  kilele: ['security', 'nurse', 'librarian'],
};

test('one sample institution of every type, with the right levels and subjects', async () => {
  for (const [key, type] of SAMPLES) {
    const id = await inst(key);
    assert.ok(id, `${key} missing`);
    assert.equal((await q(`select institution_type as t from institutions where id = $1`, [id]))[0].t, type);
    const levels = (await q<{ name: string }>(`select name from levels where institution_id = $1 order by sort_order`, [id])).map((l) => l.name);
    const subjects = (await q<{ name: string }>(`select name from subjects where institution_id = $1`, [id])).map((s) => s.name);
    const learners = (await q<{ n: number }>(`select count(*)::int as n from students where institution_id = $1`, [id]))[0].n;
    assert.ok(learners >= 60 && learners <= 150, `${key}: ${learners} learners`);
    if (type === 'primary') {
      assert.deepEqual(levels, ['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6']);
      assert.ok(subjects.includes('Science & Technology') && !subjects.includes('Chemistry'));
    }
    if (type === 'senior') {
      assert.deepEqual(levels, ['Grade 10', 'Grade 11', 'Grade 12']);
      for (const s of ['Biology', 'Chemistry', 'Physics', 'Computer Science']) assert.ok(subjects.includes(s), s);
      const streams = (await q<{ stream: string }>(`select distinct stream from classes where institution_id = $1`, [id])).map((r) => r.stream);
      for (const p of ['STEM', 'Social Sciences', 'Arts & Sports Science']) assert.ok(streams.includes(p), p);
    }
    if (type === 'secondary') {
      assert.deepEqual(levels, ['Form 1', 'Form 2', 'Form 3', 'Form 4']);
      for (const s of ['Chemistry', 'History & Government', 'CRE', 'Computer Studies', 'Agriculture']) assert.ok(subjects.includes(s), s);
      assert.match((await q(`select curriculum from institutions where id = $1`, [id]))[0].curriculum, /8-4-4/);
    }
    if (type === 'tvet') {
      assert.equal(levels.length, 3);
      assert.ok(levels.every((l) => /^Level [456]/.test(l)));
      assert.ok((await q(`select 1 from subjects where institution_id = $1 and kind = 'unit' and code is not null`, [id])).length >= 10);
      assert.equal((await q(`select name from roles where institution_id = $1 and key = 'teacher'`, [id]))[0].name, 'Trainer');
    }
    if (type === 'university') {
      assert.deepEqual(levels, ['Year 1', 'Year 2', 'Year 3', 'Year 4']);
      const kinds = (await q<{ kind: string }>(`select distinct kind from academic_periods where institution_id = $1`, [id])).map((r) => r.kind);
      assert.deepEqual(kinds, ['semester']);
      assert.ok((await q(`select 1 from subjects where institution_id = $1 and code = 'CSC 211'`, [id])).length);
      assert.ok((await q(`select 1 from classes where institution_id = $1 and name = 'BSc Computer Science · Year 2'`, [id])).length);
      const roles = Object.fromEntries((await q<{ key: string; name: string }>(`select key, name from roles where institution_id = $1`, [id])).map((r) => [r.key, r.name]));
      assert.equal(roles.teacher, 'Lecturer');
      assert.equal(roles.principal, 'Vice-Chancellor');
    }
    // Every module has data for the school.
    for (const table of ['timetable_slots', 'assessment_results', 'invoices', 'payments', 'notifications', 'attendance_records', 'staff_attendance', 'class_subjects', 'consents', 'announcements'])
      assert.ok((await q<{ n: number }>(`select count(*)::int as n from ${table} where institution_id = $1`, [id]))[0].n > 0, `${key}: no ${table}`);
  }
});

test('demo accounts: leaders, teachers, parent and learner land on their dashboards', async () => {
  for (const [key] of SAMPLES) {
    for (const [local, dashboard] of [['principal', 'principal'], ['deputy', 'principal'], ['bursar', 'staff'], ['teacher', 'teacher'], ['parent', 'parent'], ['student', 'student']]) {
      const c = await new Client(app).login(`${local}@${key}.test`);
      const me = await c.get('/api/auth/me');
      assert.equal(me.body.activeRole.dashboard, dashboard, `${local}@${key}.test`);
    }
    const parent = await new Client(app).login(`parent@${key}.test`);
    const kids = await parent.get('/api/dashboard/parent');
    assert.equal(kids.status, 200);
  }
});

test('every sample school has support staff with accounts on the staff dashboard', async () => {
  for (const [key, roles] of Object.entries(SUPPORT)) {
    for (const role of roles) {
      const c = await new Client(app).login(`${role}@${key}.test`);
      const me = (await c.get('/api/auth/me')).body;
      assert.equal(me.activeRole.key, role, `${role}@${key}.test`);
      assert.equal(me.activeRole.dashboard, 'staff', `${role}@${key}.test`);
      const staff = await q(`select s.is_teaching from staff s join users u on u.id = s.user_id where lower(u.email) = $1`, [`${role}@${key}.test`]);
      assert.equal(staff.length, 1);
      assert.equal(staff[0].is_teaching, false);
    }
  }
});

test('Charles is Owner and Principal in every sample school (Principal in Mwangaza) and can switch into each', async () => {
  const c = await new Client(app).login('charles@eduos.test');
  const me = (await c.get('/api/auth/me')).body;
  assert.equal((await q(`select is_platform_admin as a from users where email = 'charles@eduos.test'`))[0].a, true);
  assert.match(me.institution.name, /Mwangaza/, 'lands in Mwangaza first');
  for (const key of ['mwangaza', ...SAMPLES.map(([k]) => k)]) {
    const id = await inst(key);
    const roles = (await q<{ key: string }>(`select r.key from memberships m join roles r on r.id = m.role_id join users u on u.id = m.user_id where u.email = 'charles@eduos.test' and m.institution_id = $1 order by r.key`, [id])).map((r) => r.key);
    // Mwangaza keeps Grace as its single Owner; Charles is Principal there.
    assert.deepEqual(roles, key === 'mwangaza' ? ['principal'] : ['owner', 'principal'], key);
    assert.equal((await c.post('/api/auth/switch', { institutionId: id })).status, 200, key);
    const now = (await c.get('/api/auth/me')).body;
    assert.equal(now.institution.id, id);
    assert.equal(now.activeRole.dashboard, 'principal');
  }
  // Not in the isolation tenant or network-only peers.
  const lake = await idOf(`select id from institutions where slug like 'lakeview%'`);
  assert.equal((await c.post('/api/auth/switch', { institutionId: lake })).status, 403);
});

test('tenant isolation between two sample schools', async () => {
  const hekima = (await inst('hekima'))!;
  const kilele = (await inst('kilele'))!;
  const kStudent = (await idOf(`select id from students where institution_id = $1 limit 1`, [kilele]))!;
  const kClass = (await idOf(`select id from classes where institution_id = $1 limit 1`, [kilele]))!;
  const p = await new Client(app).login('principal@hekima.test');
  assert.equal((await p.get(`/api/students/${kStudent}`)).status, 404);
  assert.equal((await p.get(`/api/classes/${kClass}`)).status, 404);
  const list = await p.get('/api/students');
  assert.ok(list.body.length > 0 && list.body.every((s: any) => !String(s.className).includes('BSc')));
  const user = (await idOf(`select id from users where email = 'principal@hekima.test'`))!;
  const leaked = await withTenant({ institutionId: hekima, userId: user }, async (tx) => {
    let n = 0;
    for (const t of ['students', 'staff', 'guardians', 'invoices', 'assessments', 'timetable_slots', 'notifications'])
      n += (await tx.query<{ n: number }>(`select count(*)::int as n from ${t} where institution_id <> $1`, [hekima])).rows[0].n;
    return n;
  });
  assert.equal(leaked, 0);
  // A Kilele lecturer cannot switch into Hekima.
  const lecturer = await new Client(app).login('teacher@kilele.test');
  assert.equal((await lecturer.post('/api/auth/switch', { institutionId: hekima })).status, 403);
});
