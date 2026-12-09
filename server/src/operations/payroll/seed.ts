import type { DemoSeed } from '../../core/db/seed-context.js';
import type { Tx } from '../../core/db/client.js';
import { DEFAULT_RATES, NSSF_YEAR4 } from './statutory.js';
import { computeRun, periodEnd, periodLabel } from './service.js';
import { DEFAULT_DOCUMENTS } from './routes.js';

/** Small deterministic PRNG seeded from a string (independent of ctx.rand so other seeds stay stable). */
export function prngFrom(text: string) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BANKS = ['KCB Bank', 'Equity Bank', 'Co-operative Bank', 'NCBA Bank', 'Family Bank', 'Absa Bank Kenya', 'Stanbic Bank'];

/** Monthly basic pay (KES) by job title, before a little deterministic variation. */
function basicFor(title: string, name: string, tertiary: boolean, employment: string): number {
  const t = title.toLowerCase();
  if (t.includes('vice-chancellor') && t.includes('deputy')) return 390_000;
  if (t.includes('vice-chancellor')) return 480_000;
  if (t.includes('principal') || t.includes('headteacher')) return tertiary ? 230_000 : 150_000;
  if (t.includes('registrar')) return 175_000;
  if (t.includes('dean')) return 165_000;
  if (t.includes('finance') || t.includes('bursar') || t.includes('accountant')) return tertiary ? 98_000 : 62_000;
  if (t.includes('lecturer')) return name.startsWith('Prof.') ? 285_000 : name.startsWith('Dr.') ? 195_000 : 128_000;
  if (t.includes('trainer') || t.includes('instructor')) return 58_000;
  if (t.includes('teacher')) return employment === 'contract' ? 38_000 : 31_000;
  if (t.includes('nurse')) return 46_000;
  if (t.includes('librarian')) return 38_000;
  if (t.includes('driver')) return 26_000;
  if (t.includes('cook') || t.includes('catering')) return 19_500;
  if (t.includes('security') || t.includes('guard')) return 18_500;
  return 30_000;
}

const pad = (n: number) => String(n).padStart(2, '0');
function monthsBefore(period: string, n: number) {
  let [y, m] = period.split('-').map(Number);
  m -= n;
  while (m < 1) { m += 12; y -= 1; }
  return `${y}-${pad(m)}`;
}

/** Pay records for every staff member (TSC teachers marked as paid by TSC) and three past monthly runs. */
export const seedPayroll: DemoSeed = async (tx: Tx, ctx) => {
  const R = prngFrom(`payroll:${ctx.schoolName}`);
  const I = ctx.institutionId;
  const tertiary = ctx.type === 'university' || ctx.type === 'tvet' || ctx.type === 'college';
  const staff = (
    await tx.query<{ id: string; full_name: string; job_title: string; employment_type: string; tsc_no: string | null; is_teaching: boolean; phone: string | null }>(
      `select id, full_name, job_title, employment_type, tsc_no, is_teaching, phone from staff where institution_id = $1 and status <> 'exited' order by staff_no`,
      [I],
    )
  ).rows;
  const current = ctx.today.slice(0, 7);
  const periods = [3, 2, 1].map((n) => monthsBefore(current, n));
  const [y] = ctx.today.split('-').map(Number);

  await tx.query(`insert into payroll_rates (institution_id, effective_from, rates, note, created_by) values ($1,$2,$3,$4,$5), ($1,$6,$7,$8,$5)`, [
    I, '2025-02-01', JSON.stringify({ ...DEFAULT_RATES, nssf: NSSF_YEAR4 }), 'NSSF year 4 (8,000 / 72,000), SHIF 2.75%, housing levy 1.5%.', ctx.users.bursar,
    '2026-02-01', JSON.stringify(DEFAULT_RATES), 'NSSF year 5 from February 2026: lower limit 9,000, upper 108,000. Verify before each run.',
  ]);

  let n = 0;
  let endingSoon = false;
  let joiner: string | null = null;
  let raised: { id: string; basic: number } | null = null;
  for (const s of staff) {
    n++;
    const leadership = s.id === ctx.staffIds.principal || s.id === ctx.staffIds.deputy;
    // Public K-12 schools: TSC pays its teachers and the school heads; the school pays BOM, contract and support staff.
    const tsc = !tertiary && ((s.tsc_no && s.employment_type === 'permanent') || leadership);
    const contractType = tsc ? 'tsc' : s.employment_type === 'bom' ? 'bom' : s.employment_type === 'contract' ? 'contract' : 'permanent';
    const base = basicFor(s.job_title, s.full_name, tertiary, s.employment_type);
    const basic = tsc ? 0 : Math.round((base * (0.94 + R() * 0.12)) / 500) * 500;
    const bank = R() < (basic > 40_000 ? 0.9 : 0.45);
    const fixedTerm = contractType === 'contract' || contractType === 'bom';
    const contractEnd = fixedTerm ? (!endingSoon ? addDaysIso(ctx.today, 40) : `${y + 1}-${pad(1 + Math.floor(R() * 12))}-28`) : null;
    if (fixedTerm) endingSoon = true;
    const started = `${y - 1 - Math.floor(R() * 6)}-${pad(1 + Math.floor(R() * 12))}-01`;
    const newHire = !tsc && !joiner && n > 4 && R() < 0.25;
    if (newHire) joiner = s.id;
    const probationEnd = newHire ? addDaysIso(ctx.today, 12) : null;
    const docs = DEFAULT_DOCUMENTS.map((label, i) => ({ label, url: null, done: newHire ? i < 3 : R() < 0.93 }));
    const kin = R() < 0.9;
    await tx.query(
      `insert into payroll_profiles (institution_id, staff_id, on_payroll, contract_type, basic_salary, pay_method, bank_name, account_last4, kra_pin, nssf_no, sha_no,
         contract_start, contract_end, probation_end, next_of_kin_name, next_of_kin_phone, next_of_kin_relationship, documents)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [I, s.id, !tsc, contractType, basic, bank ? 'bank' : 'mpesa', bank ? BANKS[Math.floor(R() * BANKS.length)] : null,
       bank ? String(1000 + Math.floor(R() * 9000)) : s.phone ? s.phone.slice(-4) : null,
       R() < 0.95 || tsc ? `A${String(Math.floor(R() * 1e9)).padStart(9, '0')}${'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(R() * 24)]}` : null,
       String(2000000000 + Math.floor(R() * 99999999)), `CR${String(Math.floor(R() * 1e9)).padStart(9, '0')}`,
       newHire ? addDaysIso(ctx.today, -80) : started, contractEnd, probationEnd,
       kin ? `${['Mary', 'John', 'Grace', 'Joseph', 'Ann', 'Peter'][Math.floor(R() * 6)]} ${s.full_name.split(' ').at(-1)}` : null, kin ? `+2547${String(10000000 + Math.floor(R() * 89999999))}` : null,
       kin ? ['Spouse', 'Parent', 'Sibling'][Math.floor(R() * 3)] : null, JSON.stringify(docs)],
    );
    if (tsc) continue;
    const items: [string, string, number, string | null][] = [];
    if (basic >= 60_000) items.push(['allowance', 'House allowance', Math.round((basic * 0.15) / 500) * 500, null]);
    else items.push(['allowance', 'House allowance', basic >= 25_000 ? 5_000 : 3_000, null]);
    items.push(['allowance', 'Commuter allowance', basic >= 60_000 ? 8_000 : 3_000, null]);
    if (/head|dean|registrar|deputy|principal/i.test(s.job_title)) items.push(['allowance', 'Responsibility allowance', tertiary ? 25_000 : 6_000, null]);
    if (R() < 0.45) items.push(['deduction', `${ctx.schoolName.split(' ')[0]} Staff SACCO`, Math.round((basic * 0.06) / 100) * 100, null]);
    if (R() < 0.12) items.push(['deduction', 'Staff welfare', 500, null]);
    if (!raised && basic > 20_000 && R() < 0.2) raised = { id: s.id, basic };
    for (const [kind, label, amount, ends] of items)
      await tx.query(`insert into payroll_items (institution_id, staff_id, kind, label, amount, ends_period) values ($1,$2,$3,$4,$5,$6)`, [I, s.id, kind, label, amount, ends]);
  }
  // A salary advance recovered only in the latest run (shows up as a variance).
  const adv = staff.find((s) => s.id !== joiner && s.id !== raised?.id && !s.tsc_no && s.is_teaching === false && s.id !== ctx.staffIds.principal);
  if (adv) await tx.query(`insert into payroll_items (institution_id, staff_id, kind, label, amount, ends_period) values ($1,$2,'deduction','Salary advance recovery',5000,$3)`, [I, adv.id, periods[2]]);

  // Three past runs: two paid, the latest approved and waiting for payment. Each posted one expense line.
  for (const [i, period] of periods.entries()) {
    if (joiner) await tx.query(`update payroll_profiles set on_payroll = $2 where staff_id = $1`, [joiner, i === 2]);
    if (raised) await tx.query(`update payroll_profiles set basic_salary = $2 where staff_id = $1`, [raised.id, i === 2 ? raised.basic : Math.round((raised.basic * 0.9) / 500) * 500]);
    const run = (await tx.query<{ id: string }>(`insert into payroll_runs (institution_id, period, prepared_by) values ($1,$2,$3) returning id`, [I, period, ctx.users.bursar])).rows[0].id;
    await computeRun(tx, I, run, period);
    const t = (await tx.query<{ cost: number; gross: number; employer: number; headcount: number }>(`select cost::float8 as cost, gross::float8 as gross, employer_cost::float8 as employer, headcount from payroll_runs where id = $1`, [run])).rows[0];
    const end = periodEnd(period);
    const expense = t.headcount
      ? (
          await tx.query<{ id: string }>(
            `insert into expenses (institution_id, category, payee, amount, spent_on, method, reference, note, recorded_by) values ($1,'Salaries & wages',$2,$3,$4,'bank',$5,$6,$7) returning id`,
            [I, `Staff payroll · ${periodLabel(period)}`, t.cost, addDaysIso(end, -3), `PAYROLL-${period}`, `${t.headcount} staff. Gross pay ${t.gross.toFixed(2)} plus employer contributions ${t.employer.toFixed(2)}.`, ctx.users.bursar],
          )
        ).rows[0].id
      : null;
    await tx.query(
      `update payroll_runs set status = $2, submitted_by = $3, submitted_at = $4::date + time '10:00', approved_by = $5, approved_at = $4::date + time '15:00', paid_at = $6, expense_id = $7 where id = $1`,
      [run, i < 2 ? 'paid' : 'approved', ctx.users.bursar, addDaysIso(end, -4), ctx.users.principal, i < 2 ? `${end}T09:00:00Z` : null, expense],
    );
  }
};

function addDaysIso(date: string, n: number) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
