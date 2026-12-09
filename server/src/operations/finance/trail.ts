import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, can, requireModule, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, HttpError, query, zDate, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import type { Permission } from '../../core/authz/permissions.js';
import { tzName } from './ledger.js';

/**
 * The payment trail: for every payment (M-Pesa, bank, cash, cheque, slip) the bursar can see
 * where it came from, how it was matched, who recorded and checked it, which receipt went out,
 * and anything odd about it (flags). Nothing here moves money: it only reads, and records checks.
 */

export type FlagCode =
  | 'no_learner'
  | 'payer_name'
  | 'amount_high'
  | 'amount_fraction'
  | 'duplicate_blocked'
  | 'reversal'
  | 'unchecked'
  | 'not_in_statement'
  | 'amount_mismatch';
export interface Flag {
  code: FlagCode;
  tone: 'bad' | 'warn';
  data?: Record<string, unknown>;
}

const CHECK_AFTER_DAYS = 2;

/** Columns every trail query selects (camelCase). */
export const TRAIL_COLS = `p.id, p.method, p.channel, p.status, p.amount::float8 as amount, p.reference, p.receipt_no as "receiptNo", p.phone, p.payer_name as "payerName",
  p.account_ref as "accountRef", p.paid_at as "paidAt", p.created_at as "createdAt", p.match_rule as "matchRule", p.match_confidence as "matchConfidence",
  p.matched_by as "matchedById", p.checked_at as "checkedAt", p.needs_check as "needsCheck", p.statement_status as "statementStatus",
  p.statement_amount::float8 as "statementAmount", p.failure_reason as "failureReason", p.recorded_by as "recordedById",
  s.id as "studentId", s.first_name || ' ' || s.last_name as "studentName", s.admission_no as "admissionNo", c.name as "className",
  ck.full_name as "checkedBy", rb.full_name as "recordedBy", mb.full_name as "matchedBy"`;
export const TRAIL_FROM = `payments p left join students s on s.id = p.student_id left join classes c on c.id = s.class_id
  left join users ck on ck.id = p.checked_by left join users rb on rb.id = p.recorded_by left join users mb on mb.id = p.matched_by`;

const words = (s: string | null | undefined) => new Set(String(s ?? '').toUpperCase().replace(/[^A-Z]+/g, ' ').split(' ').filter((w) => w.length >= 3));

/** Flags for a set of payment rows (selected with TRAIL_COLS). */
export async function computeFlags(tx: Tx, rows: any[]): Promise<Map<string, Flag[]>> {
  const out = new Map<string, Flag[]>();
  if (!rows.length) return out;
  const ids = rows.map((r) => r.id);
  const studentIds = [...new Set(rows.map((r) => r.studentId).filter(Boolean))];
  const whole = (await tx.query<{ whole_amounts: boolean }>(`select whole_amounts from mpesa_settings limit 1`)).rows[0]?.whole_amounts ?? true;
  const names = new Map<string, Set<string>>();
  const termFee = new Map<string, number>();
  if (studentIds.length) {
    const g = (
      await tx.query<{ student_id: string; name: string }>(
        `select sg.student_id, g.full_name as name from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = any($1::uuid[])
         union all select id, first_name || ' ' || coalesce(other_names || ' ', '') || last_name from students where id = any($1::uuid[])`,
        [studentIds],
      )
    ).rows;
    for (const r of g) {
      if (!names.has(r.student_id)) names.set(r.student_id, new Set());
      for (const w of words(r.name)) names.get(r.student_id)!.add(w);
    }
    const fees = (
      await tx.query<{ student_id: string; current: number; biggest: number }>(
        `select i.student_id,
           coalesce(sum(i.amount) filter (where ap.is_current), 0)::float8 as current,
           coalesce(max(i.amount), 0)::float8 as biggest
         from invoices i left join fee_structures f on f.id = i.fee_structure_id left join academic_periods ap on ap.id = f.academic_period_id
         where i.status = 'open' and i.student_id = any($1::uuid[]) group by i.student_id`,
        [studentIds],
      )
    ).rows;
    for (const f of fees) termFee.set(f.student_id, f.current || f.biggest);
  }
  const dups = new Map<string, number>(
    (
      await tx.query<{ id: string; n: number }>(
        `select entity_id as id, count(*)::int as n from audit_log where action = 'payment.duplicate_blocked' and entity = 'payment' and entity_id = any($1::text[]) group by entity_id`,
        [ids],
      )
    ).rows.map((r) => [r.id, r.n]),
  );
  const reversals = new Map<string, string>(
    (await tx.query<{ payment_id: string; status: string }>(`select payment_id, status from payment_reversals where payment_id = any($1::uuid[]) and status <> 'rejected'`, [ids])).rows.map((r) => [r.payment_id, r.status]),
  );
  const staleBefore = Date.now() - CHECK_AFTER_DAYS * 86_400_000;
  for (const r of rows) {
    const f: Flag[] = [];
    if (r.status === 'unmatched') f.push({ code: 'no_learner', tone: 'bad', data: { account: r.accountRef } });
    if (r.status === 'reversed' || reversals.has(r.id)) f.push({ code: 'reversal', tone: 'bad', data: { status: r.status === 'reversed' ? 'approved' : reversals.get(r.id) } });
    if (dups.get(r.id)) f.push({ code: 'duplicate_blocked', tone: 'bad', data: { count: dups.get(r.id) } });
    if (r.statementStatus === 'not_in_statement') f.push({ code: 'not_in_statement', tone: 'bad' });
    if (r.statementStatus === 'amount_mismatch') f.push({ code: 'amount_mismatch', tone: 'bad', data: { statement: r.statementAmount } });
    if (r.status === 'confirmed' || r.status === 'unmatched') {
      if (r.payerName && r.studentId && r.method !== 'cash') {
        const known = names.get(r.studentId) ?? new Set<string>();
        const given = words(r.payerName);
        if (given.size && ![...given].some((w) => known.has(w))) f.push({ code: 'payer_name', tone: 'warn', data: { payer: r.payerName } });
      }
      const fee = r.studentId ? termFee.get(r.studentId) ?? 0 : 0;
      if (fee > 0 && r.amount > 2 * fee) f.push({ code: 'amount_high', tone: 'warn', data: { fee } });
      if (whole && Math.round(r.amount) !== r.amount) f.push({ code: 'amount_fraction', tone: 'warn' });
    }
    if (r.status === 'confirmed' && r.needsCheck && !r.checkedAt && new Date(r.paidAt ?? r.createdAt).getTime() < staleBefore) f.push({ code: 'unchecked', tone: 'warn', data: { days: CHECK_AFTER_DAYS } });
    if (f.length) out.set(r.id, f);
  }
  return out;
}

// ───────────────────────── Trail of one payment
export interface TrailEvent {
  at: string;
  kind: string;
  by: string | null;
  data: Record<string, unknown>;
}

const CHANNEL = (p: any) => (p.channel === 'paybill' ? 'paybill' : p.channel === 'stk' ? 'stk' : p.method);

export async function paymentTrail(tx: Tx, id: string) {
  const p = (await tx.query<any>(`select ${TRAIL_COLS}, p.raw, p.trans_time as "transTime", p.note, p.dismissed_at as "dismissedAt", p.dismiss_reason as "dismissReason",
      dm.full_name as "dismissedBy", p.matched_at as "matchedAt", p.statement_checked_at as "statementCheckedAt"
    from ${TRAIL_FROM} left join users dm on dm.id = p.dismissed_by where p.id = $1`, [id])).rows[0];
  if (!p) throw new HttpError(404, 'Payment not found');
  const auditRows = (
    await tx.query<any>(
      `select a.action, a.created_at as at, a.data, u.full_name as by from audit_log a left join users u on u.id = a.actor_user_id
       where a.entity = 'payment' and a.entity_id = $1 order by a.created_at, a.id`,
      [id],
    )
  ).rows;
  const notes = (
    await tx.query<any>(
      `select channel, to_name as "toName", to_address as "to", status, error, created_at as "createdAt", sent_at as "sentAt", template
       from notifications where entity = 'payment' and entity_id = $1 order by created_at`,
      [id],
    )
  ).rows;
  const events: TrailEvent[] = [];
  const raw = p.raw ?? {};
  const received = p.paidAt ?? p.createdAt;
  // 1. Received.
  if (p.channel === 'stk') {
    const req = auditRows.find((a) => a.action === 'payment.stk_requested');
    events.push({ at: p.createdAt, kind: 'stk_sent', by: req?.by ?? p.recordedBy ?? null, data: { phone: p.phone, amount: p.amount } });
    if (p.status !== 'pending' && p.status !== 'failed') events.push({ at: received, kind: 'received', by: null, data: { channel: 'stk', code: p.reference, phone: p.phone, amount: p.amount } });
  } else {
    events.push({
      at: received,
      kind: 'received',
      by: p.channel === 'manual' ? p.recordedBy : null,
      data: {
        channel: CHANNEL(p), code: p.reference, payer: p.payerName, phone: p.phone, account: p.accountRef, amount: p.amount,
        transTime: p.transTime, orgBalance: raw.OrgAccountBalance ?? null, simulated: !!raw.Simulated, source: raw.source ?? null,
      },
    });
  }
  // 2. Matched.
  const recorded = auditRows.find((a) => a.action === 'payment.recorded');
  if (p.matchedById) events.push({ at: p.matchedAt ?? received, kind: 'matched_by_user', by: p.matchedBy, data: { learner: p.studentName } });
  else if (p.studentId && p.channel === 'paybill') events.push({ at: received, kind: 'matched_auto', by: null, data: { rule: p.matchRule ?? 'admission', confidence: p.matchConfidence ?? 'high', account: p.accountRef, learner: p.studentName } });
  else if (p.studentId && p.channel === 'stk') events.push({ at: p.createdAt, kind: 'matched_stk', by: null, data: { learner: p.studentName } });
  else if (p.studentId && recorded?.data?.source === 'bank_import') events.push({ at: recorded.at, kind: 'matched_import', by: recorded.by, data: { rule: recorded.data.matchedBy, learner: p.studentName } });
  else if (p.studentId) events.push({ at: p.createdAt, kind: 'matched_manual', by: p.recordedBy, data: { learner: p.studentName } });
  else if (p.status === 'unmatched') events.push({ at: received, kind: 'not_matched', by: null, data: { account: p.accountRef } });
  // 3. Everything in the audit log.
  for (const a of auditRows) {
    if (a.action === 'payment.stk_requested' || a.action === 'payment.received' || a.action === 'payment.matched') continue;
    events.push({ at: a.at, kind: a.action.replace(/^payment\./, ''), by: a.by ?? null, data: a.data ?? {} });
  }
  // 4. Messages about this payment (receipt SMS / email) and their delivery status.
  for (const n of notes) events.push({ at: n.sentAt ?? n.createdAt, kind: 'message', by: null, data: { channel: n.channel, to: n.toName ?? n.to, status: n.status, error: n.error } });
  if (p.dismissedAt && !auditRows.some((a) => a.action === 'payment.not_ours')) events.push({ at: p.dismissedAt, kind: 'not_ours', by: p.dismissedBy, data: { reason: p.dismissReason } });
  events.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const flags = (await computeFlags(tx, [p])).get(p.id) ?? [];
  const { raw: _raw, ...payment } = p;
  return {
    payment: { ...payment, payload: Object.keys(raw).length ? raw : null },
    events,
    flags,
    receiptSent: notes.some((n) => ['sent', 'delivered', 'simulated'].includes(n.status)),
  };
}

// ───────────────────────── Lists for the bursar
async function attentionRows(tx: Tx) {
  const rows = (
    await tx.query<any>(
      `select ${TRAIL_COLS} from ${TRAIL_FROM}
       where p.status in ('confirmed','unmatched','reversed')
         and (coalesce(p.paid_at, p.created_at) > now() - interval '90 days' or p.status = 'unmatched' or p.statement_status in ('not_in_statement','amount_mismatch')
              or (p.needs_check and p.checked_at is null and p.status = 'confirmed'))
       order by coalesce(p.paid_at, p.created_at) desc limit 3000`,
    )
  ).rows;
  const flags = await computeFlags(tx, rows);
  return rows.filter((r) => flags.has(r.id)).map((r) => ({ ...r, flags: flags.get(r.id)! }));
}

export async function logDuplicateAttempt(auth: TenantAuth, reference: string, source: string) {
  await tenant(auth, async (tx) => {
    const p = (await tx.query<{ id: string }>(`select id from payments where upper(reference) = upper($1) and status <> 'reversed' order by created_at limit 1`, [reference])).rows[0];
    if (p) await audit(tx, auth, 'payment.duplicate_blocked', 'payment', p.id, { reference: reference.toUpperCase(), source });
  });
}

export const trailRoutes = new Hono<Env>();
const VIEW: Permission[] = ['finance.view', 'finance.collect', 'finance.manage'];
function staff(c: Context<Env>, ...perms: Permission[]): TenantAuth {
  const auth = requirePerm(c, ...perms);
  requireModule(auth, 'finance');
  return auth;
}

trailRoutes.get('/finance/payments/:id/trail', async (c) => {
  const auth = staff(c, ...VIEW);
  const id = zUuid.parse(c.req.param('id'));
  return c.json({ ...(await tenant(auth, (tx) => paymentTrail(tx, id))), canCheck: can(auth, 'finance.collect', 'finance.manage') });
});

/**
 * The bursar's three short lists: paid automatically (on a day), needs a learner, needs attention.
 * `view=day` is every payment received on the day.
 */
trailRoutes.get('/finance/checks', async (c) => {
  const auth = staff(c, ...VIEW);
  const q = query(c, z.object({ view: z.enum(['auto', 'learner', 'attention', 'day']).default('auto'), date: zDate.optional() }));
  const date = q.date ?? localDate();
  const r = await tenant(auth, async (tx) => {
    const onDay = `(coalesce(p.paid_at, p.created_at) at time zone $1)::date = $2::date`;
    const auto = (
      await tx.query<any>(
        `select ${TRAIL_COLS} from ${TRAIL_FROM} where ${onDay} and p.status in ('confirmed','reversed') and p.channel in ('paybill','stk') and p.matched_by is null
         order by coalesce(p.paid_at, p.created_at) desc`,
        [tzName(), date],
      )
    ).rows;
    const learnerCount = (await tx.query<{ n: number }>(`select count(*)::int as n from payments where status = 'unmatched'`)).rows[0].n;
    const attention = await attentionRows(tx);
    let rows: any[];
    if (q.view === 'attention') rows = attention;
    else if (q.view === 'learner')
      rows = (await tx.query<any>(`select ${TRAIL_COLS} from ${TRAIL_FROM} where p.status = 'unmatched' order by p.paid_at desc limit 500`)).rows;
    else if (q.view === 'day')
      rows = (
        await tx.query<any>(`select ${TRAIL_COLS} from ${TRAIL_FROM} where ${onDay} and p.status in ('confirmed','unmatched','reversed','not_ours') order by coalesce(p.paid_at, p.created_at) desc`, [tzName(), date])
      ).rows;
    else rows = auto;
    if (q.view !== 'attention') {
      const flags = await computeFlags(tx, rows);
      rows = rows.map((r) => ({ ...r, flags: flags.get(r.id) ?? [] }));
    }
    const sum = (xs: any[]) => Math.round(xs.filter((x) => x.status === 'confirmed' || x.status === 'unmatched').reduce((a, x) => a + x.amount, 0) * 100) / 100;
    return {
      date,
      view: q.view,
      rows,
      total: sum(rows),
      counts: { auto: auto.length, learner: learnerCount, attention: attention.length, unchecked: rows.filter((r) => !r.checkedAt && r.status === 'confirmed').length },
      canCheck: can(auth, 'finance.collect', 'finance.manage'),
    };
  });
  return c.json(r);
});

async function markChecked(tx: Tx, auth: TenantAuth, ids: string[]) {
  const done = (
    await tx.query<{ id: string; receipt_no: string | null; amount: number }>(
      `update payments set checked_by = $2, checked_at = now() where id = any($1::uuid[]) and checked_at is null and status in ('confirmed','reversed','not_ours')
       returning id, receipt_no, amount::float8 as amount`,
      [ids, auth.user.id],
    )
  ).rows;
  for (const p of done) await audit(tx, auth, 'payment.checked', 'payment', p.id, { receiptNo: p.receipt_no, amount: p.amount });
  return done.length;
}

trailRoutes.post('/finance/payments/:id/check', async (c) => {
  const auth = staff(c, 'finance.collect', 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      const p = (await tx.query<{ status: string; checked_at: string | null }>(`select status, checked_at from payments where id = $1`, [id])).rows[0];
      if (!p) throw new HttpError(404, 'Payment not found');
      if (p.checked_at) throw new HttpError(409, 'This payment has already been checked');
      if (!['confirmed', 'reversed', 'not_ours'].includes(p.status)) throw new HttpError(409, p.status === 'unmatched' ? 'Assign a learner (or mark it not ours) before checking it' : 'Only received payments can be checked');
      await markChecked(tx, auth, [id]);
      return paymentTrail(tx, id);
    }),
  );
});

trailRoutes.post('/finance/checks/check-all', async (c) => {
  const auth = staff(c, 'finance.collect', 'finance.manage');
  const input = await body(c, z.object({ ids: z.array(zUuid).min(1, 'Nothing to check').max(500, 'Check at most 500 at a time'), date: zDate.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const n = await markChecked(tx, auth, [...new Set(input.ids)]);
      if (n) await audit(tx, auth, 'payments.checked_bulk', 'institution', auth.institutionId, { count: n, date: input.date ?? null });
      return { checked: n };
    }),
  );
});

/** A Paybill payment that is not for this school (wrong paybill, a test): out of the queue, kept on record. */
trailRoutes.post('/finance/unmatched/:id/not-ours', async (c) => {
  const auth = staff(c, 'finance.collect', 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ reason: z.string().trim().max(300).optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const p = (await tx.query<{ status: string }>(`select status from payments where id = $1 for update`, [id])).rows[0];
      if (!p) throw new HttpError(404, 'Payment not found');
      if (p.status !== 'unmatched') throw new HttpError(409, 'Only a payment that needs a learner can be marked not ours');
      await tx.query(`update payments set status = 'not_ours', dismissed_by = $2, dismissed_at = now(), dismiss_reason = $3 where id = $1`, [id, auth.user.id, input.reason ?? null]);
      await audit(tx, auth, 'payment.not_ours', 'payment', id, { reason: input.reason ?? null });
      return { id, status: 'not_ours' };
    }),
  );
});

/** Undo "not ours": back to the needs-a-learner queue. */
trailRoutes.post('/finance/payments/:id/restore', async (c) => {
  const auth = staff(c, 'finance.collect', 'finance.manage');
  const id = zUuid.parse(c.req.param('id'));
  return c.json(
    await tenant(auth, async (tx) => {
      const r = await tx.query(`update payments set status = 'unmatched', dismissed_by = null, dismissed_at = null, dismiss_reason = null where id = $1 and status = 'not_ours' returning id`, [id]);
      if (!r.rows.length) throw new HttpError(409, 'Only a payment marked not ours can be put back');
      await audit(tx, auth, 'payment.restored', 'payment', id, {});
      return { id, status: 'unmatched' };
    }),
  );
});
