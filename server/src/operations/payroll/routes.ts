import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { calculatePay, DEFAULT_RATES, normaliseRates, RATES_NOTICE } from './statutory.js';
import { computeRun, csv, periodEnd, periodLabel, ratesOn, runCols, runFrom, slipCols, CONTRACT_LABEL } from './service.js';

export const payrollRoutes = new Hono<Env>();

export const DEFAULT_DOCUMENTS = ['Signed contract', 'National ID copy', 'KRA PIN certificate', 'NSSF card', 'SHA registration', 'Academic certificates', 'Certificate of good conduct'];

const zPeriod = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const zMoney = z.number().min(0).max(100_000_000);
const manager = (c: any) => requirePerm(c, 'payroll.manage');
const id = (c: any, name = 'id') => {
  const r = zUuid.safeParse(c.req.param(name));
  if (!r.success) throw new HttpError(404, 'Not found');
  return r.data;
};

async function loadRun(tx: Tx, runId: string) {
  const run = (await tx.query<any>(`select ${runCols} ${runFrom} where r.id = $1`, [runId])).rows[0];
  if (!run) throw new HttpError(404, 'Payroll run not found');
  return run;
}

/** Another active member who can approve payroll (second-person approval when one exists). */
async function otherApprovers(tx: Tx, auth: TenantAuth) {
  return (
    await tx.query<{ n: number }>(
      `select count(distinct m.user_id)::int as n from memberships m join roles r on r.id = m.role_id
       where m.status = 'active' and 'payroll.manage' = any(r.permissions) and m.user_id <> $1`,
      [auth.user.id],
    )
  ).rows[0].n;
}

async function hrAlerts(tx: Tx) {
  const today = localDate();
  const rows = (
    await tx.query<any>(
      `select s.id as "staffId", s.full_name as name, s.job_title as "jobTitle", p.contract_end::text as "contractEnd", p.probation_end::text as "probationEnd",
         p.documents, p.kra_pin as "kraPin", p.on_payroll as "onPayroll", p.next_of_kin_name as "nextOfKin"
       from payroll_profiles p join staff s on s.id = p.staff_id where s.status <> 'exited' order by s.full_name`,
    )
  ).rows;
  const alerts: { staffId: string; name: string; kind: string; tone: 'bad' | 'warn' | 'neutral'; text: string; date?: string }[] = [];
  for (const r of rows) {
    if (r.contractEnd && r.contractEnd <= addDays(today, 60))
      alerts.push({ staffId: r.staffId, name: r.name, kind: 'contract', tone: r.contractEnd < today ? 'bad' : 'warn', date: r.contractEnd, text: r.contractEnd < today ? 'Contract has ended: renew or exit' : 'Contract ends soon: renew or plan exit' });
    if (r.probationEnd && r.probationEnd >= addDays(today, -7) && r.probationEnd <= addDays(today, 30))
      alerts.push({ staffId: r.staffId, name: r.name, kind: 'probation', tone: 'warn', date: r.probationEnd, text: 'Probation review due: confirm or extend' });
    const missing = (r.documents ?? []).filter((d: any) => !d.done).length;
    if (missing) alerts.push({ staffId: r.staffId, name: r.name, kind: 'documents', tone: 'neutral', text: `${missing} document${missing === 1 ? '' : 's'} missing from the HR file` });
    if (r.onPayroll && !r.kraPin) alerts.push({ staffId: r.staffId, name: r.name, kind: 'kra', tone: 'warn', text: 'No KRA PIN: PAYE returns will be rejected' });
    if (!r.nextOfKin) alerts.push({ staffId: r.staffId, name: r.name, kind: 'next_of_kin', tone: 'neutral', text: 'Next of kin not recorded' });
  }
  const order = { contract: 0, probation: 1, kra: 2, documents: 3, next_of_kin: 4 } as Record<string, number>;
  return alerts.sort((a, b) => order[a.kind] - order[b.kind] || (a.date ?? '').localeCompare(b.date ?? ''));
}

// ═════════════ Overview, staff records, rates
payrollRoutes.get('/payroll/overview', async (c) => {
  const auth = manager(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const runs = (await tx.query<any>(`select ${runCols} ${runFrom} order by r.period desc limit 24`)).rows.map((r) => ({ ...r, label: periodLabel(r.period) }));
      const counts = (
        await tx.query<any>(
          `select count(*)::int as staff,
             count(p.id) filter (where p.on_payroll and p.basic_salary > 0)::int as "onPayroll",
             count(p.id) filter (where p.contract_type = 'tsc')::int as tsc,
             count(*) filter (where p.id is null)::int as "noRecord"
           from staff s left join payroll_profiles p on p.staff_id = s.id where s.status <> 'exited'`,
        )
      ).rows[0];
      const { effectiveFrom } = await ratesOn(tx, localDate());
      return {
        runs, counts, alerts: await hrAlerts(tx), ratesNotice: RATES_NOTICE, ratesEffectiveFrom: effectiveFrom,
        secondApprover: (await otherApprovers(tx, auth)) > 0, suggestedPeriod: localDate().slice(0, 7),
      };
    }),
  );
});

payrollRoutes.get('/payroll/staff', async (c) => {
  const auth = manager(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const staff = (
        await tx.query<any>(
          `select s.id, s.full_name as name, s.staff_no as "staffNo", s.job_title as "jobTitle", s.employment_type as "employmentType", s.tsc_no as "tscNo",
             s.phone, s.is_teaching as "isTeaching", p.id as "profileId", p.on_payroll as "onPayroll", p.contract_type as "contractType", p.basic_salary::float8 as basic,
             p.pay_method as "payMethod", p.bank_name as "bankName", p.bank_branch as "bankBranch", p.account_last4 as "accountLast4", p.kra_pin as "kraPin", p.nssf_no as "nssfNo", p.sha_no as "shaNo",
             p.contract_start::text as "contractStart", p.contract_end::text as "contractEnd", p.probation_end::text as "probationEnd",
             p.next_of_kin_name as "nextOfKinName", p.next_of_kin_phone as "nextOfKinPhone", p.next_of_kin_relationship as "nextOfKinRelationship", p.documents
           from staff s left join payroll_profiles p on p.staff_id = s.id where s.status <> 'exited' order by s.full_name`,
        )
      ).rows;
      const items = (await tx.query<any>(`select id, staff_id as "staffId", kind, label, amount::float8 as amount, ends_period as "endsPeriod" from payroll_items order by created_at`)).rows;
      const { rates } = await ratesOn(tx, localDate());
      return staff.map((s) => {
        const mine = items.filter((i) => i.staffId === s.id);
        const pay = s.basic ? calculatePay({ basic: s.basic, allowances: mine.filter((i) => i.kind === 'allowance'), deductions: mine.filter((i) => i.kind === 'deduction') }, rates) : null;
        return { ...s, contractLabel: s.contractType ? CONTRACT_LABEL[s.contractType] : null, documents: s.documents ?? DEFAULT_DOCUMENTS.map((label) => ({ label, url: null, done: false })), items: mine, gross: pay?.gross ?? 0, net: pay?.net ?? 0 };
      });
    }),
  );
});

const profileSchema = z.object({
  onPayroll: z.boolean(),
  contractType: z.enum(['tsc', 'permanent', 'contract', 'bom', 'casual', 'intern']),
  basic: zMoney,
  payMethod: z.enum(['bank', 'mpesa', 'cash', 'cheque']),
  bankName: z.string().trim().max(80).nullish(),
  bankBranch: z.string().trim().max(80).nullish(),
  // Only the last four digits are ever stored; anything longer is cut down here.
  account: z.string().trim().max(40).nullish(),
  kraPin: z.string().trim().toUpperCase().regex(/^[A-Z]\d{9}[A-Z]$/, 'A KRA PIN looks like A012345678B').nullish().or(z.literal('')),
  nssfNo: z.string().trim().max(30).nullish(),
  shaNo: z.string().trim().max(30).nullish(),
  contractStart: zDate.nullish().or(z.literal('')),
  contractEnd: zDate.nullish().or(z.literal('')),
  probationEnd: zDate.nullish().or(z.literal('')),
  nextOfKinName: z.string().trim().max(120).nullish(),
  nextOfKinPhone: z.string().trim().max(20).nullish(),
  nextOfKinRelationship: z.string().trim().max(40).nullish(),
  documents: z.array(z.object({ label: z.string().trim().min(2).max(80), url: z.string().trim().url('Use a full link (https://…)').max(500).nullish().or(z.literal('')), done: z.boolean() })).max(30).optional(),
  items: z.array(z.object({ kind: z.enum(['allowance', 'deduction']), label: z.string().trim().min(2).max(60), amount: z.number().positive().max(10_000_000), endsPeriod: zPeriod.nullish().or(z.literal('')) })).max(30).optional(),
});

payrollRoutes.put('/payroll/staff/:staffId', async (c) => {
  const auth = manager(c);
  const staffId = id(c, 'staffId');
  const input = await body(c, profileSchema);
  if (input.contractEnd && input.contractStart && input.contractEnd < input.contractStart) throw new HttpError(422, 'The contract must end after it starts', { contractEnd: ['Before the start date'] });
  const digits = (input.account ?? '').replace(/\D/g, '');
  if (input.account && digits.length < 4) throw new HttpError(422, 'Enter at least the last 4 digits', { account: ['Too short'] });
  await tenant(auth, async (tx) => {
    const s = (await tx.query(`select id from staff where id = $1 and status <> 'exited'`, [staffId])).rows[0];
    if (!s) throw new HttpError(404, 'Staff member not found');
    const prev = (await tx.query<{ account_last4: string | null }>(`select account_last4 from payroll_profiles where staff_id = $1`, [staffId])).rows[0];
    const last4 = input.account === undefined ? (prev?.account_last4 ?? null) : digits ? digits.slice(-4) : null;
    const nul = (v: string | null | undefined) => (v ? v : null);
    await tx.query(
      `insert into payroll_profiles (institution_id, staff_id, on_payroll, contract_type, basic_salary, pay_method, bank_name, account_last4, kra_pin, nssf_no, sha_no,
         contract_start, contract_end, probation_end, next_of_kin_name, next_of_kin_phone, next_of_kin_relationship, documents, updated_at, bank_branch)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,coalesce($18::jsonb, $19::jsonb), now(), $20)
       on conflict (institution_id, staff_id) do update set on_payroll = excluded.on_payroll, contract_type = excluded.contract_type, basic_salary = excluded.basic_salary,
         pay_method = excluded.pay_method, bank_name = excluded.bank_name, account_last4 = excluded.account_last4, kra_pin = excluded.kra_pin, nssf_no = excluded.nssf_no,
         sha_no = excluded.sha_no, contract_start = excluded.contract_start, contract_end = excluded.contract_end, probation_end = excluded.probation_end,
         next_of_kin_name = excluded.next_of_kin_name, next_of_kin_phone = excluded.next_of_kin_phone, next_of_kin_relationship = excluded.next_of_kin_relationship,
         documents = coalesce($18::jsonb, payroll_profiles.documents), updated_at = now(), bank_branch = excluded.bank_branch`,
      [auth.institutionId, staffId, input.onPayroll && input.contractType !== 'tsc', input.contractType, input.basic, input.payMethod, nul(input.bankName), last4, nul(input.kraPin),
       nul(input.nssfNo), nul(input.shaNo), nul(input.contractStart), nul(input.contractEnd), nul(input.probationEnd), nul(input.nextOfKinName), nul(input.nextOfKinPhone),
       nul(input.nextOfKinRelationship), input.documents ? JSON.stringify(input.documents.map((d) => ({ ...d, url: d.url || null }))) : null,
       JSON.stringify(DEFAULT_DOCUMENTS.map((label) => ({ label, url: null, done: false }))), input.payMethod === 'bank' ? nul(input.bankBranch) : null],
    );
    if (input.items) {
      await tx.query(`delete from payroll_items where staff_id = $1`, [staffId]);
      for (const it of input.items)
        await tx.query(`insert into payroll_items (institution_id, staff_id, kind, label, amount, ends_period) values ($1,$2,$3,$4,$5,$6)`, [auth.institutionId, staffId, it.kind, it.label, it.amount, it.endsPeriod || null]);
    }
    // Never log salary figures or account digits in the audit trail.
    await audit(tx, auth, 'payroll.profile_updated', 'staff', staffId, { onPayroll: input.onPayroll, contractType: input.contractType });
  });
  return c.json({ ok: true });
});

payrollRoutes.post('/payroll/calculate', async (c) => {
  const auth = manager(c);
  const input = await body(c, z.object({ basic: zMoney, allowances: z.array(z.object({ label: z.string().max(60), amount: zMoney })).max(30).optional(), deductions: z.array(z.object({ label: z.string().max(60), amount: zMoney })).max(30).optional() }));
  const { rates } = await tenant(auth, (tx) => ratesOn(tx, localDate()));
  return c.json(calculatePay(input, rates));
});

payrollRoutes.get('/payroll/rates', async (c) => {
  const auth = manager(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const history = (await tx.query<any>(`select r.id, r.effective_from::text as "effectiveFrom", r.rates, r.note, u.full_name as "createdBy", r.created_at as "createdAt" from payroll_rates r left join users u on u.id = r.created_by order by r.effective_from desc`)).rows;
      const current = await ratesOn(tx, localDate());
      return { current: current.rates, effectiveFrom: current.effectiveFrom, defaults: DEFAULT_RATES, history: history.map((h) => ({ ...h, rates: normaliseRates(h.rates) })), notice: RATES_NOTICE };
    }),
  );
});

const bandSchema = z.object({ upTo: z.number().positive().nullable(), rate: z.number().min(0).max(1) });
payrollRoutes.put('/payroll/rates', async (c) => {
  const auth = manager(c);
  const input = await body(
    c,
    z.object({
      effectiveFrom: zDate,
      note: z.string().trim().max(300).optional(),
      rates: z.object({
        paye: z.object({ bands: z.array(bandSchema).min(1).max(10), personalRelief: zMoney }),
        nssf: z.object({ tier1Limit: zMoney, tier2Limit: zMoney, employeeRate: z.number().min(0).max(1), employerRate: z.number().min(0).max(1) }),
        shif: z.object({ rate: z.number().min(0).max(1), minimum: zMoney }),
        housingLevy: z.object({ employeeRate: z.number().min(0).max(1), employerRate: z.number().min(0).max(1) }),
        nitaPerEmployee: zMoney,
        deductible: z.object({ nssf: z.boolean(), shif: z.boolean(), housingLevy: z.boolean() }),
      }),
    }),
  );
  const b = input.rates.paye.bands;
  for (let i = 0; i < b.length; i++) {
    const last = i === b.length - 1;
    if (last !== (b[i].upTo === null)) throw new HttpError(422, 'Only the last PAYE band is open-ended', { rates: ['Check the PAYE bands'] });
    if (i > 0 && b[i].upTo !== null && b[i].upTo! <= b[i - 1].upTo!) throw new HttpError(422, 'PAYE bands must go up in order', { rates: ['Check the PAYE bands'] });
  }
  if (input.rates.nssf.tier2Limit < input.rates.nssf.tier1Limit) throw new HttpError(422, 'The NSSF upper limit must be above the lower limit', { rates: ['Check NSSF limits'] });
  await tenant(auth, async (tx) => {
    await tx.query(
      `insert into payroll_rates (institution_id, effective_from, rates, note, created_by) values ($1,$2,$3,$4,$5)
       on conflict (institution_id, effective_from) do update set rates = excluded.rates, note = excluded.note, created_by = excluded.created_by, created_at = now()`,
      [auth.institutionId, input.effectiveFrom, JSON.stringify(input.rates), input.note || null, auth.user.id],
    );
    await audit(tx, auth, 'payroll.rates_updated', 'institution', auth.institutionId, { effectiveFrom: input.effectiveFrom });
  });
  return c.json({ ok: true });
});

// ═════════════ Runs: draft → review → approved → paid
payrollRoutes.get('/payroll/runs', async (c) => {
  const auth = manager(c);
  return c.json(await tenant(auth, async (tx) => (await tx.query<any>(`select ${runCols} ${runFrom} order by r.period desc`)).rows.map((r) => ({ ...r, label: periodLabel(r.period) }))));
});

payrollRoutes.post('/payroll/runs', async (c) => {
  const auth = manager(c);
  const input = await body(c, z.object({ period: zPeriod }));
  if (input.period > addDays(localDate(), 40).slice(0, 7)) throw new HttpError(422, 'You can only prepare this month or next month', { period: ['Too far ahead'] });
  const out = await tenant(auth, async (tx) => {
    if ((await tx.query(`select 1 from payroll_runs where period = $1`, [input.period])).rows.length) throw new HttpError(409, `There is already a payroll for ${periodLabel(input.period)}`);
    const run = (await tx.query<{ id: string }>(`insert into payroll_runs (institution_id, period, prepared_by) values ($1,$2,$3) returning id`, [auth.institutionId, input.period, auth.user.id])).rows[0];
    await computeRun(tx, auth.institutionId, run.id, input.period);
    await audit(tx, auth, 'payroll.run_created', 'payroll_run', run.id, { period: input.period });
    return { id: run.id };
  });
  return c.json(out, 201);
});

payrollRoutes.get('/payroll/runs/:id', async (c) => {
  const auth = manager(c);
  const runId = id(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const run = await loadRun(tx, runId);
      const slips = (await tx.query<any>(`select ${slipCols} from payslips p where p.run_id = $1 order by p.staff_name`, [runId])).rows;
      const prev = (await tx.query<any>(`select ${runCols} ${runFrom} where r.period < $1 order by r.period desc limit 1`, [run.period])).rows[0] ?? null;
      const prevSlips = prev ? (await tx.query<any>(`select staff_id as "staffId", staff_name as "staffName", gross::float8 as gross, net::float8 as net from payslips where run_id = $1`, [prev.id])).rows : [];
      const byStaff = new Map(prevSlips.map((p) => [p.staffId, p]));
      const lines = slips.map((s) => {
        const p = byStaff.get(s.staffId);
        const change = p ? Math.round((s.gross - p.gross) * 100) / 100 : null;
        const flag = !prev ? null : !p ? 'new' : p.gross && Math.abs(change!) / p.gross >= 0.05 ? 'changed' : null;
        return { ...s, prevGross: p?.gross ?? null, prevNet: p?.net ?? null, change, flag };
      });
      const left = prevSlips.filter((p) => !slips.some((s) => s.staffId === p.staffId)).map((p) => ({ staffId: p.staffId, staffName: p.staffName, prevGross: p.gross, prevNet: p.net }));
      return {
        run: { ...run, label: periodLabel(run.period) },
        previous: prev ? { ...prev, label: periodLabel(prev.period) } : null,
        lines, left,
        warnings: lines.filter((l) => l.warnings?.length).length,
        canApprove: run.status === 'review' && (run.submittedById !== auth.user.id || (await otherApprovers(tx, auth)) === 0),
        secondApprover: (await otherApprovers(tx, auth)) > 0,
        ratesNotice: RATES_NOTICE,
      };
    }),
  );
});

async function transition(c: any, action: 'recalculate' | 'submit' | 'return' | 'approve' | 'mark-paid' | 'discard') {
  const auth = manager(c);
  const runId = id(c);
  const input = action === 'return' ? await body(c, z.object({ note: z.string().trim().max(500).optional() })) : {};
  return tenant(auth, async (tx) => {
    // Lock the run so two approvers clicking at once cannot post the expense twice.
    const run = (await tx.query<any>(`select id, period, status, submitted_by, expense_id, cost::float8 as cost, gross::float8 as gross, employer_cost::float8 as employer, headcount from payroll_runs where id = $1 for update`, [runId])).rows[0];
    if (!run) throw new HttpError(404, 'Payroll run not found');
    const need = (s: string, msg: string) => { if (run.status !== s) throw new HttpError(409, msg); };
    switch (action) {
      case 'recalculate':
        need('draft', 'Only a draft payroll can be recalculated. Return it to draft first.');
        await computeRun(tx, auth.institutionId, runId, run.period);
        break;
      case 'discard':
        need('draft', 'Only a draft payroll can be discarded');
        await tx.query(`delete from payroll_runs where id = $1`, [runId]);
        break;
      case 'submit':
        need('draft', 'This payroll has already been submitted');
        if (!run.headcount) throw new HttpError(422, 'There is nobody on this payroll. Add pay records first.');
        await computeRun(tx, auth.institutionId, runId, run.period);
        await tx.query(`update payroll_runs set status = 'review', submitted_by = $2, submitted_at = now() where id = $1`, [runId, auth.user.id]);
        break;
      case 'return':
        need('review', 'Only a payroll in review can be returned');
        await tx.query(`update payroll_runs set status = 'draft', note = $2 where id = $1`, [runId, (input as any).note || null]);
        break;
      case 'approve': {
        need('review', run.status === 'draft' ? 'Submit the payroll for review first' : 'This payroll has already been approved');
        if (run.submitted_by === auth.user.id && (await otherApprovers(tx, auth)) > 0) throw new HttpError(403, 'Someone other than the person who submitted this payroll must approve it');
        const today = localDate();
        let expenseId = run.expense_id;
        if (!expenseId) {
          expenseId = (
            await tx.query<{ id: string }>(
              `insert into expenses (institution_id, category, payee, amount, spent_on, method, reference, note, recorded_by) values ($1,'Salaries & wages',$2,$3,$4,'bank',$5,$6,$7) returning id`,
              [auth.institutionId, `Staff payroll · ${periodLabel(run.period)}`, run.cost, today < periodEnd(run.period) ? today : periodEnd(run.period), `PAYROLL-${run.period}`,
               `${run.headcount} staff. Gross pay ${run.gross.toFixed(2)} plus employer NSSF, housing levy and NITA ${run.employer.toFixed(2)}.`, auth.user.id],
            )
          ).rows[0].id;
        }
        await tx.query(`update payroll_runs set status = 'approved', approved_by = $2, approved_at = now(), expense_id = $3 where id = $1`, [runId, auth.user.id, expenseId]);
        break;
      }
      case 'mark-paid':
        need('approved', 'Approve the payroll before marking it paid');
        await tx.query(`update payroll_runs set status = 'paid', paid_at = now() where id = $1`, [runId]);
        break;
    }
    await audit(tx, auth, `payroll.run_${action.replace('-', '_')}`, 'payroll_run', runId, { period: run.period });
    return { ok: true };
  });
}
for (const a of ['recalculate', 'submit', 'return', 'approve', 'mark-paid', 'discard'] as const) payrollRoutes.post(`/payroll/runs/:id/${a}`, async (c) => c.json(await transition(c, a)));

function csvResponse(c: any, name: string, body: string) {
  return c.body(body, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` });
}

payrollRoutes.get('/payroll/runs/:id/payment-schedule.csv', async (c) => {
  const auth = manager(c);
  const runId = id(c);
  const { run, slips } = await tenant(auth, async (tx) => ({ run: await loadRun(tx, runId), slips: (await tx.query<any>(`select ${slipCols} from payslips p where p.run_id = $1 order by p.pay_method, p.staff_name`, [runId])).rows }));
  const rows: (string | number | null)[][] = [['Staff no', 'Name', 'Pay method', 'Bank', 'Account (last 4)', 'Net pay (KES)', 'Reference']];
  for (const s of slips) rows.push([s.staffNo, s.staffName, s.payMethod === 'mpesa' ? 'M-Pesa' : s.payMethod, s.bankName, s.accountLast4 ? `****${s.accountLast4}` : null, s.net.toFixed(2), `SAL ${run.period}`]);
  rows.push([], ['Total', '', '', '', '', slips.reduce((t, s) => t + s.net, 0).toFixed(2), '']);
  return csvResponse(c, `payment-schedule-${run.period}.csv`, csv(rows));
});

/**
 * Bank transfer list: everyone paid by bank, grouped by bank, with branch, masked account and net pay.
 * Owlbrain keeps only the last 4 digits of an account, so the bursar keys (or uploads) the full
 * numbers in the bank's own portal and uses this list to check every line and the total.
 */
payrollRoutes.get('/payroll/runs/:id/bank-transfers.csv', async (c) => {
  const auth = manager(c);
  const runId = id(c);
  const { run, slips, school } = await tenant(auth, async (tx) => ({
    run: await loadRun(tx, runId),
    slips: (await tx.query<any>(`select ${slipCols} from payslips p where p.run_id = $1 and p.pay_method = 'bank' order by coalesce(p.bank_name, 'zzz'), p.bank_branch nulls last, p.staff_name`, [runId])).rows,
    school: (await tx.query<{ name: string }>(`select name from institutions where id = $1`, [auth.institutionId])).rows[0]?.name ?? '',
  }));
  if (run.status === 'draft') throw new HttpError(409, 'Submit the payroll for approval before downloading the bank transfer list');
  const others = await tenant(auth, async (tx) => (await tx.query<{ method: string; n: number; net: number }>(`select pay_method as method, count(*)::int as n, sum(net)::float8 as net from payslips where run_id = $1 and pay_method <> 'bank' group by pay_method order by pay_method`, [runId])).rows);
  const rows: (string | number | null)[][] = [
    [`Bank transfer list: ${school}, salaries for ${periodLabel(run.period)}`],
    ['IMPORTANT: Owlbrain stores only the last 4 digits of each account. Enter or upload the full account numbers in your bank’s portal, then check each name, last 4 digits and amount against this list before you authorise payment.'],
    [],
    ['#', 'Staff no', 'Name', 'Bank', 'Branch', 'Account (masked)', 'Net pay (KES)', 'Narration'],
  ];
  const r2 = (n: number) => Math.round(n * 100) / 100;
  let n = 0, total = 0, missing = 0;
  const byBank = new Map<string, { count: number; amount: number }>();
  for (const s of slips) {
    const bank = s.bankName ?? 'Bank not recorded';
    if (!s.bankName || !s.accountLast4) missing++;
    rows.push([++n, s.staffNo, s.staffName, bank, s.bankBranch ?? '', s.accountLast4 ? `****${s.accountLast4}` : 'NOT RECORDED', s.net.toFixed(2), `SAL ${run.period}`]);
    total += s.net;
    const b = byBank.get(bank) ?? { count: 0, amount: 0 };
    b.count++;
    b.amount += s.net;
    byBank.set(bank, b);
  }
  rows.push([], ['', '', `Total: ${n} transfer${n === 1 ? '' : 's'}`, '', '', '', r2(total).toFixed(2), '']);
  if (byBank.size) {
    rows.push([], ['Subtotals by bank'], ['', '', 'Bank', 'Transfers', '', '', 'Amount (KES)']);
    for (const [bank, b] of byBank) rows.push(['', '', bank, b.count, '', '', r2(b.amount).toFixed(2)]);
  }
  if (missing) rows.push([], [`${missing} staff member${missing === 1 ? ' has' : 's have'} no bank or account digits recorded. Update their pay record before paying.`]);
  for (const o of others) rows.push([], [`Not in this list: ${o.n} paid by ${o.method === 'mpesa' ? 'M-Pesa' : o.method} (KES ${r2(o.net).toFixed(2)}). See the payment schedule.`]);
  return csvResponse(c, `bank-transfers-${run.period}.csv`, csv(rows));
});

payrollRoutes.get('/payroll/runs/:id/statutory.csv', async (c) => {
  const auth = manager(c);
  const runId = id(c);
  const { run, slips } = await tenant(auth, async (tx) => ({ run: await loadRun(tx, runId), slips: (await tx.query<any>(`select ${slipCols} from payslips p where p.run_id = $1 order by p.staff_name`, [runId])).rows }));
  const rows: (string | number | null)[][] = [['Staff no', 'Name', 'KRA PIN', 'NSSF no', 'SHA no', 'Gross pay', 'Taxable pay', 'PAYE', 'NSSF employee', 'NSSF employer', 'SHIF', 'Housing levy employee', 'Housing levy employer', 'NITA']];
  const t = Array(9).fill(0);
  for (const s of slips) {
    const v = [s.gross, s.taxable, s.paye, s.nssf, s.employerNssf, s.shif, s.housingLevy, s.employerHousingLevy, s.nita];
    v.forEach((x, i) => (t[i] += x));
    rows.push([s.staffNo, s.staffName, s.kraPin, s.nssfNo, s.shaNo, ...v.map((x) => x.toFixed(2))]);
  }
  rows.push([], ['Totals', periodLabel(run.period), '', '', '', ...t.map((x) => x.toFixed(2))], [], ['Rates are configurable defaults. Verify current KRA, NSSF and SHA rates before filing.']);
  return csvResponse(c, `statutory-returns-${run.period}.csv`, csv(rows));
});

// ═════════════ Payslips (managers: any; staff: their own, once approved)
payrollRoutes.get('/payroll/payslips/:id', async (c) => {
  const auth = requirePerm(c, 'payroll.manage', 'attendance.clock');
  const slipId = id(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const s = (await tx.query<any>(`select ${slipCols}, r.period, r.status as "runStatus" from payslips p join payroll_runs r on r.id = p.run_id where p.id = $1`, [slipId])).rows[0];
      if (!s) throw new HttpError(404, 'Payslip not found');
      if (!can(auth, 'payroll.manage')) {
        const mine = await myStaffId(tx, auth);
        if (s.staffId !== mine || !['approved', 'paid'].includes(s.runStatus)) throw new HttpError(404, 'Payslip not found');
      }
      const inst = (await tx.query<any>(`select name, motto, phone, email, primary_color as "primaryColor" from institutions where id = $1`, [auth.institutionId])).rows[0];
      return { ...s, periodLabel: periodLabel(s.period), institution: inst };
    }),
  );
});

payrollRoutes.get('/payroll/mine', async (c) => {
  const auth = requirePerm(c, 'payroll.manage', 'attendance.clock');
  return c.json(
    await tenant(auth, async (tx) => {
      const staffId = await myStaffId(tx, auth);
      if (!staffId) return { staffId: null, onPayroll: false, payslips: [] };
      const prof = (await tx.query<any>(`select on_payroll as "onPayroll", contract_type as "contractType", pay_method as "payMethod", account_last4 as "accountLast4", bank_name as "bankName" from payroll_profiles where staff_id = $1`, [staffId])).rows[0];
      const payslips = (
        await tx.query<any>(
          `select p.id, r.period, r.status, p.gross::float8 as gross, p.net::float8 as net, p.paye::float8 as paye, p.total_deductions::float8 as "totalDeductions"
           from payslips p join payroll_runs r on r.id = p.run_id where p.staff_id = $1 and r.status in ('approved','paid') order by r.period desc limit 36`,
          [staffId],
        )
      ).rows.map((p) => ({ ...p, label: periodLabel(p.period) }));
      return { staffId, onPayroll: !!prof?.onPayroll, contractType: prof?.contractType ?? null, contractLabel: prof ? CONTRACT_LABEL[prof.contractType] : null, payMethod: prof?.payMethod ?? null, accountLast4: prof?.accountLast4 ?? null, bankName: prof?.bankName ?? null, payslips };
    }),
  );
});
