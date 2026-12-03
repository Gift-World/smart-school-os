import type { DemoSeed } from '../../core/db/seed-context.js';
import { addDays } from '../../core/lib/time.js';
import { clock } from '../../core/lib/time.js';
import { formatDocNo } from './ledger.js';
import { insertRows } from './util.js';

/** Term fees per stage for a Nairobi comprehensive / private primary day school (KES). */
const FEES: Record<string, [string, number][]> = {
  pre_primary: [['Tuition', 18500], ['Lunch programme', 6500], ['Activity & clubs', 1500], ['Learning materials', 1200]],
  lower_primary: [['Tuition', 21000], ['Lunch programme', 6500], ['Activity & clubs', 1800], ['ICT & digital literacy', 1500]],
  upper_primary: [['Tuition', 24500], ['Lunch programme', 7000], ['Activity & clubs', 2000], ['ICT & digital literacy', 2000]],
  junior: [['Tuition', 28500], ['Lunch programme', 7500], ['Activity & clubs', 2500], ['Science lab & ICT', 3000], ['Assessment materials', 1200]],
  // Public boarding Senior School (CBE) and 8-4-4 secondary: per term, after government capitation.
  senior: [['Boarding & meals', 12000], ['Tuition top-up', 3500], ['Activity & games', 1500], ['Science labs & ICT', 2000], ['Medical cover', 800], ['Development levy', 1700]],
  secondary: [['Boarding & meals', 11000], ['Tuition top-up', 3000], ['Activity & games', 1500], ['Laboratory & ICT', 1800], ['Medical cover', 800], ['Development & maintenance', 1900]],
};
/** Per term at a public TVET institute (KES). */
const TVET_FEES: [string, number][] = [['Tuition', 18000], ['Workshop & practical materials', 4500], ['Assessment & certification (CDACC)', 3000], ['Student activity', 800], ['Medical & insurance', 1200]];
/** Per semester at a university (KES, self-sponsored rates); first years also pay registration. */
const UNIVERSITY_FEES: [string, number][] = [['Tuition', 52500], ['Library & ICT', 3500], ['Examination', 3000], ['Students’ association', 1000], ['Medical services', 2500]];

function feesFor(type: string, stage: string, levelName: string): [string, number][] {
  if (type === 'university') return levelName === 'Year 1' ? [...UNIVERSITY_FEES, ['Registration & student ID', 2500]] : UNIVERSITY_FEES;
  if (type === 'tvet' || type === 'college') return TVET_FEES;
  return FEES[stage] ?? FEES.upper_primary;
}

/** Demo fees for a sample school: current term / semester structures, invoices, payments, expenses and two unmatched Paybill payments. */
export const seedFinance: DemoSeed = async (tx, ctx) => {
  const R = ctx.rand;
  const I = ctx.institutionId;
  const year = Number(ctx.today.slice(0, 4));
  const period = (await tx.query<{ starts_on: string; name: string }>(`select starts_on, name from academic_periods where id = $1`, [ctx.periodId])).rows[0];
  const issuedOn = period.starts_on < ctx.pastDays[0] ? period.starts_on : ctx.pastDays[0];
  const dueDate = addDays(issuedOn, 30);

  // ── Fee structures per level
  const structByLevel: Record<string, { id: string; name: string; items: [string, number][]; total: number }> = {};
  for (const [levelName, lvl] of Object.entries(ctx.levels)) {
    const items = feesFor(ctx.type, lvl.stage, levelName);
    const name = `${levelName} · ${period.name} ${year}`;
    const id = (
      await tx.query<{ id: string }>(
        `insert into fee_structures (institution_id, academic_period_id, level_id, name, due_date, created_by, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [I, ctx.periodId, lvl.id, name, dueDate, ctx.users.bursar, `${issuedOn}T06:00:00Z`],
      )
    ).rows[0].id;
    await insertRows(tx, 'fee_structure_items', ['institution_id', 'fee_structure_id', 'name', 'amount', 'sort_order'], items.map(([n, a], k) => [I, id, n, a, k]));
    structByLevel[lvl.id] = { id, name, items, total: items.reduce((a, b) => a + b[1], 0) };
  }

  // ── Invoices for every learner
  const levelOfClass = Object.fromEntries((await tx.query<{ id: string; level_id: string }>(`select id, level_id from classes where institution_id = $1`, [I])).rows.map((r) => [r.id, r.level_id]));
  const billed = ctx.students.map((s) => ({ ...s, st: structByLevel[levelOfClass[s.classId]] })).filter((s) => s.st);
  const invRows = billed.map((s, i) => [I, s.id, s.st.id, formatDocNo('INV', year, i + 1), s.st.name, s.st.total, issuedOn, dueDate, ctx.users.bursar, `${issuedOn}T06:30:00Z`]);
  const invIds = await insertRows<{ id: string }>(tx, 'invoices', ['institution_id', 'student_id', 'fee_structure_id', 'invoice_no', 'description', 'amount', 'issued_on', 'due_date', 'created_by', 'created_at'], invRows, 'id');
  await insertRows(tx, 'invoice_lines', ['institution_id', 'invoice_id', 'name', 'amount', 'sort_order'], invIds.flatMap((inv, i) => billed[i].st.items.map(([n, a], k) => [I, inv.id, n, a, k])));

  // ── Payments: ~65% fully paid, ~20% partial, the rest unpaid
  const now = clock.now();
  const days = [...ctx.pastDays, ctx.today];
  const code = (prefix: string) => prefix + Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789'[Math.floor(R() * 34)]).join('');
  const atOn = (d: string) => {
    if (d === ctx.today) return new Date(now.getTime() - (10 + Math.floor(R() * 300)) * 60000);
    const t = new Date(`${d}T00:00:00+03:00`);
    t.setMinutes(7 * 60 + Math.floor(R() * 13 * 60));
    return t;
  };
  const pickDay = () => days[Math.min(days.length - 1, Math.floor(Math.pow(R(), 0.8) * days.length))];
  type P = { studentId: string; amount: number; at: Date; method: string };
  const pays: P[] = [];
  const pay = (studentId: string, amount: number, at: Date) => {
    const r = R();
    pays.push({ studentId, amount: Math.round(amount), at, method: r < 0.72 ? 'mpesa' : r < 0.9 ? 'bank' : 'cash' });
  };
  const [paidKid, owingKid] = ctx.parentChildren;
  for (const s of billed) {
    const total = s.st.total;
    const r = R();
    const kind = s.id === paidKid ? 'full' : s.id === owingKid ? 'partial' : r < 0.65 ? 'full' : r < 0.85 ? 'partial' : 'none';
    if (kind === 'full') {
      if (R() < 0.4) {
        const first = Math.round((total * (0.4 + R() * 0.3)) / 100) * 100;
        const d1 = pickDay();
        pay(s.id, first, atOn(d1));
        const later = days.filter((d) => d >= d1);
        pay(s.id, total - first, atOn(later[Math.floor(R() * later.length)]));
      } else pay(s.id, total, atOn(pickDay()));
    } else if (kind === 'partial') {
      const amt = s.id === owingKid ? Math.round(total * 0.45 / 100) * 100 : Math.round((total * (0.3 + R() * 0.5)) / 100) * 100;
      pay(s.id, amt, atOn(pickDay()));
    }
  }
  pays.sort((a, b) => a.at.getTime() - b.at.getTime());
  await insertRows(
    tx,
    'payments',
    ['institution_id', 'student_id', 'method', 'channel', 'status', 'amount', 'reference', 'receipt_no', 'paid_at', 'recorded_by', 'created_at'],
    pays.map((p, i) => [
      I, p.studentId, p.method, p.method === 'mpesa' ? (R() < 0.6 ? 'paybill' : 'stk') : 'manual', 'confirmed', p.amount,
      p.method === 'mpesa' ? code('TL') : p.method === 'bank' ? `FT${year % 100}${String(100000 + i * 7919 % 900000)}` : null,
      formatDocNo('RCT', year, i + 1), p.at.toISOString(), p.method === 'mpesa' ? null : ctx.users.bursar, p.at.toISOString(),
    ]),
  );

  // ── Two Paybill payments that matched no admission number
  const unmatched = [
    { amount: 15000, ref: 'BARAKA', name: 'PETER MWANGI KAMAU', d: ctx.pastDays.at(-2)! },
    { amount: 8500, ref: '12O4', name: 'GRACE WANJIRU NJOROGE', d: ctx.today },
  ];
  await insertRows(
    tx,
    'payments',
    ['institution_id', 'method', 'channel', 'status', 'amount', 'reference', 'phone', 'payer_name', 'account_ref', 'paid_at', 'created_at'],
    unmatched.map((u) => {
      const at = atOn(u.d).toISOString();
      return [I, 'mpesa', 'paybill', 'unmatched', u.amount, code('TL'), `2547${String(10000000 + Math.floor(R() * 89999999))}`, u.name, u.ref, at, at];
    }),
  );

  // ── Expenses (Mwangaza's list; scaled and reworded for bigger or tertiary institutions)
  const inst = (await tx.query<{ region: string | null }>(`select region from institutions where id = $1`, [I])).rows[0];
  const region = inst?.region ?? 'Nairobi';
  const tertiary = ctx.type === 'university' || ctx.type === 'tvet' || ctx.type === 'college';
  const scale = ctx.type === 'university' ? 3 : tertiary ? 1.8 : ctx.type === 'senior' || ctx.type === 'secondary' ? 1.6 : ctx.type === 'primary' ? 0.85 : 1;
  const amt = (n: number) => (scale === 1 ? n : Math.round((n * scale) / 50) * 50);
  const ex: [string, string, number, string, string | null][] = [
    ['Utilities', 'Kenya Power (KPLC)', amt(48600), 'bank', `Electricity, ${period.name}`],
    ['Utilities', region === 'Nairobi' ? 'Nairobi City Water' : `${region} Water & Sanitation Co.`, amt(12400), 'bank', null],
    ['Food & catering', 'Wakulima Fresh Produce', amt(86500), 'mpesa', 'Vegetables and fruit, 2 weeks'],
    ['Food & catering', 'Unga Millers Ltd', amt(64200), 'bank', 'Maize flour, rice, beans'],
    ['Transport & fuel', region === 'Nairobi' ? 'Rubis Ngong Road' : `Rubis ${region}`, amt(38000), 'mpesa', ctx.type === 'university' ? 'Shuttle and field-trip bus fuel' : 'School bus fuel'],
    ['Stationery & printing', 'Text Book Centre', amt(27350), 'cheque', tertiary ? 'Examination papers and printing' : 'Exercise books and assessment printing'],
    ['ICT & internet', 'Safaricom Fibre', amt(9999), 'mpesa', 'Monthly fibre'],
    ['Repairs & maintenance', 'Juma Fundi Works', amt(18500), 'cash', tertiary ? 'Workshop and lecture hall repairs' : 'Classroom door and window repairs'],
    ['Cleaning & sanitation', 'Usafi Supplies', amt(11200), 'mpesa', null],
  ];
  if (ctx.type === 'tvet' || ctx.type === 'college') ex.push(['Teaching materials', 'Mjengo Hardware & Electricals', 73400, 'bank', 'Workshop consumables: cables, pipes, fittings']);
  if (ctx.type === 'senior' || ctx.type === 'secondary') ex.push(['Teaching materials', 'Kenya Laboratory Supplies', 41800, 'bank', 'Chemistry and Biology reagents']);
  await insertRows(
    tx,
    'expenses',
    ['institution_id', 'category', 'payee', 'amount', 'spent_on', 'method', 'reference', 'note', 'recorded_by'],
    ex.map(([cat, payee, amt, method, note], i) => [I, cat, payee, amt, ctx.pastDays[Math.floor((i / ex.length) * ctx.pastDays.length)], method, method === 'cash' ? null : `EXP${String(2041 + i)}`, note, ctx.users.bursar]),
  );

  await insertRows(tx, 'finance_counters', ['institution_id', 'kind', 'year', 'last'], [
    [I, 'invoice', year, invRows.length],
    [I, 'receipt', year, pays.length],
  ]);
};
