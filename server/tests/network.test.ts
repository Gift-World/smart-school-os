import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App, signupVerification } from './helpers.js';
import { withTenant } from '../src/core/db/client.js';
import { normalizePhone } from '../src/core/locale/countries.js';

let app: App;
before(async () => {
  app = await setup();
});

test('benchmarks: answered from aggregates only, never another school’s figures', async () => {
  const p = await new Client(app).login('principal@mwangaza.test');
  const b = await p.get('/api/network/benchmarks');
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.status, 'ok');
  assert.ok(b.body.group.size >= b.body.minPeers);
  for (const m of b.body.metrics) {
    assert.equal(m.status, 'ok', m.key);
    assert.ok(m.peers >= 5);
    assert.ok(m.p25 <= m.median && m.median <= m.p75);
    assert.equal(m.aheadOfPct % 10, 0, 'rank is coarsened');
  }
  const text = JSON.stringify(b.body);
  for (const name of ['Riverside', 'Tumaini', 'Elimu', 'Nuru', 'Lakeview']) assert.ok(!text.includes(name), `${name} leaked`);
});

test('give to get: a school that does not share sees no benchmarks and is not in the directory', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  assert.equal((await lake.get('/api/network/benchmarks')).body.status, 'not_sharing');
  const mw = await new Client(app).login('principal@mwangaza.test');
  const dir = await mw.get('/api/network/directory');
  assert.equal(dir.status, 200);
  assert.ok(dir.body.schools.length >= 6);
  assert.ok(!dir.body.schools.some((s: any) => s.name.startsWith('Lakeview')));
  assert.ok(dir.body.schools.every((s: any) => !('email' in s) && !('phone' in s)), 'directory never exposes contact details');
  // Unlisted schools cannot send requests.
  const target = dir.body.schools.find((s: any) => s.name.startsWith('Riverside'));
  const r = await lake.post('/api/network/connections', { toInstitutionId: target.id, purpose: 'peer_visits', message: 'We would love to visit your robotics club.' });
  assert.equal(r.status, 409);
});

test('connections: only the receiver answers; contact details appear only after acceptance', async () => {
  const mw = await new Client(app).login('principal@mwangaza.test');
  const list = await mw.get('/api/network/connections');
  const incoming = list.body.find((c: any) => c.direction === 'incoming' && c.status === 'pending');
  assert.ok(incoming);
  assert.ok(!('email' in incoming.school));

  const elimu = await new Client(app).login('head@elimubora.test');
  assert.equal((await elimu.post(`/api/network/connections/${incoming.id}/respond`, { status: 'accepted' })).status, 403);

  assert.equal((await mw.post(`/api/network/connections/${incoming.id}/respond`, { status: 'accepted' })).status, 200);
  const after = (await mw.get('/api/network/connections')).body.find((c: any) => c.id === incoming.id);
  assert.equal(after.status, 'accepted');
  assert.equal(after.school.email, 'info@elimu.test');
  assert.equal((await mw.post(`/api/network/connections/${incoming.id}/respond`, { status: 'declined' })).status, 409);

  // A school only offers some kinds of collaboration.
  const dir = (await mw.get('/api/network/directory')).body.schools;
  const uzima = dir.find((s: any) => s.name.startsWith('Uzima'));
  const wrong = await mw.post('/api/network/connections', { toInstitutionId: uzima.id, purpose: 'teacher_exchange', message: 'Could we exchange teachers for a week?' });
  assert.equal(wrong.status, 422);
  const ok = await mw.post('/api/network/connections', { toInstitutionId: uzima.id, purpose: 'joint_events', message: 'Join our inter-school music day next term?' });
  assert.equal(ok.status, 201);
  assert.equal((await mw.post('/api/network/connections', { toInstitutionId: uzima.id, purpose: 'joint_events', message: 'Join our inter-school music day next term?' })).status, 409);
});

test('RLS: a third school cannot see other schools’ connections or network profiles', async () => {
  const lake = (await idOf(`select id from institutions where slug like 'lakeview%'`))!;
  const user = (await idOf(`select id from users where email = 'principal@lakeview.test'`))!;
  const seen = await withTenant({ institutionId: lake, userId: user }, async (tx) => ({
    connections: (await tx.query<{ n: number }>('select count(*)::int as n from network_connections')).rows[0].n,
    profiles: (await tx.query<{ n: number }>('select count(*)::int as n from network_profiles')).rows[0].n,
  }));
  assert.deepEqual(seen, { connections: 0, profiles: 0 });
});

test('teachers cannot use the network console', async () => {
  const t = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await t.get('/api/network/directory')).status, 403);
});

test('country config: phone numbers follow the institution’s country', async () => {
  assert.equal(normalizePhone('0712 345 678', 'KE'), '+254712345678');
  assert.equal(normalizePhone('0772 123 456', 'UG'), '+256772123456');
  assert.equal(normalizePhone('0512 345 678', 'KE'), null);
  assert.equal(normalizePhone('0112 345 678', 'UG'), null);
  const c = new Client(app);
  const reg = await c.post('/api/auth/register-institution', {
    institution: { name: 'Kampala Hill School', type: 'primary', country: 'UG', region: 'Kampala', phone: '0772 123 456' },
    admin: { fullName: 'Sarah Nakato', email: 'sarah@kampalahill.test', password: 'KampalaHill2026' },
    consent: true,
    verification: await signupVerification(c, 'sarah@kampalahill.test'),
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const me = (await c.get('/api/auth/me')).body;
  assert.equal(me.institution.currency, 'UGX');
  assert.equal(me.institution.timezone, 'Africa/Kampala');
  assert.equal(me.country.regionLabel, 'District');
  // Kenyan numbers are rejected for a Ugandan school's staff, Ugandan ones accepted.
  assert.equal((await c.post('/api/staff', { fullName: 'Peter Okello', phone: '0112 345 678', jobTitle: 'Teacher', roleKey: 'teacher', invite: false })).status, 422);
  const ok = await c.post('/api/staff', { fullName: 'Peter Okello', phone: '0701 234 567', jobTitle: 'Teacher', roleKey: 'teacher', invite: false });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});
