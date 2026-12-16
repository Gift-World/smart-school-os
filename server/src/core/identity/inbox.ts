import { Hono } from 'hono';
import { withSystem } from '../db/client.js';
import { can, requireAuth, type Env } from './context.js';
import type { Tx } from '../db/client.js';

// Until migration 0028 is applied the read marker is missing: everything then counts as new.
let seenReady = false;
async function seenColumnReady(tx: Tx) {
  if (seenReady) return true;
  seenReady = (await tx.query(`select 1 from pg_attribute where attrelid = to_regclass('users') and attname = 'notifications_seen_at' and not attisdropped`)).rows.length > 0;
  return seenReady;
}

/**
 * The notification bell: messages the school sent to this person (SMS/email copies and in-app
 * notes such as cover duty or leave decisions) plus recent announcements for their audience.
 * Secrets (password-reset links, codes) never appear here.
 */
export const inboxRoutes = new Hono<Env>();

const HIDDEN = ['password_reset', 'password_changed', 'signin_code', 'signup_code', 'device_code'];

const LINKS: [RegExp, string][] = [
  [/^exam_paper/, '/app/papers'],
  [/^lesson_cover/, '/app/timetable'],
  [/^leave/, '/app/leave'],
  [/^expense/, '/app/receipts'],
  [/^homework/, '/app/homework'],
  [/^boarding|^sickbay/, '/app/boarding'],
  [/^job_/, '/app/support?tab=jobs'],
  [/^support_(offer|nomination)/, '/app/support?tab=scholarships'],
  [/^support_/, '/app/support'],
];

inboxRoutes.get('/me/notifications', async (c) => {
  const auth = requireAuth(c);
  if (!auth.institutionId) return c.json({ items: [], unread: 0 });
  // Someone can be staff and a parent at once: they get the news for each.
  const audiences = ['all', ...new Set(auth.roles.map((r) => (r.dashboard === 'parent' ? 'parents' : r.dashboard === 'student' ? 'students' : 'staff')))];
  const seeAnnouncements = can(auth as any, 'announcements.view') || can(auth as any, 'announcements.publish');
  const out = await withSystem(async (tx) => {
    const ready = await seenColumnReady(tx);
    const seen = ready ? (await tx.query<{ at: string | null }>(`select to_jsonb(u)->>'notifications_seen_at' as at from users u where id = $1`, [auth.user.id])).rows[0]?.at ?? null : null;
    const msgs = (
      await tx.query<any>(
        `select * from (
           select distinct on (template, coalesce(entity_id, id::text)) id::text, template, body, created_at as at
           from notifications
           where institution_id = $1 and to_user_id = $2 and not (template = any($3)) and created_at > now() - interval '60 days'
           order by template, coalesce(entity_id, id::text), created_at desc) x
         order by at desc limit 30`,
        [auth.institutionId, auth.user.id, HIDDEN],
      )
    ).rows;
    const anns = seeAnnouncements
      ? (
          await tx.query<any>(
            `select id::text, title, body, published_at as at from announcements
             where institution_id = $1 and audience && $2 and published_at > now() - interval '30 days' order by published_at desc limit 10`,
            [auth.institutionId, audiences],
          )
        ).rows
      : [];
    const items = [
      ...msgs.map((m) => ({
        id: `n:${m.id}`,
        kind: 'message',
        title: titleFor(m.template),
        topic: topicFor(m.template),
        body: String(m.body).replace(/\s+/g, ' ').slice(0, 280),
        at: m.at,
        link: LINKS.find(([re]) => re.test(m.template))?.[1] ?? null,
      })),
      ...anns.map((a) => ({ id: `a:${a.id}`, kind: 'announcement', title: a.title, body: String(a.body).replace(/\s+/g, ' ').slice(0, 280), at: a.at, link: '/app/announcements' })),
    ]
      .sort((x, y) => +new Date(y.at) - +new Date(x.at))
      .slice(0, 30)
      .map((i) => ({ ...i, unread: !seen || +new Date(i.at) > +new Date(seen) }));
    return { items, unread: items.filter((i) => i.unread).length };
  });
  return c.json(out);
});

inboxRoutes.post('/me/notifications/read', async (c) => {
  const auth = requireAuth(c);
  await withSystem(async (tx) => {
    if (await seenColumnReady(tx)) await tx.query('update users set notifications_seen_at = now() where id = $1', [auth.user.id]);
  });
  return c.json({ ok: true });
});

/** Stable key for the app to translate the title (the English title stays as a fallback). */
function topicFor(template: string): string {
  const t = template.toLowerCase();
  if (t.startsWith('job_')) return 'jobs';
  if (t.startsWith('support_')) return 'support';
  if (t.startsWith('expense')) return 'expense'; // a staff receipt, not a fee payment
  if (t.includes('receipt')) return 'payment';
  if (t.includes('fee')) return 'fees';
  if (t.includes('absence')) return 'attendance';
  if (t.includes('cover')) return 'cover';
  if (t.includes('homework')) return 'homework';
  if (t.includes('leave')) return 'leave';
  if (t.includes('meeting')) return 'meeting';
  if (t.includes('note')) return 'note';
  if (t.startsWith('boarding') || t.includes('sickbay')) return 'boarding';
  return 'school';
}

function titleFor(template: string): string {
  const t = template.toLowerCase();
  if (t.startsWith('job_')) return 'Jobs';
  if (t.startsWith('support_')) return 'Support';
  if (t.startsWith('expense')) return 'Receipt';
  if (t.includes('receipt')) return 'Payment received';
  if (t.includes('fee') || t.includes('reminder') && t.startsWith('fees')) return 'Fees';
  if (t.includes('absence')) return 'Attendance';
  if (t.includes('cover')) return 'Cover lesson';
  if (t.includes('homework')) return 'Homework';
  if (t.includes('leave')) return 'Leave';
  if (t.includes('meeting')) return 'Meeting';
  if (t.includes('note')) return 'Note';
  if (t.startsWith('boarding') || t.includes('sickbay')) return 'Boarding';
  return 'Message from school';
}
