import { Hono } from 'hono';
import { z } from 'zod';
import { audit, can, myStaffId, requireTenant, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import { withSystem, type Tx } from '../../core/db/client.js';
import { body, forbidden, HttpError, notFound, query, zUuid } from '../../core/lib/http.js';
import { photoColumnReady, photoUrl } from '../../core/identity/photo.js';
import { displayName, isListed, notify, rateLimit, schoolCards } from '../../intelligence/network/shared.js';
import { OFFICIAL, titlesFor, titlesOf } from './titles.js';

/**
 * Staff profiles and connections: a professional page for every member of staff, for staff only.
 *   - People write their own story (about, qualifications, experience, achievements).
 *   - Their titles come from the school. They can ask for one more; the school says yes or no.
 *   - Colleagues always see each other. Other schools see someone only after that person turns on
 *     "Other schools can find me", and their school is listed in the Network.
 *   - Connecting with someone at another school lets the two chat. Phone and email never leave the school.
 */
export const peopleRoutes = new Hono<Env>();

let ready = false;
export async function profilesReady(tx: Tx): Promise<boolean> {
  return (ready ||= !!(await tx.query<{ t: string | null }>(`select to_regclass('staff_profiles')::text as t`)).rows[0]?.t);
}
async function open(tx: Tx) {
  if (!(await profilesReady(tx))) throw new HttpError(503, 'Staff profiles are almost ready: the school database needs update 0032.');
}
export const staffOnly = (c: any) => {
  const auth = requireTenant(c);
  if (!can(auth, 'attendance.clock', 'staff.view')) throw forbidden('Staff profiles are for staff');
  return auth;
};
const uuid = (c: any, name: string, what = 'Person') => {
  const r = zUuid.safeParse(c.req.param(name));
  if (!r.success) throw notFound(what);
  return r.data;
};
const J = <T,>(v: unknown, or: T): T => ((typeof v === 'string' ? JSON.parse(v) : v) ?? or) as T;

const year = z.number().int().min(1940).max(new Date().getFullYear() + 6).nullable();
const line = (max: number, msg = 'Fill this in') => z.string().trim().min(1, msg).max(max);
const optional = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => v || null);
const zProfile = z.object({
  headline: optional(120),
  about: optional(1500),
  qualifications: z.array(z.object({ title: line(120, 'Which qualification?'), place: z.string().trim().max(120).default(''), year: year.default(null) })).max(20).default([]),
  experience: z.array(z.object({ role: line(120, 'What was the job?'), place: z.string().trim().max(120).default(''), from: year.default(null), to: year.default(null) })).max(30).default([]),
  achievements: z.array(z.object({ title: line(160, 'What was the achievement?'), year: year.default(null) })).max(30).default([]),
  skills: z.array(line(40)).max(20).default([]),
  visibleToSchools: z.boolean().default(false),
});

export type Relation = 'me' | 'colleague' | 'connected' | 'asked' | 'asks_me' | 'blocked' | 'none';
interface Link { id: string; status: string; from: string; to: string; note: string | null }
const relationOf = (k: Link | undefined, me: string): Relation =>
  !k || k.status === 'declined' ? 'none' : k.status === 'accepted' ? 'connected' : k.status === 'blocked' ? 'blocked' : k.from === me ? 'asked' : 'asks_me';

async function relation(tx: Tx, auth: TenantAuth, userId: string): Promise<{ relation: Relation; connectionId: string | null; note: string | null }> {
  if (userId === auth.user.id) return { relation: 'me', connectionId: null, note: null };
  const colleague = (await tx.query<{ ok: boolean }>('select eduos_is_colleague($1) as ok', [userId])).rows[0].ok;
  const k = (
    await tx.query<Link>(
      `select id, status, from_user_id as "from", to_user_id as "to", note from people_connections where (from_user_id = $1 and to_user_id = $2) or (from_user_id = $2 and to_user_id = $1)`,
      [auth.user.id, userId],
    )
  ).rows[0];
  const rel = colleague ? 'colleague' : relationOf(k, auth.user.id);
  return { relation: rel, connectionId: k?.id ?? null, note: rel === 'asks_me' ? k.note : null };
}

/** Where a person works, seen from the caller: here if they are a colleague, else a listed school. */
async function workplace(auth: TenantAuth, userId: string): Promise<string | null> {
  return withSystem(async (tx) => {
    await open(tx);
    const rows = (
      await tx.query<{ id: string; listed: boolean }>(
        `select s.institution_id as id, eduos_network_listed(s.institution_id) as listed from school_people s join institutions i on i.id = s.institution_id and i.status = 'active'
         where s.user_id = $1 order by s.created_at`,
        [userId],
      )
    ).rows;
    return (rows.find((r) => r.id === auth.institutionId) ?? rows.find((r) => r.listed))?.id ?? null;
  });
}

/** Names, photos and titles for people the caller may already see. Never phone or email. */
export async function cards(people: { institutionId: string; userId: string }[]) {
  if (!people.length) return [];
  const schools = await schoolCards(people.map((p) => p.institutionId));
  return withSystem(async (tx) => {
    const photo = await photoColumnReady(tx);
    const users = new Map(
      (await tx.query<any>(`select id, full_name as name, ${photo ? 'photo_updated_at' : 'null'} as "photoAt" from users where id = any($1::uuid[])`, [people.map((p) => p.userId)])).rows.map((u) => [u.id, u]),
    );
    const titles = await titlesFor(tx, people);
    return people.map((p) => {
      const t = titlesOf(titles, p.institutionId, p.userId);
      const u = users.get(p.userId);
      const s = schools[p.institutionId];
      return {
        userId: p.userId,
        institutionId: p.institutionId,
        name: u ? displayName(u.name) : 'Staff member',
        photoUrl: u ? photoUrl(u.id, u.photoAt) : null,
        titles: t.titles,
        title: t.titles.slice(0, 2).join(' · ') || null,
        subjects: t.subjects,
        departments: t.departments,
        school: s ? { id: s.id, name: s.name, primaryColor: s.primaryColor, region: s.region } : null,
      };
    });
  });
}

// ───── My own profile
peopleRoutes.get('/people/me/profile', async (c) => {
  const auth = staffOnly(c);
  const [me] = await cards([{ institutionId: auth.institutionId, userId: auth.user.id }]);
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await profilesReady(tx))) return { available: false };
      const p = (
        await tx.query<any>(
          `select headline, about, qualifications, experience, achievements, skills, visible_to_schools as "visibleToSchools", updated_at as "updatedAt" from staff_profiles where user_id = $1`,
          [auth.user.id],
        )
      ).rows[0];
      const sid = await myStaffId(tx, auth);
      const asked = sid
        ? (
            await tx.query(
              `select id, title, status, created_at as "createdAt" from staff_titles where staff_id = $1 and (status <> 'declined' or decided_at > now() - interval '14 days') order by created_at desc`,
              [sid],
            )
          ).rows
        : [];
      return {
        available: true,
        card: me,
        onStaffList: !!sid,
        confirmsTitles: can(auth, 'staff.manage'),
        titleRequests: asked,
        schoolListed: await isListed(tx, auth.institutionId),
        profile: {
          headline: p?.headline ?? '',
          about: p?.about ?? '',
          qualifications: J(p?.qualifications, []),
          experience: J(p?.experience, []),
          achievements: J(p?.achievements, []),
          skills: p?.skills ?? [],
          visibleToSchools: p?.visibleToSchools ?? false,
          updatedAt: p?.updatedAt ?? null,
        },
      };
    }),
  );
});

peopleRoutes.put('/people/me/profile', async (c) => {
  const auth = staffOnly(c);
  const p = await body(c, zProfile);
  if (p.headline && OFFICIAL.test(p.headline))
    throw new HttpError(422, 'Job titles come from your school. Use “Ask for a title”, and describe yourself in other words here.', { headline: ['Use “Ask for a title” for job titles'] });
  await tenant(auth, async (tx) => {
    await open(tx);
    await tx.query(
      `insert into staff_profiles (user_id, headline, about, qualifications, experience, achievements, skills, visible_to_schools) values ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8)
       on conflict (user_id) do update set headline = excluded.headline, about = excluded.about, qualifications = excluded.qualifications, experience = excluded.experience,
         achievements = excluded.achievements, skills = excluded.skills, visible_to_schools = excluded.visible_to_schools, updated_at = now()`,
      [auth.user.id, p.headline, p.about, JSON.stringify(p.qualifications), JSON.stringify(p.experience), JSON.stringify(p.achievements), [...new Set(p.skills)], p.visibleToSchools],
    );
    await audit(tx, auth, 'profile.updated', 'user', auth.user.id, { visibleToSchools: p.visibleToSchools });
  });
  return c.json({ ok: true });
});

/** One tap: let teachers at other schools find me, or stop. Nothing else on the profile changes. */
peopleRoutes.put('/people/me/visible', async (c) => {
  const auth = staffOnly(c);
  const { on } = await body(c, z.object({ on: z.boolean() }));
  await tenant(auth, async (tx) => {
    await open(tx);
    await tx.query(`insert into staff_profiles (user_id, visible_to_schools) values ($1,$2) on conflict (user_id) do update set visible_to_schools = excluded.visible_to_schools`, [auth.user.id, on]);
    await audit(tx, auth, 'profile.visibility', 'user', auth.user.id, { visibleToSchools: on });
  });
  return c.json({ ok: true });
});

// ───── Titles: ask, and the school's answer
peopleRoutes.post('/people/me/titles', async (c) => {
  const auth = staffOnly(c);
  const { title } = await body(c, z.object({ title: z.string().trim().min(2, 'Type the title').max(60) }));
  const r = await tenant(auth, async (tx) => {
    await open(tx);
    const sid = await myStaffId(tx, auth);
    if (!sid) throw new HttpError(409, 'Ask the school office to add you to the staff list first');
    const have = (await tx.query<{ title: string }>(`select title from staff_titles where staff_id = $1 and status <> 'declined'`, [sid])).rows;
    if (have.some((h) => h.title.toLowerCase() === title.toLowerCase())) throw new HttpError(409, 'You have already asked for this title');
    if (have.length >= 6) throw new HttpError(422, 'Remove a title you no longer use first');
    const own = can(auth, 'staff.manage'); // the people who confirm titles need not ask themselves
    const id = (
      await tx.query<{ id: string }>(`insert into staff_titles (institution_id, staff_id, title, status, asked_by, decided_by, decided_at) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [
        auth.institutionId, sid, title, own ? 'confirmed' : 'asked', auth.user.id, own ? auth.user.id : null, own ? new Date() : null,
      ])
    ).rows[0].id;
    await audit(tx, auth, own ? 'staff.title_confirmed' : 'staff.title_asked', 'staff', sid, { title });
    return { id, status: own ? 'confirmed' : 'asked' };
  });
  return c.json(r, 201);
});

peopleRoutes.delete('/people/me/titles/:id', async (c) => {
  const auth = staffOnly(c);
  const id = uuid(c, 'id', 'Title');
  await tenant(auth, async (tx) => {
    await open(tx);
    const sid = await myStaffId(tx, auth);
    if (!(await tx.query(`delete from staff_titles where id = $1 and staff_id = $2 returning id`, [id, sid])).rows.length) throw notFound('Title');
  });
  return c.json({ ok: true });
});

peopleRoutes.get('/people/titles/asked', async (c) => {
  const auth = staffOnly(c);
  if (!can(auth, 'staff.manage')) return c.json([]);
  return c.json(
    await tenant(auth, async (tx) =>
      (await profilesReady(tx))
        ? (
            await tx.query(
              `select t.id, t.title, s.id as "staffId", s.user_id as "userId", s.full_name as name, s.job_title as "jobTitle", t.created_at as "createdAt"
               from staff_titles t join staff s on s.id = t.staff_id where t.status = 'asked' order by t.created_at`,
            )
          ).rows
        : [],
    ),
  );
});

peopleRoutes.post('/people/titles/:id/answer', async (c) => {
  const auth = staffOnly(c);
  if (!can(auth, 'staff.manage')) throw forbidden('Only the school office can confirm titles');
  const id = uuid(c, 'id', 'Title');
  const { yes } = await body(c, z.object({ yes: z.boolean() }));
  await tenant(auth, async (tx) => {
    await open(tx);
    const r = (
      await tx.query<any>(`update staff_titles set status = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'asked' returning staff_id, title`, [id, yes ? 'confirmed' : 'declined', auth.user.id])
    ).rows[0];
    if (!r) throw new HttpError(409, 'This has already been answered');
    await audit(tx, auth, yes ? 'staff.title_confirmed' : 'staff.title_declined', 'staff', r.staff_id, { title: r.title });
  });
  return c.json({ ok: true });
});

// ───── Finding people
peopleRoutes.get('/people', async (c) => {
  const auth = staffOnly(c);
  const q = query(c, z.object({ where: z.enum(['school', 'others']).default('school'), q: z.string().trim().max(60).default('') }));
  const found = await tenant(auth, async (tx) => {
    if (!(await profilesReady(tx))) return null;
    const links = (await tx.query<Link>(`select id, status, from_user_id as "from", to_user_id as "to", note from people_connections`)).rows;
    if (q.where === 'school')
      return {
        links,
        listed: true,
        visible: true,
        rows: (
          await tx.query<any>(`select user_id as "userId", institution_id as "institutionId" from school_people where user_id <> $1 order by name limit 500`, [auth.user.id])
        ).rows,
      };
    const listed = await isListed(tx, auth.institutionId);
    const rows = listed
      ? (await tx.query<any>(`select user_id as "userId" from staff_profiles where visible_to_schools and user_id <> $1 and not eduos_is_colleague(user_id) order by updated_at desc limit 500`, [auth.user.id])).rows
      : [];
    const visible = !!(await tx.query<{ v: boolean }>(`select visible_to_schools as v from staff_profiles where user_id = $1`, [auth.user.id])).rows[0]?.v;
    return { links, listed, rows, visible };
  });
  if (!found) return c.json({ available: false, people: [] });
  const people =
    q.where === 'school' || !found.rows.length
      ? found.rows
      : await withSystem(async (tx) =>
          (
            await tx.query<any>(
              `select distinct on (s.user_id) s.user_id as "userId", s.institution_id as "institutionId" from school_people s
               where s.user_id = any($1::uuid[]) and eduos_network_listed(s.institution_id) order by s.user_id, s.created_at`,
              [found.rows.map((f) => f.userId)],
            )
          ).rows,
        );
  const word = q.q.toLowerCase();
  // People who teach what I teach come first, then people in my county.
  const [mine] = q.where === 'others' && people.length ? await cards([{ institutionId: auth.institutionId, userId: auth.user.id }]) : [];
  const shared = (p: { subjects: string[]; school: { region: string | null } | null }) => {
    const same = p.subjects.filter((s) => mine?.subjects.includes(s));
    if (same.length) return { rank: 0, why: `Also teaches ${same.slice(0, 2).join(' and ')}` };
    if (mine?.school?.region && p.school?.region === mine.school.region) return { rank: 1, why: `Also in ${mine.school.region}` };
    return { rank: 2, why: null };
  };
  const out = (await cards(people))
    .filter((p) => !word || [p.name, ...p.titles, ...p.subjects, ...p.departments.map((d) => d.name), p.school?.name, p.school?.region].some((x) => x?.toLowerCase().includes(word)))
    .map((p) => {
      const k = found.links.find((r) => r.from === p.userId || r.to === p.userId);
      return { ...p, relation: q.where === 'school' ? ('colleague' as Relation) : relationOf(k, auth.user.id), connectionId: k?.id ?? null, ...(q.where === 'others' ? shared(p) : { rank: 0, why: null }) };
    })
    .filter((p) => p.relation !== 'blocked')
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  return c.json({ available: true, listed: found.listed, visible: found.visible, people: out.slice(0, 120), total: out.length });
});

// ───── Connections
peopleRoutes.get('/people/connections', async (c) => {
  const auth = staffOnly(c);
  const rows = await tenant(auth, async (tx) =>
    (await profilesReady(tx))
      ? (
          await tx.query<any>(
            `select id, status, note, created_at as "createdAt", from_user_id as "from", from_institution_id as "fromInst", to_user_id as "to", to_institution_id as "toInst", blocked_by as "blockedBy"
             from people_connections where status <> 'declined' order by created_at desc`,
          )
        ).rows
      : [],
  );
  const who = await cards(rows.map((r) => (r.from === auth.user.id ? { userId: r.to, institutionId: r.toInst } : { userId: r.from, institutionId: r.fromInst })));
  const all = rows.map((r, i) => ({
    id: r.id, status: r.status, note: r.from === auth.user.id ? null : r.note, createdAt: r.createdAt, incoming: r.to === auth.user.id, mineToUnblock: r.blockedBy === auth.user.id, person: who[i],
  }));
  return c.json({
    waiting: all.filter((x) => x.status === 'pending' && x.incoming),
    asked: all.filter((x) => x.status === 'pending' && !x.incoming),
    connected: all.filter((x) => x.status === 'accepted'),
    blocked: all.filter((x) => x.status === 'blocked' && x.mineToUnblock),
  });
});

peopleRoutes.post('/people/:userId/connect', async (c) => {
  const auth = staffOnly(c);
  const userId = uuid(c, 'userId');
  const { note } = await body(c, z.object({ note: z.string().trim().max(280).optional() }));
  rateLimit('thread', auth.user.id);
  const at = await workplace(auth, userId);
  const school = (await schoolCards([auth.institutionId]))[auth.institutionId]?.name ?? 'another school';
  const r = await tenant(auth, async (tx) => {
    await open(tx);
    const now = await relation(tx, auth, userId);
    if (now.relation === 'me') throw new HttpError(422, 'That is you');
    if (now.relation === 'colleague') throw new HttpError(422, 'You work together, so you can chat already');
    if (now.relation === 'connected' || now.relation === 'asked') return { status: now.relation };
    if (now.relation === 'blocked') throw notFound('Person');
    if (!(await isListed(tx, auth.institutionId))) throw new HttpError(409, 'Your school is not in the Network yet. A school leader can turn it on under Network, Settings.');
    if (now.relation === 'asks_me') {
      await tx.query(`update people_connections set status = 'accepted', answered_at = now() where id = $1`, [now.connectionId]);
      if (at) await notify(tx, auth, { institutionId: at, userId }, 'person_accepted', `${displayName(auth.user.fullName)} is now connected with you`);
      return { status: 'connected' };
    }
    // Only people who chose to be found can be asked (row-level security answers this).
    if (!at || !(await tx.query(`select 1 from staff_profiles where user_id = $1 and visible_to_schools`, [userId])).rows.length) throw notFound('Person');
    // A "no" stands for a month before the same person can ask again.
    if (now.connectionId) {
      await tx.query(`delete from people_connections where id = $1 and status = 'declined' and answered_at < now() - interval '30 days'`, [now.connectionId]);
      if ((await tx.query(`select 1 from people_connections where id = $1`, [now.connectionId])).rows.length) throw new HttpError(409, 'They said no recently. You can ask again after a month.');
    }
    // Asking shows them who is asking, so the person asking becomes findable too.
    await tx.query(`insert into staff_profiles (user_id, visible_to_schools) values ($1, true) on conflict (user_id) do update set visible_to_schools = true`, [auth.user.id]);
    const id = (
      await tx.query<{ id: string }>(`insert into people_connections (from_user_id, from_institution_id, to_user_id, to_institution_id, note) values ($1,$2,$3,$4,$5) returning id`, [auth.user.id, auth.institutionId, userId, at, note || null])
    ).rows[0].id;
    await notify(tx, auth, { institutionId: at, userId }, 'person_request', `${displayName(auth.user.fullName)} from ${school} wants to connect with you`);
    await audit(tx, auth, 'people.connect_asked', 'user', userId, { connection: id });
    return { status: 'asked' };
  });
  return c.json(r);
});

peopleRoutes.post('/people/connections/:id/answer', async (c) => {
  const auth = staffOnly(c);
  const id = uuid(c, 'id', 'Request');
  const { answer } = await body(c, z.object({ answer: z.enum(['accept', 'decline', 'remove', 'block', 'unblock']) }));
  await tenant(auth, async (tx) => {
    await open(tx);
    const k = (await tx.query<any>(`select * from people_connections where id = $1 for update`, [id])).rows[0];
    if (!k) throw notFound('Request');
    if (k.status === 'blocked' && k.blocked_by !== auth.user.id) throw notFound('Request');
    if (answer === 'accept' || answer === 'decline') {
      if (k.to_user_id !== auth.user.id || k.status !== 'pending') throw new HttpError(409, 'This request has already been answered');
      await tx.query(`update people_connections set status = $2, answered_at = now() where id = $1`, [id, answer === 'accept' ? 'accepted' : 'declined']);
      if (answer === 'accept') await notify(tx, auth, { institutionId: k.from_institution_id, userId: k.from_user_id }, 'person_accepted', `${displayName(auth.user.fullName)} is now connected with you`);
    } else if (answer === 'block') await tx.query(`update people_connections set status = 'blocked', blocked_by = $2, answered_at = now() where id = $1`, [id, auth.user.id]);
    else await tx.query(`delete from people_connections where id = $1`, [id]); // remove, unblock, or take back a request
    await audit(tx, auth, `people.connection_${answer}`, 'people_connection', id);
  });
  return c.json({ ok: true });
});

// ───── One person
peopleRoutes.get('/people/:userId', async (c) => {
  const auth = staffOnly(c);
  const userId = uuid(c, 'userId');
  const at = await workplace(auth, userId);
  if (!at) throw notFound('Person');
  const here = at === auth.institutionId;
  const r = await tenant(auth, async (tx) => {
    await open(tx);
    const rel = await relation(tx, auth, userId);
    const p = (await tx.query<any>(`select headline, about, qualifications, experience, achievements, skills from staff_profiles where user_id = $1`, [userId])).rows[0];
    // Someone at another school who has not chosen to be found does not exist for the caller.
    if (rel.relation === 'blocked' || (!p && !['me', 'colleague'].includes(rel.relation))) return null;
    const work = here ? (await tx.query<any>(`select id, phone, email, created_at::date::text as since from staff where user_id = $1 and status <> 'exited' limit 1`, [userId])).rows[0] : null;
    return { rel, p, work };
  });
  if (!r) throw notFound('Person');
  const [card] = await cards([{ institutionId: at, userId }]);
  const stars = await withSystem(async (tx) =>
    (
      await tx.query<any>(
        `select r.id, r.title, r.reason, r.created_at as "createdAt" from recognitions r join staff s on s.id = r.staff_id where s.user_id = $1 and s.institution_id = $2 order by r.created_at desc limit 10`,
        [userId, at],
      )
    ).rows,
  );
  const contact = here && can(auth, 'staff.view');
  // Counts, people both of us know, and others at the same school the caller may already see.
  const around = await withSystem(async (tx) => {
    const n = (
      await tx.query<{ connections: number; classes: number }>(
        `select (select count(*)::int from people_connections where status = 'accepted' and $1 in (from_user_id, to_user_id)) as connections,
           (select count(distinct cs.class_id)::int from class_subjects cs join staff s on s.id = cs.teacher_id where s.user_id = $1 and s.institution_id = $2) as classes`,
        [userId, at],
      )
    ).rows[0];
    const links = `(select case when from_user_id = $1 then to_user_id else from_user_id end as id, case when from_user_id = $1 then to_institution_id else from_institution_id end as inst from people_connections where status = 'accepted' and $1 in (from_user_id, to_user_id))`;
    const both =
      r.rel.relation === 'me'
        ? []
        : (
            await tx.query<{ userId: string; institutionId: string }>(
              `select a.id as "userId", a.inst as "institutionId" from ${links} a where a.id in (select case when from_user_id = $2 then to_user_id else from_user_id end from people_connections where status = 'accepted' and $2 in (from_user_id, to_user_id)) limit 4`,
              [auth.user.id, userId],
            )
          ).rows;
    const also = (
      await tx.query<{ userId: string; institutionId: string }>(
        `select s.user_id as "userId", s.institution_id as "institutionId" from school_people s left join staff_profiles p on p.user_id = s.user_id
         where s.institution_id = $1 and s.user_id not in ($2, $3) and ($4::bool or (p.visible_to_schools and eduos_network_listed($5) and eduos_network_listed(s.institution_id)))
           and not exists (select 1 from people_connections k where k.status = 'blocked' and $3 in (k.from_user_id, k.to_user_id) and s.user_id in (k.from_user_id, k.to_user_id))
         order by exists (select 1 from department_members a join department_members b on b.department_id = a.department_id join staff x on x.id = b.staff_id where a.staff_id = s.staff_id and x.user_id = $2) desc, s.name limit 4`,
        [at, userId, auth.user.id, here, auth.institutionId],
      )
    ).rows;
    return { ...n, both, also };
  });
  const faces = await cards([...around.both, ...around.also]);
  return c.json({
    ...card,
    ...r.rel,
    here,
    headline: r.p?.headline ?? null,
    about: r.p?.about ?? null,
    qualifications: J(r.p?.qualifications, []),
    experience: J(r.p?.experience, []),
    achievements: J(r.p?.achievements, []),
    skills: r.p?.skills ?? [],
    recognitions: stars,
    counts: { connections: around.connections, classes: around.classes },
    both: faces.slice(0, around.both.length),
    also: faces.slice(around.both.length),
    since: r.work?.since ?? null,
    staffId: contact ? (r.work?.id ?? null) : null,
    phone: contact ? (r.work?.phone ?? null) : null,
    email: contact ? (r.work?.email ?? null) : null,
    canChat: ['colleague', 'connected'].includes(r.rel.relation),
  });
});
