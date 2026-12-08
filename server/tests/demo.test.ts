import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, type App } from './helpers.js';

let app: App;
before(async () => {
  app = await setup();
});

test('demo mode: list people and switch to any of them without a password', async () => {
  const c = new Client(app);
  const me0 = await c.get('/api/auth/me');
  assert.equal(me0.body.user, null);
  assert.equal(me0.body.demoMode, true);

  const list = await c.get('/api/auth/demo/accounts');
  assert.equal(list.status, 200);
  const mwangaza = list.body.institutions[0];
  assert.match(mwangaza.name, /Mwangaza/);
  const keys = new Set(mwangaza.people.map((p: any) => p.roleKey));
  for (const k of ['principal', 'deputy', 'teacher', 'finance', 'parent', 'student']) assert.ok(keys.has(k), `missing ${k}`);
  assert.ok(!keys.has('owner'), 'owner folded into principal for the same person');
  assert.equal(list.body.platformAdmins.length, 0, 'platform admins are never offered in the demo picker');

  // Default: principal of the demo school.
  assert.equal((await c.post('/api/auth/demo/login', {})).status, 200);
  const me1 = await c.get('/api/auth/me');
  assert.equal(me1.body.activeRole.key, 'principal');
  assert.ok(me1.body.modules.includes('finance'));

  // Switch to the parent.
  const parent = mwangaza.people.find((p: any) => p.roleKey === 'parent');
  assert.equal((await c.post('/api/auth/demo/login', { userId: parent.userId, institutionId: mwangaza.id, roleId: parent.roleId })).status, 200);
  const me2 = await c.get('/api/auth/me');
  assert.equal(me2.body.activeRole.dashboard, 'parent');
  assert.equal(me2.body.user.email, 'parent@mwangaza.test');

  // A role the person does not hold is refused.
  const teacher = mwangaza.people.find((p: any) => p.roleKey === 'teacher');
  assert.equal((await c.post('/api/auth/demo/login', { userId: parent.userId, institutionId: mwangaza.id, roleId: teacher.roleId })).status, 403);
});

test('demo mode can be switched off', async () => {
  process.env.DEMO_LOGIN = 'false';
  try {
    const c = new Client(app);
    assert.equal((await c.get('/api/auth/demo/accounts')).status, 404);
    assert.equal((await c.post('/api/auth/demo/login', {})).status, 404);
    assert.equal((await c.get('/api/auth/me')).body.demoMode, false);
  } finally {
    delete process.env.DEMO_LOGIN;
  }
});

test('staff profile: details, teaching load and edit', async () => {
  const c = await new Client(app).login('principal@mwangaza.test');
  const staff = await c.get('/api/staff');
  const mary = staff.body.find((s: any) => s.fullName === 'Mary Wanjiru Kamau');
  const p = await c.get(`/api/staff/${mary.id}`);
  assert.equal(p.status, 200);
  assert.ok(p.body.teaching.length > 0);
  assert.ok(p.body.roles.some((r: any) => r.key === 'teacher'));
  assert.equal((await c.patch(`/api/staff/${mary.id}`, { jobTitle: 'Senior Teacher' })).status, 200);
  assert.equal((await c.get(`/api/staff/${mary.id}`)).body.jobTitle, 'Senior Teacher');
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get(`/api/staff/${mary.id}`)).status, 403);
});
