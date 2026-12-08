import { randomInt } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { withSystem, type Tx } from '../db/client.js';
import { sha256, newToken } from './crypto.js';
import { HttpError } from '../lib/http.js';
import { emailLayout, emailProvider, sendDirectEmail } from '../messaging/outbox.js';
import { maskEmail } from './security.js';

/**
 * One-time 6-digit codes and trusted devices.
 *
 * Codes verify an email on sign-up, an invitation before joining, and the first sign-in on a new
 * device. They expire after 10 minutes, allow 5 attempts, and are stored only as hashes.
 * Delivery is by email for now (SMS once an SMS provider is configured).
 */
export type CodePurpose = 'signup' | 'invite' | 'device';
const CODE_TTL_MIN = 10;
const MAX_ATTEMPTS = 5;
export const DEVICE_COOKIE = 'eduos_device';
const DEVICE_DAYS = 180;

const hashCode = (id: string, code: string) => sha256(`${id}:${code}`);

/**
 * When no email provider is configured the code cannot reach anyone, so it is returned to the
 * screen ("test mode"). Set AUTH_SHOW_CODES=false to never show codes (then email must work).
 */
export function showCodesOnScreen() {
  if (process.env.AUTH_SHOW_CODES) return process.env.AUTH_SHOW_CODES === 'true';
  return emailProvider() === 'simulated';
}

export async function issueCode(
  tx: Tx,
  o: { email: string; purpose: CodePurpose; userId?: string | null; context?: object; ip?: string },
): Promise<{ id: string; code: string }> {
  const recent = (
    await tx.query<{ n: number }>(
      `select count(*)::int as n from auth_codes where lower(email) = lower($1) and created_at > now() - interval '15 minutes'`,
      [o.email],
    )
  ).rows[0].n;
  if (recent >= 5) throw new HttpError(429, 'Too many codes requested. Wait a few minutes and try again.');
  // A new code replaces any earlier unused one for the same purpose.
  await tx.query(`update auth_codes set consumed_at = now() where lower(email) = lower($1) and purpose = $2 and consumed_at is null`, [o.email, o.purpose]);
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const row = (
    await tx.query<{ id: string }>(
      `insert into auth_codes (email, user_id, purpose, code_hash, context, ip, expires_at)
       values ($1,$2,$3,'pending',$4,$5, now() + ($6 || ' minutes')::interval) returning id`,
      [o.email, o.userId ?? null, o.purpose, JSON.stringify(o.context ?? {}), o.ip ?? null, String(CODE_TTL_MIN)],
    )
  ).rows[0];
  await tx.query(`update auth_codes set code_hash = $2 where id = $1`, [row.id, hashCode(row.id, code)]);
  return { id: row.id, code };
}

/**
 * Checks a code in its own transaction and consumes it on success. A wrong code's attempt is
 * committed before the error is thrown, so guesses always count.
 */
export async function verifyCode(o: { id: string; code: string; purpose: CodePurpose; email?: string }): Promise<{ email: string; userId: string | null; context: any }> {
  const r = await withSystem(async (tx) => {
    const row = (await tx.query<any>(`select * from auth_codes where id = $1 and purpose = $2 for update`, [o.id, o.purpose])).rows[0];
    if (!row || row.consumed_at) return { error: new HttpError(410, 'This code is no longer valid. Request a new one.') };
    if (o.email && row.email.toLowerCase() !== o.email.toLowerCase()) return { error: new HttpError(410, 'This code is no longer valid. Request a new one.') };
    if (new Date(row.expires_at) < new Date()) return { error: new HttpError(410, 'This code has expired. Request a new one.') };
    if (row.attempts >= MAX_ATTEMPTS) return { error: new HttpError(429, 'Too many wrong codes. Request a new one.') };
    const clean = String(o.code).replace(/\D/g, '');
    if (clean.length !== 6 || hashCode(row.id, clean) !== row.code_hash) {
      await tx.query(`update auth_codes set attempts = attempts + 1 where id = $1`, [row.id]);
      const left = MAX_ATTEMPTS - row.attempts - 1;
      return { error: new HttpError(422, left > 0 ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Request a new one.', { code: ['Wrong code'] }) };
    }
    await tx.query(`update auth_codes set consumed_at = now() where id = $1`, [row.id]);
    return { ok: { email: row.email as string, userId: row.user_id as string | null, context: row.context } };
  });
  if ('error' in r) throw r.error;
  return r.ok!;
}

const PURPOSE_COPY: Record<CodePurpose, { subject: string; heading: string; line: string }> = {
  signup: { subject: 'Your EduOS verification code', heading: 'Confirm your email', line: 'Use this code to finish registering your school on EduOS.' },
  invite: { subject: 'Your code to join on EduOS', heading: 'Join your school on EduOS', line: 'Use this code to accept your invitation.' },
  device: { subject: 'Your EduOS sign-in code', heading: 'New sign-in', line: 'Someone (hopefully you) is signing in to EduOS on a new device. Enter this code to continue.' },
};

/** Sends the code by email. Returns how it went and, in test mode, the code to show on screen. */
export async function deliverCode(o: { email: string; code: string; purpose: CodePurpose; school?: string | null }) {
  const copy = PURPOSE_COPY[o.purpose];
  const { text, html } = emailLayout({
    preheader: `${o.code} is your EduOS code`,
    heading: copy.heading,
    paragraphs: [copy.line, `Your code: ${o.code}`, `It expires in ${CODE_TTL_MIN} minutes. If you didn't ask for it, you can ignore this email.`],
    from: o.school ?? undefined,
  });
  const status = await sendDirectEmail({ to: o.email, subject: `${o.code} · ${copy.subject}`, text, html });
  // Never show the code when email is configured but failed: that would let anyone verify any address.
  if (status === 'failed') throw new HttpError(502, 'We couldn’t send the email just now. Please try again in a minute.');
  return {
    sentTo: maskEmail(o.email),
    delivery: status,
    ...(showCodesOnScreen() ? { devCode: o.code, devNote: 'Email is not connected yet, so the code is shown here for testing.' } : {}),
  };
}

// ───── Trusted devices
export async function isTrustedDevice(c: Context, tx: Tx, userId: string): Promise<boolean> {
  const token = getCookie(c, DEVICE_COOKIE);
  if (!token) return false;
  const r = await tx.query(
    `update trusted_devices set last_used_at = now() where token_hash = $1 and user_id = $2 and expires_at > now() returning id`,
    [sha256(`${userId}:${token}`), userId],
  );
  return r.rows.length > 0;
}

export async function trustDevice(c: Context, tx: Tx, userId: string) {
  // One device token per browser, shared by every account that signs in on it.
  const token = getCookie(c, DEVICE_COOKIE) ?? newToken();
  await tx.query(
    `insert into trusted_devices (user_id, token_hash, label, expires_at) values ($1,$2,$3, now() + ($4 || ' days')::interval)
     on conflict (token_hash) do update set last_used_at = now(), expires_at = excluded.expires_at`,
    [userId, sha256(`${userId}:${token}`), c.req.header('user-agent')?.slice(0, 160) ?? null, String(DEVICE_DAYS)],
  );
  setCookie(c, DEVICE_COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: DEVICE_DAYS * 86400 });
}

/** New-device check runs everywhere except unit tests (which opt in with AUTH_DEVICE_CHECK=true). */
export function deviceCheckEnabled() {
  if (process.env.AUTH_DEVICE_CHECK) return process.env.AUTH_DEVICE_CHECK === 'true';
  return process.env.NODE_ENV !== 'test';
}
