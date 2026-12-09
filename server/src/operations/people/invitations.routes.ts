import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body } from '../../core/lib/http.js';
import type { Tx } from '../../core/db/client.js';
import { createInvitation, invitationMeta, sendInvitationWith, type InvitationMeta } from './invite.js';

/**
 * Re-sending invitations that nobody has accepted yet (staff and guardians), e.g. after a bulk
 * import or when the school's email was not set up when people were first invited.
 *
 * Every pending invitation gets a fresh 14-day link (the old link stops working) and is emailed
 * after the database transaction commits. Gmail SMTP allows about 500 emails a day, so one call
 * sends at most MAX_PER_CALL and reports how many are left for the next one.
 */
export const invitationRoutes = new Hono<Env>();

export const MAX_PER_CALL = 200;
const LEADERSHIP = ['principal', 'deputy'];

type Pending = { id: string; email: string; fullName: string; roleKey: string; phone: string | null; staffId: string | null; guardianId: string | null; studentId: string | null; kind: 'staff' | 'guardian' };

/** The newest pending (unaccepted, unexpired) invitation per email address. */
async function pendingInvitations(tx: Tx, auth: TenantAuth, scope: 'all' | 'staff' | 'guardians'): Promise<Pending[]> {
  const rows = (
    await tx.query<Pending>(
      `select distinct on (lower(i.email)) i.id, i.email, i.full_name as "fullName", r.key as "roleKey", i.phone, i.staff_id as "staffId", i.guardian_id as "guardianId",
         i.student_id as "studentId", case when r.key = 'parent' or i.guardian_id is not null then 'guardian' else 'staff' end as kind
       from invitations i join roles r on r.id = i.role_id
       where i.accepted_at is null and i.expires_at > now() and r.key not in ('owner', 'student')
         and not exists (select 1 from users u join memberships m on m.user_id = u.id where lower(u.email) = lower(i.email) and m.role_id = i.role_id)
       order by lower(i.email), i.created_at desc`,
    )
  ).rows;
  // Only leaders may hand out leadership roles, so only they re-send those invitations.
  const leadership = can(auth, 'roles.manage');
  return rows
    .filter((r) => scope === 'all' || (scope === 'staff' ? r.kind === 'staff' : r.kind === 'guardian'))
    .filter((r) => leadership || !LEADERSHIP.includes(r.roleKey))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.fullName.localeCompare(b.fullName));
}

invitationRoutes.get('/invitations/pending', async (c) => {
  const auth = requirePerm(c, 'users.invite');
  const rows = await tenant(auth, (tx) => pendingInvitations(tx, auth, 'all'));
  const staff = rows.filter((r) => r.kind === 'staff').length;
  return c.json({ total: rows.length, staff, guardians: rows.length - staff, maxPerCall: MAX_PER_CALL });
});

invitationRoutes.post('/invitations/resend-pending', async (c) => {
  const auth = requirePerm(c, 'users.invite');
  const input = await body(c, z.object({ scope: z.enum(['all', 'staff', 'guardians']).default('all') }));
  // 1. Fresh links inside one transaction (the old links stop working).
  const { batch, remaining, metas } = await tenant(auth, async (tx) => {
    const all = await pendingInvitations(tx, auth, input.scope);
    const batch: (Pending & { url: string })[] = [];
    for (const p of all.slice(0, MAX_PER_CALL)) {
      const url = await createInvitation(tx, {
        institutionId: auth.institutionId, invitedBy: auth.user.id, email: p.email, fullName: p.fullName, roleKey: p.roleKey, phone: p.phone,
        staffId: p.staffId ?? undefined, guardianId: p.guardianId ?? undefined, studentId: p.studentId ?? undefined,
      });
      batch.push({ ...p, url });
    }
    const metas = new Map<string, InvitationMeta>();
    for (const key of new Set(batch.map((b) => b.roleKey))) metas.set(key, await invitationMeta(tx, key, auth.user.id));
    await audit(tx, auth, 'invitations.resent', 'institution', auth.institutionId, { scope: input.scope, count: batch.length });
    return { batch, remaining: Math.max(0, all.length - batch.length), metas };
  });
  // 2. Email after the commit, so a slow mail server never holds the transaction open.
  let sent = 0, simulated = 0;
  const failed: { name: string; email: string }[] = [];
  for (const b of batch) {
    const r = await sendInvitationWith(metas.get(b.roleKey), { to: b.email, fullName: b.fullName, url: b.url });
    if (r === 'sent') sent++;
    else if (r === 'simulated') simulated++;
    else failed.push({ name: b.fullName, email: b.email });
  }
  return c.json({
    renewed: batch.length,
    sent,
    simulated,
    failed: failed.length,
    failedTo: failed.slice(0, 20),
    remaining,
    staff: batch.filter((b) => b.kind === 'staff').length,
    guardians: batch.filter((b) => b.kind === 'guardian').length,
  });
});
