import type { Tx } from '../db/client.js';

/**
 * EduOS message outbox. Every SMS (and later email/WhatsApp) goes through queueMessage(),
 * which records it in `notifications` and hands it to the configured provider.
 *
 * Providers:
 *   - Africa's Talking, when AT_USERNAME and AT_API_KEY are set (AT_SENDER_ID optional).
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
}

export function smsProvider(): 'africastalking' | 'simulated' {
  return process.env.AT_USERNAME && process.env.AT_API_KEY ? 'africastalking' : 'simulated';
}

/** Records the message and (for real providers) sends it after the transaction commits. */
export async function queueMessage(tx: Tx, m: OutgoingMessage): Promise<string> {
  const provider = m.channel && m.channel !== 'sms' ? 'simulated' : smsProvider();
  const row = (
    await tx.query<{ id: string }>(
      `insert into notifications (institution_id, channel, to_address, to_name, to_user_id, template, body, status, provider, entity, entity_id, created_by, sent_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, case when $8 = 'simulated' then now() end) returning id`,
      [m.institutionId, m.channel ?? 'sms', m.to, m.toName ?? null, m.toUserId ?? null, m.template, m.body.slice(0, 1600), provider === 'simulated' ? 'simulated' : 'queued', provider, m.entity ?? null, m.entityId ?? null, m.createdBy ?? null],
    )
  ).rows[0];
  if (provider === 'africastalking') {
    // Fire after commit; delivery status is written back by deliverQueued().
    setTimeout(() => void deliverQueued(row.id).catch((e) => console.error("[sms] delivery failed", e.message)), 1500);
  }
  return row.id;
}

async function deliverQueued(id: string) {
  const { withSystem } = await import('../db/client.js');
  const msg = await withSystem(async (tx) => (await tx.query<any>(`select * from notifications where id = $1 and status = 'queued'`, [id])).rows[0]);
  if (!msg) return;
  const params = new URLSearchParams({ username: process.env.AT_USERNAME!, to: msg.to_address, message: msg.body });
  if (process.env.AT_SENDER_ID) params.set('from', process.env.AT_SENDER_ID);
  const sandbox = process.env.AT_USERNAME === 'sandbox';
  let status = 'failed', ref: string | null = null, error: string | null = null;
  try {
    const res = await fetch(`https://api.${sandbox ? 'sandbox.' : ''}africastalking.com/version1/messaging`, {
      method: 'POST',
      headers: { apiKey: process.env.AT_API_KEY!, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
    });
    const data: any = await res.json().catch(() => null);
    const r = data?.SMSMessageData?.Recipients?.[0];
    if (res.ok && r && (r.statusCode === 100 || r.statusCode === 101 || r.statusCode === 102)) {
      status = 'sent';
      ref = r.messageId ?? null;
    } else error = r?.status ?? data?.SMSMessageData?.Message ?? `HTTP ${res.status}`;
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
  const provider = smsProvider();
  const r = await tx.query(
    `update notifications set status = $2, provider = $3, error = null, provider_ref = null,
       sent_at = case when $2 = 'simulated' then now() end
     where id = $1 and status = 'failed' and channel = 'sms'`,
    [id, provider === 'simulated' ? 'simulated' : 'queued', provider],
  );
  if (!r.affectedRows) return false;
  if (provider === 'africastalking') setTimeout(() => void deliverQueued(id).catch((e) => console.error('[sms] delivery failed', e.message)), 1500);
  return true;
}
