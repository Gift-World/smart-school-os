import { Hono } from 'hono';
import { z } from 'zod';
import { audit, can, requireAuth, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { withSystem, type Tx } from '../../core/db/client.js';
import { body, forbidden, HttpError, notFound, query, zUuid } from '../../core/lib/http.js';
import { displayName, rateLimit } from '../../intelligence/network/shared.js';
import { cards, staffOnly } from '../profiles/routes.js';
import {
  chatReady, checkFile, departmentGroup, directKey, here, iso, membersOf, missingDepartmentGroups, namesLearner, ONLINE_SECONDS, openChat, unreadChats, type Member,
} from './service.js';

/**
 * Staff chat: one-to-one, groups and channels.
 *   one tick    the message is saved
 *   two ticks   it has reached the other person's app
 *   two green   they have opened the chat
 * Colleagues chat straight away. People at other schools must be connected first (see profiles).
 * The app asks for news every couple of seconds while a chat is open, and rests when it is hidden.
 */
export const chatRoutes = new Hono<Env>();

const id404 = (c: any, name = 'id', what = 'Chat') => {
  const r = zUuid.safeParse(c.req.param(name));
  if (!r.success) throw notFound(what);
  return r.data;
};
const zText = z.string().trim().max(4000, 'That message is too long');
const zTitle = z.string().trim().min(2, 'Give it a name').max(60);
const EMOJI = ['👍', '❤️', '😂', '😮', '🙏', '👏', '🎉', '✅'];
const leads = (auth: TenantAuth) => can(auth, 'institution.manage', 'staff.manage');
const first = (auth: TenantAuth) => displayName(auth.user.fullName);

interface Thread { id: string; kind: 'direct' | 'group' | 'channel'; title: string | null; about: string | null; institutionId: string; departmentId: string | null; openToAsk: boolean; lastMessageAt: Date; role: 'admin' | 'member'; muted: boolean; read: Date | null; joinedAt: Date }
const THREAD = `select t.id, t.kind, t.title, t.about, t.institution_id as "institutionId", t.department_id as "departmentId", t.open_to_ask as "openToAsk", t.last_message_at as "lastMessageAt",
    me.role, me.muted, me.last_read_at as read, me.joined_at as "joinedAt"
  from chat_threads t join chat_members me on me.thread_id = t.id and me.user_id = $1 and me.institution_id = $2`;

async function mine(tx: Tx, auth: TenantAuth, id: string): Promise<Thread> {
  const t = (await tx.query<Thread>(`${THREAD} where t.id = $3`, [auth.user.id, auth.institutionId, id])).rows[0];
  if (!t) throw notFound('Chat');
  return t;
}
const adminOf = (t: Thread) => {
  if (t.kind === 'direct') throw new HttpError(422, 'This is a chat between two people');
  if (t.role !== 'admin') throw forbidden('Only an admin of this group can do that');
};
async function note(tx: Tx, auth: TenantAuth, threadId: string, text: string) {
  await tx.query(`insert into chat_messages (thread_id, institution_id, user_id, kind, body) values ($1,$2,$3,'note',$4)`, [threadId, auth.institutionId, auth.user.id, text]);
  await tx.query(`update chat_threads set last_message_at = now() where id = $1`, [threadId]);
}

type Cards = Map<string, Awaited<ReturnType<typeof cards>>[number]>;
const look = async (people: { institutionId: string; userId: string }[]): Promise<Cards> => {
  const uniq = [...new Map(people.map((p) => [p.userId, p])).values()];
  return new Map((await cards(uniq)).map((p) => [p.userId, p]));
};
async function presence(tx: Tx, userIds: string[]) {
  if (!userIds.length) return new Map<string, { online: boolean; lastSeen: string | null }>();
  const rows = (await tx.query<{ id: string; at: Date; on: boolean }>(`select user_id as id, last_seen_at as at, last_seen_at > now() - interval '${ONLINE_SECONDS} seconds' as on from chat_presence where user_id = any($1::uuid[])`, [userIds])).rows;
  return new Map(rows.map((r) => [r.id, { online: r.on, lastSeen: iso(r.at) }]));
}

/** The earliest moment by which everyone else had it / had read it. Null while someone has not. */
function ticks(members: Member[], me: string) {
  const others = members.filter((m) => m.userId !== me && m.active); // someone who has left the school never holds the ticks back
  const least = (pick: (m: Member) => Date | null) => (others.length && others.every((m) => pick(m)) ? iso(new Date(Math.min(...others.map((m) => new Date(pick(m)!).getTime())))) : null);
  return { delivered: least((m) => m.delivered), read: least((m) => m.read) };
}

// ───── The list on the left
chatRoutes.get('/chat/threads', async (c) => {
  const auth = staffOnly(c);
  const missing = await tenant(auth, async (tx) => ((await chatReady(tx)) ? missingDepartmentGroups(tx, auth) : null));
  if (!missing) return c.json({ available: false, threads: [], requests: 0 });
  for (const d of missing) await departmentGroup(auth.institutionId, d);
  const r = await tenant(auth, async (tx) => {
    await here(tx, auth);
    const threads = (
      await tx.query<Thread & { last: any; unread: number; asking: number }>(
        `${THREAD.replace(
          '\n  from',
          `,
    (select row_to_json(x) from (select m.id, m.kind, m.body, m.user_id as "userId", m.created_at as "createdAt", m.deleted_at is not null as deleted, f.mime, f.name as file
       from chat_messages m left join chat_files f on f.id = m.file_id where m.thread_id = t.id order by m.created_at desc limit 1) x) as last,
    (select count(*)::int from chat_messages m where m.thread_id = t.id and m.created_at > coalesce(me.last_read_at, me.joined_at - interval '1 second') and m.user_id is distinct from $1 and m.kind = 'text' and m.deleted_at is null) as unread,
    (case when me.role = 'admin' then (select count(*)::int from chat_requests q where q.thread_id = t.id) else 0 end) as asking
  from`,
        )} order by t.last_message_at desc limit 200`,
        [auth.user.id, auth.institutionId],
      )
    ).rows;
    const members = await membersOf(tx, threads.map((t) => t.id));
    const others = members.filter((m) => m.userId !== auth.user.id && threads.find((t) => t.id === m.thread_id)?.kind === 'direct');
    return { threads, members, seen: await presence(tx, others.map((m) => m.userId)), reports: leads(auth) ? (await tx.query<{ n: number }>(`select count(*)::int as n from chat_reports where status = 'open'`)).rows[0].n : 0 };
  });
  const who = await look(r.members.filter((m) => m.userId !== auth.user.id));
  return c.json({
    available: true,
    reports: r.reports,
    canReview: leads(auth),
    threads: r.threads.map((t) => {
      const ms = r.members.filter((m) => m.thread_id === t.id);
      const other = t.kind === 'direct' ? ms.find((m) => m.userId !== auth.user.id) : undefined;
      const card = other && who.get(other.userId);
      const last = typeof t.last === 'string' ? JSON.parse(t.last) : t.last;
      const typing = ms.filter((m) => m.typing && m.userId !== auth.user.id).map((m) => who.get(m.userId)?.name.split(' ')[0]).filter(Boolean);
      return {
        id: t.id,
        kind: t.kind,
        title: t.kind === 'direct' ? (card?.name ?? 'Someone who left') : (t.title ?? 'Group'),
        subtitle: t.kind === 'direct' ? [card?.titles[0], card && card.institutionId !== auth.institutionId ? card.school?.name : null].filter(Boolean).join(' · ') : null,
        photoUrl: card?.photoUrl ?? null,
        departmentId: t.departmentId,
        crossSchool: ms.some((m) => m.institutionId !== auth.institutionId),
        people: ms.length,
        muted: t.muted,
        unread: t.unread,
        asking: t.asking,
        online: other ? (r.seen.get(other.userId)?.online ?? false) : false,
        typing,
        lastAt: last ? iso(last.createdAt) : iso(t.lastMessageAt),
        last: last
          ? {
              text: last.deleted ? 'Message deleted' : last.body || (last.file ? (last.mime.startsWith('image/') ? 'Photo' : last.file) : ''),
              file: last.deleted || !last.file ? null : last.mime.startsWith('image/') ? 'photo' : 'file',
              mine: last.userId === auth.user.id,
              by: last.kind === 'note' || t.kind === 'direct' ? null : (who.get(last.userId)?.name.split(' ')[0] ?? null),
              note: last.kind === 'note',
              createdAt: iso(last.createdAt),
            }
          : null,
        ticks: ticks(ms, auth.user.id),
      };
    }),
  });
});

/** A light "anything new?" for the app's badge. Also what makes two ticks appear on the sender's side. */
chatRoutes.get('/chat/unread', async (c) => {
  const auth = requireAuth(c);
  if (!auth.institutionId || !can(auth as TenantAuth, 'attendance.clock', 'staff.view')) return c.json({ unread: 0 });
  return c.json(
    await tenant(auth as TenantAuth, async (tx) => {
      if (!(await chatReady(tx))) return { unread: 0 };
      await here(tx, auth as TenantAuth);
      // The same quick check also says who is waiting for an answer elsewhere.
      const w = (
        await tx.query<{ people: number; titles: number }>(
          `select (select count(*)::int from people_connections where to_user_id = $1 and status = 'pending') as people,
             ${can(auth as TenantAuth, 'staff.manage') ? `(select count(*)::int from staff_titles where status = 'asked')` : '0'} as titles`,
          [auth.user.id],
        )
      ).rows[0];
      return { unread: await unreadChats(tx, auth as TenantAuth), ...w };
    }),
  );
});

// ───── Starting a chat
chatRoutes.post('/chat/direct', async (c) => {
  const auth = staffOnly(c);
  const { userId } = await body(c, z.object({ userId: zUuid }));
  if (userId === auth.user.id) throw new HttpError(422, 'That is you');
  const id = await tenant(auth, async (tx) => {
    await openChat(tx);
    const k = (await tx.query<{ colleague: boolean; connected: boolean }>(`select eduos_is_colleague($1) as colleague, eduos_people_connected($1, $2) as connected`, [userId, auth.user.id])).rows[0];
    const key = directKey(auth.user.id, userId);
    const had = (await tx.query<{ id: string }>(`${THREAD} where t.direct_key = $3`, [auth.user.id, auth.institutionId, key])).rows[0];
    if (had) return had.id;
    if (!k.colleague && !k.connected) throw new HttpError(409, 'Connect with them first, then you can chat');
    const inst = k.colleague
      ? auth.institutionId
      : (
          await tx.query<{ id: string }>(`select case when from_user_id = $1 then from_institution_id else to_institution_id end as id from people_connections where status = 'accepted' and $1 in (from_user_id, to_user_id) and $2 in (from_user_id, to_user_id)`, [
            userId, auth.user.id,
          ])
        ).rows[0].id;
    rateLimit('thread', auth.user.id);
    const made = (await tx.query<{ id: string }>(`insert into chat_threads (kind, institution_id, created_by, direct_key) values ('direct', $1, $2, $3) returning id`, [auth.institutionId, auth.user.id, key])).rows[0].id;
    await tx.query(`insert into chat_members (thread_id, institution_id, user_id) values ($1,$2,$3)`, [made, auth.institutionId, auth.user.id]);
    await tx.query(`insert into chat_members (thread_id, institution_id, user_id) values ($1,$2,$3)`, [made, inst, userId]);
    return made;
  });
  return c.json({ id });
});

chatRoutes.get('/chat/department/:departmentId', async (c) => {
  const auth = staffOnly(c);
  const departmentId = id404(c, 'departmentId', 'Department');
  await tenant(auth, openChat);
  const id = await departmentGroup(auth.institutionId, departmentId);
  if (!id) throw notFound('Department');
  await tenant(auth, (tx) => mine(tx, auth, id));
  return c.json({ id });
});

/** Which school each person would join from: here for colleagues, theirs for connected people. */
async function place(tx: Tx, auth: TenantAuth, userIds: string[]) {
  const ids = [...new Set(userIds)].filter((u) => u !== auth.user.id);
  const here = new Set((await tx.query<{ id: string }>(`select distinct user_id as id from school_people where user_id = any($1::uuid[])`, [ids])).rows.map((r) => r.id));
  const links = (
    await tx.query<{ id: string; inst: string }>(
      `select case when from_user_id = $1 then to_user_id else from_user_id end as id, case when from_user_id = $1 then to_institution_id else from_institution_id end as inst from people_connections where status = 'accepted'`,
      [auth.user.id],
    )
  ).rows;
  return ids.map((u) => {
    const institutionId = here.has(u) ? auth.institutionId : links.find((l) => l.id === u)?.inst;
    if (!institutionId) throw new HttpError(422, 'You can add people from your school and people you are connected with');
    return { userId: u, institutionId };
  });
}
const names = (who: Cards, people: { userId: string }[]) => {
  const xs = people.map((p) => who.get(p.userId)?.name ?? 'someone');
  return xs.length > 4 ? `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} others` : xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0];
};

chatRoutes.post('/chat/groups', async (c) => {
  const auth = staffOnly(c);
  const input = await body(
    c,
    z.object({ kind: z.enum(['group', 'channel']), title: zTitle, about: z.string().trim().max(300).nullable().optional(), userIds: z.array(zUuid).min(1, 'Add at least one person').max(250), openToAsk: z.boolean().default(false) }),
  );
  rateLimit('thread', auth.user.id);
  const people = await tenant(auth, async (tx) => (await openChat(tx), place(tx, auth, input.userIds)));
  if (!people.length) throw new HttpError(422, 'Add at least one person', { userIds: ['Add at least one person'] });
  const who = await look(people);
  const id = await tenant(auth, async (tx) => {
    const id = (
      await tx.query<{ id: string }>(`insert into chat_threads (kind, title, about, institution_id, created_by, open_to_ask) values ($1,$2,$3,$4,$5,$6) returning id`, [
        input.kind, input.title, input.about || null, auth.institutionId, auth.user.id, input.openToAsk,
      ])
    ).rows[0].id;
    await tx.query(`insert into chat_members (thread_id, institution_id, user_id, role, last_read_at) values ($1,$2,$3,'admin', now())`, [id, auth.institutionId, auth.user.id]);
    for (const p of people) await tx.query(`insert into chat_members (thread_id, institution_id, user_id) values ($1,$2,$3)`, [id, p.institutionId, p.userId]);
    await note(tx, auth, id, `${first(auth)} made this ${input.kind} and added ${names(who, people)}`);
    await audit(tx, auth, `chat.${input.kind}_created`, 'chat_thread', id, { title: input.title, people: people.length + 1 });
    return id;
  });
  return c.json({ id }, 201);
});

// ───── Groups you can ask to join
chatRoutes.get('/chat/discover', async (c) => {
  const auth = staffOnly(c);
  const rows = await tenant(auth, async (tx) =>
    (await chatReady(tx))
      ? (
          await tx.query<{ id: string; kind: string; title: string; about: string | null; asked: boolean }>(
            `select t.id, t.kind, t.title, t.about, exists (select 1 from chat_requests q where q.thread_id = t.id and q.user_id = $1) as asked
             from chat_threads t where t.open_to_ask and t.kind <> 'direct' and t.institution_id = $2 and eduos_chat_role(t.id) is null order by t.title`,
            [auth.user.id, auth.institutionId],
          )
        ).rows
      : [],
  );
  const n = rows.length ? await withSystem(async (tx) => (await tx.query<{ id: string; n: number }>(`select thread_id as id, count(*)::int as n from chat_members where thread_id = any($1::uuid[]) group by 1`, [rows.map((r) => r.id)])).rows) : [];
  return c.json(rows.map((r) => ({ ...r, people: n.find((x) => x.id === r.id)?.n ?? 0 })));
});
chatRoutes.post('/chat/threads/:id/ask', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  await tenant(auth, async (tx) => {
    const t = (await tx.query<{ ok: boolean }>(`select open_to_ask and eduos_chat_role(id) is null as ok from chat_threads where id = $1 and institution_id = $2`, [id, auth.institutionId])).rows[0];
    if (!t?.ok) throw notFound('Group');
    await tx.query(`insert into chat_requests (thread_id, institution_id, user_id) values ($1,$2,$3) on conflict do nothing`, [id, auth.institutionId, auth.user.id]);
  });
  return c.json({ ok: true });
});

// ───── One chat
chatRoutes.get('/chat/threads/:id', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const q = query(c, z.object({ after: z.string().datetime({ offset: true }).optional(), before: z.string().datetime({ offset: true }).optional(), around: zUuid.optional(), peek: z.string().optional() }));
  const r = await tenant(auth, async (tx) => {
    await openChat(tx);
    const t = await mine(tx, auth, id);
    const now = (await tx.query<{ now: Date }>(`select clock_timestamp() as now`)).rows[0].now;
    await here(tx, auth);
    // A search result: load from that message onward, however old it is.
    const from = q.around ? (await tx.query<{ at: Date }>(`select created_at as at from chat_messages where id = $1 and thread_id = $2`, [q.around, id])).rows[0]?.at : null;
    const messages = (
      await tx.query<any>(
        `select m.id, m.kind, m.body, m.user_id as "userId", m.institution_id as "institutionId", m.created_at as "createdAt", m.edited_at is not null as edited, m.deleted_at is not null as deleted,
           f.id as "fileId", f.name as "fileName", f.mime, f.size, p.id as "replyId", p.body as "replyBody", p.user_id as "replyUser", p.deleted_at is not null as "replyDeleted", pf.name as "replyFile",
           (select json_agg(json_build_object('emoji', x.emoji, 'userId', x.user_id) order by x.created_at) from chat_reactions x where x.message_id = m.id) as reactions
         from (select * from chat_messages where thread_id = $1 and ($2::timestamptz is null or changed_at > $2) and ($3::timestamptz is null or created_at < $3) and ($4::timestamptz is null or created_at >= $4 - interval '1 hour')
               order by created_at desc limit $5) m
         left join chat_files f on f.id = m.file_id left join chat_messages p on p.id = m.reply_to left join chat_files pf on pf.id = p.file_id order by m.created_at`,
        [id, q.after ?? null, q.before ?? null, from ?? null, from ? 400 : 60],
      )
    ).rows;
    const unread = t.read ? new Date(t.read) < new Date(t.lastMessageAt) : true;
    if (!q.peek && unread) await tx.query(`update chat_members set last_read_at = clock_timestamp() where thread_id = $1 and user_id = $2`, [id, auth.user.id]);
    const members = await membersOf(tx, [id]);
    const canWrite = (await tx.query<{ ok: boolean }>(`select eduos_chat_can_write($1) as ok`, [id])).rows[0].ok;
    const seen = await presence(tx, members.filter((m) => m.userId !== auth.user.id).map((m) => m.userId));
    const asking = t.role === 'admin' ? (await tx.query<{ userId: string; institutionId: string }>(`select user_id as "userId", institution_id as "institutionId" from chat_requests where thread_id = $1 order by created_at`, [id])).rows : [];
    return { t, now, messages, members, canWrite, seen, asking };
  });
  const { t, members } = r;
  const gone = r.messages.filter((m) => m.userId && !members.some((x) => x.userId === m.userId)).map((m) => ({ userId: m.userId, institutionId: m.institutionId }));
  const who = await look([...members, ...gone, ...r.asking]);
  const name = (u: string | null) => (u === auth.user.id ? 'You' : ((u && who.get(u)?.name) || 'Someone who left'));
  const other = t.kind === 'direct' ? members.find((m) => m.userId !== auth.user.id) : undefined;
  const card = other && who.get(other.userId);
  const crossSchool = members.some((m) => m.institutionId !== auth.institutionId);
  return c.json({
    // A little overlap: two people writing in the same instant never miss each other's message.
    cursor: new Date(new Date(r.now).getTime() - 3000).toISOString(),
    more: !q.after && r.messages.length >= 60,
    thread: {
      id: t.id,
      kind: t.kind,
      title: t.kind === 'direct' ? (card?.name ?? 'Someone who left') : t.title,
      about: t.about,
      subtitle: t.kind === 'direct' ? [card?.titles.slice(0, 2).join(' · '), crossSchool ? card?.school?.name : null].filter(Boolean).join(' · ') : null,
      photoUrl: card?.photoUrl ?? null,
      userId: other?.userId ?? null,
      departmentId: t.departmentId,
      openToAsk: t.openToAsk,
      role: t.role,
      muted: t.muted,
      crossSchool,
      canWrite: r.canWrite,
      online: other ? (r.seen.get(other.userId)?.online ?? false) : false,
      lastSeen: other ? (r.seen.get(other.userId)?.lastSeen ?? null) : null,
      typing: members.filter((m) => m.typing && m.userId !== auth.user.id).map((m) => name(m.userId).split(' ')[0]),
      ticks: ticks(members, auth.user.id),
    },
    members: members.map((m) => ({
      userId: m.userId, name: name(m.userId), title: who.get(m.userId)?.titles.slice(0, 2).join(' · ') ?? null, photoUrl: who.get(m.userId)?.photoUrl ?? null,
      school: m.institutionId === auth.institutionId ? null : (who.get(m.userId)?.school?.name ?? null), role: m.role, me: m.userId === auth.user.id, read: iso(m.read), delivered: iso(m.delivered),
      online: m.userId === auth.user.id || (r.seen.get(m.userId)?.online ?? false),
    })),
    asking: r.asking.map((a) => ({ userId: a.userId, name: name(a.userId), title: who.get(a.userId)?.titles[0] ?? null, photoUrl: who.get(a.userId)?.photoUrl ?? null })),
    messages: r.messages.map((m) => ({
      id: m.id,
      kind: m.kind,
      body: m.deleted ? '' : m.body,
      createdAt: iso(m.createdAt),
      mine: m.userId === auth.user.id,
      userId: m.userId,
      by: name(m.userId),
      school: m.institutionId === auth.institutionId ? null : (who.get(m.userId)?.school?.name ?? null),
      edited: m.edited,
      deleted: m.deleted,
      file: m.fileId && !m.deleted ? { id: m.fileId, name: m.fileName, mime: m.mime, size: m.size, url: `/api/chat/files/${m.fileId}` } : null,
      reply: m.replyId ? { id: m.replyId, by: name(m.replyUser), body: m.replyDeleted ? 'Message deleted' : (m.replyBody || m.replyFile || '').slice(0, 160) } : null,
      reactions: ((typeof m.reactions === 'string' ? JSON.parse(m.reactions) : m.reactions) ?? []).map((x: any) => ({ emoji: x.emoji, by: name(x.userId), mine: x.userId === auth.user.id })),
    })),
  });
});

chatRoutes.post('/chat/threads/:id/messages', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const input = await body(
    c,
    z.object({ id: zUuid.optional(), body: zText.default(''), replyTo: zUuid.nullable().optional(), file: z.object({ name: z.string().trim().min(1).max(120), data: z.string().max(4_300_000, 'That file is too big. Send one under 3 MB.') }).nullable().optional(), sure: z.boolean().default(false) }),
  );
  if (!input.body && !input.file) throw new HttpError(422, 'Type a message');
  rateLimit('message', auth.user.id);
  const file = input.file ? checkFile(input.file.name, input.file.data) : null;
  const m = await tenant(auth, async (tx) => {
    await openChat(tx);
    const t = await mine(tx, auth, id);
    if (!(await tx.query<{ ok: boolean }>(`select eduos_chat_can_write($1) as ok`, [id])).rows[0].ok)
      throw new HttpError(409, t.kind === 'channel' ? 'Only admins write in this channel' : 'You are no longer connected, so this chat is closed');
    // Learner details stay in the school: ask before a child's name leaves it.
    if (!input.sure && input.body && (await tx.query(`select 1 from chat_members where thread_id = $1 and institution_id <> $2 limit 1`, [id, auth.institutionId])).rows.length) {
      const child = await namesLearner(tx, input.body);
      if (child) throw new HttpError(428, `This message names ${child}, a learner at your school, and people from another school are in this chat.`);
    }
    if (input.replyTo && !(await tx.query(`select 1 from chat_messages where id = $1 and thread_id = $2`, [input.replyTo, id])).rows.length) input.replyTo = null;
    // The phone gives each message its id, so sending again after a lost signal never doubles it.
    if (input.id) {
      const had = (await tx.query<any>(`select id, created_at as "createdAt" from chat_messages where id = $1 and user_id = $2`, [input.id, auth.user.id])).rows[0];
      if (had) return had;
    }
    const fileId = file
      ? (await tx.query<{ id: string }>(`insert into chat_files (thread_id, institution_id, user_id, name, mime, size, data) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [id, auth.institutionId, auth.user.id, input.file!.name, file.mime, file.size, file.base64])).rows[0].id
      : null;
    const m = (
      await tx.query<{ id: string; createdAt: Date }>(
        `insert into chat_messages (id, thread_id, institution_id, user_id, body, reply_to, file_id) values (coalesce($1::uuid, gen_random_uuid()),$2,$3,$4,$5,$6,$7) returning id, created_at as "createdAt"`,
        [input.id ?? null, id, auth.institutionId, auth.user.id, input.body, input.replyTo ?? null, fileId],
      )
    ).rows[0];
    await tx.query(`update chat_threads set last_message_at = $2 where id = $1`, [id, m.createdAt]);
    await tx.query(`update chat_members set last_read_at = $3, typing_at = null where thread_id = $1 and user_id = $2`, [id, auth.user.id, m.createdAt]);
    return m;
  });
  return c.json({ id: m.id, createdAt: iso(m.createdAt) }, 201);
});

chatRoutes.post('/chat/threads/:id/typing', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  await tenant(auth, (tx) => tx.query(`update chat_members set typing_at = now() where thread_id = $1 and user_id = $2`, [id, auth.user.id]));
  return c.json({ ok: true });
});

chatRoutes.post('/chat/messages/:id/react', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c, 'id', 'Message');
  const { emoji } = await body(c, z.object({ emoji: z.enum(EMOJI as [string, ...string[]]).nullable() }));
  await tenant(auth, async (tx) => {
    const m = (await tx.query<{ thread: string }>(`select thread_id as thread from chat_messages where id = $1 and deleted_at is null and kind = 'text'`, [id])).rows[0];
    if (!m) throw notFound('Message');
    if (!emoji) await tx.query(`delete from chat_reactions where message_id = $1 and user_id = $2`, [id, auth.user.id]);
    else await tx.query(`insert into chat_reactions (message_id, thread_id, user_id, emoji) values ($1,$2,$3,$4) on conflict (message_id, user_id) do update set emoji = excluded.emoji, created_at = now()`, [id, m.thread, auth.user.id, emoji]);
  });
  return c.json({ ok: true });
});

chatRoutes.patch('/chat/messages/:id', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c, 'id', 'Message');
  const { body: text } = await body(c, z.object({ body: zText.min(1, 'Type a message') }));
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update chat_messages set body = $3, edited_at = now(), changed_at = clock_timestamp() where id = $1 and user_id = $2 and kind = 'text' and deleted_at is null and created_at > now() - interval '15 minutes' and eduos_chat_can_write(thread_id) returning id`,
      [id, auth.user.id, text],
    );
    if (!r.rows.length) throw new HttpError(409, 'A message can be changed for 15 minutes after it is sent');
  });
  return c.json({ ok: true });
});

chatRoutes.delete('/chat/messages/:id', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c, 'id', 'Message');
  await tenant(auth, async (tx) => {
    const m = (await tx.query<any>(`select m.thread_id as thread, m.user_id as "userId", m.file_id as "fileId", eduos_chat_role(m.thread_id) as role, t.kind from chat_messages m join chat_threads t on t.id = m.thread_id where m.id = $1 and m.kind = 'text'`, [id])).rows[0];
    if (!m) throw notFound('Message');
    if (m.userId !== auth.user.id && !(m.role === 'admin' && m.kind !== 'direct')) throw forbidden('You can delete your own messages');
    await tx.query(`update chat_messages set body = '', file_id = null, deleted_at = now(), changed_at = clock_timestamp() where id = $1`, [id]);
    if (m.fileId) await tx.query(`delete from chat_files where id = $1`, [m.fileId]);
    if (m.userId !== auth.user.id) await audit(tx, auth, 'chat.message_removed', 'chat_message', id, { thread: m.thread });
  });
  return c.json({ ok: true });
});

chatRoutes.get('/chat/files/:id', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c, 'id', 'File');
  const f = await tenant(auth, async (tx) => (await tx.query<any>(`select name, mime, data from chat_files where id = $1`, [id])).rows[0]);
  if (!f) throw notFound('File');
  const inline = f.mime.startsWith('image/') || f.mime === 'application/pdf';
  return new Response(Buffer.from(f.data, 'base64'), {
    headers: {
      'content-type': f.mime,
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'cache-control': 'private, max-age=86400',
    },
  });
});

// ───── Finding an old message
chatRoutes.get('/chat/search', async (c) => {
  const auth = staffOnly(c);
  const { q } = query(c, z.object({ q: z.string().trim().min(2).max(60) }));
  const rows = await tenant(auth, async (tx) =>
    (await chatReady(tx))
      ? (
          await tx.query<any>(
            `select m.id, m.thread_id as "threadId", m.body, m.created_at as "createdAt", m.user_id as "userId", m.institution_id as "institutionId", f.name as file
             from chat_messages m join chat_members me on me.thread_id = m.thread_id and me.user_id = $1 and me.institution_id = $2 left join chat_files f on f.id = m.file_id
             where m.deleted_at is null and m.kind = 'text' and (m.body ilike $3 or f.name ilike $3) order by m.created_at desc limit 30`,
            [auth.user.id, auth.institutionId, `%${q.replace(/[%_\\]/g, '\\$&')}%`],
          )
        ).rows
      : [],
  );
  const who = await look(rows);
  return c.json(rows.map((r) => ({ id: r.id, threadId: r.threadId, body: r.body || r.file, createdAt: iso(r.createdAt), by: r.userId === auth.user.id ? 'You' : (who.get(r.userId)?.name ?? 'Someone who left') })));
});

// ───── Looking after a group
chatRoutes.patch('/chat/threads/:id', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const p = await body(c, z.object({ title: zTitle.optional(), about: z.string().trim().max(300).nullable().optional(), openToAsk: z.boolean().optional(), muted: z.boolean().optional() }));
  await tenant(auth, async (tx) => {
    const t = await mine(tx, auth, id);
    if (p.muted !== undefined) await tx.query(`update chat_members set muted = $3 where thread_id = $1 and user_id = $2`, [id, auth.user.id, p.muted]);
    if (p.title === undefined && p.about === undefined && p.openToAsk === undefined) return;
    adminOf(t);
    if (t.departmentId && p.title && p.title !== t.title) throw new HttpError(422, 'This group is named after its department');
    await tx.query(`update chat_threads set title = coalesce($2, title), about = case when $3 then $4 else about end, open_to_ask = coalesce($5, open_to_ask) where id = $1`, [id, p.title ?? null, p.about !== undefined, p.about || null, p.openToAsk ?? null]);
    if (p.title && p.title !== t.title) await note(tx, auth, id, `${first(auth)} renamed this to “${p.title}”`);
  });
  return c.json({ ok: true });
});

chatRoutes.post('/chat/threads/:id/members', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const { userIds } = await body(c, z.object({ userIds: z.array(zUuid).min(1, 'Choose someone').max(250) }));
  const people = await tenant(auth, async (tx) => {
    const t = await mine(tx, auth, id);
    adminOf(t);
    if (t.departmentId) throw new HttpError(422, 'People join this group by being added to the department');
    const asked = new Set((await tx.query<{ id: string }>(`select user_id as id from chat_requests where thread_id = $1`, [id])).rows.map((r) => r.id));
    const placed = await place(tx, auth, userIds);
    const inside = new Set((await membersOf(tx, [id])).map((m) => m.userId));
    return placed.filter((p) => !inside.has(p.userId)).map((p) => ({ ...p, asked: asked.has(p.userId) }));
  });
  const who = await look(people);
  await tenant(auth, async (tx) => {
    for (const p of people) await tx.query(`insert into chat_members (thread_id, institution_id, user_id) values ($1,$2,$3) on conflict do nothing`, [id, p.institutionId, p.userId]);
    await tx.query(`delete from chat_requests where thread_id = $1 and user_id = any($2::uuid[])`, [id, userIds]);
    if (people.length) await note(tx, auth, id, `${first(auth)} added ${names(who, people)}`);
  });
  return c.json({ added: people.length });
});

chatRoutes.delete('/chat/threads/:id/requests/:userId', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const userId = id404(c, 'userId', 'Request');
  await tenant(auth, async (tx) => { adminOf(await mine(tx, auth, id)); await tx.query(`delete from chat_requests where thread_id = $1 and user_id = $2`, [id, userId]); });
  return c.json({ ok: true });
});

chatRoutes.patch('/chat/threads/:id/members/:userId', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const userId = id404(c, 'userId', 'Person');
  const { role } = await body(c, z.object({ role: z.enum(['admin', 'member']) }));
  await tenant(auth, async (tx) => {
    const t = await mine(tx, auth, id);
    adminOf(t);
    if (t.departmentId) throw new HttpError(422, 'The head of department looks after this group');
    const ms = await membersOf(tx, [id]);
    if (!ms.some((m) => m.userId === userId)) throw notFound('Person');
    if (role === 'member' && !ms.some((m) => m.role === 'admin' && m.userId !== userId)) throw new HttpError(422, 'A group needs at least one admin');
    await tx.query(`update chat_members set role = $3 where thread_id = $1 and user_id = $2`, [id, userId, role]);
  });
  return c.json({ ok: true });
});

/** Remove someone, or leave yourself. The last admin hands over to the longest member. */
chatRoutes.delete('/chat/threads/:id/members/:userId', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c);
  const userId = id404(c, 'userId', 'Person');
  const self = userId === auth.user.id;
  const person = self ? null : (await look([{ institutionId: auth.institutionId, userId }])).get(userId);
  await tenant(auth, async (tx) => {
    const t = await mine(tx, auth, id);
    if (t.kind === 'direct') throw new HttpError(422, 'This is a chat between two people');
    if (t.departmentId) throw new HttpError(422, 'This group follows the department. You can mute it instead.');
    const ms = await membersOf(tx, [id]);
    if (!ms.some((m) => m.userId === userId)) throw notFound('Person');
    if (!self) adminOf(t);
    else if (t.role === 'admin' && !ms.some((m) => m.role === 'admin' && m.userId !== userId)) {
      const next = ms.find((m) => m.userId !== userId);
      if (next) await tx.query(`update chat_members set role = 'admin' where thread_id = $1 and user_id = $2`, [id, next.userId]);
    }
    await note(tx, auth, id, self ? `${first(auth)} left` : `${first(auth)} removed ${person?.name ?? 'someone'}`);
    await tx.query(`delete from chat_members where thread_id = $1 and user_id = $2`, [id, userId]);
  });
  return c.json({ ok: true });
});

// ───── Reporting
chatRoutes.post('/chat/messages/:id/report', async (c) => {
  const auth = staffOnly(c);
  const id = id404(c, 'id', 'Message');
  const input = await body(c, z.object({ reason: z.enum(['rude', 'harassment', 'learner_details', 'spam', 'other']), details: z.string().trim().max(500).optional() }));
  rateLimit('report', auth.user.id);
  const found = await tenant(auth, async (tx) => {
    const m = (await tx.query<any>(`select thread_id as thread, created_at as at from chat_messages where id = $1 and deleted_at is null and kind = 'text' and user_id is distinct from $2`, [id, auth.user.id])).rows[0];
    if (!m) throw notFound('Message');
    const copy = (
      await tx.query<any>(
        `select m.id, m.body, m.user_id as "userId", m.institution_id as "institutionId", m.created_at as "createdAt", f.name as file from chat_messages m left join chat_files f on f.id = m.file_id
         where m.thread_id = $1 and m.kind = 'text' and m.deleted_at is null and m.created_at <= $2 order by m.created_at desc limit 11`,
        [m.thread, m.at],
      )
    ).rows.reverse();
    return { thread: m.thread, copy };
  });
  const who = await look(found.copy);
  const copy = found.copy.map((m) => ({ id: m.id, by: who.get(m.userId)?.name ?? 'Someone who left', school: who.get(m.userId)?.school?.name ?? null, body: m.body || (m.file ? `File: ${m.file}` : ''), createdAt: iso(m.createdAt), reported: m.id === id }));
  await tenant(auth, async (tx) => {
    const rid = (
      await tx.query<{ id: string }>(`insert into chat_reports (thread_id, message_id, institution_id, reported_by, reason, details, copy) values ($1,$2,$3,$4,$5,$6,$7::jsonb) returning id`, [
        found.thread, id, auth.institutionId, auth.user.id, input.reason, input.details || null, JSON.stringify(copy),
      ])
    ).rows[0].id;
    await audit(tx, auth, 'chat.reported', 'chat_report', rid, { reason: input.reason });
  });
  return c.json({ ok: true }, 201);
});

const reviewing = <T,>(auth: TenantAuth, fn: (tx: Tx) => Promise<T>) => (auth.user.isPlatformAdmin ? withSystem(fn) : tenant(auth, fn));
/** School leaders see reports made at their school; Owlbrain's own team sees them all. */
chatRoutes.get('/chat/reports', async (c) => {
  const auth = staffOnly(c);
  if (!leads(auth)) throw forbidden('Only school leaders review reports');
  const rows = await reviewing(auth, async (tx) =>
    (await chatReady(tx))
      ? (
          await tx.query<any>(
            `select r.id, r.reason, r.details, r.copy, r.status, r.created_at as "createdAt", u.full_name as by, h.full_name as "handledBy" from chat_reports r left join users u on u.id = r.reported_by left join users h on h.id = r.handled_by
             order by r.status = 'open' desc, r.created_at desc limit 100`,
          )
        ).rows
      : [],
  );
  return c.json(rows.map((r) => ({ ...r, copy: typeof r.copy === 'string' ? JSON.parse(r.copy) : r.copy, by: r.by ? displayName(r.by) : null, handledBy: r.handledBy ? displayName(r.handledBy) : null, createdAt: iso(r.createdAt) })));
});
chatRoutes.post('/chat/reports/:id', async (c) => {
  const auth = staffOnly(c);
  if (!leads(auth)) throw forbidden('Only school leaders review reports');
  const id = id404(c, 'id', 'Report');
  const { action } = await body(c, z.object({ action: z.enum(['handled', 'remove']) }));
  const messageId = await reviewing(auth, async (tx) => {
    const r = (
      await tx.query<{ messageId: string | null }>(`update chat_reports set status = $2, handled_by = $3, handled_at = now() where id = $1 and status = 'open' returning message_id as "messageId"`, [id, action === 'remove' ? 'removed' : 'handled', auth.user.id])
    ).rows[0];
    if (!r) throw new HttpError(409, 'This has already been dealt with');
    await audit(tx, auth, `chat.report_${action}`, 'chat_report', id);
    return r.messageId;
  });
  if (action === 'remove' && messageId)
    await withSystem(async (tx) => {
      const f = (await tx.query<{ f: string | null }>(`select file_id as f from chat_messages where id = $1`, [messageId])).rows[0]?.f;
      await tx.query(`update chat_messages set body = '', file_id = null, deleted_at = now(), changed_at = clock_timestamp() where id = $1`, [messageId]);
      if (f) await tx.query(`delete from chat_files where id = $1`, [f]);
    });
  return c.json({ ok: true });
});
