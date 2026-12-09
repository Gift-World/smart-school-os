import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, requireModule, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, isUniqueViolation, zUuid } from '../../core/lib/http.js';
import type { Permission } from '../../core/authz/permissions.js';
import { tzName } from './ledger.js';
import { recordPaybill } from './mpesa.js';
import { loadDirectory, parseBankDate } from './bank-import.js';
import { matchAccountRef } from './mpesa-school.js';

/**
 * Daily M-Pesa reconciliation against the statement the bursar downloads from the Safaricom
 * M-Pesa org portal. Compared by receipt code:
 *   in the statement, not in Owlbrain  → missing (can be recorded, same matching as Paybill)
 *   in Owlbrain, not in the statement  → flagged "not in statement"
 *   same code, different amount        → flagged "amount mismatch"
 * Comparing only writes the statement status on payments (and the audit trail); it never moves money.
 */

const zAmount = z.preprocess((v) => (typeof v === 'string' ? Number(v.replace(/[^0-9.\-]/g, '') || 'NaN') : v), z.number().finite().catch(0));
const statementRow = z.object({
  receipt: z.string().trim().max(40).optional().nullable(),
  time: z.string().trim().max(40).optional().nullable(),
  amount: zAmount,
  account: z.string().trim().max(80).optional().nullable(),
  payer: z.string().trim().max(160).optional().nullable(),
  status: z.string().trim().max(40).optional().nullable(),
});
type StatementIn = z.infer<typeof statementRow>;

const CODE = /^[A-Z0-9]{8,12}$/;

/** "254712***678 - JANE AKINYI ODHIAMBO" → "JANE AKINYI ODHIAMBO". */
export function payerFromOtherParty(raw: string | null | undefined): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const parts = s.split(/\s+-\s+/);
  const name = (parts.length > 1 ? parts.slice(1).join(' - ') : s).trim();
  return /[A-Za-z]/.test(name) ? name.slice(0, 120) : null;
}

/** Statement time ("2026-12-08 14:22:10", "08/12/2026 2:22 PM") → ISO, Nairobi time. */
export function statementTime(raw: string | null | undefined): string | null {
  const date = parseBankDate(raw);
  if (!date) return null;
  const t = String(raw ?? '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?\s*$/i);
  let h = t ? Number(t[1]) : 12;
  if (t?.[4]) h = (h % 12) + (/p/i.test(t[4]) ? 12 : 0);
  const iso = `${date}T${String(h).padStart(2, '0')}:${t?.[2] ?? '00'}:${t?.[3] ?? '00'}+03:00`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

interface Clean {
  row: number;
  receipt: string;
  date: string;
  at: string | null;
  amount: number;
  account: string;
  payer: string | null;
}

function clean(rows: StatementIn[]) {
  const ok: Clean[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    const receipt = String(r.receipt ?? '').trim().toUpperCase();
    const date = parseBankDate(r.time);
    const completed = !r.status || /complet|success/i.test(r.status);
    if (!CODE.test(receipt) || !(r.amount > 0) || !date || !completed || seen.has(receipt)) return void skipped++;
    seen.add(receipt);
    ok.push({ row: i + 1, receipt, date, at: statementTime(r.time), amount: Math.round(r.amount * 100) / 100, account: String(r.account ?? '').trim(), payer: payerFromOtherParty(r.payer) });
  });
  return { ok, skipped };
}

async function compare(tx: Tx, auth: TenantAuth, rows: Clean[]) {
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const receipts = rows.map((r) => r.receipt);
  const ours = (
    await tx.query<any>(
      `select p.id, upper(p.reference) as code, p.amount::float8 as amount, p.status, p.statement_status as "statementStatus", p.receipt_no as "receiptNo",
         p.payer_name as "payerName", p.paid_at as "paidAt", p.channel, s.first_name || ' ' || s.last_name as "studentName", s.admission_no as "admissionNo",
         (coalesce(p.paid_at, p.created_at) at time zone $3)::date::text as day
       from payments p left join students s on s.id = p.student_id
       where p.method = 'mpesa' and p.reference is not null and p.status in ('confirmed','unmatched','not_ours','reversed')
         and (upper(p.reference) = any($1::text[]) or (coalesce(p.paid_at, p.created_at) at time zone $3)::date = any($2::date[]))`,
      [receipts, dates, tzName()],
    )
  ).rows;
  const byCode = new Map<string, any>();
  for (const p of ours) if (!byCode.has(p.code) || p.status !== 'reversed') byCode.set(p.code, p);
  const dir = await loadDirectory(tx);
  const out = rows.map((r) => {
    const p = byCode.get(r.receipt);
    if (!p) {
      const m = matchAccountRef(dir, r.account);
      const l = m ? dir.byId.get(m.studentId) : null;
      return { ...r, result: 'missing' as const, paymentId: null, ourAmount: null, learner: l ?? null, matchConfidence: m?.confidence ?? null };
    }
    return { ...r, result: Math.abs(p.amount - r.amount) < 0.005 ? ('ok' as const) : ('amount_mismatch' as const), paymentId: p.id, ourAmount: p.amount, receiptNo: p.receiptNo, studentName: p.studentName, learner: null, matchConfidence: null };
  });
  const inStatement = new Set(receipts);
  const notInStatement = ours.filter((p) => !inStatement.has(p.code) && dates.includes(p.day) && p.status !== 'reversed');
  // Write the statement status (and a trail entry when it changes).
  const setStatus = async (id: string, status: string, amount: number | null, prev: string | null) => {
    await tx.query(`update payments set statement_status = $2, statement_amount = $3, statement_checked_at = now() where id = $1`, [id, status, amount]);
    if (prev !== status) await audit(tx, auth, 'payment.statement', 'payment', id, { result: status, statementAmount: amount });
  };
  for (const r of out) if (r.paymentId) await setStatus(r.paymentId, r.result, r.amount, byCode.get(r.receipt)?.statementStatus ?? null);
  for (const p of notInStatement) await setStatus(p.id, 'not_in_statement', null, p.statementStatus);
  const round = (n: number) => Math.round(n * 100) / 100;
  const statementTotal = round(rows.reduce((a, r) => a + r.amount, 0));
  const ourTotal = round(ours.filter((p) => dates.includes(p.day) && p.status !== 'reversed').reduce((a, p) => a + p.amount, 0));
  return {
    dates,
    rows: out,
    notInStatement: notInStatement.map((p) => ({ id: p.id, code: p.code, amount: p.amount, status: p.status, receiptNo: p.receiptNo, studentName: p.studentName, payerName: p.payerName, paidAt: p.paidAt })),
    totals: {
      statement: statementTotal,
      owlbrain: ourTotal,
      difference: round(statementTotal - ourTotal),
      ok: out.filter((r) => r.result === 'ok').length,
      missing: out.filter((r) => r.result === 'missing').length,
      amountMismatch: out.filter((r) => r.result === 'amount_mismatch').length,
      notInStatement: notInStatement.length,
    },
  };
}

export const reconcileRoutes = new Hono<Env>();
function staff(c: Context<Env>, ...perms: Permission[]): TenantAuth {
  const auth = requirePerm(c, ...perms);
  requireModule(auth, 'finance');
  return auth;
}

reconcileRoutes.post('/finance/mpesa/reconcile', async (c) => {
  const auth = staff(c, 'finance.collect', 'finance.manage');
  const input = await body(c, z.object({ rows: z.array(statementRow).min(1, 'The statement has no rows').max(5000, 'Compare at most 5,000 rows at a time') }));
  const { ok, skipped } = clean(input.rows);
  if (!ok.length) throw new HttpError(422, 'No money received was found in this statement. Check that it has the Receipt No., Completion Time and Paid In columns.');
  const r = await tenant(auth, async (tx) => {
    const res = await compare(tx, auth, ok);
    await audit(tx, auth, 'mpesa.reconciled', 'institution', auth.institutionId, { dates: res.dates, ...res.totals });
    return { ...res, skipped };
  });
  return c.json(r);
});

/** Records statement lines that were missing, through the same matching as a Paybill confirmation. */
reconcileRoutes.post('/finance/mpesa/reconcile/record', async (c) => {
  const auth = staff(c, 'finance.collect');
  const input = await body(
    c,
    z.object({ rows: z.array(statementRow.extend({ studentId: zUuid.optional().nullable() })).min(1).max(500, 'Record at most 500 at a time') }),
  );
  try {
    const r = await tenant(auth, async (tx) => {
      const dir = await loadDirectory(tx);
      const results: { receipt: string; id: string | null; matched: boolean; duplicate: boolean }[] = [];
      const { ok } = clean(input.rows);
      for (const row of ok) {
        const chosen = input.rows[row.row - 1].studentId;
        if (chosen && !dir.byId.has(chosen)) throw new HttpError(422, 'Choose a learner', { studentId: ['Not found'] });
        const m = chosen ? { studentId: chosen, rule: 'chosen', confidence: 'high' } : matchAccountRef(dir, row.account);
        const res = await recordPaybill(tx, auth.institutionId, {
          reference: row.receipt, amount: row.amount, accountRef: row.account, phone: null, payerName: row.payer,
          raw: { source: 'statement', receipt: row.receipt, time: input.rows[row.row - 1].time ?? null, account: row.account, payer: input.rows[row.row - 1].payer ?? null, amount: row.amount },
          paidAt: row.at, match: m,
        });
        if ('duplicate' in res) {
          results.push({ receipt: row.receipt, id: res.id, matched: false, duplicate: true });
          continue;
        }
        await tx.query(`update payments set recorded_by = $2, statement_status = 'ok', statement_amount = amount, statement_checked_at = now(),
            matched_by = case when $3 then $2::uuid else matched_by end where id = $1`, [res.id, auth.user.id, !!chosen]);
        await audit(tx, auth, 'payment.recorded_from_statement', 'payment', res.id, { receipt: row.receipt, amount: row.amount, matched: res.matched, chosen: !!chosen });
        results.push({ receipt: row.receipt, id: res.id, matched: res.matched, duplicate: false });
      }
      return { recorded: results.filter((x) => !x.duplicate).length, matched: results.filter((x) => x.matched).length, results };
    });
    return c.json(r, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'Someone recorded one of these codes a moment ago. Compare the statement again.');
    throw e;
  }
});
