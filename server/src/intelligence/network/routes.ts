/**
 * EduOS Network: the community of schools.
 *
 *   Directory     opted-in school profiles other schools can discover
 *   Connections   school-to-school requests (peer visits, resource sharing, joint events,
 *                 teacher exchange); contact details are revealed only after acceptance
 *   Benchmarks    "how do we compare with similar schools?" from anonymised aggregates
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

export const networkRoutes = new Hono<Env>();

export const MIN_PEERS = 5;
const PURPOSES = ['peer_visits', 'resource_sharing', 'joint_events', 'teacher_exchange'] as const;
const zPurpose = z.enum(PURPOSES);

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
        `select listed, share_benchmarks as "shareBenchmarks", headline, about, highlights, open_to as "openTo", updated_at as "updatedAt"
         from network_profiles where institution_id = $1`,
        [auth.institutionId],
      )
    ).rows[0] ?? { listed: false, shareBenchmarks: false, headline: null, about: null, highlights: [], openTo: [], updatedAt: null },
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
    }),
  );
  if (input.listed && !input.headline) throw new HttpError(422, 'Add a one-line headline so other schools know who you are', { headline: ['Required to be listed'] });
  await tenant(auth, async (tx) => {
    await tx.query(
      `insert into network_profiles (institution_id, listed, share_benchmarks, headline, about, highlights, open_to, updated_by, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8, now())
       on conflict (institution_id) do update set listed = excluded.listed, share_benchmarks = excluded.share_benchmarks,
         headline = excluded.headline, about = excluded.about, highlights = excluded.highlights, open_to = excluded.open_to,
         updated_by = excluded.updated_by, updated_at = now()`,
      [auth.institutionId, input.listed, input.shareBenchmarks, input.headline, input.about, input.highlights, input.openTo, auth.user.id],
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
    const country = (await tx.query<{ country: string }>('select country from institutions where id = $1', [auth.institutionId])).rows[0].country;
    return (
      await tx.query<any>(
        `select i.id, i.name, i.institution_type as type, i.region, i.country, i.primary_color as "primaryColor",
           np.headline, np.about, np.highlights, np.open_to as "openTo", np.updated_at as "updatedAt",
           (select count(*) from students s where s.institution_id = i.id and s.status = 'active')::int as learners,
           (select nc.status from network_connections nc
              where ((nc.from_institution_id = $1 and nc.to_institution_id = i.id) or (nc.to_institution_id = $1 and nc.from_institution_id = i.id))
              order by (nc.status = 'accepted') desc, (nc.status = 'pending') desc, nc.created_at desc limit 1) as "connection"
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
  await tenant(auth, async (tx) => {
    const r = (await tx.query<any>(`select from_institution_id as "fromId", to_institution_id as "toId", status from network_connections where id = $1`, [id])).rows[0];
    if (!r) throw notFound('Request');
    if (r.status !== 'pending') throw new HttpError(409, 'This request has already been answered');
    const incoming = r.toId === auth.institutionId;
    if (status === 'withdrawn' ? incoming : !incoming) throw new HttpError(403, status === 'withdrawn' ? 'Only the sending school can withdraw a request' : 'Only the receiving school can answer a request');
    await tx.query(`update network_connections set status = $2, responded_by = $3, responded_at = now() where id = $1`, [id, status, auth.user.id]);
    await audit(tx, auth, `network.connection.${status}`, 'network_connection', id);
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
