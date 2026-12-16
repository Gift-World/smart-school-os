import type { Tx } from '../../core/db/client.js';
import { queueMessage, smsMoney } from '../../core/messaging/outbox.js';
import { SMS, languageOf } from '../../core/messaging/lang.js';
import { localDate, tz } from '../../core/lib/time.js';

/**
 * Finance ledger helpers shared by the routes, the M-Pesa driver and the seed.
 * Balance = open invoices − confirmed payments + refunds paid out. Nothing else moves a balance.
 * A reversed payment keeps its row with status 'reversed', so it simply stops counting.
 */

/** Paybill number shown on reminders, when configured. */
export const paybillNumber = () => process.env.MPESA_PAYBILL || process.env.MPESA_SHORTCODE || null;

/** CTE `bal(student_id, billed, paid, balance)` over every learner in the tenant. */
export const BAL_CTE = `bal as (
  select s.id as student_id, coalesce(i.billed, 0)::float8 as billed, coalesce(p.paid, 0)::float8 as paid,
         (coalesce(i.billed, 0) - coalesce(p.paid, 0) + coalesce(r.refunded, 0))::float8 as balance
  from students s
  left join (select student_id, sum(amount) as billed from invoices where status = 'open' group by student_id) i on i.student_id = s.id
  left join (select student_id, sum(amount) as paid from payments where status = 'confirmed' and student_id is not null group by student_id) p on p.student_id = s.id
  left join (select student_id, sum(amount) as refunded from finance_refunds group by student_id) r on r.student_id = s.id
)`;

export const formatDocNo = (prefix: 'INV' | 'RCT' | 'REV' | 'RFD', year: number | string, n: number) => `${prefix}-${year}-${String(n).padStart(5, '0')}`;

/** Reserves `count` consecutive document numbers and returns the first. */
export async function reserveNumbers(tx: Tx, institutionId: string, kind: 'invoice' | 'receipt' | 'reversal' | 'refund', year: number, count = 1): Promise<number> {
  const r = await tx.query<{ last: number }>(
    `insert into finance_counters (institution_id, kind, year, last) values ($1,$2,$3,$4)
     on conflict (institution_id, kind, year) do update set last = finance_counters.last + excluded.last returning last`,
    [institutionId, kind, year, count],
  );
  return Number(r.rows[0].last) - count + 1;
}

export async function nextReceiptNo(tx: Tx, institutionId: string) {
  const year = Number(localDate().slice(0, 4));
  return formatDocNo('RCT', year, await reserveNumbers(tx, institutionId, 'receipt', year));
}

/** Reserves the next REV-/RFD- document number. */
export async function nextDocNo(tx: Tx, institutionId: string, kind: 'reversal' | 'refund') {
  const year = Number(localDate().slice(0, 4));
  return formatDocNo(kind === 'reversal' ? 'REV' : 'RFD', year, await reserveNumbers(tx, institutionId, kind, year));
}

export async function studentBalance(tx: Tx, studentId: string) {
  const r = (
    await tx.query<{ billed: number; paid: number; refunded: number }>(
      `select coalesce((select sum(amount) from invoices where student_id = $1 and status = 'open'), 0)::float8 as billed,
              coalesce((select sum(amount) from payments where student_id = $1 and status = 'confirmed'), 0)::float8 as paid,
              coalesce((select sum(amount) from finance_refunds where student_id = $1), 0)::float8 as refunded`,
      [studentId],
    )
  ).rows[0];
  return { billed: r.billed, paid: r.paid, refunded: r.refunded, balance: Math.round((r.billed - r.paid + r.refunded) * 100) / 100 };
}

export interface StatementRow {
  date: string;
  kind: 'invoice' | 'payment' | 'reversal' | 'refund';
  /** For a payment that was later reversed. */
  reversed?: boolean;
  id: string;
  ref: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

/**
 * Invoices, payments (including ones later reversed), reversal entries and refunds in date
 * order with a running balance. A reversed payment appears twice: once as the credit it was,
 * once as the reversal that cancels it, so the trail stays complete.
 */
export async function statement(tx: Tx, studentId: string): Promise<StatementRow[]> {
  const rows = (
    await tx.query<any>(
      `select * from (
         select issued_on::text as date, created_at as ts, 'invoice' as kind, id, invoice_no as ref, description, amount::float8 as debit, 0::float8 as credit
           from invoices where student_id = $1 and status = 'open'
         union all
         select (paid_at at time zone $2)::date::text as date, paid_at as ts, 'payment' as kind, id, coalesce(receipt_no, reference, '') as ref,
           case method when 'mpesa' then 'M-Pesa payment' when 'bank' then 'Bank payment' when 'cheque' then 'Cheque payment' else 'Cash payment' end
             || coalesce(' · ' || reference, '') as description,
           0::float8 as debit, amount::float8 as credit
           from payments where student_id = $1 and status in ('confirmed','reversed')
         union all
         select (r.decided_at at time zone $2)::date::text as date, r.decided_at as ts, 'reversal' as kind, r.id, coalesce(r.reversal_no, '') as ref,
           'Reversal of ' || coalesce(p.receipt_no, 'payment') || ' · ' || case r.reason_code when 'bounced_cheque' then 'Bounced cheque' when 'wrong_learner' then 'Paid to the wrong learner'
             when 'duplicate' then 'Duplicate payment' when 'data_entry' then 'Recording error' else 'Other' end as description,
           p.amount::float8 as debit, 0::float8 as credit
           from payment_reversals r join payments p on p.id = r.payment_id where p.student_id = $1 and r.status = 'approved'
         union all
         select (refunded_at at time zone $2)::date::text as date, refunded_at as ts, 'refund' as kind, id, refund_no as ref,
           'Refund of credit · ' || case method when 'mpesa' then 'M-Pesa' when 'bank' then 'Bank' when 'cheque' then 'Cheque' else 'Cash' end || coalesce(' · ' || reference, '') as description,
           amount::float8 as debit, 0::float8 as credit
           from finance_refunds where student_id = $1
       ) x order by date, case kind when 'payment' then 0 when 'invoice' then 1 when 'reversal' then 2 else 3 end, ts`,
      [studentId, tzName()],
    )
  ).rows;
  const reversed = new Set(
    (await tx.query<{ id: string }>(`select id from payments where student_id = $1 and status = 'reversed'`, [studentId])).rows.map((r) => r.id),
  );
  let bal = 0;
  return rows.map((r) => {
    bal += r.debit - r.credit;
    return {
      date: r.date, kind: r.kind, id: r.id, ref: r.ref, description: r.description, debit: r.debit, credit: r.credit, balance: Math.round(bal * 100) / 100,
      ...(r.kind === 'payment' && reversed.has(r.id) ? { reversed: true } : {}),
    };
  });
}

export const tzName = () => tz() || 'Africa/Nairobi';

export interface GuardianContact {
  guardianId: string;
  name: string;
  phone: string;
  userId: string | null;
  smsOk: boolean;
}

/** The learner's primary guardian and whether their latest SMS consent is granted. */
export async function primaryGuardian(tx: Tx, studentId: string): Promise<GuardianContact | null> {
  const g = (
    await tx.query<any>(
      `select g.id, g.full_name, g.phone, g.user_id,
         coalesce((select c.granted from consents c where c.student_id = sg.student_id and c.guardian_id = g.id and c.purpose = 'sms_notifications'
                   order by c.recorded_at desc limit 1), false) as sms_ok
       from student_guardians sg join guardians g on g.id = sg.guardian_id
       where sg.student_id = $1 order by sg.is_primary desc, g.created_at limit 1`,
      [studentId],
    )
  ).rows[0];
  return g ? { guardianId: g.id, name: g.full_name, phone: g.phone, userId: g.user_id, smsOk: !!g.sms_ok } : null;
}

const firstName = (full: string) => full.split(' ')[0] ?? full;

/**
 * Marks a payment confirmed, issues a receipt number and SMSes the primary guardian
 * (if they consented). Safe to call on an already-confirmed payment (no-op).
 */
export async function confirmPayment(
  tx: Tx,
  institutionId: string,
  paymentId: string,
  opts: { reference?: string | null; amount?: number; createdBy: string | null; sms?: boolean },
): Promise<{ receiptNo: string | null; duplicateOf?: string }> {
  const p = (await tx.query<any>(`select id, status, student_id, receipt_no from payments where id = $1 for update`, [paymentId])).rows[0];
  if (!p) return { receiptNo: null };
  if (p.status === 'confirmed') return { receiptNo: p.receipt_no };
  if (opts.reference) {
    const dup = (await tx.query<{ id: string; receipt_no: string | null }>(`select id, receipt_no from payments where institution_id = $1 and upper(reference) = upper($2) and id <> $3 and status <> 'reversed'`, [institutionId, opts.reference, paymentId])).rows[0];
    if (dup) {
      await tx.query(`insert into audit_log (institution_id, actor_user_id, action, entity, entity_id, data) values ($1,$2,'payment.duplicate_blocked','payment',$3,$4)`, [
        institutionId, opts.createdBy, dup.id, JSON.stringify({ reference: opts.reference, attemptId: paymentId, source: 'stk' }),
      ]);
      await tx.query(`update payments set status = 'failed', failure_reason = $2 where id = $1`, [paymentId, `This M-Pesa transaction (${opts.reference}) is already recorded${dup.receipt_no ? ` as ${dup.receipt_no}` : ''}`]);
      return { receiptNo: null, duplicateOf: dup.receipt_no ?? undefined };
    }
  }
  const receiptNo = await nextReceiptNo(tx, institutionId);
  await tx.query(
    `update payments set status = 'confirmed', receipt_no = $2, reference = coalesce($3, reference), amount = coalesce($4, amount),
       paid_at = coalesce(paid_at, now()), failure_reason = null where id = $1`,
    [paymentId, receiptNo, opts.reference ?? null, opts.amount ?? null],
  );
  await tx.query(`insert into audit_log (institution_id, actor_user_id, action, entity, entity_id, data) values ($1,$2,'payment.confirmed','payment',$3,$4)`, [
    institutionId, opts.createdBy, paymentId, JSON.stringify({ receiptNo, reference: opts.reference ?? null }),
  ]);
  if (opts.sms !== false) await sendReceiptSms(tx, institutionId, paymentId, opts.createdBy);
  return { receiptNo };
}

/**
 * M-Pesa money for someone who is not a learner yet (a deposit that holds an admission place). It is
 * kept 'unmatched', like a paybill payment with no learner, until enrolment gives it to the learner.
 */
export async function receiveWithoutLearner(tx: Tx, institutionId: string, paymentId: string, opts: { reference: string | null; amount?: number }) {
  if (opts.reference) {
    // The paybill alert for the same transaction may arrive first; that row then holds the money.
    const dup = (await tx.query<{ id: string }>(`select id from payments where institution_id = $1 and upper(reference) = upper($2) and id <> $3 and status <> 'reversed'`, [institutionId, opts.reference, paymentId])).rows[0];
    if (dup) {
      await tx.query(`insert into audit_log (institution_id, action, entity, entity_id, data) values ($1,'payment.duplicate_blocked','payment',$2,$3)`, [
        institutionId, dup.id, JSON.stringify({ reference: opts.reference, attemptId: paymentId, source: 'stk' }),
      ]);
      await tx.query(`update payments set status = 'failed', failure_reason = $2 where id = $1`, [paymentId, `This M-Pesa transaction (${opts.reference}) is already recorded`]);
      return;
    }
  }
  await tx.query(`update payments set status = 'unmatched', reference = coalesce($2, reference), amount = coalesce($3, amount), paid_at = coalesce(paid_at, now()), failure_reason = null where id = $1`, [
    paymentId, opts.reference, opts.amount ?? null,
  ]);
  await tx.query(`insert into audit_log (institution_id, action, entity, entity_id, data) values ($1,'payment.received','payment',$2,$3)`, [
    institutionId, paymentId, JSON.stringify({ channel: 'stk', reference: opts.reference, matched: false }),
  ]);
}

/** Payment confirmation SMS to the primary guardian. Returns false when skipped. */
export async function sendReceiptSms(tx: Tx, institutionId: string, paymentId: string, createdBy: string | null): Promise<boolean> {
  const p = (
    await tx.query<any>(
      `select p.amount::float8 as amount, p.receipt_no, p.student_id, s.first_name, s.last_name, s.admission_no, i.name as school, i.currency
       from payments p join students s on s.id = p.student_id join institutions i on i.id = p.institution_id where p.id = $1`,
      [paymentId],
    )
  ).rows[0];
  if (!p) return false;
  const g = await primaryGuardian(tx, p.student_id);
  if (!g || !g.smsOk || !g.phone) return false;
  const { balance } = await studentBalance(tx, p.student_id);
  const lang = await languageOf(tx, g.userId);
  await queueMessage(tx, {
    institutionId,
    to: g.phone,
    toName: g.name,
    toUserId: g.userId,
    template: 'fees.receipt',
    body: SMS.receipt(lang, {
      guardian: firstName(g.name),
      amount: smsMoney(p.amount, p.currency),
      learner: `${p.first_name} ${p.last_name}`,
      admissionNo: p.admission_no,
      receiptNo: p.receipt_no,
      balance,
      balanceText: smsMoney(Math.abs(balance), p.currency),
      school: p.school,
    }),
    entity: 'payment',
    entityId: paymentId,
    createdBy,
  });
  return true;
}
