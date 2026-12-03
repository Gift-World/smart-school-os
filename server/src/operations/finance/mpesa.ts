import { randomBytes } from 'node:crypto';
import { withSystem, type Tx } from '../../core/db/client.js';
import { HttpError } from '../../core/lib/http.js';
import { confirmPayment } from './ledger.js';

/**
 * M-Pesa (Safaricom Daraja) driver.
 *
 * Live mode: when MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_SHORTCODE, MPESA_PASSKEY and
 * MPESA_CALLBACK_URL are all set, STK Push requests go to Daraja (sandbox unless
 * MPESA_ENV=production). Safaricom calls back on `${MPESA_CALLBACK_URL}/${MPESA_CALLBACK_SECRET}`,
 * so MPESA_CALLBACK_URL is the public base, e.g. https://school.example/api/finance/mpesa/callback.
 *
 * Simulator: otherwise a pending payment is created and, after MPESA_SIM_DELAY_MS (default 4 s),
 * completed through the very same callback handler with an internal secret. A phone number
 * ending in 000 simulates the customer cancelling the request.
 */

const INTERNAL_SECRET = randomBytes(24).toString('hex');

export function mpesaMode(): 'daraja' | 'simulator' {
  const e = process.env;
  return e.MPESA_CONSUMER_KEY && e.MPESA_CONSUMER_SECRET && e.MPESA_SHORTCODE && e.MPESA_PASSKEY && e.MPESA_CALLBACK_URL ? 'daraja' : 'simulator';
}

/** Secrets accepted on the public callback routes. */
export function isValidCallbackToken(token: string) {
  const configured = process.env.MPESA_CALLBACK_SECRET;
  if (configured && token === configured) return true;
  return token === INTERNAL_SECRET;
}

/** Any Kenyan mobile format → 2547XXXXXXXX / 2541XXXXXXXX, or null. */
export function normalizeMpesaPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const d = raw.replace(/[\s\-().]/g, '').replace(/^\+/, '');
  let national: string | null = null;
  if (/^254[17]\d{8}$/.test(d)) national = d.slice(3);
  else if (/^0[17]\d{8}$/.test(d)) national = d.slice(1);
  else if (/^[17]\d{8}$/.test(d)) national = d;
  return national ? `254${national}` : null;
}

const baseUrl = () => (process.env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke');

/** YYYYMMDDHHmmss in Nairobi time, as Daraja expects. */
function darajaTimestamp(d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}${p.second}`;
}

let tokenCache: { token: string; expires: number } | null = null;
async function darajaToken(): Promise<string> {
  if (tokenCache && tokenCache.expires > Date.now() + 30_000) return tokenCache.token;
  const auth = Buffer.from(`${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`).toString('base64');
  const res = await fetch(`${baseUrl()}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${auth}` } });
  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data?.access_token) throw new Error(`Daraja auth failed (HTTP ${res.status})`);
  tokenCache = { token: data.access_token, expires: Date.now() + Number(data.expires_in ?? 3599) * 1000 };
  return tokenCache.token;
}

export interface StkRequest {
  paymentId: string;
  phone: string; // 2547XXXXXXXX
  amount: number;
  accountRef: string;
  description: string;
}

/**
 * Sends the STK Push (or schedules the simulated one). Call after the pending payment row has
 * been committed. Returns the CheckoutRequestID, already stored on the payment.
 */
export async function sendStkPush(req: StkRequest): Promise<{ checkoutRequestId: string; customerMessage: string }> {
  if (mpesaMode() === 'simulator') {
    const checkoutRequestId = `ws_CO_SIM_${randomBytes(8).toString('hex')}`;
    const merchantRequestId = `SIM-${randomBytes(4).toString('hex')}`;
    await withSystem((tx) => tx.query(`update payments set checkout_request_id = $2, merchant_request_id = $3 where id = $1`, [req.paymentId, checkoutRequestId, merchantRequestId]));
    const delay = Number(process.env.MPESA_SIM_DELAY_MS ?? 4000);
    const t = setTimeout(() => {
      const cancelled = req.phone.endsWith('000');
      const body = {
        Body: {
          stkCallback: cancelled
            ? { MerchantRequestID: merchantRequestId, CheckoutRequestID: checkoutRequestId, ResultCode: 1032, ResultDesc: 'Request cancelled by user' }
            : {
                MerchantRequestID: merchantRequestId,
                CheckoutRequestID: checkoutRequestId,
                ResultCode: 0,
                ResultDesc: 'The service request is processed successfully.',
                CallbackMetadata: {
                  Item: [
                    { Name: 'Amount', Value: req.amount },
                    { Name: 'MpesaReceiptNumber', Value: simReceipt() },
                    { Name: 'TransactionDate', Value: Number(darajaTimestamp()) },
                    { Name: 'PhoneNumber', Value: Number(req.phone) },
                  ],
                },
              },
        },
      };
      handleStkCallback(INTERNAL_SECRET, body).catch((e) => console.error('[mpesa] simulated callback failed', (e as Error).message));
    }, delay);
    t.unref?.();
    return { checkoutRequestId, customerMessage: 'Simulated request sent. It will complete in a few seconds.' };
  }
  return sendRealStkPush(req);
}

/**
 * Serverless hosts (Vercel) freeze a function once it has replied, so the simulator's timer may
 * never fire. Status polls call this: a simulated request that is due completes here instead,
 * through the same idempotent callback handler.
 */
export async function settleDueSimulation(paymentId: string): Promise<void> {
  if (mpesaMode() !== 'simulator') return;
  const delay = Number(process.env.MPESA_SIM_DELAY_MS ?? 4000);
  const p = await withSystem(async (tx) =>
    (
      await tx.query<any>(
        `select checkout_request_id, merchant_request_id, amount::float8 as amount, phone from payments
         where id = $1 and status = 'pending' and checkout_request_id like 'ws_CO_SIM_%' and created_at < now() - ($2 || ' milliseconds')::interval`,
        [paymentId, String(delay)],
      )
    ).rows[0],
  );
  if (!p) return;
  const phone = String(p.phone ?? '');
  const body = {
    Body: {
      stkCallback: phone.endsWith('000')
        ? { MerchantRequestID: p.merchant_request_id, CheckoutRequestID: p.checkout_request_id, ResultCode: 1032, ResultDesc: 'Request cancelled by user' }
        : {
            MerchantRequestID: p.merchant_request_id,
            CheckoutRequestID: p.checkout_request_id,
            ResultCode: 0,
            ResultDesc: 'The service request is processed successfully.',
            CallbackMetadata: {
              Item: [
                { Name: 'Amount', Value: p.amount },
                { Name: 'MpesaReceiptNumber', Value: simReceipt() },
                { Name: 'TransactionDate', Value: Number(darajaTimestamp()) },
                { Name: 'PhoneNumber', Value: Number(phone) },
              ],
            },
          },
    },
  };
  await handleStkCallback(INTERNAL_SECRET, body).catch((e) => console.error('[mpesa] simulated settle failed', (e as Error).message));
}

/** Live Daraja STK Push (used when all MPESA_* settings are present). */
async function sendRealStkPush(req: StkRequest): Promise<{ checkoutRequestId: string; customerMessage: string }> {
  const shortcode = process.env.MPESA_SHORTCODE!;
  const secret = process.env.MPESA_CALLBACK_SECRET;
  if (!secret) throw new HttpError(503, 'M-Pesa is not fully configured (MPESA_CALLBACK_SECRET is missing). Ask your administrator.');
  const timestamp = darajaTimestamp();
  const password = Buffer.from(`${shortcode}${process.env.MPESA_PASSKEY}${timestamp}`).toString('base64');
  let data: any = null;
  let status = 0;
  try {
    const res = await fetch(`${baseUrl()}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await darajaToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline',
        Amount: Math.round(req.amount),
        PartyA: req.phone,
        PartyB: shortcode,
        PhoneNumber: req.phone,
        CallBackURL: `${process.env.MPESA_CALLBACK_URL!.replace(/\/$/, '')}/${secret}`,
        AccountReference: req.accountRef.slice(0, 12),
        TransactionDesc: req.description.slice(0, 13),
      }),
    });
    status = res.status;
    data = await res.json().catch(() => null);
  } catch (e) {
    data = { errorMessage: (e as Error).message };
  }
  if (!data?.CheckoutRequestID || String(data.ResponseCode) !== '0') {
    const reason = data?.errorMessage ?? data?.ResponseDescription ?? `HTTP ${status}`;
    await withSystem((tx) => tx.query(`update payments set status = 'failed', failure_reason = $2 where id = $1 and status = 'pending'`, [req.paymentId, `M-Pesa did not accept the request: ${reason}`]));
    throw new HttpError(502, `M-Pesa could not send the payment request right now (${reason}). Please try again.`);
  }
  await withSystem((tx) => tx.query(`update payments set checkout_request_id = $2, merchant_request_id = $3 where id = $1`, [req.paymentId, data.CheckoutRequestID, data.MerchantRequestID ?? null]));
  return { checkoutRequestId: data.CheckoutRequestID, customerMessage: data.CustomerMessage ?? 'Request sent' };
}

function simReceipt() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789';
  return 'TL' + Array.from(randomBytes(8), (b) => chars[b % chars.length]).join('');
}

const FRIENDLY_FAILURES: Record<number, string> = {
  1: 'Not enough money in the M-Pesa account',
  1032: 'The request was cancelled on the phone',
  1037: 'The phone could not be reached (it may be off or out of network)',
  2001: 'The M-Pesa PIN entered was wrong',
  1019: 'The request expired before it was completed',
  1001: 'Another M-Pesa transaction was in progress on this phone',
};

/**
 * Daraja STK callback. Idempotent: callbacks for payments that are no longer pending are
 * acknowledged and ignored. Returns the body Safaricom expects.
 */
export async function handleStkCallback(token: string, payload: any): Promise<{ ResultCode: number; ResultDesc: string }> {
  if (!isValidCallbackToken(token)) throw new HttpError(403, 'Invalid callback token');
  const cb = payload?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) throw new HttpError(400, 'Not an STK callback');
  await withSystem(async (tx) => {
    const p = (await tx.query<{ id: string; status: string; institution_id: string }>(`select id, status, institution_id from payments where checkout_request_id = $1 for update`, [cb.CheckoutRequestID])).rows[0];
    if (!p || p.status !== 'pending') return;
    const code = Number(cb.ResultCode);
    if (code === 0) {
      const items: { Name: string; Value?: unknown }[] = cb.CallbackMetadata?.Item ?? [];
      const get = (n: string) => items.find((i) => i.Name === n)?.Value;
      const receipt = String(get('MpesaReceiptNumber') ?? '').trim() || null;
      const amount = Number(get('Amount'));
      await confirmPayment(tx, p.institution_id, p.id, { reference: receipt, amount: Number.isFinite(amount) && amount > 0 ? amount : undefined, createdBy: null });
    } else {
      const reason = FRIENDLY_FAILURES[code] ?? String(cb.ResultDesc ?? 'The payment was not completed');
      await tx.query(`update payments set status = 'failed', failure_reason = $2 where id = $1`, [p.id, reason]);
      await tx.query(`insert into audit_log (institution_id, action, entity, entity_id, data) values ($1,'payment.mpesa_failed','payment',$2,$3)`, [p.institution_id, p.id, JSON.stringify({ code, reason })]);
    }
  });
  return { ResultCode: 0, ResultDesc: 'Accepted' };
}

/**
 * Paybill (C2B) confirmation. The BillRefNumber is matched to an admission number; anything
 * that does not match lands in the unmatched queue for finance staff to assign.
 */
export async function handleC2bConfirmation(token: string, institutionId: string, payload: any) {
  if (!isValidCallbackToken(token)) throw new HttpError(403, 'Invalid callback token');
  const ref = String(payload?.TransID ?? '').trim();
  const amount = Number(payload?.TransAmount);
  if (!ref || !(amount > 0)) throw new HttpError(400, 'Not a C2B confirmation');
  await withSystem((tx) => recordPaybill(tx, institutionId, {
    reference: ref,
    amount,
    accountRef: String(payload?.BillRefNumber ?? '').trim(),
    phone: payload?.MSISDN ? String(payload.MSISDN) : null,
    payerName: [payload?.FirstName, payload?.MiddleName, payload?.LastName].filter(Boolean).join(' ') || null,
  }));
  return { ResultCode: 0, ResultDesc: 'Accepted' };
}

export async function recordPaybill(tx: Tx, institutionId: string, p: { reference: string; amount: number; accountRef: string; phone: string | null; payerName: string | null }) {
  const dup = (await tx.query(`select 1 from payments where institution_id = $1 and upper(reference) = upper($2)`, [institutionId, p.reference])).rows.length;
  if (dup) return { duplicate: true as const };
  const acc = p.accountRef.replace(/\s/g, '');
  const student = acc
    ? (await tx.query<{ id: string }>(`select id from students where institution_id = $1 and upper(admission_no) = upper($2) and status = 'active'`, [institutionId, acc])).rows[0]
    : undefined;
  const id = (
    await tx.query<{ id: string }>(
      `insert into payments (institution_id, student_id, method, channel, status, amount, reference, phone, payer_name, account_ref, paid_at)
       values ($1,$2,'mpesa','paybill',$3,$4,$5,$6,$7,$8, now()) returning id`,
      [institutionId, student?.id ?? null, student ? 'pending' : 'unmatched', p.amount, p.reference, normalizeMpesaPhone(p.phone) ?? p.phone, p.payerName, p.accountRef || null],
    )
  ).rows[0].id;
  if (student) await confirmPayment(tx, institutionId, id, { createdBy: null });
  return { id, matched: !!student };
}
