import type { Context } from 'hono';
import { z } from 'zod';
import type { Tx } from '../db/client.js';
import { HttpError } from '../lib/http.js';
import { newToken, sha256 } from './crypto.js';
import { createSession, audit } from './context.js';
import { hashBackupCode, looksLikeBackupCode, newBackupCodes, verifyTotp } from './totp.js';

/** Same strength rules as registration (core/identity/routes.ts). */
export const zNewPassword = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(200)
  .regex(/[a-zA-Z]/, 'Include a letter')
  .regex(/[0-9]/, 'Include a number');

// ───── In-memory fixed-window rate limits (per instance; move to a shared store for many instances).
const limiters: Map<string, { count: number; resetAt: number }>[] = [];
export function rateLimit(limit: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  limiters.push(hits);
  /** Counts a hit; returns false once the key is over its limit for the window. */
  return (key: string): boolean => {
    const now = Date.now();
    const h = hits.get(key);
    if (!h || h.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      if (hits.size > 50_000) for (const [k, v] of hits) if (v.resetAt < now) hits.delete(k);
      return true;
    }
    h.count++;
    return h.count <= limit;
  };
}
/** Tests: forget every rate-limit counter. */
export function resetRateLimits() {
  for (const m of limiters) m.clear();
}

export const clientIp = (c: Context) => c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'local';

// ───── Devices
export function describeDevice(ua: string | null | undefined): { device: string; browser: string; os: string; mobile: boolean } {
  const u = ua ?? '';
  const browser = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /SamsungBrowser/.test(u) ? 'Samsung Internet' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : u ? 'Browser' : 'Unknown browser';
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac OS X|Macintosh/.test(u) ? 'Mac' : /CrOS/.test(u) ? 'Chromebook' : /Linux/.test(u) ? 'Linux' : 'Unknown device';
  const mobile = /Mobile|Android|iPhone|iPad/.test(u);
  return { device: `${browser} on ${os}`, browser, os, mobile };
}

/** "j***@mwangaza.test" */
export function maskEmail(email: string) {
  const [name, domain] = email.split('@');
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(6, name.length - 1)))}@${domain}`;
}

// ───── Two-step sign-in
export async function twoFactorState(tx: Tx, userId: string) {
  const row = (await tx.query<{ enabled_at: string | null; secret: string; last_used_step: number | null }>(`select enabled_at, secret, last_used_step from user_two_factor where user_id = $1`, [userId])).rows[0];
  return row ?? null;
}

/** When the user has two-step sign-in on, records a 10-minute challenge and returns its token. */
export async function startTwoFactorChallenge(tx: Tx, userId: string): Promise<string | null> {
  const tf = await twoFactorState(tx, userId);
  if (!tf?.enabled_at) return null;
  const token = newToken();
  await tx.query(`delete from login_challenges where user_id = $1 and (expires_at < now() or used_at is not null)`, [userId]);
  await tx.query(`insert into login_challenges (token_hash, user_id, expires_at) values ($1,$2, now() + interval '10 minutes')`, [sha256(token), userId]);
  return token;
}

/**
 * Checks a 6-digit authenticator code or a backup code for an enabled user. A TOTP step and a
 * backup code each work once. Returns which kind matched, or null.
 */
export async function verifySecondFactor(tx: Tx, userId: string, code: string): Promise<'totp' | 'backup' | null> {
  const tf = await twoFactorState(tx, userId);
  if (!tf?.enabled_at) return null;
  const clean = code.trim();
  if (/^\d{3}\s?\d{3}$/.test(clean)) {
    const step = verifyTotp(tf.secret, clean, tf.last_used_step == null ? null : Number(tf.last_used_step));
    if (step == null) return null;
    // Conditional update: two requests racing with the same code cannot both win.
    const r = await tx.query(`update user_two_factor set last_used_step = $2 where user_id = $1 and (last_used_step is null or last_used_step < $2) returning user_id`, [userId, step]);
    return r.rows.length ? 'totp' : null;
  }
  if (looksLikeBackupCode(clean)) {
    const r = await tx.query(`update user_backup_codes set used_at = now() where user_id = $1 and code_hash = $2 and used_at is null returning id`, [userId, hashBackupCode(clean)]);
    return r.rows.length ? 'backup' : null;
  }
  return null;
}

export async function issueBackupCodes(tx: Tx, userId: string): Promise<string[]> {
  const codes = newBackupCodes();
  await tx.query(`delete from user_backup_codes where user_id = $1`, [userId]);
  for (const code of codes) await tx.query(`insert into user_backup_codes (user_id, code_hash) values ($1,$2)`, [userId, hashBackupCode(code)]);
  return codes;
}

/** Opens a session after every sign-in step passed (mirrors the password-only login). */
export async function completeLogin(c: Context, tx: Tx, userId: string, how: string) {
  const inst = (
    await tx.query<{ institution_id: string }>(
      `select m.institution_id from memberships m join institutions i on i.id = m.institution_id
       where m.user_id = $1 and m.status = 'active' and i.status = 'active' order by m.created_at limit 1`,
      [userId],
    )
  ).rows[0];
  await tx.query('update users set last_login_at = now() where id = $1', [userId]);
  await createSession(c, tx, userId, inst?.institution_id ?? null);
  await audit(tx, { institutionId: inst?.institution_id ?? null, user: { id: userId } }, 'auth.login', 'user', userId, { secondFactor: how });
}

/** Institution to send account messages through (the user's first active school), if any. */
export async function homeInstitution(tx: Tx, userId: string): Promise<{ id: string; name: string; primary_color: string } | null> {
  return (
    (
      await tx.query<any>(
        `select i.id, i.name, i.primary_color from memberships m join institutions i on i.id = m.institution_id
         where m.user_id = $1 and m.status = 'active' and i.status = 'active' order by m.created_at limit 1`,
        [userId],
      )
    ).rows[0] ?? null
  );
}

export function tooMany(message = 'Too many attempts. Wait a few minutes and try again.') {
  return new HttpError(429, message);
}
