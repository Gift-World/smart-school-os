import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, Client, idOf, type App } from './helpers.js';
import { withSystem } from '../src/core/db/client.js';
import { calculatePay, payeFor, nssfFor, shifFor, DEFAULT_RATES, NSSF_YEAR4 } from '../src/operations/payroll/statutory.js';
import { localDate } from '../src/core/lib/time.js';

let app: App;
before(async () => {
  app = await setup();
});
const sys = <T = any>(sql: string, params: unknown[] = []) => withSystem(async (tx) => (await tx.query<T>(sql, params)).rows);

// ═════════ Calculator against hand-computed cases (defaults as understood at build time)
test('calculator: KES 50,000 gross (NSSF tiers, SHIF, housing levy deductible, PAYE bands, relief)', () => {
  const r = calculatePay({ basic: 50_000 });
  assert.equal(r.nssfTier1, 540); // 6% of 9,000 (NSSF year 5 lower limit)
  assert.equal(r.nssfTier2, 2_460); // 6% of 41,000
  assert.equal(r.nssf, 3_000);
  assert.equal(r.shif, 1_375); // 2.75%
  assert.equal(r.housingLevy, 750); // 1.5%
  assert.equal(r.taxable, 44_875);
  // 24,000×10% + 8,333×25% + 12,542×30% = 2,400 + 2,083.25 + 3,762.60
  assert.equal(r.taxBeforeRelief, 8_245.85);
  assert.equal(r.paye, 5_845.85);
  assert.equal(r.net, 39_029.15);
  assert.equal(r.employer.nssf, 3_000);
  assert.equal(r.employer.housingLevy, 750);
  assert.equal(r.employer.nita, 50);
  assert.equal(r.cost, 53_800);
});

test('calculator: low earners (NSSF below the lower limit, SHIF minimum, relief wipes out PAYE)', () => {
  const a = calculatePay({ basic: 7_000 });
  assert.equal(a.nssf, 420);
  assert.equal(a.nssfTier2, 0);
  assert.equal(a.shif, 300); // 2.75% would be 192.50
  assert.equal(a.housingLevy, 105);
  assert.equal(a.paye, 0);
  const b = calculatePay({ basic: 12_000, allowances: [{ label: 'House', amount: 3_000 }], deductions: [{ label: 'SACCO', amount: 1_000 }] });
  assert.equal(b.gross, 15_000);
  assert.equal(b.nssf, 900);
  assert.equal(b.shif, 412.5);
  assert.equal(b.housingLevy, 225);
  assert.equal(b.taxable, 13_462.5);
  assert.equal(b.paye, 0);
  assert.equal(b.net, 12_462.5);
});

test('calculator: top bands and NSSF ceiling', () => {
  const r = calculatePay({ basic: 900_000 });
  assert.equal(r.nssf, 6_480); // capped at 108,000 pensionable pay (NSSF year 5, Feb 2026)
  assert.equal(r.shif, 24_750);
  assert.equal(r.housingLevy, 13_500);
  assert.equal(r.taxable, 855_270);
  // 2,400 + 2,083.25 + 467,667×30% + 300,000×32.5% + 55,270×35%
  assert.equal(r.taxBeforeRelief, 261_627.85);
  assert.equal(r.paye, 259_227.85);
  assert.deepEqual(payeFor(24_000, DEFAULT_RATES.paye), { before: 2_400, relief: 2_400, paye: 0 });
  assert.equal(nssfFor(108_000, DEFAULT_RATES.nssf).employee, 6_480);
  assert.equal(nssfFor(72_000, NSSF_YEAR4).employee, 4_320); // year 4 limits kept for past runs
  assert.equal(shifFor(0, DEFAULT_RATES.shif), 0);
  // A school can switch rules off (e.g. before SHIF became deductible).
  const old = calculatePay({ basic: 50_000 }, { ...DEFAULT_RATES, deductible: { nssf: true, shif: false, housingLevy: false } });
  assert.equal(old.taxable, 47_000);
});

// ═════════ Seeds
test('seed: school-paid staff and three past runs in every sample school, TSC teachers off the school payroll', async () => {
  const rows = await sys(`select i.name, i.institution_type as type,
      (select count(*)::int from payroll_profiles p where p.institution_id = i.id and p.on_payroll) as paid,
      (select count(*)::int from payroll_profiles p where p.institution_id = i.id and p.contract_type = 'tsc') as tsc,
      (select count(*)::int from payroll_runs r where r.institution_id = i.id) as runs,
      (select count(*)::int from expenses e where e.institution_id = i.id and e.category = 'Salaries & wages') as expenses
    from institutions i where exists (select 1 from payroll_runs r where r.institution_id = i.id)`);
  assert.ok(rows.length >= 6, `payroll in ${rows.length} schools`);
  for (const r of rows) {
    assert.ok(r.paid > 0, `${r.name} has school-paid staff`);
    assert.equal(r.runs, 3, `${r.name} has 3 runs`);
    assert.equal(r.expenses, 3, `${r.name} posted 3 payroll expenses`);
    if (['primary', 'secondary', 'senior', 'comprehensive'].includes(r.type)) assert.ok(r.tsc > 0, `${r.name} has TSC teachers`);
  }
  const accounts = await sys(`select account_last4 from payroll_profiles where account_last4 is not null and account_last4 !~ '^[0-9]{4}$'`);
  assert.equal(accounts.length, 0);
});

// ═════════ Runs: permissions, approval, expense, exports
test('payroll endpoints need payroll.manage; teachers see only their own payslips', async () => {
  const teacher = await new Client(app).login('teacher@kilele.test');
  assert.equal((await teacher.get('/api/payroll/overview')).status, 403);
  assert.equal((await teacher.post('/api/payroll/runs', { period: localDate().slice(0, 7) })).status, 403);
  const mine = await teacher.get('/api/payroll/mine');
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.ok(mine.body.payslips.length >= 1, 'lecturer has payslips');
  const own = await teacher.get(`/api/payroll/payslips/${mine.body.payslips[0].id}`);
  assert.equal(own.status, 200);
  assert.equal(own.body.staffId, mine.body.staffId);
  // Someone else's payslip in the same school is invisible.
  const other = (await sys(`select p.id from payslips p join staff s on s.id = p.staff_id join institutions i on i.id = p.institution_id where i.name = 'Kilele University' and p.staff_id <> $1 limit 1`, [mine.body.staffId]))[0];
  assert.equal((await teacher.get(`/api/payroll/payslips/${other.id}`)).status, 404);
  // A learner has neither.
  const student = await new Client(app).login('student@kilele.test');
  assert.equal((await student.get('/api/payroll/mine')).status, 403);
});

test('draft → review → second-person approval posts one expense → paid; exports', async () => {
  const bursar = await new Client(app).login('bursar@kilele.test');
  const principal = await new Client(app).login('principal@kilele.test');
  const ov = await bursar.get('/api/payroll/overview');
  assert.equal(ov.status, 200, JSON.stringify(ov.body));
  assert.equal(ov.body.secondApprover, true);
  assert.match(ov.body.ratesNotice, /Confirm current KRA/);
  const period = localDate().slice(0, 7);
  const created = await bursar.post('/api/payroll/runs', { period });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal((await bursar.post('/api/payroll/runs', { period })).status, 409);
  const runId = created.body.id;
  const detail = await bursar.get(`/api/payroll/runs/${runId}`);
  assert.equal(detail.status, 200);
  assert.ok(detail.body.lines.length > 5);
  assert.ok(detail.body.previous, 'compares with last month');
  assert.equal(detail.body.run.status, 'draft');
  const sum = detail.body.lines.reduce((t: number, l: any) => t + l.net, 0);
  assert.ok(Math.abs(sum - detail.body.run.net) < 0.05);

  assert.equal((await bursar.post(`/api/payroll/runs/${runId}/approve`)).status, 409, 'must be submitted first');
  assert.equal((await bursar.post(`/api/payroll/runs/${runId}/submit`)).status, 200);
  const self = await bursar.post(`/api/payroll/runs/${runId}/approve`);
  assert.equal(self.status, 403, 'submitter cannot approve when someone else can');
  const before = (await sys(`select count(*)::int as n from expenses where reference = $1`, [`PAYROLL-${period}`]))[0].n;
  assert.equal((await principal.post(`/api/payroll/runs/${runId}/approve`)).status, 200);
  assert.equal((await principal.post(`/api/payroll/runs/${runId}/approve`)).status, 409, 'cannot approve twice');
  const ex = await sys(`select e.amount::float8 as amount, e.category from expenses e join payroll_runs r on r.expense_id = e.id where r.id = $1`, [runId]);
  assert.equal(ex.length, 1);
  assert.equal(ex[0].category, 'Salaries & wages');
  const run = (await sys(`select cost::float8 as cost from payroll_runs where id = $1`, [runId]))[0];
  assert.equal(ex[0].amount, run.cost);
  const after = (await sys(`select count(*)::int as n from expenses where reference = $1`, [`PAYROLL-${period}`]))[0].n;
  assert.equal(after - before, 1, 'expense posted exactly once');

  const schedule = await bursar.get(`/api/payroll/runs/${runId}/payment-schedule.csv`);
  assert.equal(schedule.status, 200);
  assert.match(schedule.body, /Net pay \(KES\)/);
  assert.doesNotMatch(schedule.body, /\d{8,}/, 'no full account numbers');
  const stat = await bursar.get(`/api/payroll/runs/${runId}/statutory.csv`);
  assert.match(stat.body, /KRA PIN.*PAYE.*NSSF employee/);
  assert.equal((await bursar.post(`/api/payroll/runs/${runId}/mark-paid`)).status, 200);
  assert.equal((await sys(`select status from payroll_runs where id = $1`, [runId]))[0].status, 'paid');
});

test('staff pay record: only last 4 digits stored; KRA PIN validated; TSC staff kept off the payroll', async () => {
  const hr = await new Client(app).login('principal@hekima.test');
  const staff = await hr.get('/api/payroll/staff');
  assert.equal(staff.status, 200);
  const s = staff.body.find((x: any) => x.contractType === 'bom' || x.contractType === 'permanent');
  const base = { onPayroll: true, contractType: 'bom', basic: 30_000, payMethod: 'bank', bankName: 'KCB Bank', items: [{ kind: 'allowance', label: 'House allowance', amount: 4_000 }] };
  assert.equal((await hr.put(`/api/payroll/staff/${s.id}`, { ...base, kraPin: 'BAD' })).status, 422);
  assert.equal((await hr.put(`/api/payroll/staff/${s.id}`, { ...base, account: '0123456789012', kraPin: 'A012345678B' })).status, 200);
  const row = (await sys(`select account_last4, basic_salary::float8 as basic from payroll_profiles where staff_id = $1`, [s.id]))[0];
  assert.equal(row.account_last4, '9012');
  assert.equal(row.basic, 30_000);
  assert.equal((await hr.put(`/api/payroll/staff/${s.id}`, { ...base, contractType: 'tsc' })).status, 200);
  assert.equal((await sys(`select on_payroll from payroll_profiles where staff_id = $1`, [s.id]))[0].on_payroll, false);
});

test('tenant isolation: another school cannot read a run or payslip', async () => {
  const kileleRun = await idOf(`select r.id from payroll_runs r join institutions i on i.id = r.institution_id where i.name = 'Kilele University' limit 1`);
  const slip = await idOf(`select p.id from payslips p join institutions i on i.id = p.institution_id where i.name = 'Kilele University' limit 1`);
  const other = await new Client(app).login('bursar@mlima.test');
  assert.equal((await other.get(`/api/payroll/runs/${kileleRun}`)).status, 404);
  assert.equal((await other.get(`/api/payroll/payslips/${slip}`)).status, 404);
  assert.equal((await other.post(`/api/payroll/runs/${kileleRun}/approve`)).status, 404);
  const runs = await other.get('/api/payroll/runs');
  assert.ok(runs.body.every((r: any) => r.id !== kileleRun));
});
