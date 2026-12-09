import type { Tx } from '../../core/db/client.js';
import { calculatePay, DEFAULT_RATES, normaliseRates, type StatutoryRates } from './statutory.js';

export const CONTRACT_LABEL: Record<string, string> = {
  tsc: 'TSC (paid by TSC)', permanent: 'Permanent (school-paid)', contract: 'Contract', bom: 'BOM', casual: 'Casual', intern: 'Intern',
};

/** Last calendar day of a YYYY-MM period. */
export function periodEnd(period: string) {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function periodLabel(period: string) {
  const [y, m] = period.split('-').map(Number);
  return new Intl.DateTimeFormat('en-KE', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}

/** Rates in force on a date: the latest row on or before it, else the built-in defaults. */
export async function ratesOn(tx: Tx, date: string, institutionId: string | null = null): Promise<{ rates: StatutoryRates; effectiveFrom: string | null }> {
  const row = (
    await tx.query<{ rates: unknown; d: string }>(
      `select rates, effective_from::text as d from payroll_rates where effective_from <= $1 and ($2::uuid is null or institution_id = $2) order by effective_from desc limit 1`,
      [date, institutionId],
    )
  ).rows[0];
  return row ? { rates: normaliseRates(row.rates), effectiveFrom: row.d } : { rates: DEFAULT_RATES, effectiveFrom: null };
}

/** (Re)builds every payslip of a draft run from current profiles, items and rates, then the run totals. */
export async function computeRun(tx: Tx, institutionId: string, runId: string, period: string) {
  const { rates, effectiveFrom } = await ratesOn(tx, periodEnd(period), institutionId);
  const people = (
    await tx.query<any>(
      `select s.id, s.full_name, s.staff_no, s.job_title, p.basic_salary::float8 as basic, p.pay_method, p.bank_name, p.bank_branch, p.account_last4, p.kra_pin, p.nssf_no, p.sha_no
       from payroll_profiles p join staff s on s.id = p.staff_id
       where p.institution_id = $1 and p.on_payroll and p.basic_salary > 0 and s.status <> 'exited' order by s.full_name`,
      [institutionId],
    )
  ).rows;
  const items = (
    await tx.query<{ staff_id: string; kind: string; label: string; amount: number }>(
      `select staff_id, kind, label, amount::float8 as amount from payroll_items where institution_id = $2 and (ends_period is null or ends_period >= $1) order by created_at`,
      [period, institutionId],
    )
  ).rows;
  await tx.query(`delete from payslips where run_id = $1`, [runId]);
  const t = { gross: 0, paye: 0, nssf: 0, shif: 0, hl: 0, other: 0, net: 0, employer: 0, cost: 0 };
  for (const p of people) {
    const mine = items.filter((i) => i.staff_id === p.id);
    const r = calculatePay(
      { basic: p.basic, allowances: mine.filter((i) => i.kind === 'allowance'), deductions: mine.filter((i) => i.kind === 'deduction') },
      rates,
    );
    await tx.query(
      `insert into payslips (institution_id, run_id, staff_id, staff_name, staff_no, job_title, kra_pin, nssf_no, sha_no, pay_method, bank_name, account_last4,
         basic, allowances, gross, nssf, shif, housing_levy, taxable, tax_before_relief, personal_relief, paye, other_deductions, total_deductions, net,
         employer_nssf, employer_housing_levy, nita, warnings, bank_branch)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30)`,
      [institutionId, runId, p.id, p.full_name, p.staff_no, p.job_title, p.kra_pin, p.nssf_no, p.sha_no, p.pay_method, p.bank_name, p.account_last4,
       r.basic, JSON.stringify(r.allowances), r.gross, r.nssf, r.shif, r.housingLevy, r.taxable, r.taxBeforeRelief, r.personalRelief, r.paye,
       JSON.stringify(r.otherDeductions), r.totalDeductions, r.net, r.employer.nssf, r.employer.housingLevy, r.employer.nita, JSON.stringify(r.warnings), p.bank_name ? p.bank_branch : null],
    );
    t.gross += r.gross; t.paye += r.paye; t.nssf += r.nssf; t.shif += r.shif; t.hl += r.housingLevy;
    t.other += r.otherDeductions.reduce((s, d) => s + d.amount, 0); t.net += r.net; t.employer += r.employer.total; t.cost += r.cost;
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  await tx.query(
    `update payroll_runs set headcount = $2, gross = $3, paye = $4, nssf = $5, shif = $6, housing_levy = $7, other_deductions = $8, net = $9, employer_cost = $10, cost = $11, rates_effective_from = $12 where id = $1`,
    [runId, people.length, r2(t.gross), r2(t.paye), r2(t.nssf), r2(t.shif), r2(t.hl), r2(t.other), r2(t.net), r2(t.employer), r2(t.cost), effectiveFrom],
  );
}

export const runCols = `r.id, r.period, r.status, r.rates_effective_from::text as "ratesEffectiveFrom", r.headcount, r.gross::float8 as gross, r.paye::float8 as paye, r.nssf::float8 as nssf,
  r.shif::float8 as shif, r.housing_levy::float8 as "housingLevy", r.other_deductions::float8 as "otherDeductions", r.net::float8 as net, r.employer_cost::float8 as "employerCost",
  r.cost::float8 as cost, r.submitted_at as "submittedAt", r.approved_at as "approvedAt", r.paid_at as "paidAt", r.expense_id as "expenseId", r.note, r.created_at as "createdAt",
  pu.full_name as "preparedBy", su.full_name as "submittedBy", au.full_name as "approvedBy", r.submitted_by as "submittedById"`;
export const runFrom = `from payroll_runs r left join users pu on pu.id = r.prepared_by left join users su on su.id = r.submitted_by left join users au on au.id = r.approved_by`;

export const slipCols = `p.id, p.run_id as "runId", p.staff_id as "staffId", p.staff_name as "staffName", p.staff_no as "staffNo", p.job_title as "jobTitle", p.kra_pin as "kraPin",
  p.nssf_no as "nssfNo", p.sha_no as "shaNo", p.pay_method as "payMethod", p.bank_name as "bankName", p.bank_branch as "bankBranch", p.account_last4 as "accountLast4", p.basic::float8 as basic, p.allowances,
  p.gross::float8 as gross, p.nssf::float8 as nssf, p.shif::float8 as shif, p.housing_levy::float8 as "housingLevy", p.taxable::float8 as taxable,
  p.tax_before_relief::float8 as "taxBeforeRelief", p.personal_relief::float8 as "personalRelief", p.paye::float8 as paye, p.other_deductions as "otherDeductions",
  p.total_deductions::float8 as "totalDeductions", p.net::float8 as net, p.employer_nssf::float8 as "employerNssf", p.employer_housing_levy::float8 as "employerHousingLevy",
  p.nita::float8 as nita, p.warnings`;

/** CSV cell escaping (also neutralises spreadsheet formula injection). */
export function csv(rows: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (/^[=+\-@]/.test(s) && typeof v === 'string') s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
