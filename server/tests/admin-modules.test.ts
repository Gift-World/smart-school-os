import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { smsSegments } from '../src/core/messaging/templates.js';

let app: App;
let principal: Client;
const q = async <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);

before(async () => {
  app = await setup();
  principal = await new Client(app).login('principal@mwangaza.test');
});

const classId = (name: string) => idOf(`select c.id from classes c join institutions i on i.id = c.institution_id where i.slug like 'mwangaza%' and c.name = $1`, [name]);

test('sms segments: 160/153 for GSM, 70/67 for Unicode', () => {
  assert.equal(smsSegments('a'.repeat(160)).segments, 1);
  assert.equal(smsSegments('a'.repeat(161)).segments, 2);
  assert.equal(smsSegments('a'.repeat(306)).segments, 2);
  assert.equal(smsSegments('a'.repeat(307)).segments, 3);
  assert.equal(smsSegments('Habari 😀').encoding, 'Unicode');
});

test('seeded outbox, stats, simulated provider and retry of a failed message', async () => {
  const meta = await principal.get('/api/messages/meta');
  assert.equal(meta.status, 200, JSON.stringify(meta.body));
  assert.equal(meta.body.provider.key, 'simulated');
  assert.ok(meta.body.templates.some((t: any) => t.key === 'fee_reminder'));
  const list = await principal.get('/api/messages?template=absence_alert');
  assert.ok(list.body.total > 0, 'seed has absence alerts');
  assert.ok(list.body.rows.every((r: any) => r.template === 'absence_alert'));
  const all = await q<{ status: string }>(`select distinct status from notifications`);
  assert.ok(all.every((r) => ['simulated', 'failed'].includes(r.status)), 'seed never pretends to have sent');
  const failed = await principal.get('/api/messages?status=failed');
  assert.ok(failed.body.rows.length >= 1);
  const stats = await principal.get('/api/messages/stats');
  assert.equal(stats.status, 200);
  assert.ok(stats.body.failedAll >= 1);
  const retry = await principal.post(`/api/messages/${failed.body.rows[0].id}/retry`);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal((await q(`select status from notifications where id = $1`, [failed.body.rows[0].id]))[0].status, 'simulated');
  assert.equal((await principal.post(`/api/messages/${failed.body.rows[0].id}/retry`)).status, 409);
  // Search by recipient.
  const jane = await principal.get('/api/messages?q=akinyi');
  assert.ok(jane.body.rows.every((r: any) => /akinyi/i.test(r.toName)));
  // Teachers cannot see the outbox.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/messages')).status, 403);
});

test('compose respects SMS consent and sends one message per guardian even with siblings', async () => {
  const g4 = await classId('Grade 4 East');
  const g8 = await classId('Grade 8 Blue');
  const janeId = await idOf(`select id from guardians where phone = '+254711222333'`);
  const audience = { type: 'parents_classes', classIds: [g4, g8] };
  const text = 'Dear {guardian}, {learner} will need a packed lunch on Friday. {school}';

  const preview = await principal.post('/api/messages/preview', { audience, template: 'general_notice', body: text });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const expectedNoConsent = (
    await q<{ n: number }>(
      `select count(*)::int as n from (
         select g.id, (select c.granted from consents c where c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1) as ok
         from guardians g where exists (select 1 from student_guardians sg join students s on s.id = sg.student_id where sg.guardian_id = g.id and sg.receives_notifications and s.class_id = any($1::uuid[]) and s.status = 'active')
       ) x where ok is not true`,
      [[g4, g8]],
    )
  )[0].n;
  assert.equal(preview.body.skippedBreakdown.noConsent, expectedNoConsent);
  const janeSample = preview.body.sample.find((s: any) => s.phone === '+254711222333');
  if (janeSample) assert.match(janeSample.body, /Dear Jane, Baraka and Zawadi will need/);
  assert.ok(preview.body.estimatedCost >= preview.body.segments * 1 - 0.001);

  const sent = await principal.post('/api/messages/send', { audience, template: 'general_notice', body: text });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.queued, preview.body.recipients);
  const toJane = await q(`select body, status from notifications where entity_id = $1 and to_address = '+254711222333'`, [sent.body.batchId]);
  assert.equal(toJane.length, 1, 'siblings share one message');
  assert.match(toJane[0].body, /Baraka and Zawadi/);
  assert.equal(toJane[0].status, 'simulated');
  const noConsentSent = await q<{ n: number }>(
    `select count(*)::int as n from notifications n join guardians g on g.phone = n.to_address
     where n.entity_id = $1 and (select c.granted from consents c where c.guardian_id = g.id and c.purpose = 'sms_notifications' order by c.recorded_at desc limit 1) is not true`,
    [sent.body.batchId],
  );
  assert.equal(noConsentSent[0].n, 0, 'no message to a guardian without consent');

  // Jane withdraws SMS consent: she is skipped, never sent.
  const learners = await q<{ id: string }>(`select student_id as id from student_guardians where guardian_id = $1`, [janeId]);
  for (const l of learners) await q(`insert into consents (institution_id, student_id, guardian_id, purpose, granted) select institution_id, $1, $2, 'sms_notifications', false from guardians where id = $2`, [l.id, janeId]);
  const direct = await principal.post('/api/messages/preview', { audience: { type: 'people', guardianIds: [janeId] }, body: text });
  assert.equal(direct.body.recipients, 0);
  assert.equal(direct.body.skippedBreakdown.noConsent, 1);
  assert.equal((await principal.post('/api/messages/send', { audience: { type: 'people', guardianIds: [janeId] }, body: text })).status, 422);
  for (const l of learners) await q(`insert into consents (institution_id, student_id, guardian_id, purpose, granted) select institution_id, $1, $2, 'sms_notifications', true from guardians where id = $2`, [l.id, janeId]);

  // Deputy can send (messages.send); teacher cannot.
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  assert.equal((await teacher.post('/api/messages/preview', { audience, body: text })).status, 403);
});

test('saving a register with an absent learner queues one guardian SMS, never twice', async () => {
  const g8 = await classId('Grade 8 Blue');
  const baraka = await idOf(`select id from students where first_name = 'Baraka' and last_name = 'Odhiambo'`);
  const date = (await principal.get('/api/dashboard/teacher')).body?.today ?? (await q(`select to_char(now() at time zone 'Africa/Nairobi', 'YYYY-MM-DD') as d`))[0].d;
  await q(`delete from notifications where entity = 'absence_alert' and entity_id = $1`, [`${baraka}:${date}`]);
  const r = await principal.post('/api/attendance/register', { classId: g8, date, entries: [{ studentId: baraka, status: 'absent' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.guardianNotifications.queued, 1);
  assert.equal(r.body.guardianNotifications.skipped, 0);
  const msgs = await q(`select body, to_address, status from notifications where entity = 'absence_alert' and entity_id = $1`, [`${baraka}:${date}`]);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].to_address, '+254711222333');
  assert.match(msgs[0].body, /^Dear Jane, Baraka was marked absent at Mwangaza (today|on)/);
  // Saving again (or re-marking) does not alert twice for the same learner and date.
  await principal.post('/api/attendance/register', { classId: g8, date, entries: [{ studentId: baraka, status: 'present' }] });
  const again = await principal.post('/api/attendance/register', { classId: g8, date, entries: [{ studentId: baraka, status: 'absent' }] });
  assert.equal(again.body.guardianNotifications.queued, 0);
  assert.equal(again.body.guardianNotifications.reasons.already_alerted, 1);
  assert.equal((await q(`select 1 from notifications where entity = 'absence_alert' and entity_id = $1`, [`${baraka}:${date}`])).length, 1);
});

test('plan change needs billing.manage, warns on locked modules and changes /auth/me modules', async () => {
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  assert.equal((await deputy.get('/api/billing')).status, 403);
  assert.equal((await deputy.post('/api/billing/plan', { planCode: 'professional' })).status, 403);
  const bursar = await new Client(app).login('bursar@mwangaza.test');
  assert.equal((await bursar.get('/api/billing')).status, 200, 'subscription.view can see the plan');
  assert.equal((await bursar.post('/api/billing/plan', { planCode: 'professional' })).status, 403);

  const view = await principal.get('/api/billing');
  assert.equal(view.status, 200);
  assert.equal(view.body.subscription.planCode, 'growth');
  assert.ok(view.body.plans.find((p: any) => p.code === 'growth').prices.some((p: any) => p.billingModel === 'termly' && p.amount > 0));
  assert.equal(view.body.payments.mpesa.status, 'simulator');
  assert.ok(view.body.modules.some((m: any) => m.key === 'communication' && m.included && m.name === 'SMS and message outbox'));

  const up = await principal.post('/api/billing/plan', { planCode: 'professional' });
  assert.equal(up.status, 200, JSON.stringify(up.body));
  assert.equal(up.body.direction, 'upgrade');
  assert.ok((await principal.get('/api/auth/me')).body.modules.includes('ai'));

  const down = await principal.post('/api/billing/plan', { planCode: 'growth' });
  assert.equal(down.status, 409, 'downgrade must be confirmed');
  assert.ok(down.body.fields.lockedModules.some((m: any) => m.key === 'ai'));
  const ok = await principal.post('/api/billing/plan', { planCode: 'growth', acknowledgeLockedModules: true });
  assert.equal(ok.status, 200);
  const me = (await principal.get('/api/auth/me')).body;
  assert.ok(!me.modules.includes('ai'));
  assert.ok(me.modules.includes('communication'));
  const logged = await q(`select data from audit_log where action = 'subscription.plan_changed' order by id`);
  assert.equal(logged.length, 2);
  assert.equal(logged[1].data.to, 'growth');
});

test('role editor: owner locked and the school cannot lock itself out', async () => {
  const roles = (await principal.get('/api/roles')).body;
  assert.ok(roles.areas.some((a: any) => a.label === 'Attendance'));
  const owner = roles.roles.find((r: any) => r.key === 'owner');
  const princ = roles.roles.find((r: any) => r.key === 'principal');
  assert.ok(owner.locked && owner.memberCount === 1);
  assert.equal((await principal.patch(`/api/roles/${owner.id}`, { permissions: [] })).status, 403);

  const me = await idOf(`select id from users where email = 'principal@mwangaza.test'`);
  // Drop the owner role from the principal: allowed, the Principal role still manages roles.
  assert.equal((await principal.req('DELETE', `/api/roles/${owner.id}/members/${me}`)).status, 200);
  // Now removing roles.manage from the Principal role would leave nobody able to manage roles.
  const lock = await principal.patch(`/api/roles/${princ.id}`, { permissions: princ.permissions.filter((p: string) => p !== 'roles.manage') });
  assert.equal(lock.status, 422, JSON.stringify(lock.body));
  assert.ok((await q(`select permissions from roles where id = $1`, [princ.id]))[0].permissions.includes('roles.manage'), 'rolled back');
  // Restore the owner role.
  assert.equal((await principal.post(`/api/roles/${owner.id}/members`, { userId: me })).status, 201);
  // Editing another role works and is audited.
  const dep = roles.roles.find((r: any) => r.key === 'deputy');
  const edit = await principal.patch(`/api/roles/${dep.id}`, { permissions: [...dep.permissions, 'audit.view'] });
  assert.equal(edit.status, 200);
  assert.ok((await q(`select 1 from audit_log where action = 'role.updated' and entity_id = $1`, [dep.id])).length);
  assert.equal((await principal.patch(`/api/roles/${dep.id}`, { permissions: ['not.a.permission'] })).status, 422);
  // Only roles.manage may use the editor.
  const deputy = await new Client(app).login('deputy@mwangaza.test');
  assert.equal((await deputy.get('/api/roles')).status, 403);
});

test('custom role: create from a template, assign to a teacher, delete only when empty', async () => {
  const roles = (await principal.get('/api/roles')).body;
  const created = await principal.post('/api/roles', { name: 'Exams Officer', fromTemplate: 'registrar', dashboard: 'staff' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.ok(created.body.permissions.includes('students.manage'));
  assert.equal((await principal.post('/api/roles', { name: 'exams officer' })).status, 409);
  const copy = await principal.post('/api/roles', { name: 'Senior Teacher', fromRoleId: roles.roles.find((r: any) => r.key === 'teacher').id });
  assert.equal(copy.status, 201);
  assert.equal(copy.body.dashboard, 'teacher');

  const teacherUser = await idOf(`select id from users where email = 'teacher@mwangaza.test'`);
  assert.equal((await principal.post(`/api/roles/${created.body.id}/members`, { userId: teacherUser })).status, 201);
  assert.equal((await principal.post(`/api/roles/${created.body.id}/members`, { userId: teacherUser })).status, 409);
  const teacher = await new Client(app).login('teacher@mwangaza.test');
  const tme = (await teacher.get('/api/auth/me')).body;
  assert.ok(tme.roles.some((r: any) => r.name === 'Exams Officer'));
  assert.ok(tme.permissions.includes('students.manage'));
  const people = (await principal.get('/api/roles/people')).body;
  assert.ok(people.find((p: any) => p.userId === teacherUser).roles.length >= 2);

  assert.equal((await principal.req('DELETE', `/api/roles/${created.body.id}`)).status, 409, 'has members');
  const teacherRole = roles.roles.find((r: any) => r.key === 'teacher');
  assert.equal((await principal.req('DELETE', `/api/roles/${teacherRole.id}`)).status, 409, 'built-in roles stay');
  assert.equal((await principal.req('DELETE', `/api/roles/${created.body.id}/members/${teacherUser}`)).status, 200);
  assert.equal((await principal.req('DELETE', `/api/roles/${teacherRole.id}/members/${teacherUser}`)).status, 422, 'cannot remove their only role');
  assert.equal((await principal.req('DELETE', `/api/roles/${created.body.id}`)).status, 200);
  assert.equal((await principal.req('DELETE', `/api/roles/${copy.body.id}`)).status, 200);
  const actions = (await q<{ action: string }>(`select distinct action from audit_log where entity = 'role'`)).map((r) => r.action);
  for (const a of ['role.created', 'role.member_added', 'role.member_removed', 'role.deleted']) assert.ok(actions.includes(a), a);
});

test('tenant isolation: Lakeview cannot see or touch Mwangaza outbox or roles', async () => {
  const lake = await new Client(app).login('principal@lakeview.test');
  const mwOutbox = await q<{ id: string }>(`select n.id from notifications n join institutions i on i.id = n.institution_id where i.slug like 'mwangaza%' limit 1`);
  const list = await lake.get('/api/messages');
  assert.equal(list.status, 200);
  assert.ok(!list.body.rows.some((r: any) => r.id === mwOutbox[0].id));
  assert.equal(list.body.rows.length, list.body.total);
  const lakeInst = await idOf(`select id from institutions where slug like 'lakeview%'`);
  assert.equal((await q<{ n: number }>(`select count(*)::int as n from notifications where institution_id = $1`, [lakeInst]))[0].n, list.body.total);
  await q(`update notifications set status = 'failed' where id = $1`, [mwOutbox[0].id]);
  assert.equal((await lake.post(`/api/messages/${mwOutbox[0].id}/retry`)).status, 409);
  assert.equal((await q(`select status from notifications where id = $1`, [mwOutbox[0].id]))[0].status, 'failed');

  const mwRoles = await q<{ id: string }>(`select r.id from roles r join institutions i on i.id = r.institution_id where i.slug like 'mwangaza%'`);
  const lakeRoles = (await lake.get('/api/roles')).body.roles.map((r: any) => r.id);
  assert.ok(lakeRoles.length > 0);
  assert.ok(!lakeRoles.some((id: string) => mwRoles.some((m) => m.id === id)));
  const mwDeputy = await idOf(`select r.id from roles r join institutions i on i.id = r.institution_id where i.slug like 'mwangaza%' and r.key = 'deputy'`);
  assert.equal((await lake.patch(`/api/roles/${mwDeputy}`, { permissions: [] })).status, 404);
  const mwTeacher = await idOf(`select id from users where email = 'teacher@mwangaza.test'`);
  const lakeTeacherRole = (await lake.get('/api/roles')).body.roles.find((r: any) => r.key === 'teacher').id;
  assert.equal((await lake.post(`/api/roles/${lakeTeacherRole}/members`, { userId: mwTeacher })).status, 404);
});
