import type { Tx } from '../../core/db/client.js';
import { newToken, sha256 } from '../../core/identity/crypto.js';
import { HttpError } from '../../core/lib/http.js';
import { emailLayout, sendDirectEmail } from '../../core/messaging/outbox.js';
import { EMAIL, languageByEmail, type Lang } from '../../core/messaging/lang.js';

export const appUrl = () =>
  process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:5180');

/**
 * Creates a single-use invitation for any role the school has (except Owner). The person who
 * invites chooses the role. The token is stored only as a hash; the link is returned so the
 * caller can email it (sendInvitationEmail) and also show it for sharing by WhatsApp/SMS.
 */
export async function createInvitation(
  tx: Tx,
  args: { institutionId: string; invitedBy: string; email: string; fullName: string; roleKey: string; phone?: string | null; staffId?: string; guardianId?: string; studentId?: string },
) {
  if (args.roleKey === 'owner') throw new HttpError(422, 'The Owner role cannot be given by invitation', { roleKey: ['Not allowed'] });
  const role = (await tx.query<{ id: string }>('select id from roles where key = $1', [args.roleKey])).rows[0];
  if (!role) throw new HttpError(422, `Unknown role "${args.roleKey}"`, { roleKey: ['Unknown role'] });
  // A newer invitation for the same person replaces any older unused one.
  await tx.query(`update invitations set expires_at = now() where lower(email) = lower($1) and accepted_at is null and expires_at > now()`, [args.email]);
  const token = newToken();
  await tx.query(
    `insert into invitations (institution_id, email, full_name, role_id, staff_id, guardian_id, student_id, token_hash, invited_by, expires_at, phone)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + interval '14 days', $10)`,
    [args.institutionId, args.email, args.fullName, role.id, args.staffId ?? null, args.guardianId ?? null, args.studentId ?? null, sha256(token), args.invitedBy, args.phone ?? null],
  );
  return `${appUrl()}/invite/${token}`;
}

/** Emails the invitation (awaited, so it also works on serverless hosts). Never throws. */
export async function sendInvitationEmail(tx: Tx, o: { to: string; fullName: string; url: string; roleKey: string; invitedBy: string }) {
  // Someone who already has an account here gets it in the language they chose.
  return sendInvitationWith(await invitationMeta(tx, o.roleKey, o.invitedBy), { ...o, lang: await languageByEmail(tx, o.to) });
}

export type InvitationMeta = { school?: string; role?: string; inviter?: string } | undefined;

/** School, role and inviter names for the email (one query, reused for bulk invitations). */
export async function invitationMeta(tx: Tx, roleKey: string, invitedBy: string): Promise<InvitationMeta> {
  return (
    await tx.query<any>(
      `select i.name as school, r.name as role, u.full_name as inviter
       from institutions i, roles r, users u where i.id = r.institution_id and r.key = $1 and u.id = $2 limit 1`,
      [roleKey, invitedBy],
    )
  ).rows[0];
}

/** Sends one invitation email from already-loaded names; no database work. */
export async function sendInvitationWith(meta: InvitationMeta, o: { to: string; fullName: string; url: string; lang?: Lang }) {
  const w = EMAIL.invitation(o.lang ?? 'en', { school: meta?.school ?? null, inviter: meta?.inviter ?? null, role: meta?.role ?? null, firstName: o.fullName.split(' ')[0] });
  const { text, html } = emailLayout({
    preheader: w.preheader,
    heading: w.heading,
    paragraphs: w.paragraphs,
    button: { label: w.button, url: o.url },
    from: w.from,
    lang: o.lang,
  });
  return sendDirectEmail({ to: o.to, subject: w.subject, text, html });
}
