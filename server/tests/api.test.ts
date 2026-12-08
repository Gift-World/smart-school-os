import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, signupVerification, acceptInvite, type App } from './helpers.js';
import { clock } from '../src/core/lib/time.js';
import { withSystem } from '../src/core/db/client.js';

let app: App;
before(async () => {
  app = await setup();
});

const tokenFrom = (url: string) => url.split('/').at(-1)!;

test('full onboarding: register → structure → staff invite → class → learner → register → dashboards', async () => {
  const admin = new Client(app);
  // Validation errors come back per field.
  const bad = await admin.post('/api/auth/register-institution', { institution: { name: 'X', type: 'primary' }, admin: { fullName: 'A', email: 'nope', password: 'short' }, consent: true });
  assert.equal(bad.status, 422);
  assert.ok(bad.body.fields);

  const reg = await admin.post('/api/auth/register-institution', {
    institution: { name: 'Baraka Primary School', type: 'primary', curriculum: 'CBE', region: 'Nakuru', phone: '0712345678' },
    admin: { fullName: 'Ann Njoki Kamau', email: 'ann@baraka.test', password: 'BarakaSchool2026' },
    consent: true,
    verification: await signupVerification(admin, 'ann@baraka.test'),
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const me = await admin.get('/api/auth/me');
  assert.equal(me.body.institution.name, 'Baraka Primary School');
  assert.equal(me.body.activeRole.dashboard, 'principal');
  assert.equal(me.body.subscription.status, 'trialing');

  // Duplicate email is rejected.
  // Duplicate email is stopped before a code is even sent.
  const dup = await new Client(app).post('/api/auth/signup/send-code', { email: 'ANN@baraka.test' });
  assert.equal(dup.status, 409);

  const preset = await admin.get('/api/academics/preset');
  assert.equal(preset.status, 200);
  assert.ok(preset.body.levels.some((l: any) => l.name === 'Grade 4'));
  const applied = await admin.post('/api/academics/structure', { yearName: String(preset.body.year), periods: preset.body.periods, levels: preset.body.levels, subjects: preset.body.subjects, departments: preset.body.departments });
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  const acad = await admin.get('/api/academics');
  const g4 = acad.body.levels.find((l: any) => l.name === 'Grade 4');

  const staff = await admin.post('/api/staff', { fullName: 'Paul Kiptoo Rono', email: 'paul@baraka.test', phone: '0722000333', jobTitle: 'Teacher', roleKey: 'teacher', invite: true });
  assert.equal(staff.status, 201, JSON.stringify(staff.body));
  assert.match(staff.body.inviteUrl, /\/invite\//);

  const cls = await admin.post('/api/classes', { levelId: g4.id, stream: 'North' });
  assert.equal(cls.status, 201);
  assert.equal(cls.body.name, 'Grade 4 North');
  const other = await admin.post('/api/classes', { levelId: g4.id, stream: 'South' });
  assert.equal((await admin.post('/api/classes', { levelId: g4.id, stream: 'North' })).status, 409);

  // Teacher accepts invite and lands on the teacher dashboard, but cannot manage staff.
  const teacher = new Client(app);
  const inv = await teacher.get(`/api/auth/invitations/${tokenFrom(staff.body.inviteUrl)}`);
  assert.equal(inv.body.institutionName, 'Baraka Primary School');
  assert.equal((await teacher.post(`/api/auth/invitations/${tokenFrom(staff.body.inviteUrl)}/accept`, { password: 'TeacherPass2026' })).status, 422, 'a new account needs the emailed code');
  assert.equal((await acceptInvite(teacher, tokenFrom(staff.body.inviteUrl), { password: 'weak' })).status, 422);
  const acc = await acceptInvite(teacher, tokenFrom(staff.body.inviteUrl), { password: 'TeacherPass2026' });
  assert.equal(acc.status, 200, JSON.stringify(acc.body));
  assert.equal((await acceptInvite(new Client(app), tokenFrom(staff.body.inviteUrl), { password: 'TeacherPass2026' })).status, 410, 'invite is single use');
  assert.equal((await teacher.get('/api/auth/me')).body.activeRole.dashboard, 'teacher');
  assert.equal((await teacher.post('/api/staff', { fullName: 'Someone Else', invite: false })).status, 403);

  // Assign class teacher; learner registration with guardian invite + consent.
  assert.equal((await admin.patch(`/api/classes/${cls.body.id}`, { classTeacherId: staff.body.id })).status, 200);
  const noConsent = await admin.post('/api/students', { firstName: 'Neema', lastName: 'Rono', gender: 'female', classId: cls.body.id, guardian: { fullName: 'Ruth Rono', phone: '0700111222' }, consents: { core_records: false, parent_portal: false, sms_notifications: false, photos: false } });
  assert.equal(noConsent.status, 422);
  const badPhone = await admin.post('/api/students', { firstName: 'Neema', lastName: 'Rono', gender: 'female', classId: cls.body.id, guardian: { fullName: 'Ruth Rono', phone: '12345' }, consents: { core_records: true, parent_portal: true, sms_notifications: true, photos: false } });
  assert.equal(badPhone.status, 422);
  assert.ok(badPhone.body.fields['guardian']);
  const learner = await admin.post('/api/students', {
    firstName: 'Neema', lastName: 'Rono', gender: 'female', classId: cls.body.id,
    guardian: { fullName: 'Ruth Rono', phone: '0700111222', email: 'ruth@family.test', relationship: 'mother' },
    consents: { core_records: true, parent_portal: true, sms_notifications: true, photos: false }, inviteGuardian: true,
  });
  assert.equal(learner.status, 201, JSON.stringify(learner.body));
  const learner2 = await admin.post('/api/students', { firstName: 'Tom', lastName: 'Mbugua', gender: 'male', classId: other.body.id, guardian: { fullName: 'Sam Mbugua', phone: '0700999888' }, consents: { core_records: true, parent_portal: false, sms_notifications: true, photos: false } });

  // Teacher sees only assigned learners and can only take their own class register.
  const visible = await teacher.get('/api/students');
  assert.deepEqual(visible.body.map((s: any) => s.id), [learner.body.id]);
  assert.equal((await teacher.get(`/api/students/${learner2.body.id}`)).status, 404);
  const date = (await teacher.get('/api/dashboard/teacher')).body.today;
  const entry = { studentId: learner.body.id, status: 'absent', clientRef: 'offline-abc-1' };
  const r1 = await teacher.post('/api/attendance/register', { classId: cls.body.id, date, entries: [entry] });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.guardianNotifications.queued, 1);
  const r2 = await teacher.post('/api/attendance/register', { classId: cls.body.id, date, entries: [entry] }); // offline retry
  assert.equal(r2.status, 200);
  assert.equal(r2.body.changed, 0, 'retry must be idempotent');
  const rows = await withSystem(async (tx) => (await tx.query('select count(*)::int as n from attendance_records where student_id = $1', [learner.body.id])).rows[0]);
  assert.equal(rows.n, 1);
  assert.equal((await teacher.post('/api/attendance/register', { classId: other.body.id, date, entries: [{ studentId: learner2.body.id, status: 'present' }] })).status, 403);
  assert.equal((await teacher.post('/api/attendance/register', { classId: cls.body.id, date: '2099-01-01', entries: [entry] })).status, 422);

  // Guardian accepts invite → parent dashboard shows only their child; no access to learner lists.
  const parent = new Client(app);
  assert.equal((await acceptInvite(parent, tokenFrom(learner.body.inviteUrl), { password: 'ParentPass2026' })).status, 200);
  const pd = await parent.get('/api/dashboard/parent');
  assert.equal(pd.status, 200);
  assert.deepEqual(pd.body.children.map((c: any) => c.firstName), ['Neema']);
  assert.equal(pd.body.children[0].todayStatus.status, 'absent');
  assert.equal((await parent.get('/api/students')).status, 403);
  assert.equal((await parent.get('/api/dashboard/principal')).status, 403);

  // Principal dashboard reflects the new school.
  const dash = await admin.get('/api/dashboard/principal');
  assert.equal(dash.body.counts.learners, 2);
  assert.ok(Array.isArray(dash.body.insights));
  const audit = await admin.get('/api/audit');
  assert.ok(audit.body.some((a: any) => a.action === 'attendance.register_saved'));
});

test('cross-tenant API access returns 404, not data', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const mwStudent = await idOf(`select s.id from students s join institutions i on i.id = s.institution_id where i.slug like 'mwangaza%' limit 1`);
  const mwClass = await idOf(`select c.id from classes c join institutions i on i.id = c.institution_id where i.slug like 'mwangaza%' limit 1`);
  assert.equal((await lake.get(`/api/students/${mwStudent}`)).status, 404);
  assert.equal((await lake.get(`/api/classes/${mwClass}`)).status, 404);
  assert.equal((await lake.get(`/api/attendance/register?classId=${mwClass}`)).status, 404);
  const list = await lake.get('/api/students');
  assert.ok(list.body.length > 0 && list.body.every((s: any) => !s.className.startsWith('Grade 4')));
  // Switching into an institution you do not belong to is refused.
  const mw = await idOf(`select id from institutions where slug like 'mwangaza%'`);
  assert.equal((await lake.post('/api/auth/switch', { institutionId: mw })).status, 403);
});

test('QR kiosk clock-in: valid, expired, duplicate, and self clock-in policy', async () => {
  const principal = await new Client(app).login('principal@mwangaza.test');
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  await withSystem((tx) => tx.query(`delete from staff_attendance where staff_id = (select id from staff where email = 'teacher@mwangaza.test')`));

  assert.equal((await teacher.get('/api/attendance/kiosk')).status, 403, 'teachers cannot open the kiosk');
  assert.equal((await teacher.post('/api/attendance/clock', { action: 'in' })).status, 403, 'self clock-in disabled by default');

  const real = clock.now;
  try {
    const t0 = Date.parse('2026-12-03T04:20:00Z'); // 07:20 Nairobi
    clock.now = () => new Date(t0);
    const { token } = (await principal.get('/api/attendance/kiosk')).body;
    clock.now = () => new Date(t0 + 5 * 60_000); // 5 minutes later → expired
    assert.equal((await teacher.post('/api/attendance/clock', { action: 'in', token })).status, 422);
    clock.now = () => new Date(t0 + 20_000);
    const ok = await teacher.post('/api/attendance/clock', { action: 'in', token });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'clocked_in');
    assert.equal(ok.body.late, false);
    assert.equal(ok.body.method, 'qr');
    const again = await teacher.post('/api/attendance/clock', { action: 'in', token });
    assert.equal(again.body.status, 'already_clocked_in');
    const dup = await withSystem(async (tx) => (await tx.query<any>(`select duplicate_scans from staff_attendance where staff_id = (select id from staff where email = 'teacher@mwangaza.test')`)).rows[0]);
    assert.equal(dup.duplicate_scans, 1);
  } finally {
    clock.now = real;
  }
});

test('CSRF guard: non-JSON and foreign-origin writes are rejected', async () => {
  const c = await new Client(app).login('principal@mwangaza.test');
  assert.equal((await c.req('POST', '/api/announcements', undefined, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await c.req('POST', '/api/announcements', { title: 'Hi there', body: 'Test', audience: ['all'] }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.post('/api/announcements', { title: 'Hi there', body: 'Test message', audience: ['all'] })).status, 201);
});

test('wrong password is rejected and does not reveal which part was wrong', async () => {
  const r = await new Client(app).post('/api/auth/login', { email: 'principal@mwangaza.test', password: 'nope' });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'Email or password is incorrect');
  const r2 = await new Client(app).post('/api/auth/login', { email: 'nobody@nowhere.test', password: 'nope' });
  assert.equal(r2.body.error, 'Email or password is incorrect');
});
