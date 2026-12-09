import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { hashPassword } from '../src/core/identity/crypto.js';
import { DEMO_PASSWORD } from '../src/core/db/seed.js';
import { localDate } from '../src/core/lib/time.js';
import { roleFromTitle } from '../src/operations/people/import.routes.js';
import { supplementaryResult, UNIVERSITY_SCALE } from '../src/operations/registration/grading.js';

let app: App;
before(async () => {
  app = await setup();
});
const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);
const as = (email: string) => new Client(app).login(email);
const instId = (name: string) => idOf(`select id from institutions where name = $1`, [name]);

/** A signed-in staff member with the given system role. */
async function staffUser(inst: string, email: string, roleKey: string, name: string) {
  const hash = await hashPassword(DEMO_PASSWORD);
  return withSystem(async (tx) => {
    const userId = (await tx.query<{ id: string }>(`insert into users (email, full_name, password_hash) values ($1,$2,$3) returning id`, [email, name, hash])).rows[0].id;
    const roleId = (await tx.query<{ id: string }>(`select id from roles where institution_id = $1 and key = $2`, [inst, roleKey])).rows[0].id;
    await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [inst, userId, roleId]);
    const staffId = (
      await tx.query<{ id: string }>(`insert into staff (institution_id, user_id, staff_no, full_name, email, job_title, is_teaching) values ($1,$2,$3,$4,$5,$6,false) returning id`, [inst, userId, `T-${roleKey}`, name, email, roleKey])
    ).rows[0].id;
    return { userId, staffId };
  });
}

// ═════════════ Roles
test('migration 0025 gives existing schools the house parent and storekeeper roles', async () => {
  const imara = (await instId('Imara Senior School'))!;
  const kilele = (await instId('Kilele University'))!;
  // Pretend these schools predate the roles, then run the migration's insert.
  await sys(`delete from roles where key in ('house_parent','storekeeper') and institution_id = any($1::uuid[])`, [[imara, kilele]]);
  const sql = readFileSync(new URL('../migrations/0025_roles_sups_bank.sql', import.meta.url), 'utf8');
  const insert = sql.slice(sql.indexOf('insert into roles'), sql.indexOf('do nothing;') + 'do nothing;'.length);
  await withSystem((tx) => tx.query(insert));
  await withSystem((tx) => tx.query(insert)); // idempotent
  const roles = await sys(`select r.key, r.name, r.permissions, i.name as school from roles r join institutions i on i.id = r.institution_id where r.key in ('house_parent','storekeeper')`);
  const schools = (await sys(`select count(*)::int as n from institutions`))[0].n;
  assert.equal(roles.length, schools * 2, 'one of each per school');
  const hp = roles.find((r) => r.school === 'Imara Senior School' && r.key === 'house_parent');
  assert.equal(hp.name, 'House parent / Matron');
  assert.ok(hp.permissions.includes('boarding.house') && !hp.permissions.includes('boarding.manage'));
  assert.equal(roles.find((r) => r.school === 'Kilele University' && r.key === 'house_parent').name, 'Hall Warden');
  assert.deepEqual(roles.find((r) => r.school === 'Imara Senior School' && r.key === 'storekeeper').permissions.filter((p: string) => p.includes('.manage')), ['inventory.manage']);
});

test('job titles map to the new roles', () => {
  assert.equal(roleFromTitle('Matron'), 'house_parent');
  assert.equal(roleFromTitle('House Parent (Boys)'), 'house_parent');
  assert.equal(roleFromTitle('Dean of Students'), 'house_parent');
  assert.equal(roleFromTitle('Storekeeper'), 'storekeeper');
  assert.equal(roleFromTitle('Stores clerk'), 'storekeeper');
  assert.equal(roleFromTitle('School Nurse'), 'nurse');
  assert.equal(roleFromTitle('Restorer'), 'teacher', 'no match inside a word');
});

test('house parent: needs to be named on a house, then sees only that house with its sick bay visits', async () => {
  const imara = (await instId('Imara Senior School'))!;
  const { staffId } = await staffUser(imara, 'housemother@imara.test', 'house_parent', 'Grace Atieno Matron');
  const matron = await as('housemother@imara.test');
  const me = await matron.get('/api/auth/me');
  assert.ok(me.body.permissions.includes('boarding.house'));
  const before = await matron.get('/api/boarding');
  assert.equal(before.status, 403);
  assert.match(before.body.error, /not named on a house/);

  const kerio = (await idOf(`select id from boarding_houses where institution_id = $1 and name = 'Kerio House'`, [imara]))!;
  await sys(`update boarding_houses set assistant_staff_id = $2 where id = $1`, [kerio, staffId]);
  const boarder = (await idOf(`select student_id as id from boarding_allocations where house_id = $1 limit 1`, [kerio]))!;
  await sys(`insert into sickbay_visits (institution_id, student_id, complaint, outcome) values ($1,$2,'Headache','resting')`, [imara, boarder]);
  const after = await matron.get('/api/boarding');
  assert.equal(after.status, 200, JSON.stringify(after.body));
  assert.deepEqual(after.body.houses.map((h: any) => h.id), [kerio]);
  assert.equal(after.body.canManage, false);
  assert.ok(after.body.sickBay.some((v: any) => v.studentId === boarder && v.outcome === 'resting'));
  // Not the gate, not the whole school.
  assert.equal((await matron.get('/api/boarding/gate')).status, 403);
  assert.equal((await matron.get('/api/students')).status, 403);
});

test('storekeeper: stores only', async () => {
  const mwangaza = (await idOf(`select id from institutions where slug like 'mwangaza%' limit 1`))!;
  await staffUser(mwangaza, 'stores@mwangaza.test', 'storekeeper', 'Paul Otieno Stores');
  const sk = await as('stores@mwangaza.test');
  assert.equal((await sk.get('/api/inventory')).status, 200);
  assert.equal((await sk.get('/api/finance/summary')).status, 403);
  assert.equal((await sk.get('/api/payroll/overview')).status, 403);
});

// ═════════════ Gate
test('gate: boarders leaving and out for boarding schools, hidden for day schools', async () => {
  const imaraGate = await as('security@imara.test');
  const g = await imaraGate.get('/api/boarding/gate');
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.boarding, true);
  assert.ok(Array.isArray(g.body.leaving) && Array.isArray(g.body.out));
  const day = await (await as('security@mwangaza.test')).get('/api/boarding/gate');
  assert.equal(day.status, 200);
  assert.equal(day.body.boarding, false);
  assert.equal(day.body.leaving.length + day.body.out.length, 0);
});

// ═════════════ Refunds in reports and profiles
test('a refund moves the fee report and the parent profile exactly as it moves the statement', async () => {
  const bursar = await as('bursar@mwangaza.test');
  const parent = await as('parent@mwangaza.test');
  const kid = (await parent.get('/api/profile')).body.guardian.children[0];
  const sid = kid.id;
  const classId = (await idOf(`select class_id as id from students where id = $1`, [sid]))!;
  const report = async () => (await bursar.get(`/api/reports/fees?view=class&classId=${classId}`)).body;
  const statementBal = async () => (await bursar.get(`/api/finance/learners/${sid}`)).body.balance;
  const classNet = (r: any) => Math.round((r.table.rows[0].billed - r.table.rows[0].paid) * 100) / 100;

  const b0 = await statementBal();
  const r0 = await report();
  const pay = Math.max(b0, 0) + 3000;
  assert.equal((await bursar.post('/api/finance/payments', { studentId: sid, amount: pay, method: 'bank', reference: 'BNK-RFD-REPORT' })).status, 201);
  const refund = await bursar.post(`/api/finance/learners/${sid}/refunds`, { amount: 3000, method: 'bank', reference: 'RFD-REPORT-1', reason: 'Overpayment returned' });
  assert.equal(refund.status, 201, JSON.stringify(refund.body));
  const b1 = await statementBal();
  assert.equal(b1, Math.round((b0 - pay + 3000) * 100) / 100);

  const r1 = await report();
  assert.equal(Math.round((classNet(r1) - classNet(r0)) * 100) / 100, Math.round((b1 - b0) * 100) / 100, 'class balance moves like the statement');
  const outstanding = (r: any) => r.summary.find((s: any) => s.label === 'Outstanding now').value;
  assert.equal(Math.round((outstanding(r0) - outstanding(r1)) * 100) / 100, Math.max(b0, 0) - Math.max(b1, 0));
  const fees = (await parent.get('/api/profile')).body.guardian.children.find((c: any) => c.id === sid).fees;
  assert.equal(fees.balance, b1, 'parent profile balance = statement balance');
});

// ═════════════ Pending invitations
test('re-send pending invitations: fresh links for staff and parents, old links stop working', async () => {
  const principal = await as('principal@mwangaza.test');
  const teacher = await as('teacher@mwangaza.test');
  assert.equal((await teacher.get('/api/invitations/pending')).status, 403);
  assert.equal((await teacher.post('/api/invitations/resend-pending', {})).status, 403);

  // A pending parent invitation next to the seeded staff ones.
  const g = (await idOf(`select g.id from guardians g join institutions i on i.id = g.institution_id where i.slug like 'mwangaza%' and g.user_id is null limit 1`))!;
  await sys(`insert into invitations (institution_id, email, full_name, role_id, guardian_id, token_hash, expires_at)
    select g.institution_id, 'pending.parent@example.test', g.full_name, r.id, g.id, 'pending-parent-test', now() + interval '3 days'
    from guardians g join roles r on r.institution_id = g.institution_id and r.key = 'parent' where g.id = $1`, [g]);
  const old = await sys(`select i.id from invitations i join institutions s on s.id = i.institution_id where s.slug like 'mwangaza%' and i.accepted_at is null and i.expires_at > now()`);
  const pending = await principal.get('/api/invitations/pending');
  assert.equal(pending.status, 200);
  assert.ok(pending.body.staff >= 1 && pending.body.guardians >= 1, JSON.stringify(pending.body));
  const r = await principal.post('/api/invitations/resend-pending', {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.renewed, pending.body.total);
  assert.equal(r.body.sent + r.body.simulated + r.body.failed, r.body.renewed);
  assert.equal(r.body.remaining, 0);
  const stillOpen = await sys(`select 1 from invitations where id = any($1::uuid[]) and expires_at > now()`, [old.map((o) => o.id)]);
  assert.equal(stillOpen.length, 0, 'old links expired');
  assert.equal((await principal.get('/api/invitations/pending')).body.total, pending.body.total, 'still pending, with new links');
  assert.ok((await sys(`select 1 from audit_log where action = 'invitations.resent'`)).length >= 1);
});

// ═════════════ Supplementary examinations
test('supplementary: capped pass mark', () => {
  assert.deepEqual(supplementaryResult(75, UNIVERSITY_SCALE, null)!.final, 40);
  assert.equal(supplementaryResult(75, UNIVERSITY_SCALE, null)!.grade!.letter, 'D');
  assert.equal(supplementaryResult(55, UNIVERSITY_SCALE, 50)!.final, 50);
  assert.equal(supplementaryResult(45, UNIVERSITY_SCALE, 50)!.final, 45);
  assert.equal(supplementaryResult(30, UNIVERSITY_SCALE, null)!.pass, false);
  assert.equal(supplementaryResult(30, UNIVERSITY_SCALE, 10)!.final, 30, 'cap never below the pass mark');
  assert.equal(supplementaryResult(null, UNIVERSITY_SCALE, null), null);
});

test('supplementary sitting: schedule, register the listed students, capped mark, transcript shows the pass once published', async () => {
  const registrar = await as('principal@kilele.test');
  const ov = (await registrar.get('/api/registration/overview')).body;
  const item = ov.supplementary[0];
  assert.ok(item?.subjectId && item.registrationId, 'supplementary list carries ids');
  const listed = ov.supplementary.filter((s: any) => s.subjectId === item.subjectId);

  assert.equal((await (await as('teacher@kilele.test')).post('/api/registration/supplementaries', { subjectId: item.subjectId, sitOn: localDate() })).status, 403);
  const created = await registrar.post('/api/registration/supplementaries', { subjectId: item.subjectId, sitOn: localDate(), startsAt: '09:00', venue: 'Exam Hall B' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.registered, listed.length);
  // Nobody is entered twice into open sittings of the same unit.
  const again = await registrar.post('/api/registration/supplementaries', { subjectId: item.subjectId, sitOn: localDate() });
  assert.equal(again.body.registered, 0);
  const id = created.body.id;

  const ov2 = (await registrar.get('/api/registration/overview')).body;
  assert.equal(ov2.supplementary.find((s: any) => s.registrationId === item.registrationId).sitting.venue, 'Exam Hall B');
  const detail = (await registrar.get(`/api/registration/supplementaries/${id}`)).body;
  assert.equal(detail.entries.length, listed.length);
  const mine = detail.entries.find((e: any) => e.studentId === item.studentId);
  const marks = detail.entries.map((e: any) => ({ entryId: e.id, mark: e.id === mine.id ? 78 : 20, absent: false }));
  assert.equal((await registrar.put(`/api/registration/supplementaries/${id}/marks`, { marks })).status, 200);
  const graded = (await registrar.get(`/api/registration/supplementaries/${id}`)).body;
  const g = graded.entries.find((e: any) => e.id === mine.id);
  assert.equal(g.mark, 78);
  assert.equal(g.final, graded.passMark, 'capped at the pass mark by default');
  assert.equal(g.pass, true);

  // Not on the transcript until published.
  const code = item.code;
  const unitOf = (tr: any) => tr.periods.flatMap((p: any) => p.units).filter((u: any) => u.code === code).at(-1);
  assert.equal(unitOf((await registrar.get(`/api/registration/transcripts/${item.studentId}`)).body).pass, false);
  assert.equal((await registrar.post(`/api/registration/supplementaries/${id}/publish`, { published: true })).status, 200);
  const tr = (await registrar.get(`/api/registration/transcripts/${item.studentId}`)).body;
  const u = unitOf(tr);
  assert.equal(u.pass, true);
  assert.equal(u.supplementary, true);
  assert.equal(u.final, graded.passMark);
  const ov3 = (await registrar.get('/api/registration/overview')).body;
  assert.ok(!ov3.supplementary.some((s: any) => s.registrationId === item.registrationId), 'off the supplementary list');
  if (listed.length > 1) assert.ok(ov3.supplementary.some((s: any) => s.subjectId === item.subjectId), 'a failed supplementary stays on the list');

  // A higher cap regrades the sitting.
  const meta = (await registrar.get('/api/registration/meta')).body.settings;
  const set = await registrar.put('/api/registration/settings', { catWeight: meta.catWeight, minCredits: meta.minCredits, maxCredits: meta.maxCredits, probationBelow: meta.probationBelow, gradeScale: meta.gradeScale, supCap: 50 });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(unitOf((await registrar.get(`/api/registration/transcripts/${item.studentId}`)).body).final, 50);
  const low = await registrar.put('/api/registration/settings', { catWeight: meta.catWeight, minCredits: meta.minCredits, maxCredits: meta.maxCredits, probationBelow: meta.probationBelow, gradeScale: meta.gradeScale, supCap: 10 });
  assert.equal(low.status, 422);
});

// ═════════════ Payroll bank transfer list
test('bank transfer list: bank, branch, masked account and net pay, never full account numbers', async () => {
  const bursar = await as('bursar@kilele.test');
  const staff = (await bursar.get('/api/payroll/staff')).body;
  const s = staff.find((x: any) => x.onPayroll && x.payMethod === 'bank' && x.basic > 0);
  assert.ok(s);
  const save = await bursar.put(`/api/payroll/staff/${s.id}`, {
    onPayroll: true, contractType: s.contractType, basic: s.basic, payMethod: 'bank', bankName: 'KCB Bank', bankBranch: 'Moi Avenue', account: '1234567890123',
  });
  assert.equal(save.status, 200, JSON.stringify(save.body));
  const stored = (await sys(`select bank_branch, account_last4 from payroll_profiles where staff_id = $1`, [s.id]))[0];
  assert.deepEqual(stored, { bank_branch: 'Moi Avenue', account_last4: '0123' });

  const run = await bursar.post('/api/payroll/runs', { period: localDate().slice(0, 7) });
  assert.equal(run.status, 201, JSON.stringify(run.body));
  assert.equal((await bursar.get(`/api/payroll/runs/${run.body.id}/bank-transfers.csv`)).status, 409, 'not while a draft');
  assert.equal((await bursar.post(`/api/payroll/runs/${run.body.id}/submit`)).status, 200);
  const csv = await bursar.get(`/api/payroll/runs/${run.body.id}/bank-transfers.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.body, /only the last 4 digits/);
  assert.match(csv.body, /Bank,Branch,Account \(masked\),Net pay \(KES\)/);
  assert.match(csv.body, new RegExp(`${s.name},KCB Bank,Moi Avenue,\\*{4}0123,`));
  assert.doesNotMatch(csv.body, /\d{8,}/, 'no full account numbers');
  const lines = (await sys(`select count(*)::int as n, sum(net)::float8 as net from payslips where run_id = $1 and pay_method = 'bank'`, [run.body.id]))[0];
  assert.match(csv.body, new RegExp(`Total: ${lines.n} transfers?`));
  assert.equal((await (await as('teacher@kilele.test')).get(`/api/payroll/runs/${run.body.id}/bank-transfers.csv`)).status, 403);
});
