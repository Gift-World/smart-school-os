import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { withSystem, withTenant, type Tx } from '../../core/db/client.js';
import { body, HttpError } from '../../core/lib/http.js';
import { audit, can, requireModule, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import type { Permission } from '../../core/authz/permissions.js';
import { darajaTimestamp, mpesaMode, processStkCallback, recordPaybill, sendStkPush, simReceipt, type StkRequest } from './mpesa.js';
import { paybillNumber } from './ledger.js';
import { admissionCandidates, loadDirectory, nameKey, type Directory } from './bank-import.js';

/**
 * Per-school M-Pesa (Safaricom Daraja).
 *
 * Every school has its own paybill or till, so each keeps its own Daraja app in mpesa_settings:
 * shortcode, consumer key and secret, and the STK passkey (encrypted with AES-256-GCM before they
 * reach the database; only the last 4 characters are ever shown again). Safaricom calls back on
 * URLs that carry a per-school random token:
 *   POST /api/finance/c2b/<token>/confirmation   Paybill / till payment (C2B v2 confirmation)
 *   POST /api/finance/c2b/<token>/validation     C2B validation (accepts by default)
 *   POST /api/finance/c2b/<token>/stk            STK push ("Pay now") result
 * The paths avoid the words Daraja refuses in registered URLs (M-Pesa, Safaricom, SQL…).
 *
 * A school without settings keeps using the platform's MPESA_* environment, or the simulator.
 */

// ───────────────────────── Secrets at rest
let warnedKey = false;
function encryptionKey(): Buffer {
  const raw = (process.env.MPESA_ENCRYPTION_KEY ?? '').trim();
  if (raw) {
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length === 32 && /^[A-Za-z0-9+/_-]+=*$/.test(raw)) return b64;
    return createHash('sha256').update(raw).digest();
  }
  // Fallback: derived from a server secret that already exists. Set MPESA_ENCRYPTION_KEY in
  // production so rotating the database password never makes the stored keys unreadable.
  const base = process.env.MPESA_CALLBACK_SECRET || process.env.DATABASE_URL || 'owlbrain-local-development-only';
  if (!warnedKey && process.env.NODE_ENV === 'production') {
    warnedKey = true;
    console.warn('[mpesa] MPESA_ENCRYPTION_KEY is not set: school M-Pesa keys are encrypted with a key derived from another server secret.');
  }
  return Buffer.from(hkdfSync('sha256', base, 'owlbrain.mpesa', 'mpesa-settings-v1', 32));
}

/** AES-256-GCM: `v1.<iv>.<tag>.<ciphertext>` (base64url). */
export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${ct.toString('base64url')}`;
}

export function openSecret(sealed: string | null | undefined): string | null {
  if (!sealed) return null;
  const [v, iv, tag, ct] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || ct === undefined) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

// ───────────────────────── URLs
/** Public base address Safaricom can reach (MPESA_PUBLIC_URL, APP_URL, the Vercel URL, else the one saved at registration). */
export function publicBase(fallback?: string | null): string | null {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '';
  const v = process.env.MPESA_PUBLIC_URL || process.env.APP_URL || vercel || fallback || '';
  return v ? v.replace(/\/$/, '') : null;
}

export function schoolUrls(base: string, token: string) {
  const root = `${base}/api/finance/c2b/${token}`;
  return { confirmation: `${root}/confirmation`, validation: `${root}/validation`, stk: `${root}/stk` };
}

const darajaHost = (env: string) => (env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke');

// ───────────────────────── Settings
interface SettingsRow {
  institution_id: string;
  shortcode: string | null;
  shortcode_type: 'paybill' | 'till';
  store_number: string | null;
  environment: 'sandbox' | 'production';
  consumer_key_enc: string | null;
  consumer_key_last4: string | null;
  consumer_secret_enc: string | null;
  consumer_secret_last4: string | null;
  passkey_enc: string | null;
  passkey_last4: string | null;
  account_rule: 'admission' | 'admission_or_name';
  reject_unknown_accounts: boolean;
  whole_amounts: boolean;
  callback_token_hash: string | null;
  callback_token_enc: string | null;
  callback_base: string | null;
  tested_at: string | null;
  test_ok: boolean | null;
  test_message: string | null;
  registered_at: string | null;
  registered_by: string | null;
  register_message: string | null;
  updated_at: string | null;
}

async function settingsRow(tx: Tx, institutionId: string): Promise<SettingsRow | null> {
  return (await tx.query<SettingsRow>(`select * from mpesa_settings where institution_id = $1`, [institutionId])).rows[0] ?? null;
}

const isComplete = (r: SettingsRow | null) => !!(r?.shortcode && r.consumer_key_enc && r.consumer_secret_enc && r.passkey_enc && r.callback_token_enc);

/** 'daraja' when the school's own keys (or the platform's) are in place, else 'simulator'. */
export async function schoolMpesaMode(tx: Tx, institutionId: string): Promise<'daraja' | 'simulator'> {
  return isComplete(await settingsRow(tx, institutionId)) ? 'daraja' : mpesaMode();
}

/** The paybill / till parents pay to: the school's own, else the platform's. */
export async function schoolPaybill(tx: Tx, institutionId: string): Promise<string | null> {
  return (await settingsRow(tx, institutionId))?.shortcode || paybillNumber();
}

/** Never returns a secret: only whether it is set and its last 4 characters. */
async function settingsView(tx: Tx, institutionId: string, opts: { manage: boolean; requestOrigin?: string | null }) {
  const r = await settingsRow(tx, institutionId);
  const secret = (enc: string | null | undefined, l4: string | null | undefined) => ({ set: !!enc, last4: enc ? l4 : null });
  const token = opts.manage ? openSecret(r?.callback_token_enc) : null;
  const base = publicBase(r?.callback_base ?? opts.requestOrigin ?? null);
  const by = r?.registered_by ? (await tx.query<{ full_name: string }>(`select full_name from users where id = $1`, [r.registered_by])).rows[0]?.full_name ?? null : null;
  return {
    canManage: opts.manage,
    complete: isComplete(r),
    mode: isComplete(r) ? ('school' as const) : mpesaMode() === 'daraja' ? ('platform' as const) : ('simulator' as const),
    shortcode: r?.shortcode ?? null,
    shortcodeType: r?.shortcode_type ?? 'paybill',
    storeNumber: r?.store_number ?? null,
    environment: r?.environment ?? 'sandbox',
    consumerKey: secret(r?.consumer_key_enc, r?.consumer_key_last4),
    consumerSecret: secret(r?.consumer_secret_enc, r?.consumer_secret_last4),
    passkey: secret(r?.passkey_enc, r?.passkey_last4),
    accountRule: r?.account_rule ?? 'admission',
    rejectUnknownAccounts: r?.reject_unknown_accounts ?? false,
    wholeAmounts: r?.whole_amounts ?? true,
    test: r?.tested_at ? { at: r.tested_at, ok: !!r.test_ok, message: r.test_message } : null,
    registered: r?.registered_at ? { at: r.registered_at, by, message: r.register_message } : null,
    urls: token && base ? schoolUrls(base, token) : null,
    publicBaseKnown: !!publicBase(r?.callback_base ?? null),
  };
}

// ───────────────────────── Daraja calls with a school's keys
export interface SchoolDaraja {
  institutionId: string;
  shortcode: string;
  type: 'paybill' | 'till';
  storeNumber: string | null;
  environment: 'sandbox' | 'production';
  key: string | null;
  secret: string | null;
  passkey: string | null;
  token: string | null;
  callbackBase: string | null;
}

export async function loadSchoolDaraja(institutionId: string): Promise<SchoolDaraja | null> {
  const r = await withSystem((tx) => settingsRow(tx, institutionId));
  if (!r?.shortcode) return null;
  return {
    institutionId,
    shortcode: r.shortcode,
    type: r.shortcode_type,
    storeNumber: r.store_number,
    environment: r.environment,
    key: openSecret(r.consumer_key_enc),
    secret: openSecret(r.consumer_secret_enc),
    passkey: openSecret(r.passkey_enc),
    token: openSecret(r.callback_token_enc),
    callbackBase: r.callback_base,
  };
}

/**
 * Turns Safaricom's raw replies into plain words a bursar can act on. Unknown replies pass
 * through unchanged so nothing useful is hidden.
 */
export function plainDaraja(raw: string): string {
  const m = String(raw ?? '').trim();
  if (/unreachable|timed? ?out|aborted|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|HTTP 5\d\d|no answer|service unavailable|bad gateway/i.test(m))
    return "Safaricom's system isn't answering right now. Nothing is wrong on your side: please try again in a few minutes.";
  if (/invalid access token|invalid credentials|authentication|unauthori[sz]ed|HTTP 401|key or secret is wrong/i.test(m))
    return 'Safaricom did not accept the consumer key or secret. Copy them again from the Daraja portal, with no spaces, and check Sandbox or Production matches.';
  if (/already registered|duplicate/i.test(m)) return 'Payment alerts were already registered for this paybill.';
  if (/invalid.*short ?code|short ?code.*invalid|merchant does not exist|invalid businessshortcode/i.test(m))
    return 'Safaricom does not recognise this paybill or till number with these keys. Check the number, and that the keys belong to it.';
  if (/invalid.*passkey|wrong credentials|password/i.test(m)) return 'Safaricom did not accept the passkey. Copy it again from the Daraja portal.';
  if (/invalid.*phone|PhoneNumber|invalid msisdn/i.test(m)) return 'That phone number is not an M-Pesa number Safaricom can reach. Check it and try again.';
  return m || 'Safaricom did not answer. Please try again in a few minutes.';
}

const tokenCache = new Map<string, { token: string; expires: number }>();

async function darajaJson(url: string, init: RequestInit): Promise<{ status: number; data: any }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch (e) {
    return { status: 0, data: { errorMessage: (e as Error).message } };
  }
}

/** OAuth token for the school's Daraja app. Throws a readable error. */
export async function schoolOAuth(cfg: SchoolDaraja, fresh = false): Promise<string> {
  if (!cfg.key || !cfg.secret) throw new HttpError(422, 'Enter the consumer key and consumer secret first.');
  const cacheKey = `${cfg.institutionId}:${cfg.environment}:${hashToken(cfg.key)}`;
  const hit = tokenCache.get(cacheKey);
  if (!fresh && hit && hit.expires > Date.now() + 30_000) return hit.token;
  const auth = Buffer.from(`${cfg.key}:${cfg.secret}`).toString('base64');
  const { status, data } = await darajaJson(`${darajaHost(cfg.environment)}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${auth}` } });
  if (!data?.access_token) {
    const why = data?.errorMessage ?? data?.error_description ?? (status === 400 || status === 401 ? 'the consumer key or secret is wrong' : status ? `HTTP ${status}` : 'no answer');
    throw new HttpError(502, plainDaraja(String(why)));
  }
  tokenCache.set(cacheKey, { token: data.access_token, expires: Date.now() + Number(data.expires_in ?? 3599) * 1000 });
  return data.access_token;
}

/** C2B RegisterURL v2: Safaricom will tell us about every payment into the shortcode. */
export async function registerC2bUrls(cfg: SchoolDaraja, urls: { confirmation: string; validation: string }) {
  const token = await schoolOAuth(cfg);
  const shortCode = cfg.type === 'till' && cfg.storeNumber ? cfg.storeNumber : cfg.shortcode;
  const call = (version: 'v1' | 'v2') =>
    darajaJson(`${darajaHost(cfg.environment)}/mpesa/c2b/${version}/registerurl`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      // 'Completed': if our validation URL cannot be reached, M-Pesa completes the payment anyway.
      body: JSON.stringify({ ShortCode: shortCode, ResponseType: 'Completed', ConfirmationURL: urls.confirmation, ValidationURL: urls.validation }),
    });
  const read = ({ status, data }: { status: number; data: any }) => ({
    ok: String(data?.ResponseCode ?? '') === '0' || /success|already registered/i.test(String(data?.ResponseDescription ?? data?.errorMessage ?? '')),
    message: plainDaraja(String(data?.ResponseDescription ?? data?.errorMessage ?? (status ? `HTTP ${status}` : 'No answer from Safaricom'))).slice(0, 300),
  });
  const v2 = read(await call('v2'));
  if (v2.ok) return v2;
  // The Daraja sandbox's v2 service is often down ("Service is currently unreachable");
  // the older v1 service registers the same URLs, so try it before giving up.
  const v1 = read(await call('v1'));
  return v1.ok ? v1 : { ok: false, message: v1.message || v2.message };
}

/**
 * STK push with the school's own shortcode and passkey; schools without complete settings use
 * the platform driver (live platform keys or the simulator).
 */
export async function sendSchoolStk(institutionId: string, req: StkRequest): Promise<{ checkoutRequestId: string; customerMessage: string; mode: 'daraja' | 'simulator' }> {
  const cfg = await loadSchoolDaraja(institutionId);
  if (!cfg || !cfg.key || !cfg.secret || !cfg.passkey || !cfg.token) {
    const r = await sendStkPush(req);
    return { ...r, mode: mpesaMode() };
  }
  const base = publicBase(cfg.callbackBase);
  if (!base) throw new HttpError(503, 'M-Pesa is not fully set up for this school: open Finance → M-Pesa setup and register payment alerts.');
  const business = cfg.type === 'till' ? (cfg.storeNumber ?? cfg.shortcode) : cfg.shortcode;
  const timestamp = darajaTimestamp();
  const fail = async (reason: string) => {
    await withSystem((tx) => tx.query(`update payments set status = 'failed', failure_reason = $2 where id = $1 and status = 'pending'`, [req.paymentId, `M-Pesa did not accept the request: ${reason}`]));
    throw new HttpError(502, `M-Pesa could not send the payment request. ${plainDaraja(reason)}`);
  };
  let token: string;
  try {
    token = await schoolOAuth(cfg);
  } catch (e) {
    return fail((e as Error).message);
  }
  const { status, data } = await darajaJson(`${darajaHost(cfg.environment)}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      BusinessShortCode: business,
      Password: Buffer.from(`${business}${cfg.passkey}${timestamp}`).toString('base64'),
      Timestamp: timestamp,
      TransactionType: cfg.type === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline',
      Amount: Math.round(req.amount),
      PartyA: req.phone,
      PartyB: cfg.shortcode,
      PhoneNumber: req.phone,
      CallBackURL: schoolUrls(base, cfg.token).stk,
      AccountReference: req.accountRef.slice(0, 12),
      TransactionDesc: req.description.slice(0, 13),
    }),
  });
  if (!data?.CheckoutRequestID || String(data.ResponseCode) !== '0') return fail(String(data?.errorMessage ?? data?.ResponseDescription ?? `HTTP ${status}`));
  await withSystem((tx) => tx.query(`update payments set checkout_request_id = $2, merchant_request_id = $3 where id = $1`, [req.paymentId, data.CheckoutRequestID, data.MerchantRequestID ?? null]));
  return { checkoutRequestId: data.CheckoutRequestID, customerMessage: data.CustomerMessage ?? 'Request sent', mode: 'daraja' };
}

// ───────────────────────── Matching the account number a parent typed
export interface AccountMatch {
  studentId: string;
  rule: 'admission' | 'name';
  confidence: 'high' | 'medium';
}

/**
 * Same rules as the bank import: "ADM2284", "adm 2284", "#2284", "2284" all find learner 2284.
 * With the 'admission_or_name' rule, an M-Pesa name equal to exactly one learner's or guardian's
 * name also matches (medium confidence).
 */
export function matchAccountRef(dir: Directory, accountRef: string, opts: { payerName?: string | null; byName?: boolean } = {}): AccountMatch | null {
  const acc = accountRef.trim();
  if (acc) {
    const exact = dir.byAdm.get(acc.toUpperCase().replace(/\s+/g, ''));
    if (exact) return { studentId: exact.id, rule: 'admission', confidence: 'high' };
    const hits = new Map<string, boolean>();
    for (const text of [acc.replace(/\s+/g, ''), acc]) {
      for (const c of admissionCandidates(text)) {
        const l = dir.byAdm.get(c.key);
        if (l) hits.set(l.id, (hits.get(l.id) ?? false) || c.marked || c.key === acc.toUpperCase());
      }
    }
    if (hits.size === 1) {
      const [[id, strong]] = [...hits];
      return { studentId: id, rule: 'admission', confidence: strong ? 'high' : 'medium' };
    }
    if (hits.size > 1) return null;
  }
  if (opts.byName && opts.payerName) {
    const ids = dir.byName.get(nameKey(opts.payerName));
    if (ids?.size === 1) return { studentId: [...ids][0], rule: 'name', confidence: 'medium' };
  }
  return null;
}

/** Daraja TransTime (YYYYMMDDHHmmss, Nairobi time) → ISO timestamp, or null. */
export function parseTransTime(raw: unknown): string | null {
  const m = String(raw ?? '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+03:00`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 10 * 60_000) return null;
  return d.toISOString();
}

const RAW_KEYS = ['TransactionType', 'TransID', 'TransTime', 'TransAmount', 'BusinessShortCode', 'BillRefNumber', 'InvoiceNumber', 'OrgAccountBalance', 'ThirdPartyTransID', 'MSISDN', 'FirstName', 'MiddleName', 'LastName'];
/** Only the documented C2B fields, as given (the MSISDN stays masked if Safaricom masked it). */
export function c2bRaw(payload: any, extra: Record<string, unknown> = {}) {
  const out: Record<string, unknown> = {};
  for (const k of RAW_KEYS) if (payload?.[k] !== undefined && payload[k] !== null) out[k] = String(payload[k]).slice(0, 120);
  return { ...out, ...extra };
}

const sysCtx = (institutionId: string) => ({ institutionId, userId: '' });

/** Records one C2B payment for a school (inside that school's tenant transaction). */
export async function recordC2b(tx: Tx, institutionId: string, payload: any, extra: { simulated?: boolean } = {}) {
  const ref = String(payload?.TransID ?? '').trim().toUpperCase();
  const amount = Number(payload?.TransAmount);
  if (!ref || !(amount > 0)) throw new HttpError(400, 'Not a C2B confirmation');
  const s = await settingsRow(tx, institutionId);
  const accountRef = String(payload?.BillRefNumber ?? '').trim().slice(0, 60);
  const payerName = [payload?.FirstName, payload?.MiddleName, payload?.LastName].map((x) => String(x ?? '').trim()).filter(Boolean).join(' ').slice(0, 120) || null;
  const dir = await loadDirectory(tx);
  const match = matchAccountRef(dir, accountRef, { payerName, byName: s?.account_rule === 'admission_or_name' });
  return recordPaybill(tx, institutionId, {
    reference: ref,
    amount,
    accountRef,
    phone: payload?.MSISDN ? String(payload.MSISDN).slice(0, 64) : null,
    payerName,
    raw: c2bRaw(payload, extra.simulated ? { Simulated: true } : {}),
    transTime: payload?.TransTime ? String(payload.TransTime).slice(0, 20) : null,
    paidAt: parseTransTime(payload?.TransTime),
    match,
  });
}

/** Finds the school a callback token belongs to. */
export async function schoolForToken(token: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  return withSystem(async (tx) => (await tx.query<{ institution_id: string }>(`select institution_id from mpesa_settings where callback_token_hash = $1`, [hashToken(token)])).rows[0]?.institution_id ?? null);
}

export async function handleSchoolConfirmation(token: string, payload: any) {
  const institutionId = await schoolForToken(token);
  if (!institutionId) throw new HttpError(403, 'Invalid callback token');
  await withTenant(sysCtx(institutionId), (tx) => recordC2b(tx, institutionId, payload));
  return { ResultCode: 0, ResultDesc: 'Accepted' };
}

/** Accepts every payment unless the school chose to reject account numbers that match no learner. */
export async function handleSchoolValidation(token: string, payload: any) {
  const institutionId = await schoolForToken(token);
  if (!institutionId) throw new HttpError(403, 'Invalid callback token');
  const accept = { ResultCode: '0', ResultDesc: 'Accepted' };
  return withTenant(sysCtx(institutionId), async (tx) => {
    const s = await settingsRow(tx, institutionId);
    const account = String(payload?.BillRefNumber ?? '').trim();
    // Tills have no account number: never reject those.
    if (!s?.reject_unknown_accounts || s.shortcode_type === 'till') return accept;
    const payerName = [payload?.FirstName, payload?.MiddleName, payload?.LastName].filter(Boolean).join(' ');
    const m = matchAccountRef(await loadDirectory(tx), account, { payerName, byName: s.account_rule === 'admission_or_name' });
    if (m) return accept;
    await tx.query(`insert into audit_log (institution_id, action, entity, entity_id, data) values ($1,'payment.validation_rejected','institution',$2,$3)`, [
      institutionId, institutionId, JSON.stringify(c2bRaw(payload)),
    ]);
    return { ResultCode: 'C2B00012', ResultDesc: 'Rejected' };
  });
}

export async function handleSchoolStk(token: string, payload: any) {
  const institutionId = await schoolForToken(token);
  if (!institutionId) throw new HttpError(403, 'Invalid callback token');
  return processStkCallback(payload, institutionId);
}

// ───────────────────────── Routes
export const mpesaSchoolRoutes = new Hono<Env>();

function staff(c: Context<Env>, ...perms: Permission[]): TenantAuth {
  const auth = requirePerm(c, ...perms);
  requireModule(auth, 'finance');
  return auth;
}

const origin = (c: Context<Env>) => {
  try {
    return new URL(c.req.url).origin;
  } catch {
    return null;
  }
};

const zDigits = (msg: string) => z.string().trim().regex(/^\d{5,8}$/, msg);
const zSecretIn = z.string().trim().max(300).optional().transform((v) => (v ? v : undefined));
const settingsSchema = z.object({
  shortcode: zDigits('Enter the paybill or till number (5 to 8 digits)'),
  shortcodeType: z.enum(['paybill', 'till']),
  storeNumber: zDigits('Enter the store number (5 to 8 digits)').optional().nullable().or(z.literal('').transform(() => null)),
  environment: z.enum(['sandbox', 'production']),
  // Empty = keep the saved value.
  consumerKey: zSecretIn,
  consumerSecret: zSecretIn,
  passkey: zSecretIn,
  accountRule: z.enum(['admission', 'admission_or_name']).default('admission'),
  rejectUnknownAccounts: z.boolean().default(false),
  wholeAmounts: z.boolean().default(true),
});

mpesaSchoolRoutes.get('/finance/mpesa/settings', async (c) => {
  const auth = staff(c, 'finance.view', 'finance.collect', 'finance.manage');
  return c.json(await tenant(auth, (tx) => settingsView(tx, auth.institutionId, { manage: can(auth, 'finance.manage'), requestOrigin: origin(c) })));
});

mpesaSchoolRoutes.put('/finance/mpesa/settings', async (c) => {
  const auth = staff(c, 'finance.manage');
  const input = await body(c, settingsSchema);
  return c.json(
    await tenant(auth, async (tx) => {
      const before = await settingsRow(tx, auth.institutionId);
      const seal = (v: string | undefined) => (v ? { enc: sealSecret(v), last4: v.slice(-4) } : null);
      const key = seal(input.consumerKey);
      const secret = seal(input.consumerSecret);
      const pass = seal(input.passkey);
      const token = before?.callback_token_enc && openSecret(before.callback_token_enc) ? null : randomBytes(24).toString('base64url');
      const moved = !!before && (before.shortcode !== input.shortcode || before.environment !== input.environment || before.shortcode_type !== input.shortcodeType);
      await tx.query(
        `insert into mpesa_settings (institution_id, shortcode, shortcode_type, store_number, environment, consumer_key_enc, consumer_key_last4, consumer_secret_enc, consumer_secret_last4,
           passkey_enc, passkey_last4, account_rule, reject_unknown_accounts, whole_amounts, callback_token_hash, callback_token_enc, callback_base, updated_by, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18, now())
         on conflict (institution_id) do update set
           shortcode = excluded.shortcode, shortcode_type = excluded.shortcode_type, store_number = excluded.store_number, environment = excluded.environment,
           consumer_key_enc = coalesce(excluded.consumer_key_enc, mpesa_settings.consumer_key_enc), consumer_key_last4 = coalesce(excluded.consumer_key_last4, mpesa_settings.consumer_key_last4),
           consumer_secret_enc = coalesce(excluded.consumer_secret_enc, mpesa_settings.consumer_secret_enc), consumer_secret_last4 = coalesce(excluded.consumer_secret_last4, mpesa_settings.consumer_secret_last4),
           passkey_enc = coalesce(excluded.passkey_enc, mpesa_settings.passkey_enc), passkey_last4 = coalesce(excluded.passkey_last4, mpesa_settings.passkey_last4),
           account_rule = excluded.account_rule, reject_unknown_accounts = excluded.reject_unknown_accounts, whole_amounts = excluded.whole_amounts,
           callback_token_hash = coalesce(excluded.callback_token_hash, mpesa_settings.callback_token_hash), callback_token_enc = coalesce(excluded.callback_token_enc, mpesa_settings.callback_token_enc),
           callback_base = coalesce(mpesa_settings.callback_base, excluded.callback_base),
           tested_at = case when $19 or excluded.consumer_key_enc is not null or excluded.consumer_secret_enc is not null then null else mpesa_settings.tested_at end,
           test_ok = case when $19 or excluded.consumer_key_enc is not null or excluded.consumer_secret_enc is not null then null else mpesa_settings.test_ok end,
           registered_at = case when $19 then null else mpesa_settings.registered_at end,
           updated_by = excluded.updated_by, updated_at = now()`,
        [
          auth.institutionId, input.shortcode, input.shortcodeType, input.shortcodeType === 'till' ? (input.storeNumber ?? null) : null, input.environment,
          key?.enc ?? null, key?.last4 ?? null, secret?.enc ?? null, secret?.last4 ?? null, pass?.enc ?? null, pass?.last4 ?? null,
          input.accountRule, input.rejectUnknownAccounts, input.wholeAmounts,
          token ? hashToken(token) : null, token ? sealSecret(token) : null, publicBase(null) ? null : origin(c), auth.user.id, moved,
        ],
      );
      await audit(tx, auth, 'mpesa.settings_updated', 'mpesa_settings', auth.institutionId, {
        shortcode: input.shortcode, shortcodeType: input.shortcodeType, environment: input.environment, accountRule: input.accountRule,
        rejectUnknownAccounts: input.rejectUnknownAccounts, wholeAmounts: input.wholeAmounts,
        changedSecrets: [key && 'consumerKey', secret && 'consumerSecret', pass && 'passkey'].filter(Boolean),
      });
      return settingsView(tx, auth.institutionId, { manage: true, requestOrigin: origin(c) });
    }),
  );
});

mpesaSchoolRoutes.post('/finance/mpesa/settings/test', async (c) => {
  const auth = staff(c, 'finance.manage');
  const cfg = await loadSchoolDaraja(auth.institutionId);
  if (!cfg) throw new HttpError(422, 'Save the paybill or till number and the keys first.');
  let ok = true;
  let message = 'Safaricom accepted the keys.';
  try {
    await schoolOAuth(cfg, true);
  } catch (e) {
    ok = false;
    message = (e as Error).message;
  }
  return c.json(
    await tenant(auth, async (tx) => {
      await tx.query(`update mpesa_settings set tested_at = now(), test_ok = $2, test_message = $3 where institution_id = $1`, [auth.institutionId, ok, message.slice(0, 300)]);
      await audit(tx, auth, 'mpesa.connection_tested', 'mpesa_settings', auth.institutionId, { ok, environment: cfg.environment });
      return { ok, message, settings: await settingsView(tx, auth.institutionId, { manage: true, requestOrigin: origin(c) }) };
    }),
  );
});

mpesaSchoolRoutes.post('/finance/mpesa/settings/register', async (c) => {
  const auth = staff(c, 'finance.manage');
  const cfg = await loadSchoolDaraja(auth.institutionId);
  if (!cfg?.token) throw new HttpError(422, 'Save the paybill or till number and the keys first.');
  const base = publicBase(cfg.callbackBase ?? origin(c));
  if (!base) throw new HttpError(422, 'The server does not know its public address. Ask your administrator to set APP_URL.');
  const urls = schoolUrls(base, cfg.token);
  const { ok, message } = await registerC2bUrls(cfg, urls);
  return c.json(
    await tenant(auth, async (tx) => {
      await tx.query(
        `update mpesa_settings set register_message = $2, registered_at = case when $3 then now() else registered_at end, registered_by = case when $3 then $4::uuid else registered_by end,
           callback_base = coalesce(callback_base, $5) where institution_id = $1`,
        [auth.institutionId, message, ok, auth.user.id, base],
      );
      await audit(tx, auth, 'mpesa.urls_registered', 'mpesa_settings', auth.institutionId, { ok, message, shortcode: cfg.shortcode, environment: cfg.environment });
      return { ok, message, settings: await settingsView(tx, auth.institutionId, { manage: true, requestOrigin: origin(c) }) };
    }),
  );
});

/**
 * Demo / sandbox: a parent paying into the paybill, sent through the very same confirmation path.
 * Refused for a school whose M-Pesa runs in production.
 */
mpesaSchoolRoutes.post('/finance/mpesa/simulate-c2b', async (c) => {
  const auth = staff(c, 'finance.manage', 'finance.collect');
  const input = await body(
    c,
    z.object({
      account: z.string().trim().max(40).default(''),
      amount: z.coerce.number().int('M-Pesa amounts are whole shillings').min(1).max(250_000),
      name: z.string().trim().max(80).default('JANE AKINYI ODHIAMBO'),
    }),
  );
  return c.json(
    await tenant(auth, async (tx) => {
      const s = await settingsRow(tx, auth.institutionId);
      if (s?.environment === 'production' && isComplete(s)) throw new HttpError(409, 'This school takes real M-Pesa payments, so test payments are switched off.');
      const [first = '', middle = '', ...rest] = input.name.toUpperCase().split(/\s+/);
      const payload = {
        TransactionType: 'Pay Bill',
        TransID: simReceipt(),
        TransTime: darajaTimestamp(),
        TransAmount: String(input.amount),
        BusinessShortCode: s?.shortcode ?? paybillNumber() ?? '600000',
        BillRefNumber: input.account,
        OrgAccountBalance: '',
        MSISDN: '2547 ***** 126',
        FirstName: first,
        MiddleName: rest.length ? middle : '',
        LastName: rest.length ? rest.join(' ') : middle,
      };
      const r = await recordC2b(tx, auth.institutionId, payload, { simulated: true });
      await audit(tx, auth, 'mpesa.simulated_c2b', 'institution', auth.institutionId, { paymentId: r.id, amount: input.amount, account: input.account });
      return { ...r, reference: payload.TransID };
    }),
    201,
  );
});

// Public: Safaricom → us. The token in the path identifies the school.
async function json(c: Context<Env>) {
  try {
    return await c.req.json();
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}
mpesaSchoolRoutes.post('/finance/c2b/:token/confirmation', async (c) => c.json(await handleSchoolConfirmation(c.req.param('token'), await json(c))));
mpesaSchoolRoutes.post('/finance/c2b/:token/validation', async (c) => c.json(await handleSchoolValidation(c.req.param('token'), await json(c))));
mpesaSchoolRoutes.post('/finance/c2b/:token/stk', async (c) => c.json(await handleSchoolStk(c.req.param('token'), await json(c))));
