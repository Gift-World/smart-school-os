import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireAuth, tenant, audit, type Env } from '../identity/context.js';
import { body, query, HttpError, zUuid } from '../lib/http.js';
import { withSystem } from '../db/client.js';

export const miscRoutes = new Hono<Env>();

// ───── Announcements
miscRoutes.get('/announcements', async (c) => {
  const auth = requirePerm(c, 'announcements.view', 'announcements.publish');
  const dash = auth.activeRole?.dashboard;
  const audiences = dash === 'parent' ? ['all', 'parents'] : dash === 'student' ? ['all', 'students'] : ['all', 'staff', 'parents', 'students'];
  const rows = await tenant(auth, async (tx) =>
    (
      await tx.query(
        `select a.id, a.title, a.body, a.audience, a.published_at as "publishedAt", u.full_name as "publishedBy"
         from announcements a left join users u on u.id = a.published_by where a.audience && $1 order by a.published_at desc limit 50`,
        [audiences],
      )
    ).rows,
  );
  return c.json(rows);
});

miscRoutes.post('/announcements', async (c) => {
  const auth = requirePerm(c, 'announcements.publish');
  const input = await body(
    c,
    z.object({
      title: z.string().trim().min(3, 'Add a title').max(120),
      body: z.string().trim().min(3, 'Write the message').max(4000),
      audience: z.array(z.enum(['all', 'staff', 'parents', 'students'])).min(1, 'Choose who should see this'),
    }),
  );
  const row = await tenant(auth, async (tx) => {
    const r = (await tx.query<{ id: string }>(`insert into announcements (institution_id, title, body, audience, published_by) values ($1,$2,$3,$4,$5) returning id`, [auth.institutionId, input.title, input.body, input.audience, auth.user.id])).rows[0];
    await audit(tx, auth, 'announcement.published', 'announcement', r.id, { audience: input.audience });
    return r;
  });
  return c.json(row, 201);
});

// ───── Audit log
miscRoutes.get('/audit', async (c) => {
  const auth = requirePerm(c, 'audit.view');
  const q = query(c, z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) }));
  const rows = await tenant(auth, async (tx) =>
    (
      await tx.query(
        `select a.id, a.action, a.entity, a.entity_id as "entityId", a.data, a.created_at as "createdAt", u.full_name as actor
         from audit_log a left join users u on u.id = a.actor_user_id order by a.created_at desc, a.id desc limit $1`,
        [q.limit],
      )
    ).rows,
  );
  return c.json(rows);
});

// ───── Platform super admin: institution metadata + aggregate counts only, never learner records.
miscRoutes.get('/platform/overview', async (c) => {
  const auth = requireAuth(c);
  if (!auth.user.isPlatformAdmin) throw new HttpError(403, 'Platform administrators only');
  const data = await withSystem(async (tx) => ({
    institutions: (
      await tx.query(
        `select i.id, i.name, i.institution_type as type, i.region, i.status, i.created_at as "createdAt",
           p.name as plan, s.status as "subscriptionStatus", s.trial_ends_at as "trialEndsAt",
           (select count(*) from students x where x.institution_id = i.id and x.status='active')::int as learners,
           (select count(*) from staff x where x.institution_id = i.id and x.status='active')::int as staff,
           (select max(created_at) from audit_log x where x.institution_id = i.id) as "lastActivity"
         from institutions i
         left join lateral (select * from subscriptions s where s.institution_id = i.id order by created_at desc limit 1) s on true
         left join plans p on p.id = s.plan_id order by i.created_at desc`,
      )
    ).rows,
    plans: (await tx.query(`select p.code, p.name, p.modules, p.limits, coalesce(json_agg(pp.*) filter (where pp.id is not null), '[]') as prices from plans p left join plan_prices pp on pp.plan_id = p.id group by p.id order by p.sort_order`)).rows,
    totals: (await tx.query(`select (select count(*) from institutions)::int as institutions, (select count(*) from users)::int as users, (select count(*) from students)::int as learners`)).rows[0],
  }));
  return c.json(data);
});

miscRoutes.post('/platform/institutions/:id/status', async (c) => {
  const auth = requireAuth(c);
  if (!auth.user.isPlatformAdmin) throw new HttpError(403, 'Platform administrators only');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ status: z.enum(['active', 'suspended']), reason: z.string().trim().min(3, 'Give a reason').max(300) }));
  await withSystem(async (tx) => {
    const r = await tx.query('update institutions set status = $2 where id = $1', [id, input.status]);
    if (!r.affectedRows) throw new HttpError(404, 'Institution not found');
    await audit(tx, { institutionId: id, user: auth.user }, `platform.institution_${input.status}`, 'institution', id, { reason: input.reason });
  });
  return c.json({ ok: true });
});
