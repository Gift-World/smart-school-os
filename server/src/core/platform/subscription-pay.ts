import { randomBytes } from 'node:crypto';
import { withSystem, type Tx } from '../db/client.js';
import { HttpError } from '../lib/http.js';

/**
 * Owlbrain subscription payments: the school pays its Owlbrain plan by M-Pesa STK Push.
 *
 * Same shape as the school-fee M-Pesa driver (operations/finance/mpesa.ts), but the money goes to
 * Owlbrain, so it uses Owlbrain's own Daraja credentials (EDUOS_MPESA_CONSUMER_KEY, _CONSUMER_SECRET,
 * _SHORTCODE, _PASSKEY, _CALLBACK_URL, _CALLBACK_SECRET; EDUOS_MPESA_ENV=production for live) and
 * records into subscription_invoices / subscription_payments, never into school fee tables.
 * Without credentials a simulator completes the request after BILLING_SIM_DELAY_MS (default 4 s);
 * a phone ending in 000 simulates the customer cancelling.
 */

export const GRACE_DAYS = 14;
const DAY = 86_400_000;
const INTERNAL_SECRET = randomBytes(24).toString('hex');
const env = (k: string) => process.env[`EDUOS_MPESA_${k}`];

export function billingMpesaMode(): 'daraja' | 'simulator' {
  return env('CONSUMER_KEY') && env('CONSUMER_SECRET') && env('SHORTCODE') && env('PASSKEY') && env('CALLBACK_URL') ? 'daraja' : 'simulator';
}

function validToken(token: string) {
  const configured = env('CALLBACK_SECRET');
  return (configured && token === configured) || token === INTERNAL_SECRET;
}

/** Any Kenyan mobile format → 2547XXXXXXXX / 2541XXXXXXXX, or null. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw.replace(/[\s\-().]/g, '').replace(/^\+/, '');
  const m = /^(?:254|0)?([17]\d{8})$/.exec(d);
  return m ? `254${m[1]}` : null;
}

const docNo = async (tx: Tx, prefix: 'EDU' | 'EDR') => {
  const n = (await tx.query<{ n: number }>(`select nextval('subscription_doc_seq')::int as n`)).rows[0].n;
  return `${prefix}-${new Date().getUTCFullYear()}-${String(n).padStart(6, '0')}`;
};

// ───── Billing state (trial, grace, read-only warning)
export interface BillingState {
  state: 'ok' | 'trial' | 'due' | 'grace' | 'restricted';
  overdueSince: string | null;
  daysOverdue: number;
  graceDaysLeft: number | null;
  message: string | null;
}

export function computeBillingState(
  sub: { status: string; trialEndsAt: string | Date | null; currentPeriodEnd: string | Date | null } | undefined,
  openInvoices: { dueOn: string }[],
  now = Date.now(),
): BillingState {
  const none: BillingState = { state: 'ok', overdueSince: null, daysOverdue: 0, graceDaysLeft: null, message: null };
  if (!sub || sub.status === 'cancelled') return none;
  const t = (v: string | Date | null) => (v ? new Date(v).getTime() : null);
  const candidates: number[] = [];
  const trialEnd = t(sub.trialEndsAt);
  if (sub.status === 'trialing' && trialEnd != null && trialEnd <= now) candidates.push(trialEnd);
  const periodEnd = t(sub.currentPeriodEnd);
  if (['past_due', 'grace'].includes(sub.status) && periodEnd != null && periodEnd <= now) candidates.push(periodEnd);
  for (const i of openInvoices) {
    const due = new Date(`${i.dueOn}T23:59:59Z`).getTime();
    if (due < now) candidates.push(due);
  }
  if (!candidates.length) {
    if (sub.status === 'trialing') {
      const left = trialEnd != null ? Math.max(0, Math.ceil((trialEnd - now) / DAY)) : null;
      return { ...none, state: 'trial', graceDaysLeft: null, message: left != null ? `${left} day${left === 1 ? '' : 's'} of your free trial left.` : null };
    }
    if (openInvoices.length) return { ...none, state: 'due', message: 'Your Owlbrain invoice for this term is ready to pay.' };
    return none;
  }
  const since = Math.min(...candidates);
  const days = Math.floor((now - since) / DAY);
  const overdueSince = new Date(since).toISOString();
  if (days <= GRACE_DAYS) {
    const left = GRACE_DAYS - days;
    return { state: 'grace', overdueSince, daysOverdue: days, graceDaysLeft: left, message: `Your Owlbrain subscription payment is overdue. Everything keeps working for ${left} more day${left === 1 ? '' : 's'}; pay by M-Pesa to stay active.` };
  }
  return {
    state: 'restricted',
    overdueSince,
    daysOverdue: days,
    graceDaysLeft: 0,
    message: `Your Owlbrain subscription is ${days} days overdue. The school may be switched to read-only until it is paid. Your data and exports always stay available.`,
  };
}

export async function subscriptionRow(tx: Tx, institutionId: string) {
  return (
    await tx.query<any>(
      `select s.id, s.status, s.billing_model as "billingModel", s.trial_ends_at as "trialEndsAt", s.current_period_end as "currentPeriodEnd",
         p.id as "planId", p.code as "planCode", p.name as "planName"
       from subscriptions s join plans p on p.id = s.plan_id where s.institution_id = $1 and s.status <> 'cancelled' order by s.created_at desc limit 1`,
      [institutionId],
    )
  ).rows[0] as { id: string; status: string; billingModel: string; trialEndsAt: string | null; currentPeriodEnd: string | null; planId: string; planCode: string; planName: string } | undefined;
}

export async function openInvoices(tx: Tx, institutionId: string) {
  return (await tx.query<{ dueOn: string }>(`select due_on::text as "dueOn" from subscription_invoices where institution_id = $1 and status = 'open'`, [institutionId])).rows;
}

/** Current state, and marks the subscription past_due once a payment is overdue (system context). */
export async function syncBillingState(institutionId: string): Promise<BillingState> {
  return withSystem(async (tx) => {
    const sub = await subscriptionRow(tx, institutionId);
    const st = computeBillingState(sub, await openInvoices(tx, institutionId));
    if (sub && (st.state === 'grace' || st.state === 'restricted') && ['trialing', 'active'].includes(sub.status))
      await tx.query(`update subscriptions set status = 'past_due' where id = $1`, [sub.id]);
    return st;
  });
}

// ───── Invoices
/**
 * The invoice for the current term, created once from the plan's prices: the termly price, or
 * the per-learner price × active learners. Idempotent per subscription and term.
 */
export async function ensureTermInvoice(tx: Tx, institutionId: string, currency: string) {
  const sub = await subscriptionRow(tx, institutionId);
  if (!sub) throw new HttpError(409, 'This school has no Owlbrain subscription. Contact Owlbrain support.');
  const term = (
    await tx.query<{ name: string; year: string; starts_on: string; ends_on: string }>(
      `select p.name, y.name as year, p.starts_on::text, p.ends_on::text from academic_periods p join academic_years y on y.id = p.academic_year_id
       where p.institution_id = $1 and p.is_current limit 1`,
      [institutionId],
    )
  ).rows[0];
  const today = new Date().toISOString().slice(0, 10);
  const start = term?.starts_on ?? today;
  const end = term?.ends_on ?? new Date(Date.now() + 120 * DAY).toISOString().slice(0, 10);
  const label = term ? `${term.name} ${term.year}` : `Term from ${start}`;
  const existing = (await tx.query<{ id: string }>(`select id from subscription_invoices where subscription_id = $1 and period_start = $2`, [sub.id, start])).rows[0];
  if (existing) return { id: existing.id, created: false };

  const prices = (await tx.query<{ billing_model: string; currency: string; amount: number | null }>(`select billing_model, currency, amount::float8 as amount from plan_prices where plan_id = $1`, [sub.planId])).rows;
  const pick = (model: string) => prices.find((p) => p.billing_model === model && p.currency === currency) ?? prices.find((p) => p.billing_model === model);
  const learners = (await tx.query<{ n: number }>(`select count(*)::int as n from students where institution_id = $1 and status = 'active'`, [institutionId])).rows[0].n;
  let model = sub.billingModel;
  let price = pick(model);
  if (!price?.amount) {
    model = 'termly';
    price = pick('termly');
  }
  if (!price?.amount) {
    model = 'per_learner_term';
    price = pick('per_learner_term');
  }
  if (!price?.amount) throw new HttpError(409, `The ${sub.planName} plan is priced by quote. Owlbrain will send your invoice directly.`);
  const amount = model === 'per_learner_term' ? Math.round(price.amount * Math.max(1, learners)) : price.amount;
  // Payment is due when the trial ends, or 14 days into the term.
  const trialEnd = sub.status === 'trialing' && sub.trialEndsAt ? new Date(sub.trialEndsAt).toISOString().slice(0, 10) : null;
  const plus14 = new Date(new Date(`${start}T00:00:00Z`).getTime() + 14 * DAY).toISOString().slice(0, 10);
  const due = trialEnd ?? plus14;
  const id = (
    await tx.query<{ id: string }>(
      `insert into subscription_invoices (institution_id, subscription_id, invoice_no, plan_code, billing_model, period_label, period_start, period_end, learners, currency, amount, due_on)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [institutionId, sub.id, await docNo(tx, 'EDU'), sub.planCode, model, label, start, end, model === 'per_learner_term' ? learners : null, price.currency, amount, due],
    )
  ).rows[0].id;
  return { id, created: true };
}

// ───── STK Push
export async function startSubscriptionStk(opts: { institutionId: string; invoiceId: string; phone: string; userId: string }) {
  const phone = normalizePhone(opts.phone);
  if (!phone) throw new HttpError(422, 'Enter a Safaricom number, e.g. 0712 345 678', { phone: ['Enter a valid M-Pesa number'] });
  const pay = await withSystem(async (tx) => {
    const inv = (await tx.query<any>(`select id, invoice_no, amount::float8 as amount, status from subscription_invoices where id = $1 and institution_id = $2 for update`, [opts.invoiceId, opts.institutionId])).rows[0];
    if (!inv) throw new HttpError(404, 'Invoice not found');
    if (inv.status !== 'open') throw new HttpError(409, inv.status === 'paid' ? 'This invoice is already paid' : 'This invoice was cancelled');
    if ((await tx.query(`select 1 from subscription_payments where invoice_id = $1 and status = 'pending' and created_at > now() - interval '2 minutes'`, [inv.id])).rows.length)
      throw new HttpError(409, 'A payment request for this invoice was just sent. Check the phone, or try again in two minutes.');
    const id = (
      await tx.query<{ id: string }>(
        `insert into subscription_payments (institution_id, invoice_id, status, amount, phone, requested_by) values ($1,$2,'pending',$3,$4,$5) returning id`,
        [opts.institutionId, inv.id, inv.amount, phone, opts.userId],
      )
    ).rows[0].id;
    await tx.query(`insert into audit_log (institution_id, actor_user_id, action, entity, entity_id, data) values ($1,$2,'subscription.stk_requested','subscription_payment',$3,$4)`, [
      opts.institutionId, opts.userId, id, JSON.stringify({ invoiceNo: inv.invoice_no, amount: inv.amount, phone: phone.replace(/\d{3}(\d{3})$/, '***$1') }),
    ]);
    return { id, amount: Math.ceil(inv.amount), invoiceNo: inv.invoice_no as string };
  });

  if (billingMpesaMode() === 'simulator') {
    const checkout = `ws_CO_EDU_SIM_${randomBytes(8).toString('hex')}`;
    await withSystem((tx) => tx.query(`update subscription_payments set checkout_request_id = $2, merchant_request_id = $3 where id = $1`, [pay.id, checkout, `SIM-${randomBytes(4).toString('hex')}`]));
    const delay = Number(process.env.BILLING_SIM_DELAY_MS ?? 4000);
    if (delay > 0) {
      const t = setTimeout(() => void settleDueSubscriptionSimulation(pay.id).catch(() => {}), delay + 50);
      t.unref?.();
    }
    return { id: pay.id, status: 'pending', phone, mode: 'simulator' as const, message: `Simulated request sent to ${phone.replace(/^254/, '0')}. It completes in a few seconds.` };
  }
  await sendDaraja(pay.id, phone, pay.amount, pay.invoiceNo);
  return { id: pay.id, status: 'pending', phone, mode: 'daraja' as const, message: `Check the phone ${phone.replace(/^254/, '0')} and enter the M-Pesa PIN to pay Owlbrain.` };
}

function simReceipt() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
  return 'TE' + Array.from(randomBytes(8), (b) => chars[b % chars.length]).join('');
}

/** Serverless-safe completion of simulated requests (status polls call this). */
export async function settleDueSubscriptionSimulation(paymentId: string) {
  if (billingMpesaMode() !== 'simulator') return;
  const delay = Number(process.env.BILLING_SIM_DELAY_MS ?? 4000);
  const p = await withSystem(async (tx) =>
    (
      await tx.query<any>(
        `select checkout_request_id, merchant_request_id, amount::float8 as amount, phone from subscription_payments
         where id = $1 and status = 'pending' and checkout_request_id like 'ws_CO_EDU_SIM_%' and created_at <= now() - ($2 || ' milliseconds')::interval`,
        [paymentId, String(delay)],
      )
    ).rows[0],
  );
  if (!p) return;
  const cancelled = String(p.phone ?? '').endsWith('000');
  await handleSubscriptionCallback(INTERNAL_SECRET, {
    Body: {
      stkCallback: cancelled
        ? { MerchantRequestID: p.merchant_request_id, CheckoutRequestID: p.checkout_request_id, ResultCode: 1032, ResultDesc: 'Request cancelled by user' }
        : {
            MerchantRequestID: p.merchant_request_id,
            CheckoutRequestID: p.checkout_request_id,
            ResultCode: 0,
            ResultDesc: 'The service request is processed successfully.',
            CallbackMetadata: { Item: [{ Name: 'Amount', Value: p.amount }, { Name: 'MpesaReceiptNumber', Value: simReceipt() }, { Name: 'PhoneNumber', Value: Number(p.phone) }] },
          },
    },
  });
}

const darajaBase = () => (env('ENV') === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke');
function darajaTimestamp(d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}${p.second}`;
}

async function sendDaraja(paymentId: string, phone: string, amount: number, invoiceNo: string) {
  const secret = env('CALLBACK_SECRET');
  const fail = async (reason: string) => {
    await withSystem((tx) => tx.query(`update subscription_payments set status = 'failed', failure_reason = $2 where id = $1 and status = 'pending'`, [paymentId, reason]));
    throw new HttpError(502, `M-Pesa could not send the payment request right now (${reason}). Please try again.`);
  };
  if (!secret) return fail('EDUOS_MPESA_CALLBACK_SECRET is missing');
  try {
    const basic = Buffer.from(`${env('CONSUMER_KEY')}:${env('CONSUMER_SECRET')}`).toString('base64');
    const tok: any = await (await fetch(`${darajaBase()}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${basic}` } })).json();
    const ts = darajaTimestamp();
    const shortcode = env('SHORTCODE')!;
    const res = await fetch(`${darajaBase()}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok?.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: Buffer.from(`${shortcode}${env('PASSKEY')}${ts}`).toString('base64'),
        Timestamp: ts,
        TransactionType: 'CustomerPayBillOnline',
        Amount: amount,
        PartyA: phone,
        PartyB: shortcode,
        PhoneNumber: phone,
        CallBackURL: `${env('CALLBACK_URL')!.replace(/\/$/, '')}/${secret}`,
        AccountReference: invoiceNo.slice(0, 12),
        TransactionDesc: 'Owlbrain plan',
      }),
    });
    const data: any = await res.json().catch(() => null);
    if (!data?.CheckoutRequestID || String(data.ResponseCode) !== '0') return fail(data?.errorMessage ?? data?.ResponseDescription ?? `HTTP ${res.status}`);
    await withSystem((tx) => tx.query(`update subscription_payments set checkout_request_id = $2, merchant_request_id = $3 where id = $1`, [paymentId, data.CheckoutRequestID, data.MerchantRequestID ?? null]));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    return fail((e as Error).message);
  }
}

const FAILURES: Record<number, string> = {
  1: 'Not enough money in the M-Pesa account',
  1032: 'The request was cancelled on the phone',
  1037: 'The phone could not be reached',
  2001: 'The M-Pesa PIN entered was wrong',
  1019: 'The request expired before it was completed',
};

/**
 * STK callback for subscription payments. Idempotent. On success: receipt, invoice paid,
 * subscription active until the end of the invoiced term.
 */
export async function handleSubscriptionCallback(token: string, payload: any) {
  if (!validToken(token)) throw new HttpError(403, 'Invalid callback token');
  const cb = payload?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) throw new HttpError(400, 'Not an STK callback');
  await withSystem(async (tx) => {
    const p = (await tx.query<any>(`select id, status, institution_id, invoice_id from subscription_payments where checkout_request_id = $1 for update`, [cb.CheckoutRequestID])).rows[0];
    if (!p || p.status !== 'pending') return;
    const code = Number(cb.ResultCode);
    if (code !== 0) {
      const reason = FAILURES[code] ?? String(cb.ResultDesc ?? 'The payment was not completed');
      await tx.query(`update subscription_payments set status = 'failed', failure_reason = $2 where id = $1`, [p.id, reason]);
      return;
    }
    const items: { Name: string; Value?: unknown }[] = cb.CallbackMetadata?.Item ?? [];
    const reference = String(items.find((i) => i.Name === 'MpesaReceiptNumber')?.Value ?? '').trim() || null;
    const receiptNo = await docNo(tx, 'EDR');
    await tx.query(`update subscription_payments set status = 'confirmed', reference = $2, receipt_no = $3, paid_at = now(), failure_reason = null where id = $1`, [p.id, reference, receiptNo]);
    const inv = (await tx.query<any>(`update subscription_invoices set status = 'paid', paid_at = now() where id = $1 returning subscription_id, period_end, invoice_no`, [p.invoice_id])).rows[0];
    await tx.query(
      `update subscriptions set status = 'active', current_period_end = greatest(coalesce(current_period_end, now()), ($2::date + time '23:59')::timestamptz) where id = $1`,
      [inv.subscription_id, inv.period_end],
    );
    await tx.query(`insert into audit_log (institution_id, action, entity, entity_id, data) values ($1,'subscription.paid','subscription_payment',$2,$3)`, [
      p.institution_id, p.id, JSON.stringify({ invoiceNo: inv.invoice_no, receiptNo, reference }),
    ]);
  });
  return { ResultCode: 0, ResultDesc: 'Accepted' };
}
