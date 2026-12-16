/**
 * Joint events: one school hosts, others say they are interested or ask to join, the host answers.
 * Everyone who can see the event sees how many schools are interested and which ones are in.
 * Schools say how many learners would come, never who.
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { audit, requirePerm, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { withSystem, type Tx } from '../../core/db/client.js';
import { body, forbidden, HttpError, notFound, zUuid } from '../../core/lib/http.js';
import { chatReady, checkFile } from '../../experience/chat/service.js';
import { isListed, mySchoolName, notify, rateLimit, schoolCards, type SchoolCard } from './shared.js';

export const zJoint = z.object({
  name: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
  schoolLimit: z.number().int().min(2, 'A joint event needs at least two schools').max(500).optional().nullable(),
  applyBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});
export type JointStatus = 'interested' | 'applied' | 'accepted' | 'declined';
export interface Joint {
  name: string | null;
  schoolLimit: number | null;
  applyBy: string | null;
  open: boolean;
  full: boolean;
  /** Schools that have shown interest in any way (interested, asked or joined). */
  interested: number;
  joined: (SchoolCard & { learners: number | null })[];
  mine: JointStatus | null;
  /** For the host: schools waiting for an answer. */
  waiting: number;
}

export const jointReady = chatReady; // same update (0033)

/** Joint details for the event posts the caller can see. Counts are public; who is waiting is for the host. */
export async function jointFor(auth: TenantAuth, postIds: string[]): Promise<Record<string, Joint & { posterUrl: string | null }>> {
  if (!postIds.length) return {};
  const { posts, rows } = await withSystem(async (tx) =>
    (await jointReady(tx))
      ? {
          posts: (
            await tx.query<any>(
              `select id, institution_id as host, joint, joint_name as name, school_limit as "schoolLimit", apply_by::text as "applyBy", poster_id as poster,
                 starts_at > now() and coalesce(apply_by >= (now() at time zone 'Africa/Nairobi')::date, true) as open from network_posts where id = any($1::uuid[]) and (joint or poster_id is not null)`,
              [postIds],
            )
          ).rows,
          rows: (await tx.query<any>(`select post_id as post, institution_id as inst, status, learners from network_event_schools where post_id = any($1::uuid[]) order by updated_at`, [postIds])).rows,
        }
      : { posts: [], rows: [] },
  );
  const cards = await schoolCards([...posts.map((p) => p.host), ...rows.filter((r) => r.status === 'accepted').map((r) => r.inst)]);
  return Object.fromEntries(
    posts.map((p) => {
      const of = rows.filter((r) => r.post === p.id);
      const joined = of.filter((r) => r.status === 'accepted' && cards[r.inst]).map((r) => ({ ...cards[r.inst], learners: p.host === auth.institutionId || r.inst === auth.institutionId ? r.learners : null }));
      const full = !!p.schoolLimit && joined.length + 1 >= p.schoolLimit; // the host counts as one
      return [
        p.id,
        {
          is: p.joint,
          name: p.name,
          schoolLimit: p.schoolLimit,
          applyBy: p.applyBy,
          open: p.open && !full,
          full,
          interested: of.filter((r) => r.status !== 'declined').length,
          joined,
          mine: of.find((r) => r.inst === auth.institutionId)?.status ?? null,
          waiting: p.host === auth.institutionId ? of.filter((r) => r.status === 'applied').length : 0,
          posterUrl: p.poster ? `/api/network/posters/${p.poster}` : null,
        } as Joint & { posterUrl: string | null },
      ];
    }),
  );
}

async function jointPost(tx: Tx, id: string) {
  if (!(await jointReady(tx))) throw new HttpError(503, 'Joint events are almost ready: the school database needs update 0033.');
  const p = (
    await tx.query<any>(
      `select id, institution_id as host, joint, coalesce(joint_name, title) as title, school_limit as "schoolLimit", starts_at > now() as ahead,
         coalesce(apply_by >= (now() at time zone 'Africa/Nairobi')::date, true) as open from network_posts where id = $1 and kind = 'event'`,
      [id],
    )
  ).rows[0];
  if (!p?.joint) throw notFound('Joint event');
  return p;
}

export function registerJointRoutes(r: Hono<Env>) {
  r.post('/network/posters', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const { image } = await body(c, z.object({ image: z.string().max(2_800_000, 'That picture is too big. Use one under 2 MB.') }));
    rateLimit('post', auth.user.id);
    const f = checkFile('poster', image);
    if (!f.mime.startsWith('image/')) throw new HttpError(422, 'A poster must be a picture');
    const id = await tenant(auth, async (tx) => {
      if (!(await jointReady(tx))) throw new HttpError(503, 'Posters are almost ready: the school database needs update 0033.');
      return (await tx.query<{ id: string }>(`insert into network_posters (institution_id, created_by, mime, data) values ($1,$2,$3,$4) returning id`, [auth.institutionId, auth.user.id, f.mime, f.base64])).rows[0].id;
    });
    return c.json({ id, url: `/api/network/posters/${id}` }, 201);
  });

  r.get('/network/posters/:id', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.safeParse(c.req.param('id'));
    if (!id.success) throw notFound('Poster');
    const p = await tenant(auth, async (tx) => ((await jointReady(tx)) ? (await tx.query<any>(`select mime, data from network_posters where id = $1`, [id.data])).rows[0] : null));
    if (!p) throw notFound('Poster');
    return new Response(Buffer.from(p.data, 'base64'), { headers: { 'content-type': p.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' } });
  });

  // A school says it is interested, asks to join, or steps back (null).
  r.post('/network/events/:id/join', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const input = await body(c, z.object({ status: z.enum(['interested', 'applied']).nullable(), learners: z.number().int().min(0).max(5000).nullable().optional(), note: z.string().trim().max(300).nullable().optional() }));
    if (input.status !== 'interested' && !auth.permissions.has('network.manage')) throw forbidden('A school leader asks to join for the school. You can mark your school as interested.');
    const me = await mySchoolName(auth);
    await tenant(auth, async (tx) => {
      const p = await jointPost(tx, id);
      if (p.host === auth.institutionId) throw new HttpError(422, 'Your school is hosting this');
      if (!(await isListed(tx, auth.institutionId))) throw new HttpError(409, 'Your school is not in the Network yet. A school leader can turn it on under Settings.');
      const had = (await tx.query<{ status: JointStatus }>(`select status from network_event_schools where post_id = $1 and institution_id = $2`, [id, auth.institutionId])).rows[0]?.status;
      if (input.status === null) {
        await tx.query(`delete from network_event_schools where post_id = $1 and institution_id = $2`, [id, auth.institutionId]);
        if (had === 'accepted' || had === 'applied') await notify(tx, auth, { institutionId: p.host }, 'event_join', `${me} can no longer join “${p.title}”`, { postId: id });
        return;
      }
      if (!p.ahead) throw new HttpError(409, 'This event has already taken place');
      if (had === 'accepted') throw new HttpError(409, 'Your school has already been accepted');
      if (input.status === 'interested' && had === 'applied') return; // asking already says more
      if (input.status === 'applied') {
        if (!p.open) throw new HttpError(409, 'The last day to ask has passed');
        if (had === 'declined') throw new HttpError(409, 'The host has already answered');
      }
      await tx.query(
        `insert into network_event_schools (post_id, institution_id, status, learners, note, asked_by) values ($1,$2,$3,$4,$5,$6)
         on conflict (post_id, institution_id) do update set status = excluded.status, learners = excluded.learners, note = excluded.note, asked_by = excluded.asked_by, updated_at = now()`,
        [id, auth.institutionId, input.status, input.learners ?? null, input.note || null, auth.user.id],
      );
      if (input.status === 'applied' && had !== 'applied') await notify(tx, auth, { institutionId: p.host }, 'event_join', `${me} asks to join “${p.title}”${input.learners ? ` with ${input.learners} learners` : ''}`, { postId: id });
      await audit(tx, auth, `network.event.${input.status}`, 'network_post', id);
    });
    return c.json((await jointFor(auth, [id]))[id]);
  });

  // The host's list of schools, with what each one wrote.
  r.get('/network/events/:id/schools', async (c) => {
    const auth = requirePerm(c, 'network.view');
    const id = zUuid.parse(c.req.param('id'));
    const rows = await tenant(auth, async (tx) => {
      const p = await jointPost(tx, id);
      if (p.host !== auth.institutionId) throw forbidden('Only the hosting school sees this list');
      return (await tx.query<any>(`select institution_id as inst, status, learners, note, updated_at as at from network_event_schools where post_id = $1 order by array_position(array['applied','accepted','interested','declined'], status), updated_at`, [id])).rows;
    });
    const cards = await schoolCards(rows.map((x) => x.inst));
    return c.json(rows.map((x) => ({ school: cards[x.inst], status: x.status, learners: x.learners, note: x.note })));
  });

  r.post('/network/events/:id/schools/:schoolId', async (c) => {
    const auth = requirePerm(c, 'network.manage');
    const id = zUuid.parse(c.req.param('id'));
    const schoolId = zUuid.parse(c.req.param('schoolId'));
    const { accept } = await body(c, z.object({ accept: z.boolean() }));
    const me = await mySchoolName(auth);
    await tenant(auth, async (tx) => {
      const p = await jointPost(tx, id);
      if (p.host !== auth.institutionId) throw forbidden('Only the hosting school can answer');
      await tx.query(`select pg_advisory_xact_lock(hashtext($1))`, [id]); // two leaders answering at once cannot overfill it
      if (accept && p.schoolLimit) {
        const n = (await tx.query<{ n: number }>(`select count(*)::int as n from network_event_schools where post_id = $1 and status = 'accepted' and institution_id <> $2`, [id, schoolId])).rows[0].n;
        if (n + 1 >= p.schoolLimit) throw new HttpError(409, `The event is full (${p.schoolLimit} schools, counting yours)`);
      }
      const done = await tx.query(`update network_event_schools set status = $3, answered_by = $4, updated_at = now() where post_id = $1 and institution_id = $2 and status in ('applied', 'accepted', 'declined') returning 1`, [id, schoolId, accept ? 'accepted' : 'declined', auth.user.id]);
      if (!done.rows.length) throw notFound('Request');
      await notify(tx, auth, { institutionId: schoolId }, 'event_answer', accept ? `${me} welcomed your school to “${p.title}”` : `${me} could not take your school for “${p.title}” this time`, { postId: id });
      await audit(tx, auth, accept ? 'network.event.accepted' : 'network.event.declined', 'network_post', id, { school: schoolId });
    });
    return c.json({ ok: true });
  });
}
