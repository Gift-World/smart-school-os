import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, type App } from './helpers.js';
import { withSystem, withTenant } from '../src/core/db/client.js';
import { DEMO_PASSWORD } from '../src/core/db/seed.js';
import { resetThrottle } from '../src/core/identity/routes.js';
import { resetRateLimits } from '../src/core/identity/security.js';
import { totpCode, totpStep } from '../src/core/identity/totp.js';

let app: App;
before(async () => {
  app = await setup();
});
beforeEach(() => {
  resetThrottle();
  resetRateLimits();
});
after(() => {
  delete process.env.DEMO_LOGIN;
});

const q = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const me = async (c: Client) => (await c.get('/api/auth/me')).body.user;
const tokenOf = (url: string) => url.split('/reset-password/')[1];

test('forgot password answers the same whether or not the account exists', async () => {
  process.env.DEMO_LOGIN = 'false';
  try {
    const anon = new Client(app);
    const known = await anon.post('/api/auth/password/forgot', { email: 'deputy@mwangaza.test' });
    const unknown = await anon.post('/api/auth/password/forgot', { email: 'nobody-here@mwangaza.test' });
    assert.equal(known.status, 200);
    assert.deepEqual(known.body, unknown.body, 'identical answers');
    assert.equal(known.body.devResetUrl, undefined);
    const bad = await anon.post('/api/auth/password/forgot', { email: 'not-an-email' });
    assert.equal(bad.status, 422);
  } finally {
    delete process.env.DEMO_LOGIN;
  }
  // A link was created for the real account only, and the outbox never holds a working link.
  const resets = await q(`select pr.token_hash from password_resets pr join users u on u.id = pr.user_id where u.email = 'deputy@mwangaza.test'`);
  assert.equal(resets.length, 1);
  const msgs = await q<{ body: string; channel: string }>(`select body, channel from notifications where template = 'password_reset' and to_user_id = (select id from users where email = 'deputy@mwangaza.test')`);
  assert.ok(msgs.some((m) => m.channel === 'email'), 'email queued');
  for (const m of msgs) assert.ok(!/reset-password\/[A-Za-z0-9_-]{20,}/.test(m.body), 'outbox copy is redacted');
});

test('forgot password is rate limited per network', async () => {
  const anon = new Client(app);
  let last = 200;
  for (let i = 0; i < 12; i++) last = (await anon.post('/api/auth/password/forgot', { email: `x${i}@nowhere.test` })).status;
  assert.equal(last, 429);
});

test('reset link works once and signs out every other session', async () => {
  const email = 'teacher@mwangaza.test';
  const phone = await new Client(app).login(email);
  const laptop = await new Client(app).login(email);
  assert.ok(await me(phone));

  const forgot = await new Client(app).post('/api/auth/password/forgot', { email });
  assert.ok(forgot.body.devResetUrl, 'demo mode returns the link');
  const token = tokenOf(forgot.body.devResetUrl);

  const anon = new Client(app);
  const check = await anon.get(`/api/auth/password/reset/${token}`);
  assert.equal(check.status, 200);
  assert.match(check.body.email, /^t\*+@mwangaza\.test$/);

  const weak = await anon.post('/api/auth/password/reset', { token, password: 'short' });
  assert.equal(weak.status, 422);
  const ok = await anon.post('/api/auth/password/reset', { token, password: 'NewPassword2027' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  assert.equal(await me(phone), null, 'phone signed out');
  assert.equal(await me(laptop), null, 'laptop signed out');
  const again = await anon.post('/api/auth/password/reset', { token, password: 'AnotherPassword2027' });
  assert.equal(again.status, 410, 'single use');
  assert.equal((await anon.get(`/api/auth/password/reset/${token}`)).status, 410);

  const old = await new Client(app).post('/api/auth/login', { email, password: DEMO_PASSWORD });
  assert.equal(old.status, 401);
  await new Client(app).login(email, 'NewPassword2027');

  // A newer request invalidates the older link.
  const a = tokenOf((await anon.post('/api/auth/password/forgot', { email })).body.devResetUrl);
  const b = tokenOf((await anon.post('/api/auth/password/forgot', { email })).body.devResetUrl);
  assert.equal((await anon.get(`/api/auth/password/reset/${a}`)).status, 410);
  assert.equal((await anon.get(`/api/auth/password/reset/${b}`)).status, 200);
});

test('change password needs the current one and signs out other devices', async () => {
  const email = 'bursar@mwangaza.test';
  const here = await new Client(app).login(email);
  const there = await new Client(app).login(email);
  const wrong = await here.post('/api/auth/password/change', { currentPassword: 'nope', newPassword: 'BursarPass2027' });
  assert.equal(wrong.status, 422);
  const weak = await here.post('/api/auth/password/change', { currentPassword: DEMO_PASSWORD, newPassword: 'abc' });
  assert.equal(weak.status, 422);
  const ok = await here.post('/api/auth/password/change', { currentPassword: DEMO_PASSWORD, newPassword: 'BursarPass2027' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.otherSessionsSignedOut, 1);
  assert.ok(await me(here), 'this device stays signed in');
  assert.equal(await me(there), null);
  await new Client(app).login(email, 'BursarPass2027');
  const sec = await here.get('/api/auth/security');
  assert.ok(sec.body.passwordChangedAt);
});

test('two-step sign-in: enable, login needs a code, backup code works once', async () => {
  const email = 'principal@mwangaza.test';
  const c = await new Client(app).login(email);
  const before = await c.get('/api/auth/security');
  assert.equal(before.body.twoFactor.enabled, false);
  assert.equal(before.body.recommendTwoFactor, true, 'principals are nudged');

  assert.equal((await c.post('/api/auth/2fa/setup', { password: 'wrong' })).status, 422);
  const setup = await c.post('/api/auth/2fa/setup', { password: DEMO_PASSWORD });
  assert.equal(setup.status, 200);
  assert.match(setup.body.secret, /^[A-Z2-7]{32}$/);
  assert.ok(setup.body.qr.startsWith('data:image/png;base64,'));
  assert.ok(setup.body.otpauthUrl.startsWith('otpauth://totp/Owlbrain:'));
  // The secret is never readable by the tenant role.
  const leak = await withTenant({ institutionId: '', userId: '' }, (tx) => tx.query('select secret from user_two_factor')).then(
    () => 'read',
    (e) => String(e.message),
  );
  assert.match(leak, /permission denied/);

  assert.equal((await c.post('/api/auth/2fa/enable', { code: '000000' })).status, 422);
  const step = totpStep();
  const enabled = await c.post('/api/auth/2fa/enable', { code: totpCode(setup.body.secret, step) });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  const codes: string[] = enabled.body.backupCodes;
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  const stored = await q<{ code_hash: string }>(`select code_hash from user_backup_codes where user_id = (select id from users where email = $1)`, [email]);
  assert.ok(stored.every((s) => !codes.includes(s.code_hash)), 'hashed');

  // Password alone no longer opens a session.
  const login = new Client(app);
  const first = await login.post('/api/auth/login', { email, password: DEMO_PASSWORD });
  assert.equal(first.status, 200);
  assert.equal(first.body.twoFactorRequired, true);
  assert.ok(first.body.challenge);
  assert.equal(login.cookie, '', 'no session cookie yet');
  assert.equal(await me(login), null);

  const wrong = await login.post('/api/auth/2fa/verify', { challenge: first.body.challenge, code: '123456' });
  assert.equal(wrong.status, 401);
  const viaBackup = await login.post('/api/auth/2fa/verify', { challenge: first.body.challenge, code: codes[0].toUpperCase() });
  assert.equal(viaBackup.status, 200, JSON.stringify(viaBackup.body));
  assert.equal(viaBackup.body.usedBackupCode, true);
  assert.equal(viaBackup.body.backupCodesLeft, 7);
  assert.equal((await me(login)).email, email);

  // The challenge is spent, and so is the backup code.
  assert.equal((await new Client(app).post('/api/auth/2fa/verify', { challenge: first.body.challenge, code: codes[1] })).status, 410);
  const second = new Client(app);
  const ch2 = (await second.post('/api/auth/login', { email, password: DEMO_PASSWORD })).body.challenge;
  assert.equal((await second.post('/api/auth/2fa/verify', { challenge: ch2, code: codes[0] })).status, 401, 'backup code works once');
  // The code used to switch it on cannot be replayed; the next one works.
  assert.equal((await second.post('/api/auth/2fa/verify', { challenge: ch2, code: totpCode(setup.body.secret, step) })).status, 401);
  const viaApp = await second.post('/api/auth/2fa/verify', { challenge: ch2, code: totpCode(setup.body.secret, step + 1) });
  assert.equal(viaApp.status, 200, JSON.stringify(viaApp.body));

  // Five wrong codes end the challenge.
  const third = new Client(app);
  const ch3 = (await third.post('/api/auth/login', { email, password: DEMO_PASSWORD })).body.challenge;
  for (let i = 0; i < 5; i++) assert.equal((await third.post('/api/auth/2fa/verify', { challenge: ch3, code: '000001' })).status, 401);
  assert.equal((await third.post('/api/auth/2fa/verify', { challenge: ch3, code: codes[2] })).status, 429);

  // Demo login is exempt (local exploration only).
  const demo = new Client(app);
  const pid = (await q(`select id from users where email = $1`, [email]))[0].id;
  assert.equal((await demo.post('/api/auth/demo/login', { userId: pid })).status, 200);
  assert.equal((await me(demo)).email, email);

  // Turning it off needs the password and a code.
  assert.equal((await c.post('/api/auth/2fa/disable', { password: DEMO_PASSWORD, code: '999999' })).status, 422);
  const off = await c.post('/api/auth/2fa/disable', { password: DEMO_PASSWORD, code: codes[3] });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const plain = await new Client(app).post('/api/auth/login', { email, password: DEMO_PASSWORD });
  assert.equal(plain.body.ok, true);
  assert.equal(plain.body.twoFactorRequired, undefined);
});

test('sessions: list mine, sign out one, sign out all others', async () => {
  const email = 'deputy@mwangaza.test';
  const a = new Client(app);
  await a.req('POST', '/api/auth/login', { email, password: DEMO_PASSWORD }, { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; SM-A146) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' });
  const b = new Client(app);
  await b.req('POST', '/api/auth/login', { email, password: DEMO_PASSWORD }, { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' });
  const c = await new Client(app).login(email);

  const list = await a.get('/api/auth/sessions');
  assert.equal(list.status, 200);
  assert.ok(list.body.length >= 3);
  assert.equal(list.body.filter((s: any) => s.current).length, 1);
  assert.equal(list.body[0].current, true, 'current first');
  assert.equal(list.body[0].device, 'Chrome on Android');
  const windows = list.body.find((s: any) => s.device === 'Chrome on Windows');
  assert.ok(windows);

  const revoke = await a.post(`/api/auth/sessions/${windows.id}/revoke`);
  assert.equal(revoke.status, 200);
  assert.equal(await me(b), null);
  assert.ok(await me(c));
  // Someone else's session cannot be revoked.
  const other = await new Client(app).login('teacher@mwangaza.test', 'NewPassword2027').catch(() => new Client(app).login('parent@mwangaza.test'));
  const theirs = (await other.get('/api/auth/sessions')).body[0].id;
  assert.equal((await a.post(`/api/auth/sessions/${theirs}/revoke`)).status, 404);
  assert.ok(await me(other));

  const all = await a.post('/api/auth/sessions/revoke-others');
  assert.equal(all.status, 200);
  assert.ok(all.body.signedOut >= 1);
  assert.equal(await me(c), null);
  assert.ok(await me(a));
  assert.equal((await a.get('/api/auth/sessions')).body.length, 1);
  assert.equal((await new Client(app).get('/api/auth/sessions')).status, 401);
});
