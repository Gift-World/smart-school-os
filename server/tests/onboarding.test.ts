import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, signupVerification, acceptInvite, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { resetThrottle } from '../src/core/identity/routes.js';

let app: App;
before(async () => {
  app = await setup();
  process.env.AUTH_DEVICE_CHECK = 'true'; // exercise the new-device code in this file
});
after(() => {
  delete process.env.AUTH_DEVICE_CHECK;
});

const tokenFrom = (url: string) => url.split('/').at(-1)!;
const school = { name: 'Neema Hills Academy', type: 'primary', curriculum: 'CBE', region: 'Kisumu' };

test('a school registers only with a verified email; it is a real (not demo) school', async () => {
  const founder = new Client(app);
  const noCode = await founder.post('/api/auth/register-institution', { institution: school, admin: { fullName: 'Lilian Achieng', email: 'lilian@neema.test', password: 'NeemaHills2026' }, consent: true });
  assert.equal(noCode.status, 422, 'verification is required');

  const sent = await founder.post('/api/auth/signup/send-code', { email: 'lilian@neema.test' });
  assert.equal(sent.status, 200);
  assert.match(sent.body.sentTo, /l\*+@neema\.test|l.*@neema\.test/);
  const wrong = await founder.post('/api/auth/register-institution', { institution: school, admin: { fullName: 'Lilian Achieng', email: 'lilian@neema.test', password: 'NeemaHills2026' }, consent: true, verification: { codeId: sent.body.codeId, code: '000000' === sent.body.devCode ? '111111' : '000000' } });
  assert.equal(wrong.status, 422, 'wrong code is refused');

  const ok = await founder.post('/api/auth/register-institution', { institution: school, admin: { fullName: 'Lilian Achieng', email: 'lilian@neema.test', password: 'NeemaHills2026' }, consent: true, verification: { codeId: sent.body.codeId, code: sent.body.devCode } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const me = (await founder.get('/api/auth/me')).body;
  assert.equal(me.institution.name, 'Neema Hills Academy');
  const flag = await withSystem(async (tx) => (await tx.query<{ is_demo: boolean }>(`select is_demo from institutions where name = 'Neema Hills Academy'`)).rows[0].is_demo);
  assert.equal(flag, false);

  // The code cannot be reused for a second registration.
  const again = await new Client(app).post('/api/auth/register-institution', { institution: { ...school, name: 'Another One' }, admin: { fullName: 'Lilian Achieng', email: 'lilian2@neema.test', password: 'NeemaHills2026' }, consent: true, verification: { codeId: sent.body.codeId, code: sent.body.devCode } });
  assert.notEqual(again.status, 201);
});

test('the head teacher invites a bus driver with a chosen role; the driver joins with a code', async () => {
  resetThrottle();
  const head = new Client(app);
  await head.post('/api/auth/login', { email: 'lilian@neema.test', password: 'NeemaHills2026' }); // same device cookie jar? new client → new device
  // New client = new device: password alone is not enough.
  const first = await head.post('/api/auth/login', { email: 'lilian@neema.test', password: 'NeemaHills2026' });
  assert.equal(first.status, 200);
  assert.equal(first.body.verifyDevice, true);
  assert.ok(first.body.devCode);
  const verified = await head.post('/api/auth/device/verify', { challenge: first.body.challenge, code: first.body.devCode, remember: true });
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.equal((await head.get('/api/auth/me')).body.user.email, 'lilian@neema.test');

  const staff = await head.post('/api/staff', { fullName: 'Joseph Otieno Ouma', email: 'joseph.driver@neema.test', jobTitle: 'Bus Driver', isTeaching: false, roleKey: 'driver', invite: true });
  assert.equal(staff.status, 201, JSON.stringify(staff.body));
  assert.match(staff.body.inviteUrl, /\/invite\//);
  assert.equal((await head.post('/api/staff', { fullName: 'Not Allowed', email: 'x@neema.test', roleKey: 'owner', invite: true })).status, 422, 'Owner cannot be invited');

  const driver = new Client(app);
  const info = await driver.get(`/api/auth/invitations/${tokenFrom(staff.body.inviteUrl)}`);
  assert.equal(info.body.roleName, 'Bus Driver');
  const joined = await acceptInvite(driver, tokenFrom(staff.body.inviteUrl), { password: 'DriverPass2026' });
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const dme = (await driver.get('/api/auth/me')).body;
  assert.equal(dme.activeRole.key, 'driver');
  assert.ok(dme.permissions.includes('transport.operate'));

  // Same device afterwards: password only. A fresh device: code again.
  await driver.post('/api/auth/logout', {});
  const back = await driver.post('/api/auth/login', { email: 'joseph.driver@neema.test', password: 'DriverPass2026' });
  assert.equal(back.status, 200);
  assert.ok(!back.body.verifyDevice, 'trusted device skips the code');
  const elsewhere = await new Client(app).post('/api/auth/login', { email: 'joseph.driver@neema.test', password: 'DriverPass2026' });
  assert.equal(elsewhere.body.verifyDevice, true);
});

test('codes expire after 5 wrong tries', async () => {
  resetThrottle();
  const c = new Client(app);
  const r = await c.post('/api/auth/login', { email: 'lilian@neema.test', password: 'NeemaHills2026' });
  for (let i = 0; i < 5; i++) await c.post('/api/auth/device/verify', { challenge: r.body.challenge, code: '999999' === r.body.devCode ? '888888' : '999999' });
  const last = await c.post('/api/auth/device/verify', { challenge: r.body.challenge, code: r.body.devCode });
  assert.equal(last.status, 429);
});

test('demo mode is fenced off from real schools', async () => {
  const c = new Client(app);
  const list = (await c.get('/api/auth/demo/accounts')).body;
  assert.ok(!list.institutions.some((i: any) => i.name === 'Neema Hills Academy'), 'real schools are never listed');
  assert.equal(list.platformAdmins.length, 0);
  const lilian = await withSystem(async (tx) => (await tx.query<{ id: string }>(`select id from users where email = 'lilian@neema.test'`)).rows[0].id);
  assert.equal((await c.post('/api/auth/demo/login', { userId: lilian })).status, 403, 'cannot open a real school without signing in');

  // Charles (platform admin, in demo schools) gets no platform powers through demo mode.
  assert.equal((await c.post('/api/auth/demo/login', {})).status, 200);
  const me = (await c.get('/api/auth/me')).body;
  assert.equal(me.user.isPlatformAdmin, false);
  assert.ok(me.memberships.every((m: any) => m.name !== 'Neema Hills Academy'));
  const real = await withSystem(async (tx) => (await tx.query<{ id: string }>(`select id from institutions where name = 'Neema Hills Academy'`)).rows[0].id);
  assert.equal((await c.post('/api/auth/switch', { institutionId: real })).status, 403);
});
