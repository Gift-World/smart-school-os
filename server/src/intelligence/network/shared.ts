/**
 * Shared helpers for Owlbrain Network 2.0 (feed, events, chat, notifications).
 *
 * Reads of network content always run in the caller's tenant context, so RLS decides what
 * is visible (see migration 0016). Only *decoration* (a school's public name and colour,
 * a person's display name and job title) is looked up in system context, and only for ids
 * that came out of an RLS-scoped query or the opted-in directory.
 */
import { withSystem, type Tx } from '../../core/db/client.js';
import { HttpError } from '../../core/lib/http.js';
import type { TenantAuth } from '../../core/identity/context.js';

export interface SchoolCard {
  id: string;
  name: string;
  type: string;
  region: string | null;
  primaryColor: string;
  logoUrl: string | null;
}
export interface PersonCard {
  userId: string;
  institutionId: string;
  name: string;
  title: string | null;
}

/** Public cards for schools (name, type, region, colour). */
export async function schoolCards(ids: string[]): Promise<Record<string, SchoolCard>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return {};
  return withSystem(async (tx) =>
    Object.fromEntries(
      (
        await tx.query<SchoolCard>(
          `select id, name, institution_type as type, region, primary_color as "primaryColor", logo_url as "logoUrl" from institutions where id = any($1::uuid[])`,
          [uniq],
        )
      ).rows.map((r) => [r.id, r]),
    ),
  );
}

/** Display name and job title for (institution, user) pairs. Never email or phone. */
export async function personCards(pairs: { institutionId: string; userId: string }[]): Promise<Record<string, PersonCard>> {
  const key = (i: string, u: string) => `${i}:${u}`;
  const uniq = [...new Map(pairs.filter((p) => p.userId).map((p) => [key(p.institutionId, p.userId), p])).values()];
  if (!uniq.length) return {};
  return withSystem(async (tx) => {
    const rows = (
      await tx.query<{ institutionId: string; userId: string; name: string; staffTitle: string | null; netTitle: string | null }>(
        `select x.inst as "institutionId", u.id as "userId", u.full_name as name,
           (select s.job_title from staff s where s.user_id = u.id and s.institution_id = x.inst limit 1) as "staffTitle",
           (select np.title from network_people np where np.user_id = u.id and np.institution_id = x.inst) as "netTitle"
         from unnest($1::uuid[], $2::uuid[]) as x(inst, uid) join users u on u.id = x.uid`,
        [uniq.map((p) => p.institutionId), uniq.map((p) => p.userId)],
      )
    ).rows;
    return Object.fromEntries(
      rows.map((r) => [key(r.institutionId, r.userId), { userId: r.userId, institutionId: r.institutionId, name: displayName(r.name), title: r.netTitle ?? r.staffTitle ?? null }]),
    );
  });
}
export const personKey = (institutionId: string, userId: string) => `${institutionId}:${userId}`;

/** "Charles · Super Admin" → "Charles". */
export function displayName(full: string) {
  return full.split(' · ')[0].trim();
}

export async function isListed(tx: Tx, institutionId: string): Promise<boolean> {
  return (await tx.query<{ ok: boolean }>(`select eduos_network_listed($1) as ok`, [institutionId])).rows[0]?.ok ?? false;
}

export async function requireListed(tx: Tx, auth: TenantAuth) {
  if (!(await isListed(tx, auth.institutionId)))
    throw new HttpError(409, 'List your school in the Owlbrain Network directory first, so other schools can see who you are.');
}

// ───── Rate limits (per user, in memory; move to a shared store for multi-instance deploys)
const LIMITS = {
  post: { max: 8, windowMs: 10 * 60_000, msg: 'You have posted a lot in the last few minutes. Please wait a little before posting again.' },
  comment: { max: 30, windowMs: 5 * 60_000, msg: 'You are commenting very quickly. Please wait a minute.' },
  message: { max: 40, windowMs: 60_000, msg: 'You are sending messages very quickly. Please wait a moment.' },
  thread: { max: 15, windowMs: 60 * 60_000, msg: 'You have started many new conversations this hour. Please try again later.' },
  report: { max: 10, windowMs: 60 * 60_000, msg: 'Thank you. You have sent many reports this hour; our team will review them.' },
} as const;
const hits = new Map<string, number[]>();
export function rateLimit(kind: keyof typeof LIMITS, userId: string) {
  const l = LIMITS[kind];
  const now = Date.now();
  const k = `${kind}:${userId}`;
  const recent = (hits.get(k) ?? []).filter((t) => now - t < l.windowMs);
  if (recent.length >= l.max) throw new HttpError(429, l.msg);
  recent.push(now);
  hits.set(k, recent);
}

export type NotificationKind = 'connection_request' | 'connection_accepted' | 'reaction' | 'comment' | 'rsvp' | 'follow' | 'message_request' | 'report';

/**
 * Tell another school (or one person there) about something the caller did. Runs in the
 * caller's tenant context: RLS pins the actor to the caller and the recipient to a listed school.
 */
export async function notify(
  tx: Tx,
  auth: TenantAuth,
  to: { institutionId: string; userId?: string | null },
  kind: NotificationKind,
  text: string,
  ref: { postId?: string; threadId?: string } = {},
) {
  if (to.institutionId === auth.institutionId) return;
  if (!(await isListed(tx, to.institutionId))) return;
  await tx.query(
    `insert into network_notifications (institution_id, user_id, actor_institution_id, actor_user_id, kind, post_id, thread_id, text) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [to.institutionId, to.userId ?? null, auth.institutionId, auth.user.id, kind, ref.postId ?? null, ref.threadId ?? null, text.slice(0, 300)],
  );
}

/** Name of the caller's school (for notification text). */
export async function mySchoolName(auth: TenantAuth) {
  return (await schoolCards([auth.institutionId]))[auth.institutionId]?.name ?? 'A school';
}
