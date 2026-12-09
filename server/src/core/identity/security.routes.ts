import { Hono } from 'hono';
import { z } from 'zod';
import QRCode from 'qrcode';
import { withSystem } from '../db/client.js';
import { body, HttpError, zEmail, zUuid } from '../lib/http.js';
import { requireAuth, clearSessionCookie, audit, demoLoginEnabled, type Env } from './context.js';
import { hashPassword, verifyPassword, newToken, sha256 } from './crypto.js';
import { queueMessage, sendDirectEmail, emailLayout, appUrl } from '../messaging/outbox.js';
import { newTotpSecret, otpauthUrl, verifyTotp, BACKUP_CODE_COUNT } from './totp.js';
import {
  zNewPassword, rateLimit, clientIp, describeDevice, maskEmail, twoFactorState, verifySecondFactor, issueBackupCodes, completeLogin, homeInstitution, tooMany,
} from './security.js';

/**
 * Account security: forgot / reset password, change password, sessions and two-step sign-in.
 * Mounted at /api/auth beside authRoutes. Secrets (reset tokens, TOTP secrets, backup codes,
 * login challenges) live in tables only the system context can read.
 */
export const securityRoutes = new Hono<Env>();

const RESET_MINUTES = 30;
const LEADER_ROLES = ['owner', 'principal', 'finance'];

const forgotByIp = rateLimit(10, 15 * 60_000);
const forgotByEmail = rateLimit(3, 15 * 60_000);
const resetByIp = rateLimit(20, 15 * 60_000);
const verifyByIp = rateLimit(20, 15 * 60_000);
const passwordCheckByUser = rateLimit(10, 15 * 60_000);

const FORGOT_MESSAGE = `If an account uses that email, we have sent it a link to choose a new password. The link works for ${RESET_MINUTES} minutes.`;

// ───────────── Forgot / reset password
securityRoutes.post('/password/forgot', async (c) => {
  const input = await body(c, z.object({ email: zEmail }));
  if (!forgotByIp(clientIp(c))) throw tooMany('Too many reset requests from this network. Try again in 15 minutes.');
  // Same answer whether or not the account exists, and whether or not we actually sent anything.
  const response: { ok: true; message: string; devResetUrl?: string } = { ok: true, message: FORGOT_MESSAGE };
  if (!forgotByEmail(input.email)) return c.json(response);

  const user = await withSystem(async (tx) => (await tx.query<any>('select id, email, full_name, phone from users where lower(email) = $1', [input.email])).rows[0]);
  if (!user) return c.json(response);

  const token = newToken();
  const url = `${appUrl()}/reset-password/${token}`;
  const delivery = await withSystem(async (tx) => {
    // Only the newest link works.
    await tx.query(`update password_resets set used_at = now() where user_id = $1 and used_at is null`, [user.id]);
    await tx.query(`insert into password_resets (user_id, token_hash, expires_at, requested_ip) values ($1,$2, now() + interval '${RESET_MINUTES} minutes', $3)`, [user.id, sha256(token), clientIp(c)]);
    const inst = await homeInstitution(tx, user.id);
    const first = String(user.full_name).split(' ')[0];
    const mail = (link: string) =>
      emailLayout({
        from: inst?.name ?? 'Owlbrain',
        accent: inst?.primary_color,
        heading: 'Choose a new password',
        preheader: `Reset your Owlbrain password. The link works for ${RESET_MINUTES} minutes.`,
        paragraphs: [`Hello ${first},`, `Someone (hopefully you) asked to reset the password for your Owlbrain account, ${user.email}. Choose a new one with the button below. The link works once, for ${RESET_MINUTES} minutes.`],
        button: { label: 'Choose a new password', url: link },
        footnote: 'If you did not ask for this, you can ignore this email: your password stays the same. Nobody from Owlbrain or your school will ever ask you for your password.',
      });
    if (inst) {
      // The outbox keeps a redacted copy: staff who can read the outbox must never see a working link.
      const redacted = mail('[reset link hidden]');
      const real = mail(url);
      await queueMessage(tx, {
        institutionId: inst.id, channel: 'email', to: user.email, toName: user.full_name, toUserId: user.id, template: 'password_reset',
        subject: 'Reset your Owlbrain password', body: redacted.text, sensitiveBody: real.text, html: real.html, entity: 'user', entityId: user.id,
      });
      if (user.phone)
        await queueMessage(tx, {
          institutionId: inst.id, channel: 'sms', to: user.phone, toName: user.full_name, toUserId: user.id, template: 'password_reset',
          body: `Owlbrain: a password reset was requested for ${user.email}. Use the link we sent [hidden]. Not you? Ignore this message.`,
          sensitiveBody: `Owlbrain: reset your password at ${url} (works for ${RESET_MINUTES} min). Not you? Ignore this message.`,
          entity: 'user', entityId: user.id,
        });
      return 'outbox';
    }
    return 'direct';
  });
  if (delivery === 'direct') {
    const real = emailLayout({ heading: 'Choose a new password', paragraphs: [`Someone asked to reset the password for your Owlbrain account, ${user.email}. The link works once, for ${RESET_MINUTES} minutes.`], button: { label: 'Choose a new password', url }, footnote: 'If you did not ask for this, ignore this email.' });
    await sendDirectEmail({ to: user.email, subject: 'Reset your Owlbrain password', text: real.text, html: real.html });
  }
  if (demoLoginEnabled()) response.devResetUrl = url;
  return c.json(response);
});

async function findReset(token: string) {
  return withSystem(
    async (tx) =>
      (
        await tx.query<any>(
          `select pr.id, pr.user_id, pr.used_at, pr.expires_at < now() as expired, u.email from password_resets pr join users u on u.id = pr.user_id where pr.token_hash = $1`,
          [sha256(token)],
        )
      ).rows[0],
  );
}

const resetGone = () => new HttpError(410, 'This reset link has expired or was already used. Ask for a new one.');

/** Lets the page say whether the link still works before the user types a password. */
securityRoutes.get('/password/reset/:token', async (c) => {
  if (!resetByIp(clientIp(c))) throw tooMany();
  const r = await findReset(c.req.param('token'));
  if (!r || r.used_at || r.expired) throw resetGone();
  return c.json({ ok: true, email: maskEmail(r.email) });
});

securityRoutes.post('/password/reset', async (c) => {
  if (!resetByIp(clientIp(c))) throw tooMany();
  const input = await body(c, z.object({ token: z.string().min(20).max(200), password: zNewPassword }));
  const r = await findReset(input.token);
  if (!r || r.used_at || r.expired) throw resetGone();
  const hash = await hashPassword(input.password);
  const current = c.get('auth');
  await withSystem(async (tx) => {
    const used = await tx.query(`update password_resets set used_at = now() where id = $1 and used_at is null returning id`, [r.id]);
    if (!used.rows.length) throw resetGone(); // lost a race with another tab
    await tx.query(`update password_resets set used_at = now() where user_id = $1 and used_at is null`, [r.user_id]);
    await tx.query(`update users set password_hash = $2, password_changed_at = now() where id = $1`, [r.user_id, hash]);
    // Everyone else signed in as this person is signed out; this browser stays signed in if it was.
    const keep = current && current.user.id === r.user_id ? current.sessionId : null;
    await tx.query(`delete from sessions where user_id = $1 and ($2::uuid is null or id <> $2)`, [r.user_id, keep]);
    await tx.query(`delete from login_challenges where user_id = $1`, [r.user_id]);
    await audit(tx, { institutionId: null, user: { id: r.user_id } }, 'auth.password_reset', 'user', r.user_id);
    await notifyPasswordChanged(tx, r.user_id);
  });
  return c.json({ ok: true });
});

async function notifyPasswordChanged(tx: import('../db/client.js').Tx, userId: string) {
  const u = (await tx.query<any>(`select email, full_name from users where id = $1`, [userId])).rows[0];
  const inst = await homeInstitution(tx, userId);
  if (!u || !inst) return;
  const mail = emailLayout({
    from: inst.name,
    accent: inst.primary_color,
    heading: 'Your password was changed',
    paragraphs: [`Hello ${String(u.full_name).split(' ')[0]},`, 'The password for your Owlbrain account was just changed, and other devices were signed out.', 'If this was you, there is nothing else to do. If it was not, reset your password straight away and tell your school administrator.'],
    button: { label: 'Reset my password', url: `${appUrl()}/forgot-password` },
  });
  await queueMessage(tx, { institutionId: inst.id, channel: 'email', to: u.email, toName: u.full_name, toUserId: userId, template: 'password_changed', subject: 'Your Owlbrain password was changed', body: mail.text, html: mail.html, entity: 'user', entityId: userId });
}

// ───────────── Change password (signed in)
securityRoutes.post('/password/change', async (c) => {
  const auth = requireAuth(c);
  if (!passwordCheckByUser(auth.user.id)) throw tooMany();
  const input = await body(c, z.object({ currentPassword: z.string().min(1, 'Enter your current password').max(200), newPassword: zNewPassword }));
  const u = await withSystem(async (tx) => (await tx.query<any>('select password_hash from users where id = $1', [auth.user.id])).rows[0]);
  if (!(await verifyPassword(input.currentPassword, u?.password_hash ?? null))) throw new HttpError(422, 'Your current password is not right', { currentPassword: ['Not right'] });
  if (input.currentPassword === input.newPassword) throw new HttpError(422, 'Choose a password you have not used here', { newPassword: ['Same as the current password'] });
  const hash = await hashPassword(input.newPassword);
  const signedOut = await withSystem(async (tx) => {
    await tx.query(`update users set password_hash = $2, password_changed_at = now() where id = $1`, [auth.user.id, hash]);
    const r = await tx.query(`delete from sessions where user_id = $1 and id <> $2 returning id`, [auth.user.id, auth.sessionId]);
    await tx.query(`update password_resets set used_at = now() where user_id = $1 and used_at is null`, [auth.user.id]);
    await audit(tx, auth, 'auth.password_changed', 'user', auth.user.id, { otherSessionsSignedOut: r.rows.length });
    await notifyPasswordChanged(tx, auth.user.id);
    return r.rows.length;
  });
  return c.json({ ok: true, otherSessionsSignedOut: signedOut });
});

// ───────────── Overview + sessions
securityRoutes.get('/security', async (c) => {
  const auth = requireAuth(c);
  const data = await withSystem(async (tx) => {
    await tx.query(`update sessions set last_seen_at = now() where id = $1`, [auth.sessionId]);
    const u = (await tx.query<any>(`select password_changed_at, created_at, password_hash is not null as has_password from users where id = $1`, [auth.user.id])).rows[0];
    const tf = await twoFactorState(tx, auth.user.id);
    const left = (await tx.query<{ n: number }>(`select count(*)::int as n from user_backup_codes where user_id = $1 and used_at is null`, [auth.user.id])).rows[0].n;
    const sessions = (await tx.query<{ n: number }>(`select count(*)::int as n from sessions where user_id = $1 and expires_at > now()`, [auth.user.id])).rows[0].n;
    return {
      email: auth.user.email,
      hasPassword: !!u?.has_password,
      passwordChangedAt: u?.password_changed_at ?? null,
      twoFactor: { enabled: !!tf?.enabled_at, enabledAt: tf?.enabled_at ?? null, backupCodesLeft: tf?.enabled_at ? left : 0, backupCodesTotal: BACKUP_CODE_COUNT },
      // Leaders hold the keys to money and learner records: nudge them towards two-step sign-in.
      recommendTwoFactor: !tf?.enabled_at && (auth.user.isPlatformAdmin || auth.roles.some((r) => LEADER_ROLES.includes(r.key))),
      sessionCount: sessions,
      demoMode: demoLoginEnabled(),
    };
  });
  return c.json(data);
});

securityRoutes.get('/sessions', async (c) => {
  const auth = requireAuth(c);
  const rows = await withSystem(async (tx) => {
    await tx.query(`update sessions set last_seen_at = now() where id = $1`, [auth.sessionId]);
    return (
      await tx.query<any>(
        `select s.id, s.ip, s.user_agent, s.created_at, coalesce(s.last_seen_at, s.created_at) as last_seen_at, s.expires_at, i.name as institution_name
         from sessions s left join institutions i on i.id = s.institution_id
         where s.user_id = $1 and s.expires_at > now() order by (s.id = $2) desc, coalesce(s.last_seen_at, s.created_at) desc`,
        [auth.user.id, auth.sessionId],
      )
    ).rows;
  });
  return c.json(
    rows.map((s) => ({
      id: s.id,
      ...describeDevice(s.user_agent),
      ip: s.ip,
      institutionName: s.institution_name,
      signedInAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      expiresAt: s.expires_at,
      current: s.id === auth.sessionId,
    })),
  );
});

securityRoutes.post('/sessions/:id/revoke', async (c) => {
  const auth = requireAuth(c);
  const id = zUuid.parse(c.req.param('id'));
  const r = await withSystem(async (tx) => {
    const del = await tx.query(`delete from sessions where id = $1 and user_id = $2 returning id`, [id, auth.user.id]);
    if (del.rows.length) await audit(tx, auth, 'auth.session_revoked', 'session', id);
    return del.rows.length;
  });
  if (!r) throw new HttpError(404, 'That session has already ended');
  if (id === auth.sessionId) clearSessionCookie(c);
  return c.json({ ok: true, signedOutHere: id === auth.sessionId });
});

securityRoutes.post('/sessions/revoke-others', async (c) => {
  const auth = requireAuth(c);
  const n = await withSystem(async (tx) => {
    const r = await tx.query(`delete from sessions where user_id = $1 and id <> $2 returning id`, [auth.user.id, auth.sessionId]);
    await audit(tx, auth, 'auth.sessions_revoked', 'user', auth.user.id, { count: r.rows.length });
    return r.rows.length;
  });
  return c.json({ ok: true, signedOut: n });
});

// ───────────── Two-step sign-in (TOTP)
async function checkPassword(userId: string, password: string) {
  if (!passwordCheckByUser(userId)) throw tooMany();
  const u = await withSystem(async (tx) => (await tx.query<any>('select password_hash from users where id = $1', [userId])).rows[0]);
  if (!(await verifyPassword(password, u?.password_hash ?? null))) throw new HttpError(422, 'That password is not right', { password: ['Not right'] });
}

/** Step 1: confirm the password, get a fresh secret as a QR code and a manual key. Not active yet. */
securityRoutes.post('/2fa/setup', async (c) => {
  const auth = requireAuth(c);
  const input = await body(c, z.object({ password: z.string().min(1, 'Enter your password').max(200) }));
  await checkPassword(auth.user.id, input.password);
  const secret = newTotpSecret();
  await withSystem(async (tx) => {
    const tf = await twoFactorState(tx, auth.user.id);
    if (tf?.enabled_at) throw new HttpError(409, 'Two-step sign-in is already on');
    await tx.query(
      `insert into user_two_factor (user_id, secret) values ($1,$2) on conflict (user_id) do update set secret = excluded.secret, enabled_at = null, last_used_step = null, created_at = now()`,
      [auth.user.id, secret],
    );
  });
  const url = otpauthUrl(secret, auth.user.email);
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 240, errorCorrectionLevel: 'M', color: { dark: '#101B2D', light: '#FFFFFF' } });
  return c.json({ secret, manualKey: secret.match(/.{1,4}/g)!.join(' '), otpauthUrl: url, qr });
});

/** Step 2: the first code from the app switches it on and returns 8 backup codes (shown once). */
securityRoutes.post('/2fa/enable', async (c) => {
  const auth = requireAuth(c);
  if (!passwordCheckByUser(auth.user.id)) throw tooMany();
  const input = await body(c, z.object({ code: z.string().trim().min(6).max(12) }));
  const codes = await withSystem(async (tx) => {
    const tf = await twoFactorState(tx, auth.user.id);
    if (!tf) throw new HttpError(409, 'Start again: set up two-step sign-in first');
    if (tf.enabled_at) throw new HttpError(409, 'Two-step sign-in is already on');
    const step = verifyTotp(tf.secret, input.code, null);
    if (step == null) throw new HttpError(422, 'That code did not match. Check the time on your phone is set automatically, then try the newest code.', { code: ['Did not match'] });
    await tx.query(`update user_two_factor set enabled_at = now(), last_used_step = $2 where user_id = $1`, [auth.user.id, step]);
    const backup = await issueBackupCodes(tx, auth.user.id);
    await audit(tx, auth, 'auth.2fa_enabled', 'user', auth.user.id);
    return backup;
  });
  return c.json({ ok: true, backupCodes: codes });
});

securityRoutes.post('/2fa/disable', async (c) => {
  const auth = requireAuth(c);
  const input = await body(c, z.object({ password: z.string().min(1, 'Enter your password').max(200), code: z.string().trim().min(6, 'Enter a code from your app or a backup code').max(12) }));
  await checkPassword(auth.user.id, input.password);
  await withSystem(async (tx) => {
    const ok = await verifySecondFactor(tx, auth.user.id, input.code);
    if (!ok) throw new HttpError(422, 'That code did not match', { code: ['Did not match'] });
    await tx.query(`delete from user_two_factor where user_id = $1`, [auth.user.id]);
    await tx.query(`delete from user_backup_codes where user_id = $1`, [auth.user.id]);
    await tx.query(`delete from login_challenges where user_id = $1`, [auth.user.id]);
    await audit(tx, auth, 'auth.2fa_disabled', 'user', auth.user.id);
  });
  return c.json({ ok: true });
});

/** New set of backup codes (the old ones stop working). Needs a current code. */
securityRoutes.post('/2fa/backup-codes', async (c) => {
  const auth = requireAuth(c);
  if (!passwordCheckByUser(auth.user.id)) throw tooMany();
  const input = await body(c, z.object({ code: z.string().trim().min(6).max(12) }));
  const codes = await withSystem(async (tx) => {
    const ok = await verifySecondFactor(tx, auth.user.id, input.code);
    if (!ok) throw new HttpError(422, 'That code did not match', { code: ['Did not match'] });
    const backup = await issueBackupCodes(tx, auth.user.id);
    await audit(tx, auth, 'auth.2fa_backup_codes_renewed', 'user', auth.user.id);
    return backup;
  });
  return c.json({ ok: true, backupCodes: codes });
});

/** Second step of sign-in: the challenge from /login plus a code. Opens the session. */
securityRoutes.post('/2fa/verify', async (c) => {
  if (!verifyByIp(clientIp(c))) throw tooMany('Too many sign-in attempts. Try again in 15 minutes.');
  const input = await body(c, z.object({ challenge: z.string().min(20).max(200), code: z.string().trim().min(1, 'Enter the code').max(20) }));
  const result = await withSystem(async (tx) => {
    const ch = (
      await tx.query<any>(`select id, user_id, attempts from login_challenges where token_hash = $1 and used_at is null and expires_at > now()`, [sha256(input.challenge)])
    ).rows[0];
    if (!ch) return { error: new HttpError(410, 'This sign-in has timed out. Enter your email and password again.') };
    if (ch.attempts >= 5) {
      await tx.query(`update login_challenges set used_at = now() where id = $1`, [ch.id]);
      return { error: new HttpError(429, 'Too many wrong codes. Enter your email and password again.') };
    }
    const how = await verifySecondFactor(tx, ch.user_id, input.code);
    if (!how) {
      await tx.query(`update login_challenges set attempts = attempts + 1 where id = $1`, [ch.id]);
      return { error: new HttpError(401, 'That code did not match. Try the newest code in your app.', { code: ['Did not match'] }) };
    }
    await tx.query(`update login_challenges set used_at = now() where id = $1`, [ch.id]);
    await completeLogin(c, tx, ch.user_id, how);
    const left = how === 'backup' ? (await tx.query<{ n: number }>(`select count(*)::int as n from user_backup_codes where user_id = $1 and used_at is null`, [ch.user_id])).rows[0].n : null;
    return { how, left };
  });
  // Wrong codes are counted even though we answer with an error, so the transaction must commit first.
  if ('error' in result) throw result.error;
  return c.json({ ok: true, usedBackupCode: result.how === 'backup', backupCodesLeft: result.left });
});
