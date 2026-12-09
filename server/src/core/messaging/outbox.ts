import type { Tx } from '../db/client.js';
import nodemailer, { type Transporter } from 'nodemailer';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { MiddlewareHandler } from 'hono';
import { EMAIL, type Lang } from './lang.js';

/**
 * Sends that must happen after the request's transaction commits. On a serverless host
 * (Vercel) the function is frozen as soon as the response is returned, so a timer would never
 * fire: inside a request the sends are collected and awaited by sendAfterCommit before the
 * response leaves. Outside a request (scripts, timers) they fall back to a short timer.
 */
const pendingSends = new AsyncLocalStorage<(() => Promise<void>)[]>();

export const sendAfterCommit: MiddlewareHandler = async (_c, next) => {
  const tasks: (() => Promise<void>)[] = [];
  await pendingSends.run(tasks, () => next());
  for (let i = 0; i < tasks.length; i++) await tasks[i]().catch((e) => console.error('[outbox] delivery failed', (e as Error).message));
};

function afterCommit(task: () => Promise<void>) {
  const tasks = pendingSends.getStore();
  if (tasks) tasks.push(task);
  else setTimeout(() => void task().catch((e) => console.error('[outbox] delivery failed', (e as Error).message)), 1500);
}

/**
 * Owlbrain message outbox. Every SMS (and later email/WhatsApp) goes through queueMessage(),
 * which records it in `notifications` and hands it to the configured provider.
 *
 * Providers:
 *   - Africa's Talking, when AT_USERNAME and AT_API_KEY are set (AT_SENDER_ID optional).
 *   - Resend for email, when RESEND_API_KEY and EMAIL_FROM are set (e.g. "Owlbrain <hello@school.ac.ke>").
 *   - SMTP for email (e.g. a Gmail account with an app password), when SMTP_USER and SMTP_PASS
 *     are set. SMTP_HOST defaults to smtp.gmail.com, SMTP_PORT to 465. Used when Resend isn't.
 *   - Simulated otherwise: the message is stored with status "simulated" and never leaves
 *     the server, so the demo shows exactly what would be sent without sending anything.
 */
export interface OutgoingMessage {
  institutionId: string;
  channel?: 'sms' | 'email' | 'whatsapp' | 'in_app';
  to: string;
  toName?: string | null;
  toUserId?: string | null;
  template: string;
  body: string;
  entity?: string;
  entityId?: string;
  createdBy?: string | null;
  /** Email only: subject line and HTML body (the plain-text `body` is always sent too). */
  subject?: string;
  html?: string;
  /**
   * Text actually delivered when the stored `body` must not hold a secret (e.g. a password
   * reset link): the outbox keeps the redacted `body`, the recipient gets `sensitiveBody`.
   */
  sensitiveBody?: string;
}

// Keys pasted into a dashboard often carry a stray space or line break: trim them.
const atUsername = () => (process.env.AT_USERNAME ?? '').trim();
const atApiKey = () => (process.env.AT_API_KEY ?? '').trim();

export function smsProvider(): 'africastalking' | 'simulated' {
  return atUsername() && atApiKey() ? 'africastalking' : 'simulated';
}

export function emailProvider(): 'resend' | 'smtp' | 'simulated' {
  if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) return 'resend';
  if (process.env.SMTP_USER && process.env.SMTP_PASS) return 'smtp';
  return 'simulated';
}

let smtp: Transporter | null = null;
function smtpTransport(): Transporter {
  if (!smtp) {
    const port = Number(process.env.SMTP_PORT || 465);
    smtp = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return smtp;
}

/** "Owlbrain <me@gmail.com>": Gmail only sends as the signed-in account, so default to it. */
function fromAddress(): string {
  if (process.env.EMAIL_FROM) return process.env.EMAIL_FROM;
  return `Owlbrain <${process.env.SMTP_USER}>`;
}

function providerFor(channel: OutgoingMessage['channel']) {
  if (!channel || channel === 'sms') return smsProvider();
  if (channel === 'email') return emailProvider();
  return 'simulated';
}

/**
 * Demo schools never reach a real phone or inbox: their sample phone numbers and addresses may
 * belong to real people, and anyone can open the demo. Their messages are always simulated.
 */
async function isDemoInstitution(tx: Tx, institutionId: string): Promise<boolean> {
  const r = await tx.query<{ is_demo: boolean }>(`select is_demo from institutions where id = $1`, [institutionId]).catch(() => null);
  // Unknown (column missing or row invisible): treat as demo only if we cannot tell, to stay safe.
  if (!r) return true;
  return r.rows[0]?.is_demo ?? false;
}

/** Records the message and (for real providers) sends it after the transaction commits. */
export async function queueMessage(tx: Tx, m: OutgoingMessage): Promise<string> {
  let provider = providerFor(m.channel);
  if (provider !== 'simulated' && (await isDemoInstitution(tx, m.institutionId))) provider = 'simulated';
  const row = (
    await tx.query<{ id: string }>(
      `insert into notifications (institution_id, channel, to_address, to_name, to_user_id, template, body, status, provider, entity, entity_id, created_by, sent_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, case when $8 = 'simulated' then now() end) returning id`,
      [m.institutionId, m.channel ?? 'sms', m.to, m.toName ?? null, m.toUserId ?? null, m.template, m.body.slice(0, 1600), provider === 'simulated' ? 'simulated' : 'queued', provider, m.entity ?? null, m.entityId ?? null, m.createdBy ?? null],
    )
  ).rows[0];
  if (provider === 'africastalking') {
    // Fire after commit; delivery status is written back by deliverQueued().
    const secret = m.sensitiveBody;
    afterCommit(() => deliverQueued(row.id, secret));
  }
  if (provider === 'resend' || provider === 'smtp') {
    // Subject and HTML are not stored; they ride along in memory. deliverQueuedEmail() re-reads
    // the row first, so nothing is sent if the transaction rolled back.
    const subject = m.subject ?? 'A message from your school';
    const html = m.html;
    const text = m.sensitiveBody;
    afterCommit(() => deliverQueuedEmail(row.id, subject, html, text));
  }
  return row.id;
}

// ───── Email (Resend)
export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Sends one email through Resend or SMTP. Returns the provider id, or throws with the reason. */
export async function sendEmail(p: EmailPayload): Promise<string | null> {
  if (emailProvider() === 'smtp') {
    const info = await smtpTransport().sendMail({
      from: fromAddress(),
      to: p.to,
      subject: p.subject,
      text: p.text,
      ...(p.html ? { html: p.html } : {}),
      ...(process.env.EMAIL_REPLY_TO ? { replyTo: process.env.EMAIL_REPLY_TO } : {}),
    });
    return info.messageId ?? null;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [p.to],
      subject: p.subject,
      text: p.text,
      ...(p.html ? { html: p.html } : {}),
      ...(process.env.EMAIL_REPLY_TO ? { reply_to: process.env.EMAIL_REPLY_TO } : {}),
    }),
  });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `HTTP ${res.status}`);
  return data?.id ?? null;
}

/**
 * Email that belongs to no institution (e.g. a password reset for an account without a school).
 * Not recorded in the outbox; when simulated it only notes that a message would have gone out.
 */
export async function sendDirectEmail(p: EmailPayload): Promise<'sent' | 'simulated' | 'failed'> {
  if (emailProvider() === 'simulated') {
    if (process.env.NODE_ENV !== 'test') console.log(`[email] (simulated) to ${p.to}: ${p.subject}`);
    return 'simulated';
  }
  try {
    await sendEmail(p);
    return 'sent';
  } catch (e) {
    console.error('[email] direct delivery failed', (e as Error).message);
    return 'failed';
  }
}

async function deliverQueuedEmail(id: string, subject: string, html?: string, text?: string) {
  const { withSystem } = await import('../db/client.js');
  const msg = await withSystem(async (tx) => (await tx.query<any>(`select * from notifications where id = $1 and status = 'queued' and channel = 'email'`, [id])).rows[0]);
  if (!msg) return;
  let status = 'failed', ref: string | null = null, error: string | null = null;
  try {
    ref = await sendEmail({ to: msg.to_address, subject, text: text ?? msg.body, html });
    status = 'sent';
  } catch (e) {
    error = (e as Error).message;
  }
  await withSystem((tx) => tx.query(`update notifications set status = $2, provider_ref = $3, error = $4, sent_at = now() where id = $1`, [id, status, ref, error]));
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ESC[ch]);

/**
 * One calm, readable email layout: plain text plus simple table-based HTML that renders in
 * every client. Paragraphs are plain text; the optional button is a single clear action.
 */
export function emailLayout(o: { preheader?: string; heading: string; paragraphs: string[]; button?: { label: string; url: string }; footnote?: string; from?: string; accent?: string; lang?: Lang }): { text: string; html: string } {
  const lang = o.lang ?? 'en';
  const from = o.from ?? 'Owlbrain';
  const accent = o.accent && /^#[0-9a-f]{6}$/i.test(o.accent) ? o.accent : '#2563eb';
  const text = [
    o.heading,
    '',
    ...o.paragraphs.flatMap((p) => [p, '']),
    ...(o.button ? [`${o.button.label}: ${o.button.url}`, ''] : []),
    ...(o.footnote ? [o.footnote, ''] : []),
    `${from}`,
  ].join('\n');
  const paras = o.paragraphs.map((p) => `<p style="margin:0 0 12px;font-size:15px;line-height:24px;color:#334155">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  const button = o.button
    ? `<p style="margin:20px 0 8px"><a href="${esc(o.button.url)}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:12px">${esc(o.button.label)}</a></p>` +
      `<p style="margin:0 0 12px;font-size:12px;line-height:18px;color:#64748b;word-break:break-all">${EMAIL.pasteLink(lang)} ${esc(o.button.url)}</p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f8fafc;font-family:Manrope,Segoe UI,Helvetica,Arial,sans-serif;color:#101b2d">
<span style="display:none;max-height:0;overflow:hidden">${esc(o.preheader ?? o.paragraphs[0] ?? '')}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e4e9f1;border-radius:16px">
<tr><td style="padding:28px 28px 8px"><p style="margin:0 0 16px;font-size:13px;font-weight:700;color:#101b2d">${esc(from)}</p>
<h1 style="margin:0 0 12px;font-size:20px;line-height:28px;font-weight:600;color:#101b2d">${esc(o.heading)}</h1>${paras}${button}</td></tr>
<tr><td style="padding:4px 28px 24px">${o.footnote ? `<p style="margin:0;font-size:12px;line-height:18px;color:#64748b">${esc(o.footnote)}</p>` : ''}</td></tr>
</table>
<p style="margin:16px 0 0;font-size:11px;color:#94a3b8">${EMAIL.sentWith(lang)}</p>
</td></tr></table></body></html>`;
  return { text, html };
}

/** Public base URL for links in messages (APP_URL, else the Vercel production URL, else local dev). */
export const appUrl = () =>
  (process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:5180')).replace(/\/$/, '');

async function deliverQueued(id: string, sensitiveBody?: string) {
  const { withSystem } = await import('../db/client.js');
  const msg = await withSystem(async (tx) => (await tx.query<any>(`select * from notifications where id = $1 and status = 'queued'`, [id])).rows[0]);
  if (!msg) return;
  const params = new URLSearchParams({ username: atUsername(), to: msg.to_address, message: sensitiveBody ?? msg.body });
  if (process.env.AT_SENDER_ID?.trim()) params.set('from', process.env.AT_SENDER_ID.trim());
  const sandbox = atUsername() === 'sandbox';
  let status = 'failed', ref: string | null = null, error: string | null = null;
  try {
    const res = await fetch(`https://api.${sandbox ? 'sandbox.' : ''}africastalking.com/version1/messaging`, {
      method: 'POST',
      headers: { apiKey: atApiKey(), Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
    });
    const raw = await res.text();
    let data: any = null;
    try {
      data = JSON.parse(raw);
    } catch {
      /* Africa's Talking answers errors in plain text, e.g. "The supplied authentication is invalid" */
    }
    const r = data?.SMSMessageData?.Recipients?.[0];
    if (res.ok && r && (r.statusCode === 100 || r.statusCode === 101 || r.statusCode === 102)) {
      status = 'sent';
      ref = r.messageId ?? null;
    } else error = r?.status ?? data?.SMSMessageData?.Message ?? `HTTP ${res.status}${raw ? `: ${raw.slice(0, 160)}` : ''}`;
  } catch (e) {
    error = (e as Error).message;
  }
  await withSystem((tx) => tx.query(`update notifications set status = $2, provider_ref = $3, error = $4, sent_at = now() where id = $1`, [id, status, ref, error]));
}

/** Plain SMS-friendly money format, e.g. "KES 12,500". */
export function smsMoney(amount: number, currency = 'KES') {
  return `${currency} ${Math.round(amount).toLocaleString('en-KE')}`;
}

/**
 * Re-sends a failed message through the current provider. Returns false when the message
 * is not in a failed state (already sent, or not visible in this tenant).
 */
export async function retryMessage(tx: Tx, id: string): Promise<boolean> {
  let provider = smsProvider();
  const inst = (await tx.query<{ institution_id: string }>(`select institution_id from notifications where id = $1`, [id])).rows[0];
  if (provider !== 'simulated' && (!inst || (await isDemoInstitution(tx, inst.institution_id)))) provider = 'simulated';
  const r = await tx.query(
    `update notifications set status = $2, provider = $3, error = null, provider_ref = null,
       sent_at = case when $2 = 'simulated' then now() end
     where id = $1 and status = 'failed' and channel = 'sms'`,
    [id, provider === 'simulated' ? 'simulated' : 'queued', provider],
  );
  if (!r.affectedRows) return false;
  if (provider === 'africastalking') afterCommit(() => deliverQueued(id));
  return true;
}
