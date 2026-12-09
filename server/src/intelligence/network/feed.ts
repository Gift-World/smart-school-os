/**
 * Owlbrain Network feed: posts by schools (updates, events, achievements, resources and
 * questions), reactions, one level of comments, reports, follows, school profiles and events.
 *
 * Every read here runs in the caller's tenant context, so RLS decides which posts exist for
 * them (migration 0016). Ranking: schools you follow or are connected with first, then
 * schools in your county, then everything else, all blended with recency.
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, type Env, type TenantAuth } from '../../core/identity/context.js';
import { withSystem, type Tx } from '../../core/db/client.js';
import { body, HttpError, zUuid, notFound, forbidden } from '../../core/lib/http.js';
import { schoolCards, personCards, personKey, rateLimit, notify, requireListed, isListed, mySchoolName, type SchoolCard } from './shared.js';

export const POST_KINDS = ['update', 'event', 'achievement', 'resource', 'question'] as const;
export const EMOJI = ['clap', 'heart', 'idea'] as const;
const j = <T,>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

const zHttpUrl = z.string().trim().url('Enter a full link starting with https://').max(500).refine((v) => /^https?:\/\//.test(v), 'Links must start with http:// or https://');
const zHttpsUrl = z.string().trim().url('Enter a full link starting with https://').max(500).refine((v) => v.startsWith('https://'), 'Use a secure link (https://)');
const opt = <S extends z.ZodTypeAny>(s: S) => z.union([s, z.literal('')]).optional().transform((v) => (v ? (v as z.infer<S>) : null));

const postSchema = z
  .object({
    kind: z.enum(POST_KINDS),
    title: z.string().trim().max(140).optional().transform((v) => v || null),
    body: z.string().trim().min(1, 'Write something to share').max(3000),
    linkUrl: opt(zHttpUrl),
    coverUrl: opt(zHttpsUrl),
    tags: z
      .array(z.string().trim().toLowerCase().transform((t) => t.replace(/^#/, '').replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '')).pipe(z.string().min(2).max(30)))
      .max(6)
      .default([])
      .transform((t) => [...new Set(t)]),
    visibility: z.enum(['network', 'connections']).default('network'),
    event: z
      .object({
        startsAt: z.string().datetime({ offset: true }),
        endsAt: z.string().datetime({ offset: true }).optional().nullable(),
        location: z.string().trim().max(200).optional().nullable().transform((v) => v || null),
        onlineUrl: z.union([zHttpsUrl, z.literal('')]).optional().nullable().transform((v) => v || null),
        capacity: z.number().int().min(1).max(100000).optional().nullable(),
      })
      .optional(),
  })
  .superRefine((p, ctx) => {
    if (p.kind === 'event') {
      if (!p.event) return ctx.addIssue({ code: 'custom', path: ['event', 'startsAt'], message: 'Add a date and time for the event' });
      if (!p.title) ctx.addIssue({ code: 'custom', path: ['title'], message: 'Give the event a name' });
      if (new Date(p.event.startsAt).getTime() < Date.now() - 60_000) ctx.addIssue({ code: 'custom', path: ['event', 'startsAt'], message: 'Pick a date in the future' });
      if (p.event.endsAt && new Date(p.event.endsAt) < new Date(p.event.startsAt)) ctx.addIssue({ code: 'custom', path: ['event', 'endsAt'], message: 'The event must end after it starts' });
      if (!p.event.location && !p.event.onlineUrl) ctx.addIssue({ code: 'custom', path: ['event', 'location'], message: 'Add a venue or an online link' });
    }
    if (p.kind === 'resource' && !p.linkUrl) ctx.addIssue({ code: 'custom', path: ['linkUrl'], message: 'Add the link to the resource you are sharing' });
  });

// ───── Post loading
const POST_COLS = `p.id, p.institution_id as "schoolId", p.author_user_id as "authorId", p.kind, p.title, p.body, p.link_url as "linkUrl",
  p.cover_url as "coverUrl", p.tags, p.visibility, p.starts_at as "startsAt", p.ends_at as "endsAt", p.location, p.online_url as "onlineUrl",
  p.capacity, p.created_at as "createdAt",
  (select count(*) from network_comments c where c.post_id = p.id)::int as "commentCount",
  (select coalesce(json_object_agg(x.emoji, x.n), '{}'::json) from (select r.emoji, count(*)::int as n from network_reactions r where r.post_id = p.id group by r.emoji) x) as reactions,
  (select r.emoji from network_reactions r where r.post_id = p.id and r.institution_id = $1 and r.user_id = $2) as "myReaction",
  (select v.status from network_rsvps v where v.post_id = p.id and v.institution_id = $1 and v.user_id = $2) as "myRsvp"`;

type RawPost = Record<string, any>;

/** Ranking inputs: schools close to the caller (own, followed, connected) and listed schools in the same county. */
async function rankingContext(auth: TenantAuth) {
  const near = await withSystem(async (tx) =>
    (
      await tx.query<{ id: string }>(
        `select i.id from institutions i join network_profiles np on np.institution_id = i.id
         where np.listed and i.status = 'active' and i.region is not null
           and i.region = (select region from institutions where id = $1) and i.country = (select country from institutions where id = $1)`,
        [auth.institutionId],
      )
    ).rows.map((r) => r.id),
  );
  const close = await tenant(auth, async (tx) =>
    (
      await tx.query<{ id: string }>(
        `select followed_institution_id as id from network_follows where follower_institution_id = $1
         union select case when from_institution_id = $1 then to_institution_id else from_institution_id end from network_connections where status = 'accepted'`,
        [auth.institutionId],
      )
    ).rows.map((r) => r.id),
  );
  return { close: [auth.institutionId, ...close], near };
}

/** Turn RLS-visible post rows into API objects with school, author, counts and preview comments. */
async function present(auth: TenantAuth, rows: RawPost[], previews: RawPost[], counts: Record<string, { going: number; interested: number }>) {
  const schools = await schoolCards([...rows.map((r) => r.schoolId), ...previews.map((c) => c.schoolId)]);
  const people = await personCards([...rows.map((r) => ({ institutionId: r.schoolId, userId: r.authorId })), ...previews.map((c) => ({ institutionId: c.schoolId, userId: c.authorId }))]);
  const manage = auth.permissions.has('network.manage');
  const comment = (c: RawPost) => ({
    id: c.id,
    postId: c.postId,
    parentId: c.parentId,
    body: c.body,
    createdAt: iso(c.createdAt),
    school: schools[c.schoolId] ?? null,
    author: people[personKey(c.schoolId, c.authorId)] ?? null,
    isMine: c.schoolId === auth.institutionId && c.authorId === auth.user.id,
    canDelete: (c.schoolId === auth.institutionId && (c.authorId === auth.user.id || manage)) || (manage && rows.some((r) => r.id === c.postId && r.schoolId === auth.institutionId)),
  });
  return rows.map((r) => {
    const reactions = j<Record<string, number>>(r.reactions) ?? {};
    const mine = r.schoolId === auth.institutionId;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      body: r.body,
      linkUrl: r.linkUrl,
      coverUrl: r.coverUrl,
      tags: r.tags ?? [],
      visibility: r.visibility,
      createdAt: iso(r.createdAt),
      school: schools[r.schoolId] ?? null,
      author: people[personKey(r.schoolId, r.authorId)] ?? null,
      isMine: mine,
      canDelete: mine && manage,
      reactions: { clap: reactions.clap ?? 0, heart: reactions.heart ?? 0, idea: reactions.idea ?? 0 },
      myReaction: r.myReaction ?? null,
      commentCount: r.commentCount,
      comments: previews.filter((c) => c.postId === r.id).reverse().map(comment),
      event:
        r.kind === 'event'
          ? {
              startsAt: iso(r.startsAt),
              endsAt: iso(r.endsAt),
              location: r.location,
              onlineUrl: r.onlineUrl,
              capacity: r.capacity,
              going: counts[r.id]?.going ?? 0,
              interested: counts[r.id]?.interested ?? 0,
              myRsvp: r.myRsvp ?? null,
            }
          : null,
    };
  });
}

async function previewsAndCounts(tx: Tx, rows: RawPost[]) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return { previews: [], counts: {} };
  const previews = (
    await tx.query<RawPost>(
      `select id, post_id as "postId", parent_id as "parentId", institution_id as "schoolId", author_user_id as "authorId", body, created_at as "createdAt"
       from (select c.*, row_number() over (partition by c.post_id order by c.created_at desc) as rn from network_comments c where c.post_id = any($1::uuid[]) and c.parent_id is null) x
       where rn <= 2 order by created_at desc`,
      [ids],
    )
  ).rows;
  const eventIds = rows.filter((r) => r.kind === 'event').map((r) => r.id);
  const counts = eventIds.length
    ? Object.fromEntries((await tx.query<any>(`select post_id, going, interested from eduos_network_rsvp_counts($1::uuid[])`, [eventIds])).rows.map((r) => [r.post_id, { going: r.going, interested: r.interested }]))
    : {};
  return { previews, counts };
}

export async function loadPosts(auth: TenantAuth, opts: { offset?: number; limit?: number; school?: string | null; kind?: string | null; ids?: string[] }) {
  const rank = await rankingContext(auth);
  const { rows, previews, counts } = await tenant(auth, async (tx) => {
    const rows = (
      await tx.query<RawPost>(
        `select ${POST_COLS} from network_posts p
         where ($3::uuid is null or p.institution_id = $3) and ($4::text is null or p.kind = $4) and ($9::uuid[] is null or p.id = any($9::uuid[]))
         order by extract(epoch from p.created_at)
           + case when p.institution_id = any($5::uuid[]) then 259200 when p.institution_id = any($6::uuid[]) then 86400 else 0 end desc, p.id
         limit $7 offset $8`,
        [auth.institutionId, auth.user.id, opts.school ?? null, opts.kind ?? null, rank.close, rank.near, opts.limit ?? 10, opts.offset ?? 0, opts.ids ?? null],
      )
    ).rows;
    return { rows, ...(await previewsAndCounts(tx, rows)) };
  });
  return present(auth, rows, previews, counts);
}

async function loadPost(auth: TenantAuth, id: string) {
  const [post] = await loadPosts(auth, { ids: [id], limit: 1 });
  if (!post) throw notFound('Post');
  return post;
}

/** A post the caller can see, with its owning school; 404 otherwise. */
async function visiblePost(tx: Tx, id: string) {
  const p = (await tx.query<{ id: string; schoolId: string; kind: string; title: string | null; body: string; startsAt: Date | null; capacity: number | null }>(
    `select id, institution_id as "schoolId", kind, title, body, starts_at as "startsAt", capacity from network_posts where id = $1`,
    [id],
  )).rows[0];
  if (!p) throw notFound('Post');
  return p;
}
const snippet = (p: { title: string | null; body: string }) => {
  const t = p.title ?? p.body;
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
};

// ───── Routes
export function registerFeedRoutes(r: Hono<Env>) {
  r.get('/network/feed', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const q = z
      .object({ offset: z.coerce.number().int().min(0).max(1000).default(0), limit: z.coerce.number().int().min(1).max(30).default(10), school: zUuid.optional(), kind: z.enum(POST_KINDS).optional() })
      .parse(c.req.query());
    const listed = await tenant(auth, (tx) => isListed(tx, auth.institutionId));
    const posts = await loadPosts(auth, { ...q, limit: q.limit + 1 });
    return c.json({ listed, posts: posts.slice(0, q.limit), nextOffset: posts.length > q.limit ? q.offset + q.limit : null });
  });

  r.get('/network/posts/:id', async (c) => {
    const auth = requirePerm(c, 'network.view');
    return c.json(await loadPost(auth, zUuid.parse(c.req.param('id'))));
  });

  r.post('/network/posts', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const input = await body(c, postSchema);
    rateLimit('post', auth.user.id);
    const id = await tenant(auth, async (tx) => {
      await requireListed(tx, auth);
      const e = input.kind === 'event' ? input.event! : null;
      const id = (
        await tx.query<{ id: string }>(
          `insert into network_posts (institution_id, author_user_id, kind, title, body, link_url, cover_url, tags, visibility, starts_at, ends_at, location, online_url, capacity)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
          [auth.institutionId, auth.user.id, input.kind, input.title, input.body, input.linkUrl, input.coverUrl, input.tags, input.visibility,
            e?.startsAt ?? null, e?.endsAt ?? null, e?.location ?? null, e?.onlineUrl ?? null, e?.capacity ?? null],
        )
      ).rows[0].id;
      await audit(tx, auth, 'network.post.created', 'network_post', id, { kind: input.kind, visibility: input.visibility });
      return id;
    });
    return c.json(await loadPost(auth, id), 201);
  });

  r.delete('/network/posts/:id', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const id = zUuid.parse(c.req.param('id'));
    await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      if (p.schoolId !== auth.institutionId) throw forbidden('Only the school that posted this can delete it');
      await tx.query(`delete from network_posts where id = $1 and institution_id = $2`, [id, auth.institutionId]);
      await audit(tx, auth, 'network.post.deleted', 'network_post', id, { kind: p.kind });
    });
    return c.json({ ok: true });
  });

  // Reactions: one per person per post; null removes it.
  r.post('/network/posts/:id/react', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const { emoji } = await body(c, z.object({ emoji: z.enum(EMOJI).nullable() }));
    const me = await mySchoolName(auth);
    const result = await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      if (!(await isListed(tx, auth.institutionId))) throw new HttpError(409, 'List your school in the directory to react to posts.');
      if (emoji === null) {
        await tx.query(`delete from network_reactions where post_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id]);
      } else {
        const prev = (await tx.query(`select 1 from network_reactions where post_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id])).rows.length;
        await tx.query(
          `insert into network_reactions (post_id, institution_id, user_id, emoji) values ($1,$2,$3,$4)
           on conflict (post_id, institution_id, user_id) do update set emoji = excluded.emoji, created_at = now()`,
          [id, auth.institutionId, auth.user.id, emoji],
        );
        if (!prev) await notify(tx, auth, { institutionId: p.schoolId }, 'reaction', `${me} reacted ${({ clap: '👏', heart: '❤️', idea: '💡' })[emoji]} to “${snippet(p)}”`, { postId: id });
      }
      const counts = Object.fromEntries((await tx.query<{ emoji: string; n: number }>(`select emoji, count(*)::int as n from network_reactions where post_id = $1 group by emoji`, [id])).rows.map((x) => [x.emoji, x.n]));
      return { clap: counts.clap ?? 0, heart: counts.heart ?? 0, idea: counts.idea ?? 0 };
    });
    return c.json({ reactions: result, myReaction: emoji });
  });

  // Comments, threaded one level deep.
  r.get('/network/posts/:id/comments', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const { rows, postSchool } = await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      const rows = (
        await tx.query<RawPost>(
          `select id, post_id as "postId", parent_id as "parentId", institution_id as "schoolId", author_user_id as "authorId", body, created_at as "createdAt"
           from network_comments where post_id = $1 order by created_at limit 300`,
          [id],
        )
      ).rows;
      return { rows, postSchool: p.schoolId };
    });
    const schools = await schoolCards(rows.map((r) => r.schoolId));
    const people = await personCards(rows.map((r) => ({ institutionId: r.schoolId, userId: r.authorId })));
    const manage = auth.permissions.has('network.manage');
    const shape = (r: RawPost) => ({
      id: r.id,
      parentId: r.parentId,
      body: r.body,
      createdAt: iso(r.createdAt),
      school: schools[r.schoolId] ?? null,
      author: people[personKey(r.schoolId, r.authorId)] ?? null,
      isMine: r.schoolId === auth.institutionId && r.authorId === auth.user.id,
      canDelete: (r.schoolId === auth.institutionId && (r.authorId === auth.user.id || manage)) || (manage && postSchool === auth.institutionId),
    });
    return c.json(rows.filter((r) => !r.parentId).map((r) => ({ ...shape(r), replies: rows.filter((x) => x.parentId === r.id).map(shape) })));
  });

  r.post('/network/posts/:id/comments', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const input = await body(c, z.object({ body: z.string().trim().min(1, 'Write a comment').max(1500), parentId: zUuid.optional().nullable() }));
    rateLimit('comment', auth.user.id);
    const me = await mySchoolName(auth);
    const commentId = await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      if (!(await isListed(tx, auth.institutionId))) throw new HttpError(409, 'List your school in the directory to join the conversation.');
      let parentId: string | null = null;
      if (input.parentId) {
        const parent = (await tx.query<{ id: string; parentId: string | null }>(`select id, parent_id as "parentId" from network_comments where id = $1 and post_id = $2`, [input.parentId, id])).rows[0];
        if (!parent) throw notFound('Comment');
        parentId = parent.parentId ?? parent.id; // replies stay one level deep
      }
      const cid = (
        await tx.query<{ id: string }>(`insert into network_comments (post_id, parent_id, institution_id, author_user_id, body) values ($1,$2,$3,$4,$5) returning id`, [id, parentId, auth.institutionId, auth.user.id, input.body])
      ).rows[0].id;
      await notify(tx, auth, { institutionId: p.schoolId }, 'comment', `${me} ${p.kind === 'question' ? 'answered' : 'commented on'} “${snippet(p)}”`, { postId: id });
      return cid;
    });
    const schools = await schoolCards([auth.institutionId]);
    const people = await personCards([{ institutionId: auth.institutionId, userId: auth.user.id }]);
    return c.json(
      { id: commentId, parentId: input.parentId ?? null, body: input.body, createdAt: new Date().toISOString(), school: schools[auth.institutionId], author: people[personKey(auth.institutionId, auth.user.id)], isMine: true, canDelete: true, replies: [] },
      201,
    );
  });

  r.delete('/network/comments/:id', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const manage = auth.permissions.has('network.manage');
    await tenant(auth, async (tx) => {
      const cm = (await tx.query<{ schoolId: string; authorId: string; postSchool: string }>(
        `select c.institution_id as "schoolId", c.author_user_id as "authorId", p.institution_id as "postSchool" from network_comments c join network_posts p on p.id = c.post_id where c.id = $1`,
        [id],
      )).rows[0];
      if (!cm) throw notFound('Comment');
      const allowed = (cm.schoolId === auth.institutionId && (cm.authorId === auth.user.id || manage)) || (manage && cm.postSchool === auth.institutionId);
      if (!allowed) throw forbidden('You can only remove your own school’s comments, or comments on your school’s posts');
      await tx.query(`delete from network_comments where id = $1`, [id]);
      await audit(tx, auth, 'network.comment.deleted', 'network_comment', id, { ownSchool: cm.schoolId === auth.institutionId });
    });
    return c.json({ ok: true });
  });

  // Reports and the moderation queue for the author school's leaders.
  r.post('/network/posts/:id/report', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const input = await body(c, z.object({ reason: z.enum(['spam', 'inappropriate', 'misleading', 'harassment', 'other']), details: z.string().trim().max(500).optional(), commentId: zUuid.optional() }));
    rateLimit('report', auth.user.id);
    const me = await mySchoolName(auth);
    await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      if (p.schoolId === auth.institutionId && !input.commentId) throw new HttpError(422, 'This is your own school’s post. You can delete it instead.');
      if (input.commentId && !(await tx.query(`select 1 from network_comments where id = $1 and post_id = $2`, [input.commentId, id])).rows.length) throw notFound('Comment');
      const rid = (
        await tx.query<{ id: string }>(
          `insert into network_reports (post_id, comment_id, target_institution_id, reporter_institution_id, reporter_user_id, reason, details) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
          [id, input.commentId ?? null, p.schoolId, auth.institutionId, auth.user.id, input.reason, input.details || null],
        )
      ).rows[0].id;
      await notify(tx, auth, { institutionId: p.schoolId }, 'report', `${me} reported ${input.commentId ? 'a comment on ' : ''}“${snippet(p)}” for review`, { postId: id });
      await audit(tx, auth, 'network.report.created', 'network_report', rid, { postId: id, reason: input.reason });
    });
    return c.json({ ok: true }, 201);
  });

  r.get('/network/reports', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const rows = await tenant(auth, async (tx) =>
      (
        await tx.query<any>(
          `select r.id, r.post_id as "postId", r.comment_id as "commentId", r.reason, r.details, r.status, r.created_at as "createdAt",
             r.reporter_institution_id as "reporterId", p.title, p.body, cm.body as "commentBody"
           from network_reports r left join network_posts p on p.id = r.post_id left join network_comments cm on cm.id = r.comment_id
           where r.target_institution_id = $1 order by (r.status = 'open') desc, r.created_at desc limit 100`,
          [auth.institutionId],
        )
      ).rows,
    );
    const schools = await schoolCards(rows.map((r) => r.reporterId));
    return c.json(rows.map(({ reporterId, ...r }) => ({ ...r, createdAt: iso(r.createdAt), reporter: schools[reporterId] ? { name: schools[reporterId].name } : null })));
  });

  r.post('/network/reports/:id/resolve', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const id = zUuid.parse(c.req.param('id'));
    const { action } = await body(c, z.object({ action: z.enum(['dismiss', 'remove']) }));
    await tenant(auth, async (tx) => {
      const r = (await tx.query<{ postId: string | null; commentId: string | null; status: string }>(`select post_id as "postId", comment_id as "commentId", status from network_reports where id = $1 and target_institution_id = $2`, [id, auth.institutionId])).rows[0];
      if (!r) throw notFound('Report');
      if (r.status !== 'open') throw new HttpError(409, 'This report has already been handled');
      await tx.query(`update network_reports set status = $2, resolved_by = $3, resolved_at = now() where id = $1`, [id, action === 'remove' ? 'removed' : 'dismissed', auth.user.id]);
      if (action === 'remove') {
        if (r.commentId) await tx.query(`delete from network_comments where id = $1`, [r.commentId]);
        else if (r.postId) await tx.query(`delete from network_posts where id = $1 and institution_id = $2`, [r.postId, auth.institutionId]);
      }
      await audit(tx, auth, `network.report.${action === 'remove' ? 'removed' : 'dismissed'}`, 'network_report', id);
    });
    return c.json({ ok: true });
  });

  // ───── Events
  r.get('/network/events', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const ids = await tenant(auth, async (tx) =>
      (await tx.query<{ id: string }>(`select id from network_posts where kind = 'event' and coalesce(ends_at, starts_at) >= now() - interval '6 hours' order by starts_at limit 40`)).rows.map((r) => r.id),
    );
    if (!ids.length) return c.json([]);
    const posts = await loadPosts(auth, { ids, limit: ids.length });
    posts.sort((a, b) => new Date(a.event!.startsAt!).getTime() - new Date(b.event!.startsAt!).getTime());
    return c.json(posts);
  });

  r.post('/network/events/:id/rsvp', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const { status } = await body(c, z.object({ status: z.enum(['going', 'interested']).nullable() }));
    const me = await mySchoolName(auth);
    const result = await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      if (p.kind !== 'event') throw new HttpError(422, 'Only events take RSVPs');
      if (!(await isListed(tx, auth.institutionId)) && p.schoolId !== auth.institutionId) throw new HttpError(409, 'List your school in the directory to RSVP.');
      if (p.startsAt && new Date(p.startsAt).getTime() < Date.now() - 6 * 3600_000) throw new HttpError(409, 'This event has already taken place');
      const prev = (await tx.query<{ status: string }>(`select status from network_rsvps where post_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id])).rows[0]?.status ?? null;
      if (status === 'going' && prev !== 'going' && p.capacity) {
        const going = (await tx.query<{ going: number }>(`select going from eduos_network_rsvp_counts(array[$1]::uuid[])`, [id])).rows[0]?.going ?? 0;
        if (going >= p.capacity) throw new HttpError(409, 'This event is full. Mark yourself as interested and the host can let you know if a place opens up.');
      }
      if (status === null) await tx.query(`delete from network_rsvps where post_id = $1 and institution_id = $2 and user_id = $3`, [id, auth.institutionId, auth.user.id]);
      else
        await tx.query(
          `insert into network_rsvps (post_id, institution_id, user_id, status) values ($1,$2,$3,$4)
           on conflict (post_id, institution_id, user_id) do update set status = excluded.status, updated_at = now()`,
          [id, auth.institutionId, auth.user.id, status],
        );
      if (status === 'going' && prev !== 'going') await notify(tx, auth, { institutionId: p.schoolId }, 'rsvp', `${me} is going to “${snippet(p)}”`, { postId: id });
      const counts = (await tx.query<{ going: number; interested: number }>(`select going, interested from eduos_network_rsvp_counts(array[$1]::uuid[])`, [id])).rows[0];
      return { going: counts?.going ?? 0, interested: counts?.interested ?? 0, myRsvp: status };
    });
    return c.json(result);
  });

  // Attendee list: the hosting school only (RLS shows other schools' RSVPs to the host alone).
  r.get('/network/events/:id/attendees', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const rows = await tenant(auth, async (tx) => {
      const p = await visiblePost(tx, id);
      if (p.schoolId !== auth.institutionId) throw forbidden('Only the hosting school can see who is coming');
      return (await tx.query<any>(`select institution_id as "schoolId", user_id as "userId", status, updated_at as "at" from network_rsvps where post_id = $1 order by status, updated_at`, [id])).rows;
    });
    const schools = await schoolCards(rows.map((r) => r.schoolId));
    const people = await personCards(rows.map((r) => ({ institutionId: r.schoolId, userId: r.userId })));
    return c.json(rows.map((r) => ({ status: r.status, at: iso(r.at), school: schools[r.schoolId], person: people[personKey(r.schoolId, r.userId)] ?? null })));
  });

  r.get('/network/events/:id/ics', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const post = await loadPost(auth, id);
    if (!post.event) throw new HttpError(422, 'Only events can be added to a calendar');
    const stamp = (d: string) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
    const start = post.event.startsAt!;
    const end = post.event.endsAt ?? new Date(new Date(start).getTime() + 2 * 3600_000).toISOString();
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Owlbrain//Network//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${post.id}@network.eduos`,
      `DTSTAMP:${stamp(new Date().toISOString())}`,
      `DTSTART:${stamp(start)}`,
      `DTEND:${stamp(end)}`,
      `SUMMARY:${esc(post.title ?? 'Owlbrain Network event')}`,
      `DESCRIPTION:${esc(`${post.body}\n\nHosted by ${post.school?.name ?? 'a school'} on Owlbrain Network.${post.event.onlineUrl ? `\nJoin online: ${post.event.onlineUrl}` : ''}`)}`,
      ...(post.event.location ? [`LOCATION:${esc(post.event.location)}`] : post.event.onlineUrl ? [`LOCATION:${esc(post.event.onlineUrl)}`] : []),
      ...(post.event.onlineUrl ? [`URL:${post.event.onlineUrl}`] : []),
      `ORGANIZER;CN=${esc(post.school?.name ?? 'Owlbrain school')}:mailto:noreply@eduos.app`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const file = (post.title ?? 'event').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'event';
    return c.body(ics, 200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': `attachment; filename="${file}.ics"` });
  });

  // ───── Follows
  r.post('/network/schools/:id/follow', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const id = zUuid.parse(c.req.param('id'));
    if (id === auth.institutionId) throw new HttpError(422, 'You cannot follow your own school');
    const me = await mySchoolName(auth);
    await tenant(auth, async (tx) => {
      await requireListed(tx, auth);
      if (!(await isListed(tx, id))) throw notFound('School');
      const added = (await tx.query(`insert into network_follows (follower_institution_id, followed_institution_id, created_by) values ($1,$2,$3) on conflict do nothing returning 1`, [auth.institutionId, id, auth.user.id])).rows.length;
      if (added) {
        await notify(tx, auth, { institutionId: id }, 'follow', `${me} started following your school`);
        await audit(tx, auth, 'network.follow', 'institution', id);
      }
    });
    return c.json({ following: true });
  });

  r.delete('/network/schools/:id/follow', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const id = zUuid.parse(c.req.param('id'));
    await tenant(auth, async (tx) => {
      const removed = (await tx.query(`delete from network_follows where follower_institution_id = $1 and followed_institution_id = $2 returning 1`, [auth.institutionId, id])).rows.length;
      if (removed) await audit(tx, auth, 'network.unfollow', 'institution', id);
    });
    return c.json({ following: false });
  });

  // ───── School profile: cover, highlights, recent posts and people open to contact
  r.get('/network/schools/:id', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const school = await withSystem(async (tx) =>
      (
        await tx.query<any>(
          `select i.id, i.name, i.institution_type as type, i.region, i.country, i.primary_color as "primaryColor", i.logo_url as "logoUrl", i.motto,
             np.headline, np.about, np.highlights, np.open_to as "openTo", np.cover_url as "coverUrl",
             (select count(*) from network_follows f where f.followed_institution_id = i.id)::int as followers,
             (select count(*) from students s where s.institution_id = i.id and s.status = 'active')::int as learners
           from institutions i join network_profiles np on np.institution_id = i.id
           where i.id = $1 and i.status = 'active' and (np.listed or i.id = $2)`,
          [id, auth.institutionId],
        )
      ).rows[0],
    );
    if (!school) throw notFound('School');
    const rel = await tenant(auth, async (tx) => ({
      following: (await tx.query(`select 1 from network_follows where follower_institution_id = $1 and followed_institution_id = $2`, [auth.institutionId, id])).rows.length > 0,
      followsYou: (await tx.query(`select 1 from network_follows where follower_institution_id = $2 and followed_institution_id = $1`, [auth.institutionId, id])).rows.length > 0,
      connection:
        (await tx.query<{ status: string }>(
          `select status from network_connections where (from_institution_id = $1 and to_institution_id = $2) or (from_institution_id = $2 and to_institution_id = $1)
           order by (status = 'accepted') desc, (status = 'pending') desc, created_at desc limit 1`,
          [auth.institutionId, id],
        )).rows[0]?.status ?? null,
      people: (await tx.query<{ userId: string; title: string | null; bio: string | null }>(`select user_id as "userId", title, bio from network_people where institution_id = $1 and open_to_chat order by updated_at`, [id])).rows,
    }));
    const cards = await personCards(rel.people.map((p) => ({ institutionId: id, userId: p.userId })));
    const posts = await loadPosts(auth, { school: id, limit: 6 });
    const { learners, ...rest } = school;
    return c.json({
      ...rest,
      isYou: id === auth.institutionId,
      size: learners < 150 ? 'Under 150 learners' : learners < 400 ? '150–400 learners' : learners < 800 ? '400–800 learners' : learners < 1500 ? '800–1,500 learners' : '1,500+ learners',
      following: rel.following,
      followsYou: rel.followsYou,
      connection: rel.connection,
      people: rel.people.map((p) => ({ userId: p.userId, institutionId: id, name: cards[personKey(id, p.userId)]?.name ?? 'Staff member', title: p.title ?? cards[personKey(id, p.userId)]?.title ?? null, bio: p.bio, isYou: id === auth.institutionId && p.userId === auth.user.id })),
      posts,
    });
  });

  // Schools I follow and schools following me (ids only; the directory has the cards).
  r.get('/network/follows', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const rows = await tenant(auth, async (tx) => (await tx.query<{ a: string; b: string }>(`select follower_institution_id as a, followed_institution_id as b from network_follows`)).rows);
    return c.json({ following: rows.filter((r) => r.a === auth.institutionId).map((r) => r.b), followers: rows.filter((r) => r.b === auth.institutionId).map((r) => r.a) });
  });

  // ───── My contact card: opt in to being messaged by other schools
  r.get('/network/people/me', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const row = await tenant(auth, async (tx) =>
      (await tx.query<any>(`select open_to_chat as "openToChat", title, bio from network_people where institution_id = $1 and user_id = $2`, [auth.institutionId, auth.user.id])).rows[0],
    );
    return c.json(row ?? { openToChat: false, title: null, bio: null });
  });

  r.put('/network/people/me', async (c) => {
    const auth = requirePerm(c, 'network.chat');
    const input = await body(c, z.object({ openToChat: z.boolean(), title: z.string().trim().max(80).optional().transform((v) => v || null), bio: z.string().trim().max(280).optional().transform((v) => v || null) }));
    await tenant(auth, async (tx) => {
      await tx.query(
        `insert into network_people (institution_id, user_id, title, bio, open_to_chat) values ($1,$2,$3,$4,$5)
         on conflict (institution_id, user_id) do update set title = excluded.title, bio = excluded.bio, open_to_chat = excluded.open_to_chat, updated_at = now()`,
        [auth.institutionId, auth.user.id, input.title, input.bio, input.openToChat],
      );
      await audit(tx, auth, 'network.contact.updated', 'network_people', auth.user.id, { openToChat: input.openToChat });
    });
    return c.json({ ok: true });
  });
}

export type FeedPost = Awaited<ReturnType<typeof loadPosts>>[number];
export type { SchoolCard };
