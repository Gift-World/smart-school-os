import type { Tx } from '../../core/db/client.js';
import { newToken, sha256 } from '../../core/identity/crypto.js';
import { HttpError } from '../../core/lib/http.js';

export const appUrl = () => process.env.APP_URL || 'http://localhost:5180';

/**
 * Creates a single-use invitation. Email/SMS delivery is not integrated yet, so the
 * link is returned for the admin to share; the token is stored only as a hash.
 */
export async function createInvitation(
  tx: Tx,
  args: { institutionId: string; invitedBy: string; email: string; fullName: string; roleKey: string; staffId?: string; guardianId?: string; studentId?: string },
) {
  const role = (await tx.query<{ id: string }>('select id from roles where key = $1', [args.roleKey])).rows[0];
  if (!role) throw new HttpError(422, `Unknown role "${args.roleKey}"`, { roleKey: ['Unknown role'] });
  const token = newToken();
  await tx.query(
    `insert into invitations (institution_id, email, full_name, role_id, staff_id, guardian_id, student_id, token_hash, invited_by, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + interval '7 days')`,
    [args.institutionId, args.email, args.fullName, role.id, args.staffId ?? null, args.guardianId ?? null, args.studentId ?? null, sha256(token), args.invitedBy],
  );
  return `${appUrl()}/invite/${token}`;
}
