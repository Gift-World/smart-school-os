/**
 * Owlbrain Network: the community of schools.
 *
 *   Directory     opted-in school profiles other schools can discover
 *   Connections   school-to-school requests (peer visits, resource sharing, joint events,
 *                 teacher exchange); contact details are revealed only after acceptance
 *   Benchmarks    "how do we compare with similar schools?" from anonymised aggregates
 *   Network 2.0   feed, events, follows and school profiles (feed.ts), chat (chat.ts),
 *                 notifications and unread counts (below); see migration 0016 for the RLS
 *
 * Trust rules (see docs/STRATEGY.md):
 *   - Everything is opt-in and off by default.
 *   - Give to get: only schools that share their own aggregates can see benchmarks, and
 *     only listed schools can send connection requests.
 *   - k-anonymity: a benchmark is answered only when at least MIN_PEERS other schools
 *     contribute; individual schools' figures are never returned.
 *   - Cross-tenant reads happen only here, in system context, and return either public
 *     profile fields the school chose to publish or aggregates.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, type Env, type TenantAuth } from '../../core/identity/context.js';
import { withSystem } from '../../core/db/client.js';
import { body, HttpError, zUuid, isUniqueViolation, notFound } from '../../core/lib/http.js';
import { localDate, lastSchoolDays, addDays } from '../../core/lib/time.js';
import { registerFeedRoutes } from './feed.js';
import { registerJointRoutes } from './joint.js';
import { unreadChats } from '../../experience/chat/service.js';
import { profilesReady } from '../../experience/profiles/routes.js';
import { notify, schoolCards, personCards, personKey, mySchoolName } from './shared.js';

export const networkRoutes = new Hono<Env>();
registerFeedRoutes(networkRoutes);
registerJointRoutes(networkRoutes);

export const MIN_PEERS = 5;
const PURPOSES = ['peer_visits', 'resource_sharing', 'joint_events', 'teacher_exchange'] as const;
const zPurpose = z.enum(PURPOSES);
const PURPOSE_LABEL: Record<(typeof PURPOSES)[number], string> = { peer_visits: 'a peer visit', resource_sharing: 'resource sharing', joint_events: 'a joint event', teacher_exchange: 'a teacher exchange' };

function band(n: number) {
  if (n < 150) return 'Under 150 learners';
  if (n < 400) return '150–400 learners';
  if (n < 800) return '400–800 learners';
  if (n < 1500) return '800–1,500 learners';
  return '1,500+ learners';
}

async function myProfile(auth: TenantAuth) {
  return tenant(auth, async (tx) =>
    (
      await tx.query<any>(
        `select listed, share_benchmarks as "shareBenchmarks", headline, about, highlights, open_to as "openTo", cover_url as "coverUrl", updated_at as "updatedAt"
         from network_profiles where institution_id = $1`,
        [auth.institutionId],
      )
    ).rows[0] ?? { listed: false, shareBenchmarks: false, headline: null, about: null, highlights: [], openTo: [], coverUrl: null, updatedAt: null },
  );
}

// ───── Profile & consent
networkRoutes.get('/network/profile', async (c) => {
  const auth = requirePerm(c, 'network.view');
  return c.json(await myProfile(auth));
});

networkRoutes.put('/network/profile', async (c) => {
  const auth = requirePerm(c, 'network.manage');
  const input = await body(
    c,
    z.object({
      listed: z.boolean(),
      shareBenchmarks: z.boolean(),
      headline: z.string().trim().max(140).optional().transform((v) => v || null),
      about: z.string().trim().max(1200).optional().transform((v) => v || null),
      highlights: z.array(z.string().trim().min(2).max(60)).max(6).default([]),
      openTo: z.array(zPurpose).max(4).default([]),
      coverUrl: z
        .union([z.string().trim().url().max(500).refine((v) => v.startsWith('https://'), 'Use a secure link (https://)'), z.literal('')])
        .optional()
        .transform((v) => v || null),
    }),
  );
  if (input.listed && !input.headline) throw new HttpError(422, 'Add a one-line headline so other schools know who you are', { headline: ['Required to be listed'] });
  await tenant(auth, async (tx) => {
    await tx.query(
        `insert into network_profiles (institution_id, listed, share_benchmarks, headline, about, highlights, open_to, cover_url, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$9,$8, now())
       on conflict (institution_id) do update set listed = excluded.listed, share_benchmarks = excluded.share_benchmarks,
         headline = excluded.headline, about = excluded.about, highlights = excluded.highlights, open_to = excluded.open_to,
         cover_url = excluded.cover_url, updated_by = excluded.updated_by, updated_at = now()`,
      [auth.institutionId, input.listed, input.shareBenchmarks, input.headline, input.about, input.highlights, input.openTo, auth.user.id, input.coverUrl ?? null],
    );
    await audit(tx, auth, 'network.profile.updated', 'network_profile', auth.institutionId, { listed: input.listed, shareBenchmarks: input.shareBenchmarks });
  });
  return c.json({ ok: true });
});

// ───── Directory
networkRoutes.get('/network/directory', async (c) => {
  const auth = requirePerm(c, 'network.view');
  const me = await myProfile(auth);
  const schools = await withSystem(async (tx) => {
    const ready = await profilesReady(tx);
    const country = (await tx.query<{ country: string }>('select country from institutions where id = $1', [auth.institutionId])).rows[0].country;
    return (
      await tx.query<any>(
        `select i.id, i.name, i.institution_type as type, i.region, i.country, i.primary_color as "primaryColor",
           np.headline, np.about, np.highlights, np.open_to as "openTo", np.updated_at as "updatedAt",
           (select count(*) from students s where s.institution_id = i.id and s.status = 'active')::int as learners,
           (select nc.status from network_connections nc
              where ((nc.from_institution_id = $1 and nc.to_institution_id = i.id) or (nc.to_institution_id = $1 and nc.from_institution_id = i.id))
              order by (nc.status = 'accepted') desc, (nc.status = 'pending') desc, nc.created_at desc limit 1) as "connection",
           exists (select 1 from network_follows f where f.follower_institution_id = $1 and f.followed_institution_id = i.id) as following,
           (select count(*) from network_follows f where f.followed_institution_id = i.id)::int as followers,
           ${ready ? `(select count(*) from staff_profiles pp where pp.visible_to_schools and eduos_works_at(pp.user_id, i.id))::int` : '0'} as contacts
         from institutions i join network_profiles np on np.institution_id = i.id
         where np.listed and i.status = 'active' and i.country = $2
         order by (i.id = $1) desc, i.name`,
        [auth.institutionId, country],
      )
    ).rows.map(({ learners, ...s }) => ({ ...s, isYou: s.id === auth.institutionId, size: band(learners) }));
  });
  return c.json({ you: { listed: me.listed, shareBenchmarks: me.shareBenchmarks }, schools });
});

// ───── Connections
networkRoutes.get('/network/connections', async (c) => {
  const auth = requirePerm(c, 'network.view');
  const rows = await tenant(auth, async (tx) =>
    (
      await tx.query<any>(
        `select id, from_institution_id as "fromId", to_institution_id as "toId", purpose, message, status, created_at as "createdAt", responded_at as "respondedAt"
         from network_connections order by created_at desc limit 100`,
      )
    ).rows,
  );
  const otherIds = [...new Set(rows.map((r) => (r.fromId === auth.institutionId ? r.toId : r.fromId)))];
  const others = otherIds.length
    ? await withSystem(async (tx) =>
        Object.fromEntries(
          (
            await tx.query<any>(`select id, name, region, institution_type as type, email, phone from institutions where id = any($1::uuid[])`, [otherIds])
          ).rows.map((r) => [r.id, r]),
        ),
      )
    : {};
  return c.json(
    rows.map((r) => {
      const incoming = r.toId === auth.institutionId;
      const o = others[incoming ? r.fromId : r.toId] ?? {};
      return {
        id: r.id,
        direction: incoming ? 'incoming' : 'outgoing',
        purpose: r.purpose,
        message: r.message,
        status: r.status,
        createdAt: r.createdAt,
        respondedAt: r.respondedAt,
        school: {
          id: o.id,
          name: o.name,
          region: o.region,
          type: o.type,
          // Contact details are shared only once both schools have agreed to connect.
          ...(r.status === 'accepted' ? { email: o.email ?? null, phone: o.phone ?? null } : {}),
        },
      };
    }),
  );
});

networkRoutes.post('/network/connections', async (c) => {
  const auth = requirePerm(c, 'network.manage');
  const input = await body(c, z.object({ toInstitutionId: zUuid, purpose: zPurpose, message: z.string().trim().min(10, 'Say a little about what you have in mind').max(600) }));
  if (input.toInstitutionId === auth.institutionId) throw new HttpError(422, 'You cannot connect with your own school');
  const me = await myProfile(auth);
  if (!me.listed) throw new HttpError(409, 'List your school in the directory before reaching out, so the other school can see who you are.');
  const meName = await mySchoolName(auth);
  const target = await withSystem(async (tx) =>
    (await tx.query<{ name: string; openTo: string[] }>(
      `select i.name, np.open_to as "openTo" from institutions i join network_profiles np on np.institution_id = i.id
       where i.id = $1 and np.listed and i.status = 'active'`,
      [input.toInstitutionId],
    )).rows[0],
  );
  if (!target) throw notFound('School');
  if (!target.openTo.includes(input.purpose)) throw new HttpError(422, `${target.name} is not open to this kind of request right now`, { purpose: ['Not offered by this school'] });
  try {
    const id = await tenant(auth, async (tx) => {
      const row = (
        await tx.query<{ id: string }>(
          `insert into network_connections (from_institution_id, to_institution_id, purpose, message, created_by) values ($1,$2,$3,$4,$5) returning id`,
          [auth.institutionId, input.toInstitutionId, input.purpose, input.message, auth.user.id],
        )
      ).rows[0].id;
      await audit(tx, auth, 'network.connection.requested', 'network_connection', row, { to: input.toInstitutionId, purpose: input.purpose });
      await notify(tx, auth, { institutionId: input.toInstitutionId }, 'connection_request', `${meName} would like to connect: ${PURPOSE_LABEL[input.purpose]}`);
      return row;
    });
    return c.json({ id }, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, `You already have a pending ${input.purpose.replace('_', ' ')} request with ${target.name}`);
    throw e;
  }
});

networkRoutes.post('/network/connections/:id/respond', async (c) => {
  const auth = requirePerm(c, 'network.manage');
  const id = zUuid.parse(c.req.param('id'));
  const { status } = await body(c, z.object({ status: z.enum(['accepted', 'declined', 'withdrawn']) }));
  const meName = await mySchoolName(auth);
  await tenant(auth, async (tx) => {
    const r = (await tx.query<any>(`select from_institution_id as "fromId", to_institution_id as "toId", status from network_connections where id = $1`, [id])).rows[0];
    if (!r) throw notFound('Request');
    if (r.status !== 'pending') throw new HttpError(409, 'This request has already been answered');
    const incoming = r.toId === auth.institutionId;
    if (status === 'withdrawn' ? incoming : !incoming) throw new HttpError(403, status === 'withdrawn' ? 'Only the sending school can withdraw a request' : 'Only the receiving school can answer a request');
    await tx.query(`update network_connections set status = $2, responded_by = $3, responded_at = now() where id = $1`, [id, status, auth.user.id]);
    await audit(tx, auth, `network.connection.${status}`, 'network_connection', id);
    if (status === 'accepted') await notify(tx, auth, { institutionId: r.fromId }, 'connection_accepted', `${meName} accepted your connection request. You can now chat freely.`);
  });
  return c.json({ ok: true });
});

// ───── Benchmarks
interface MetricDef {
  key: string;
  label: string;
  question: string;
  higherIsBetter: boolean;
}
const METRICS: MetricDef[] = [
  { key: 'learner_attendance', label: 'Learner attendance', question: 'Are our learners in school as often as peers’?', higherIsBetter: true },
  { key: 'register_completion', label: 'Registers completed', question: 'Do our teachers mark registers as reliably as peers?', higherIsBetter: true },
  { key: 'staff_punctuality', label: 'Staff on time', question: 'Are our staff arriving on time as often as peers’?', higherIsBetter: true },
];

function quantile(sorted: number[], q: number) {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

networkRoutes.get('/network/benchmarks', async (c) => {
  const auth = requirePerm(c, 'network.view');
  const me = await myProfile(auth);
  // Last 15 complete school days (today is excluded: registers may still be open).
  const days = lastSchoolDays(addDays(localDate(), -1), 15);
  const window = { from: days[0], to: days.at(-1)!, schoolDays: days.length };
  if (!me.shareBenchmarks) return c.json({ status: 'not_sharing', minPeers: MIN_PEERS, window });

  const result = await withSystem(async (tx) => {
    const inst = (await tx.query<{ country: string; region: string | null }>('select country, region from institutions where id = $1', [auth.institutionId])).rows[0];
    const rows = (
      await tx.query<{ id: string; region: string | null; learner_attendance: number | null; register_completion: number | null; staff_punctuality: number | null }>(
        `with peers as (
           select i.id, i.region from institutions i join network_profiles np on np.institution_id = i.id
           where np.share_benchmarks and i.status = 'active' and i.country = $1
         ),
         att as (
           select a.institution_id, avg(case when a.status in ('present','late') then 1.0 else 0 end) as v
           from attendance_records a where a.institution_id in (select id from peers) and a.date = any($2::date[]) group by 1
         ),
         reg as (
           select c.institution_id,
             count(distinct (a.class_id, a.date))::numeric / nullif(count(distinct c.id) * $3, 0) as v
           from classes c left join attendance_records a on a.class_id = c.id and a.date = any($2::date[])
           where c.institution_id in (select id from peers) group by 1
         ),
         punct as (
           select s.institution_id, avg(case when s.status = 'on_time' then 1.0 else 0 end) as v
           from staff_attendance s where s.institution_id in (select id from peers) and s.date = any($2::date[])
             and s.status in ('on_time','late') group by 1
         )
         select p.id, p.region, att.v as learner_attendance, least(reg.v, 1) as register_completion, punct.v as staff_punctuality
         from peers p left join att on att.institution_id = p.id left join reg on reg.institution_id = p.id
         left join punct on punct.institution_id = p.id`,
        [inst.country, days, days.length],
      )
    ).rows;
    return { inst, rows };
  });

  const mine = result.rows.find((r) => r.id === auth.institutionId);
  const others = result.rows.filter((r) => r.id !== auth.institutionId);
  const sameRegion = others.filter((r) => r.region && r.region === result.inst.region);
  // Prefer the closest comparison group that is still large enough to stay anonymous.
  const group = sameRegion.length >= MIN_PEERS ? { scope: 'region' as const, name: result.inst.region, peers: sameRegion } : { scope: 'country' as const, name: result.inst.country, peers: others };

  const metrics = METRICS.map((m) => {
    const values = group.peers.map((r) => r[m.key as keyof typeof r] as number | null).filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b);
    const you = mine ? (mine[m.key as keyof typeof mine] as number | null) : null;
    if (values.length < MIN_PEERS) return { ...m, status: 'insufficient_peers' as const, peers: values.length };
    const pct = (v: number) => Math.round(v * 1000) / 10;
    const below = you === null ? null : values.filter((v) => v < you).length;
    return {
      ...m,
      status: 'ok' as const,
      peers: values.length,
      you: you === null ? null : pct(you),
      median: pct(quantile(values, 0.5)),
      p25: pct(quantile(values, 0.25)),
      p75: pct(quantile(values, 0.75)),
      // Share of peer schools you are ahead of, rounded to the nearest 10 so it cannot single out a school.
      aheadOfPct: below === null ? null : Math.round((below / values.length) * 10) * 10,
    };
  });

  return c.json({
    status: group.peers.length >= MIN_PEERS ? 'ok' : 'insufficient_peers',
    minPeers: MIN_PEERS,
    group: { scope: group.scope, name: group.name, size: group.peers.length },
    window,
    metrics,
  });
});

// ───── Notifications & unread counts
networkRoutes.get('/network/notifications', async (c) => {
  const auth = requirePerm(c, 'network.view');
  const { rows, seenAt } = await tenant(auth, async (tx) => {
    const seenAt = (await tx.query<{ at: Date }>(`select notifications_seen_at as at from network_seen where institution_id = $1 and user_id = $2`, [auth.institutionId, auth.user.id])).rows[0]?.at ?? null;
    const rows = (
      await tx.query<any>(
        `select id, kind, text, post_id as "postId", thread_id as "threadId", actor_institution_id as "actorSchoolId", actor_user_id as "actorUserId", created_at as "createdAt"
         from network_notifications where institution_id = $1 order by created_at desc limit 60`,
        [auth.institutionId],
      )
    ).rows;
    return { rows, seenAt };
  });
  const schools = await schoolCards(rows.map((r) => r.actorSchoolId));
  const people = await personCards(rows.map((r) => ({ institutionId: r.actorSchoolId, userId: r.actorUserId })));
  const seen = seenAt ? new Date(seenAt).getTime() : 0;
  return c.json(
    rows.map(({ actorSchoolId, actorUserId, ...r }) => ({
      ...r,
      createdAt: new Date(r.createdAt).toISOString(),
      unread: new Date(r.createdAt).getTime() > seen,
      actor: {
        school: schools[actorSchoolId] ? { id: actorSchoolId, name: schools[actorSchoolId].name, primaryColor: schools[actorSchoolId].primaryColor } : null,
        name: people[personKey(actorSchoolId, actorUserId)]?.name ?? null,
      },
    })),
  );
});

networkRoutes.post('/network/notifications/read', async (c) => {
  const auth = requirePerm(c, 'network.view');
  await tenant(auth, (tx) =>
    tx.query(
      `insert into network_seen (institution_id, user_id, notifications_seen_at) values ($1,$2, now())
       on conflict (institution_id, user_id) do update set notifications_seen_at = now()`,
      [auth.institutionId, auth.user.id],
    ),
  );
  return c.json({ ok: true });
});

/** Badge counts for the app shell: unread chat messages and unseen network notifications. */
networkRoutes.get('/network/unread', async (c) => {
  const auth = requirePerm(c, 'network.view');
  const counts = await tenant(auth, async (tx) => ({
    messages: await unreadChats(tx, auth),
    notifications: (
      await tx.query<{ n: number }>(
        `select count(*)::int as n from network_notifications n
         where n.institution_id = $1 and (n.user_id is null or n.user_id = $2)
           and n.created_at > coalesce((select s.notifications_seen_at from network_seen s where s.institution_id = $1 and s.user_id = $2), '-infinity'::timestamptz)`,
        [auth.institutionId, auth.user.id],
      )
    ).rows[0].n,
  }));
  return c.json(counts);
});
