/**
 * Owlbrain Network chat: direct and group conversations between staff of different schools.
 *
 *   - Only people who opted in (network_people.open_to_chat) can be messaged.
 *   - Schools that are connected chat straight away; otherwise the first message is a
 *     *message request* the other side accepts or declines. Until then only the sender
 *     can write, and only a few messages.
 *   - Only members can read a conversation (RLS). Anyone else gets a 404.
 *   - Either side can block (the conversation becomes read-only) or report it.
 *   - Clients poll (`?after=`) every few seconds while a conversation is open.
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, type Env, type TenantAuth } from '../../core/identity/context.js';
import type { Tx } from '../../core/db/client.js';
import { body, HttpError, zUuid, notFound, forbidden } from '../../core/lib/http.js';
import { schoolCards, personCards, personKey, rateLimit, notify, requireListed, mySchoolName } from './shared.js';

const j = <T,>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const zPerson = z.object({ institutionId: zUuid, userId: zUuid });
const zBody = z.string().trim().min(1, 'Type a message').max(2000);
export const REQUEST_MESSAGE_LIMIT = 2;

interface ThreadRow {
  id: string;
  kind: 'direct' | 'group';
  title: string | null;
  status: 'request' | 'active' | 'declined' | 'blocked';
  creatorSchoolId: string;
  creatorId: string;
  blockedBy: string | null;
  lastMessageAt: Date;
  lastReadAt: Date | null;
  members: { institutionId: string; userId: string; lastReadAt: string | null }[];
  last: { body: string; createdAt: string; institutionId: string; authorId: string } | null;
  unread: number;
}

const THREAD_SQL = `
  select t.id, t.kind, t.title, t.status, t.created_by_institution_id as "creatorSchoolId", t.created_by as "creatorId",
    t.blocked_by_institution_id as "blockedBy", t.last_message_at as "lastMessageAt", me.last_read_at as "lastReadAt",
    (select json_agg(json_build_object('institutionId', m.institution_id, 'userId', m.user_id, 'lastReadAt', m.last_read_at) order by m.joined_at)
       from network_thread_members m where m.thread_id = t.id) as members,
    (select row_to_json(x) from (select mm.body, mm.created_at as "createdAt", mm.institution_id as "institutionId", mm.author_user_id as "authorId"
       from network_messages mm where mm.thread_id = t.id order by mm.created_at desc limit 1) x) as last,
    (select count(*)::int from network_messages mm where mm.thread_id = t.id and mm.created_at > coalesce(me.last_read_at, '-infinity'::timestamptz)
       and not (mm.institution_id = $1 and mm.author_user_id = $2)) as unread
  from network_threads t
  join network_thread_members me on me.thread_id = t.id and me.institution_id = $1 and me.user_id = $2`;

async function threadRows(tx: Tx, auth: TenantAuth, id?: string): Promise<ThreadRow[]> {
  const rows = (
    await tx.query<ThreadRow>(
      `${THREAD_SQL} where ($3::uuid is null or t.id = $3) and (t.status <> 'declined' or t.created_by = $2)
       order by t.last_message_at desc limit 200`,
      [auth.institutionId, auth.user.id, id ?? null],
    )
  ).rows;
  return rows.map((r) => ({ ...r, members: j(r.members) ?? [], last: j(r.last) }));
}

async function presentThreads(auth: TenantAuth, rows: ThreadRow[]) {
  const allMembers = rows.flatMap((r) => r.members);
  const schools = await schoolCards(allMembers.map((m) => m.institutionId));
  const people = await personCards(allMembers);
  const isMe = (m: { institutionId: string; userId: string }) => m.institutionId === auth.institutionId && m.userId === auth.user.id;
  return rows.map((r) => {
    const others = r.members.filter((m) => !isMe(m));
    const members = r.members.map((m) => ({
      institutionId: m.institutionId,
      userId: m.userId,
      name: people[personKey(m.institutionId, m.userId)]?.name ?? 'Staff member',
      title: people[personKey(m.institutionId, m.userId)]?.title ?? null,
      school: schools[m.institutionId] ? { id: m.institutionId, name: schools[m.institutionId].name, primaryColor: schools[m.institutionId].primaryColor } : null,
      lastReadAt: m.lastReadAt,
      isMe: isMe(m),
    }));
    const other = members.find((m) => !m.isMe);
    const incomingRequest = r.status === 'request' && !(r.creatorSchoolId === auth.institutionId && r.creatorId === auth.user.id);
    return {
      id: r.id,
      kind: r.kind,
      title: r.kind === 'group' ? r.title ?? 'Group' : other ? other.name : 'Conversation',
      subtitle: r.kind === 'group' ? `${members.length} people · ${new Set(members.map((m) => m.institutionId)).size} schools` : other?.school?.name ?? '',
      status: r.status,
      incomingRequest,
      blockedByYou: r.status === 'blocked' && r.blockedBy === auth.institutionId,
      lastMessageAt: iso(r.lastMessageAt),
      lastReadAt: iso(r.lastReadAt),
      unread: r.unread,
      last: r.last
        ? { body: r.last.body, createdAt: r.last.createdAt, mine: r.last.institutionId === auth.institutionId && r.last.authorId === auth.user.id, authorName: people[personKey(r.last.institutionId, r.last.authorId)]?.name ?? null }
        : null,
      members,
      otherSchools: [...new Set(others.map((m) => m.institutionId))].length,
    };
  });
}

async function threadOr404(tx: Tx, auth: TenantAuth, id: string) {
  const [t] = await threadRows(tx, auth, id);
  if (!t) throw notFound('Conversation');
  return t;
}

async function insertMessage(tx: Tx, auth: TenantAuth, threadId: string, text: string) {
  const m = (
    await tx.query<{ id: string; createdAt: Date }>(
      `insert into network_messages (thread_id, institution_id, author_user_id, body) values ($1,$2,$3,$4) returning id, created_at as "createdAt"`,
      [threadId, auth.institutionId, auth.user.id, text],
    )
  ).rows[0];
  await tx.query(`update network_threads set last_message_at = $2 where id = $1`, [threadId, m.createdAt]);
  await tx.query(`update network_thread_members set last_read_at = $4 where thread_id = $1 and institution_id = $2 and user_id = $3`, [threadId, auth.institutionId, auth.user.id, m.createdAt]);
  return { id: m.id, createdAt: iso(m.createdAt)! };
}

/** Rules for writing into an existing conversation. */
async function assertCanWrite(tx: Tx, auth: TenantAuth, t: ThreadRow) {
  if (t.status === 'blocked') throw new HttpError(409, t.blockedBy === auth.institutionId ? 'You blocked this conversation. Unblock it to send messages.' : 'This conversation is closed.');
  if (t.status === 'declined') throw new HttpError(409, 'Your message request was declined.');
  if (t.status === 'request') {
    const mine = t.creatorSchoolId === auth.institutionId && t.creatorId === auth.user.id;
    if (!mine) throw new HttpError(409, 'Accept the message request to reply.');
    const sent = (await tx.query<{ n: number }>(`select count(*)::int as n from network_messages where thread_id = $1`, [t.id])).rows[0].n;
    if (sent >= REQUEST_MESSAGE_LIMIT) throw new HttpError(409, 'Wait for them to accept your message request before sending more.');
  }
}

/** A person other schools can message: opted in, at a listed school (RLS on network_people). */
async function contactable(tx: Tx, p: { institutionId: string; userId: string }) {
  return (await tx.query(`select 1 from network_people where institution_id = $1 and user_id = $2 and open_to_chat`, [p.institutionId, p.userId])).rows.length > 0;
}

export function registerChatRoutes(r: Hono<Env>) {
  r.get('/network/chat/threads', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const rows = await tenant(auth, (tx) => threadRows(tx, auth));
    return c.json(await presentThreads(auth, rows));
  });

  // People you can start a conversation with.
  r.get('/network/chat/contacts', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const rows = await tenant(auth, async (tx) =>
      (
        await tx.query<{ institutionId: string; userId: string; title: string | null; bio: string | null; connected: boolean }>(
          `select institution_id as "institutionId", user_id as "userId", title, bio,
             (institution_id = $1 or eduos_network_connected(institution_id, $1)) as connected
           from network_people where open_to_chat and not (institution_id = $1 and user_id = $2) and institution_id <> $1
           order by updated_at limit 300`,
          [auth.institutionId, auth.user.id],
        )
      ).rows,
    );
    const schools = await schoolCards(rows.map((r) => r.institutionId));
    const people = await personCards(rows);
    return c.json(
      rows
        .map((r) => ({
          institutionId: r.institutionId,
          userId: r.userId,
          name: people[personKey(r.institutionId, r.userId)]?.name ?? 'Staff member',
          title: r.title ?? people[personKey(r.institutionId, r.userId)]?.title ?? null,
          bio: r.bio,
          connected: r.connected,
          school: schools[r.institutionId] ?? null,
        }))
        .sort((a, b) => Number(b.connected) - Number(a.connected) || (a.school?.name ?? '').localeCompare(b.school?.name ?? '')),
    );
  });

  // Start a conversation (or continue the existing direct one with that person).
  r.post('/network/chat/threads', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const input = await body(
      c,
      z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('direct'), to: zPerson, message: zBody }),
        z.object({ kind: z.literal('group'), title: z.string().trim().min(2, 'Name the group').max(80), members: z.array(zPerson).min(2, 'Add at least two people').max(30), message: zBody }),
      ]),
    );
    rateLimit('message', auth.user.id);
    const me = await mySchoolName(auth);
    const result = await tenant(auth, async (tx) => {
      await requireListed(tx, auth);
      if (input.kind === 'direct') {
        if (input.to.institutionId === auth.institutionId) throw new HttpError(422, 'Network chat is for talking with other schools. Use Owlbrain messages for colleagues.');
        if (!(await contactable(tx, input.to))) throw notFound('Person');
        const existing = (
          await tx.query<{ id: string }>(
            `select t.id from network_threads t
             where t.kind = 'direct'
               and exists (select 1 from network_thread_members m where m.thread_id = t.id and m.institution_id = $1 and m.user_id = $2)
               and exists (select 1 from network_thread_members m where m.thread_id = t.id and m.institution_id = $3 and m.user_id = $4)
             order by (t.status <> 'declined') desc, t.created_at desc limit 1`,
            [auth.institutionId, auth.user.id, input.to.institutionId, input.to.userId],
          )
        ).rows[0];
        if (existing) {
          const t = await threadOr404(tx, auth, existing.id);
          if (t.status !== 'declined') {
            // Replying to an incoming request accepts it.
            if (t.status === 'request' && !(t.creatorSchoolId === auth.institutionId && t.creatorId === auth.user.id)) await tx.query(`update network_threads set status = 'active' where id = $1`, [t.id]);
            else await assertCanWrite(tx, auth, t);
            await insertMessage(tx, auth, t.id, input.message);
            return { id: t.id, created: false };
          }
        }
        rateLimit('thread', auth.user.id);
        const connected = (await tx.query<{ ok: boolean }>(`select eduos_network_connected($1, $2) as ok`, [auth.institutionId, input.to.institutionId])).rows[0].ok;
        const id = (
          await tx.query<{ id: string }>(`insert into network_threads (kind, status, created_by_institution_id, created_by) values ('direct', $1, $2, $3) returning id`, [connected ? 'active' : 'request', auth.institutionId, auth.user.id])
        ).rows[0].id;
        await tx.query(`insert into network_thread_members (thread_id, institution_id, user_id, last_read_at) values ($1,$2,$3, now()), ($1,$4,$5, null)`, [id, auth.institutionId, auth.user.id, input.to.institutionId, input.to.userId]);
        await insertMessage(tx, auth, id, input.message);
        if (!connected) {
          await notify(tx, auth, input.to, 'message_request', `${auth.user.fullName.split(' · ')[0]} from ${me} sent you a message request`, { threadId: id });
          await audit(tx, auth, 'network.chat.requested', 'network_thread', id, { to: input.to.institutionId });
        }
        return { id, created: true };
      }
      // Group: everyone must be open to chat, at your school or a connected school.
      rateLimit('thread', auth.user.id);
      const members = [...new Map(input.members.filter((m) => !(m.institutionId === auth.institutionId && m.userId === auth.user.id)).map((m) => [personKey(m.institutionId, m.userId), m])).values()];
      if (members.length < 2) throw new HttpError(422, 'Add at least two other people', { members: ['Add at least two other people'] });
      for (const m of members) {
        const ok = (
          await tx.query(`select 1 from network_people where institution_id = $1 and user_id = $2 and open_to_chat and (institution_id = $3 or eduos_network_connected(institution_id, $3))`, [m.institutionId, m.userId, auth.institutionId])
        ).rows.length;
        if (!ok) throw new HttpError(422, 'Groups can include people from your own school and schools you are connected with', { members: ['Someone in this list cannot be added'] });
      }
      const id = (
        await tx.query<{ id: string }>(`insert into network_threads (kind, title, status, created_by_institution_id, created_by) values ('group', $1, 'active', $2, $3) returning id`, [input.title, auth.institutionId, auth.user.id])
      ).rows[0].id;
      await tx.query(`insert into network_thread_members (thread_id, institution_id, user_id, last_read_at) values ($1,$2,$3, now())`, [id, auth.institutionId, auth.user.id]);
      for (const m of members) await tx.query(`insert into network_thread_members (thread_id, institution_id, user_id) values ($1,$2,$3)`, [id, m.institutionId, m.userId]);
      await insertMessage(tx, auth, id, input.message);
      await audit(tx, auth, 'network.chat.group_created', 'network_thread', id, { members: members.length });
      return { id, created: true };
    });
    return c.json(result, result.created ? 201 : 200);
  });

  // Messages (poll with ?after=<iso>). Opening a conversation marks it read unless ?peek=1.
  r.get('/network/chat/threads/:id/messages', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const id = zUuid.parse(c.req.param('id'));
    const q = z.object({ after: z.string().datetime({ offset: true }).optional(), before: z.string().datetime({ offset: true }).optional(), peek: z.string().optional() }).parse(c.req.query());
    const { thread, messages } = await tenant(auth, async (tx) => {
      const t = await threadOr404(tx, auth, id);
      const messages = (
        await tx.query<any>(
          `select * from (
             select id, institution_id as "institutionId", author_user_id as "authorId", body, created_at as "createdAt" from network_messages
             where thread_id = $1 and ($2::timestamptz is null or created_at > $2) and ($3::timestamptz is null or created_at < $3)
             order by created_at desc limit 150
           ) x order by "createdAt"`,
          [id, q.after ?? null, q.before ?? null],
        )
      ).rows;
      if (!q.peek && t.unread > 0) {
        await tx.query(`update network_thread_members set last_read_at = now() where thread_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id]);
        t.unread = 0;
      }
      return { thread: t, messages };
    });
    const [presented] = await presentThreads(auth, [thread]);
    const names = Object.fromEntries(presented.members.map((m) => [personKey(m.institutionId, m.userId), m]));
    return c.json({
      thread: presented,
      messages: messages.map((m) => ({
        id: m.id,
        body: m.body,
        createdAt: iso(m.createdAt),
        mine: m.institutionId === auth.institutionId && m.authorId === auth.user.id,
        author: { name: names[personKey(m.institutionId, m.authorId)]?.name ?? 'Staff member', school: names[personKey(m.institutionId, m.authorId)]?.school?.name ?? null },
      })),
      canWrite:
        thread.status === 'active' || (thread.status === 'request' && !presented.incomingRequest && messages.length < REQUEST_MESSAGE_LIMIT),
    });
  });

  r.post('/network/chat/threads/:id/messages', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const id = zUuid.parse(c.req.param('id'));
    const { body: text } = await body(c, z.object({ body: zBody }));
    rateLimit('message', auth.user.id);
    const m = await tenant(auth, async (tx) => {
      const t = await threadOr404(tx, auth, id);
      await assertCanWrite(tx, auth, t);
      return insertMessage(tx, auth, id, text);
    });
    return c.json({ id: m.id, body: text, createdAt: m.createdAt, mine: true }, 201);
  });

  r.post('/network/chat/threads/:id/respond', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const id = zUuid.parse(c.req.param('id'));
    const { action } = await body(c, z.object({ action: z.enum(['accept', 'decline']) }));
    await tenant(auth, async (tx) => {
      const t = await threadOr404(tx, auth, id);
      if (t.status !== 'request') throw new HttpError(409, 'This request has already been answered');
      if (t.creatorSchoolId === auth.institutionId && t.creatorId === auth.user.id) throw forbidden('Only the person you wrote to can answer this request');
      await tx.query(`update network_threads set status = $2 where id = $1`, [id, action === 'accept' ? 'active' : 'declined']);
      await tx.query(`update network_thread_members set last_read_at = now() where thread_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id]);
      await audit(tx, auth, `network.chat.request_${action === 'accept' ? 'accepted' : 'declined'}`, 'network_thread', id);
    });
    return c.json({ ok: true });
  });

  r.post('/network/chat/threads/:id/block', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const id = zUuid.parse(c.req.param('id'));
    const { blocked } = await body(c, z.object({ blocked: z.boolean() }));
    await tenant(auth, async (tx) => {
      const t = await threadOr404(tx, auth, id);
      if (blocked) {
        if (t.status === 'blocked') return;
        await tx.query(`update network_threads set status = 'blocked', blocked_by_institution_id = $2 where id = $1`, [id, auth.institutionId]);
      } else {
        if (t.status !== 'blocked') return;
        if (t.blockedBy !== auth.institutionId) throw forbidden('Only the school that blocked this conversation can unblock it');
        await tx.query(`update network_threads set status = 'active', blocked_by_institution_id = null where id = $1`, [id]);
      }
      await audit(tx, auth, blocked ? 'network.chat.blocked' : 'network.chat.unblocked', 'network_thread', id);
    });
    return c.json({ ok: true });
  });

  r.post('/network/chat/threads/:id/report', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const id = zUuid.parse(c.req.param('id'));
    const input = await body(c, z.object({ reason: z.enum(['spam', 'inappropriate', 'misleading', 'harassment', 'other']), details: z.string().trim().max(500).optional(), block: z.boolean().default(false) }));
    rateLimit('report', auth.user.id);
    await tenant(auth, async (tx) => {
      await threadOr404(tx, auth, id);
      const rid = (
        await tx.query<{ id: string }>(
          `insert into network_reports (thread_id, reporter_institution_id, reporter_user_id, reason, details) values ($1,$2,$3,$4,$5) returning id`,
          [id, auth.institutionId, auth.user.id, input.reason, input.details || null],
        )
      ).rows[0].id;
      if (input.block) await tx.query(`update network_threads set status = 'blocked', blocked_by_institution_id = $2 where id = $1 and status <> 'blocked'`, [id, auth.institutionId]);
      await audit(tx, auth, 'network.chat.reported', 'network_report', rid, { threadId: id, reason: input.reason, blocked: input.block });
    });
    return c.json({ ok: true }, 201);
  });

  r.post('/network/chat/threads/:id/leave', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const id = zUuid.parse(c.req.param('id'));
    await tenant(auth, async (tx) => {
      const t = await threadOr404(tx, auth, id);
      if (t.kind !== 'group') throw new HttpError(422, 'You can leave group conversations only. Block a direct conversation instead.');
      await tx.query(`delete from network_thread_members where thread_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id]);
      await audit(tx, auth, 'network.chat.left', 'network_thread', id);
    });
    return c.json({ ok: true });
  });
}

/** Unread messages across the caller's open conversations. */
export async function unreadMessages(tx: Tx, auth: TenantAuth) {
  return (
    await tx.query<{ n: number }>(
      `select count(*)::int as n from network_messages mm
       join network_thread_members me on me.thread_id = mm.thread_id and me.institution_id = $1 and me.user_id = $2
       join network_threads t on t.id = mm.thread_id and t.status in ('active','request')
       where mm.created_at > coalesce(me.last_read_at, '-infinity'::timestamptz) and not (mm.institution_id = $1 and mm.author_user_id = $2)`,
      [auth.institutionId, auth.user.id],
    )
  ).rows[0].n;
}
