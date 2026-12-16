import { Hono } from 'hono';
import { z } from 'zod';
import type { Tx } from '../../core/db/client.js';
import { audit, requireModule, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { clientIp, rateLimit } from '../../core/identity/security.js';
import { body, HttpError, isUniqueViolation, zDate, zPhone, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import { mpesaMode, normalizeMpesaPhone, settleDueSimulation } from '../finance/mpesa.js';
import { loadSchoolDaraja, schoolMpesaMode, schoolPaybill, sendSchoolStk } from '../finance/mpesa-school.js';
import { assignUnmatched, duplicateMessage } from '../finance/routes.js';
import { DEPOSIT_PAYMENT_SQL, ensurePlace, expiredOffer, fasterReady, needFaster } from './places.js';
import { inSchool, loadApp, publicSchool, settingsOf, withLocaleOf } from './store.js';

/**
 * Deposits. The money is one ordinary payments row from the day it arrives: without a learner it
 * sits in Finance under "needs a learner" ('unmatched'), so statements and reconciliation see it.
 * On enrolment that same row is given to the learner and confirmed (receipt, trail, balance), which
 * is why a deposit can never be counted twice.
 */
const accountFor = (reference: string) => reference.replace(/-/g, ''); // M-Pesa allows 12 characters: APP202700012

export interface Deposit {
  id: string;
  amount: number;
  method: string;
  channel: string;
  status: string;
  reference: string | null;
  receiptNo: string | null;
  failure: string | null;
  at: string;
  recordedBy: string | null;
}

/** Every deposit payment of one application, newest first. */
export async function depositsOf(tx: Tx, applicationId: string): Promise<Deposit[]> {
  if (!(await fasterReady(tx))) return [];
  return (
    await tx.query<Deposit>(
      `select p.id, p.amount::float8 as amount, p.method, p.channel, p.status, p.reference, p.receipt_no as "receiptNo", p.failure_reason as failure,
         coalesce(p.paid_at, p.created_at) as at, u.full_name as "recordedBy"
       from admission_applications a join payments p on p.institution_id = a.institution_id and ${DEPOSIT_PAYMENT_SQL}
       left join users u on u.id = p.recorded_by where a.id = $1 order by p.created_at desc`,
      [applicationId],
    )
  ).rows;
}

const HELD = ['unmatched', 'confirmed'];
export const heldTotal = (ds: Deposit[]) => Math.round(ds.filter((d) => HELD.includes(d.status)).reduce((n, d) => n + d.amount, 0) * 100) / 100;

/**
 * Enrolment: gives the held deposit to the new learner. A phone request still waiting for its PIN is
 * pointed at the learner too, so it becomes a normal fee payment when it completes.
 */
export async function applyDeposits(tx: Tx, auth: TenantAuth, applicationId: string, studentId: string, reference: string, sms: boolean) {
  if (!(await fasterReady(tx))) return [];
  await tx.query(`update payments p set student_id = $2 from admission_deposits d where d.payment_id = p.id and d.application_id = $1 and p.status = 'pending' and p.student_id is null`, [applicationId, studentId]);
  const out: { amount: number; receiptNo: string | null }[] = [];
  for (const d of (await depositsOf(tx, applicationId)).filter((x) => x.status === 'unmatched'))
    out.push({ amount: d.amount, receiptNo: await assignUnmatched(tx, auth, d.id, studentId, { sms, audit: { source: 'admission_deposit', application: reference } }) });
  return out;
}

/**
 * May this school's families pay from their phone? Only into the school's own M-Pesa account (or in
 * the demo, where nothing is charged): never into the platform's number, and never a pretend payment
 * at a real school.
 */
async function canPayByPhone(tx: Tx, institutionId: string, ownKeys: boolean) {
  if (ownKeys) return true;
  const demo = (await tx.query<{ is_demo: boolean }>(`select is_demo from institutions where id = $1`, [institutionId])).rows[0]?.is_demo;
  return !!demo && (await schoolMpesaMode(tx, institutionId)) === 'simulator' && mpesaMode() === 'simulator';
}
async function hasOwnKeys(institutionId: string) {
  const k = await loadSchoolDaraja(institutionId);
  return !!(k?.key && k.secret && k.passkey && k.token);
}

export const depositRoutes = new Hono<Env>();

// ───── Families: check progress with the reference and the phone number on the form
const statusByIp = rateLimit(60, 15 * 60_000);
const statusByRef = rateLimit(12, 15 * 60_000);
const payByRef = rateLimit(5, 60 * 60_000);
const payByIp = rateLimit(20, 60 * 60_000);
const pollByIp = rateLimit(400, 15 * 60_000);
const NOT_FOUND = 'We could not find that application. Check the number and the phone you used on the form.';
const SLOW_DOWN = 'Too many tries. Please wait 15 minutes, or call the school.';

const lookup = z.object({ reference: z.string().trim().toUpperCase().min(4).max(30), phone: zPhone });

async function findApp(tx: Tx, input: { reference: string; phone: string }) {
  const id = (await tx.query<{ id: string }>(`select id from admission_applications where reference = $1 and guardian_phone = $2`, [input.reference, input.phone])).rows[0]?.id;
  if (!id) throw new HttpError(404, NOT_FOUND); // the same answer for a wrong number and a wrong phone
  return loadApp(tx, id);
}

depositRoutes.post('/public/admissions/:slug/status', async (c) => {
  const s = await publicSchool(c.req.param('slug'));
  if (!statusByIp(clientIp(c))) throw new HttpError(429, SLOW_DOWN);
  const input = await withLocaleOf(s, () => body(c, lookup));
  if (!statusByRef(`${s.id}|${input.reference}`)) throw new HttpError(429, SLOW_DOWN);
  const own = await hasOwnKeys(s.id);
  const out = await inSchool(s.slug, async (tx) => {
    const a = await findApp(tx, input);
    const st = await settingsOf(tx);
    const expired = (await fasterReady(tx)) && !!(await tx.query<{ x: boolean }>(`select ${expiredOffer('$2')} as x from admission_applications a where a.id = $1`, [a.id, localDate()])).rows[0]?.x;
    const ds = await depositsOf(tx, a.id);
    const paid = heldTotal(ds);
    const due = st?.deposit_amount && ['offered', 'accepted'].includes(a.status) && !expired ? Math.max(0, st.deposit_amount - paid) : 0;
    return {
      school: { name: s.name, slug: s.slug, type: s.type, logoUrl: s.logoUrl, primaryColor: s.primaryColor, phone: s.phone },
      reference: a.reference,
      learner: a.first_name,
      level: a.level_name,
      programme: a.programme,
      intakeYear: a.intake_year,
      status: a.status,
      since: a.status_changed_at,
      interview: a.status === 'interview_scheduled' && a.interview_at ? { at: a.interview_at, location: a.interview_location } : null,
      offer: a.status === 'offered' ? { replyBy: a.offer_reply_by ?? null, expired } : null,
      deposit:
        due > 0 || paid > 0
          ? {
              due,
              paid,
              waiting: ds.some((d) => d.status === 'pending'),
              byPhone: due > 0 && (await canPayByPhone(tx, s.id, own)),
              note: st?.deposit_note ?? null,
              paybill: due > 0 ? await schoolPaybill(tx, s.id) : null,
              account: accountFor(a.reference),
            }
          : null,
    };
  });
  return c.json(out);
});

depositRoutes.post('/public/admissions/:slug/deposit', async (c) => {
  const s = await publicSchool(c.req.param('slug'));
  if (!payByIp(clientIp(c))) throw new HttpError(429, SLOW_DOWN);
  const input = await withLocaleOf(s, () => body(c, lookup.extend({ payPhone: z.string().trim().min(9, 'Enter the M-Pesa phone number').max(16) })));
  if (!payByRef(`${s.id}|${input.reference}`)) throw new HttpError(429, 'Too many payment requests for this application. Please wait an hour, or call the school.');
  const phone = normalizeMpesaPhone(input.payPhone);
  if (!phone) throw new HttpError(422, 'Enter a Safaricom number, e.g. 0712 345 678', { payPhone: ['Enter a valid M-Pesa number'] });
  const own = await hasOwnKeys(s.id);
  const pay = await inSchool(s.slug, async (tx) => {
    await needFaster(tx);
    const found = await findApp(tx, input);
    const a = await loadApp(tx, found.id, { lock: true });
    const st = await settingsOf(tx);
    if (!st?.deposit_amount || !(await canPayByPhone(tx, s.id, own))) throw new HttpError(409, 'This school does not take the deposit by phone here. Please follow the school’s payment instructions.');
    const closed = (await tx.query<{ x: boolean }>(`select ${expiredOffer('$2')} as x from admission_applications a where a.id = $1`, [a.id, localDate()])).rows[0]?.x;
    if (!['offered', 'accepted'].includes(a.status) || closed) throw new HttpError(409, 'There is no open offer to pay for right now. Please call the school.');
    const ds = await depositsOf(tx, a.id);
    const amount = Math.round(st.deposit_amount - heldTotal(ds));
    if (amount <= 0) throw new HttpError(409, 'The deposit is already paid. Thank you.');
    const waiting = (await tx.query(`select 1 from payments p join admission_deposits d on d.payment_id = p.id where d.application_id = $1 and p.status = 'pending' and p.created_at > now() - interval '2 minutes'`, [a.id])).rows.length;
    if (waiting) throw new HttpError(409, 'A payment request was just sent. Check the phone, or try again in 2 minutes.');
    const id = (
      await tx.query<{ id: string }>(
        `insert into payments (institution_id, method, channel, status, amount, phone, payer_name, account_ref, note) values ($1,'mpesa','stk','pending',$2,$3,$4,$5,$6) returning id`,
        [s.id, amount, phone, a.guardian_name, accountFor(a.reference), `Admission deposit: ${a.first_name} ${a.last_name} (${a.reference})`],
      )
    ).rows[0].id;
    await tx.query(`insert into admission_deposits (payment_id, institution_id, application_id) values ($1,$2,$3)`, [id, s.id, a.id]);
    await tx.query(`insert into audit_log (institution_id, action, entity, entity_id, data) values ($1,'payment.stk_requested','payment',$2,$3)`, [
      s.id, id, JSON.stringify({ amount, phone: phone.replace(/\d{3}(\d{3})$/, '***$1'), source: 'admission_deposit', application: a.reference }),
    ]);
    return { id, amount, account: accountFor(a.reference) };
  });
  await sendSchoolStk(s.id, { paymentId: pay.id, phone, amount: pay.amount, accountRef: pay.account, description: 'Deposit' });
  return c.json({ id: pay.id, amount: pay.amount, status: 'pending', phone: phone.replace(/^254/, '0') }, 201);
});

/** Polled while the parent enters their PIN. The random payment id is the key; only its state comes back. */
depositRoutes.get('/public/admissions/:slug/deposit/:id', async (c) => {
  if (!pollByIp(clientIp(c))) throw new HttpError(429, SLOW_DOWN);
  const id = zUuid.parse(c.req.param('id'));
  await settleDueSimulation(id);
  return c.json(
    await inSchool(c.req.param('slug'), async (tx) => {
      await needFaster(tx);
      const p = (
        await tx.query<any>(`select p.status, p.amount::float8 as amount, p.reference, p.failure_reason as reason from payments p join admission_deposits d on d.payment_id = p.id where p.id = $1`, [id])
      ).rows[0];
      if (!p) throw new HttpError(404, 'Payment not found');
      const status = p.status === 'pending' ? 'pending' : HELD.includes(p.status) ? 'paid' : 'failed';
      return { status, amount: p.amount, reference: status === 'paid' ? p.reference : null, reason: status === 'failed' ? p.reason : null };
    }),
  );
});

// ───── Staff: record a deposit received at the office or the bank
depositRoutes.post('/admissions/applications/:id/deposit', async (c) => {
  const auth = requirePerm(c, 'admissions.manage');
  requireModule(auth, 'finance');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z
      .object({
        amount: z.coerce.number({ invalid_type_error: 'Enter an amount' }).min(1, 'Enter the amount').max(1_000_000, 'That amount looks too large').transform((n) => Math.round(n * 100) / 100),
        method: z.enum(['cash', 'mpesa', 'bank', 'cheque']),
        reference: z.string().trim().max(40).optional().transform((v) => v?.replace(/\s+/g, '').toUpperCase() || null),
        paidOn: zDate.optional(),
        overPlaces: z.boolean().default(false),
      })
      .superRefine((v, ctx) => {
        if (v.method !== 'cash' && !v.reference) ctx.addIssue({ code: 'custom', path: ['reference'], message: 'Enter the payment code or slip number' });
        if (v.method === 'mpesa' && v.reference && !/^[A-Z0-9]{8,12}$/.test(v.reference)) ctx.addIssue({ code: 'custom', path: ['reference'], message: 'M-Pesa codes look like TLK4H2J9QX' });
      }),
  );
  const today = localDate();
  if (input.paidOn && input.paidOn > today) throw new HttpError(422, 'The payment date cannot be in the future', { paidOn: ['In the future'] });
  try {
    const out = await tenant(auth, async (tx) => {
      await needFaster(tx);
      const a = await loadApp(tx, id, { lock: true });
      if (!['offered', 'accepted'].includes(a.status)) throw new HttpError(409, a.status === 'enrolled' ? 'Already enrolled: record this as a fee payment in Finance' : 'Make an offer first, then record the deposit');
      if (input.reference) {
        const dup = await duplicateMessage(tx, input.reference);
        if (dup) throw new HttpError(409, dup, { reference: ['Already recorded'] });
      }
      await ensurePlace(tx, auth, a as any, input.overPlaces); // a late deposit takes the place again
      const paidAt = input.paidOn && input.paidOn !== today ? input.paidOn : null;
      const payId = (
        await tx.query<{ id: string }>(
          `insert into payments (institution_id, method, channel, status, amount, reference, payer_name, account_ref, note, recorded_by, paid_at)
           values ($1,$2,'manual','unmatched',$3,$4,$5,$6,$7,$8, case when $9::text is null then now() else ($9 || ' 12:00')::timestamp at time zone (select timezone from institutions where id = $1) end) returning id`,
          [auth.institutionId, input.method, input.amount, input.reference, a.guardian_name, accountFor(a.reference), `Admission deposit: ${a.first_name} ${a.last_name} (${a.reference})`, auth.user.id, paidAt],
        )
      ).rows[0].id;
      await tx.query(`insert into admission_deposits (payment_id, institution_id, application_id, created_by) values ($1,$2,$3,$4)`, [payId, auth.institutionId, id, auth.user.id]);
      await audit(tx, auth, 'payment.received', 'payment', payId, { channel: 'manual', method: input.method, reference: input.reference, amount: input.amount, source: 'admission_deposit', application: a.reference });
      await tx.query(`insert into admission_events (institution_id, application_id, kind, body, author_user_id) values ($1,$2,'offer',$3,$4)`, [
        auth.institutionId, id, `Deposit of KSh ${input.amount.toLocaleString('en-KE')} recorded (${input.method === 'mpesa' ? 'M-Pesa' : input.method}${input.reference ? ` ${input.reference}` : ''})`, auth.user.id,
      ]);
      return { id: payId };
    });
    return c.json(out, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, `${input.reference} is already recorded. Nothing was saved twice.`, { reference: ['Already recorded'] });
    throw e;
  }
});
