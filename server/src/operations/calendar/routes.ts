import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, type Env } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, localDate } from '../../core/lib/time.js';
import { currentLocale } from '../../core/locale/context.js';
import { AUDIENCES, EVENT_KINDS, buildCalendar, eventItem, resolveSubject, toIcs, upcoming, json } from './service.js';
import { profileFor } from './profile.js';

export const calendarRoutes = new Hono<Env>();

const VIEW = ['calendar.view', 'calendar.manage'] as const;
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const zOptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

const rangeQuery = z.object({
  from: zDate.optional(),
  to: zDate.optional(),
  staffId: zUuid.optional(),
  studentId: zUuid.optional(),
});

function range(q: { from?: string; to?: string }, defFrom: number, defTo: number) {
  const today = localDate();
  const from = q.from ?? addDays(today, defFrom);
  const to = q.to ?? addDays(from, defTo - defFrom);
  if (to < from) throw new HttpError(422, 'The end date must be on or after the start date', { to: ['Must be on or after the start date'] });
  if (daysBetween(from, to) > 400) throw new HttpError(422, 'Choose a range of at most 400 days');
  return { from, to };
}

// ───── Personal calendar (own, or a staff member's / learner's for leaders)
calendarRoutes.get('/calendar', async (c) => {
  const auth = requirePerm(c, ...VIEW);
  const q = query(c, rangeQuery);
  const { from, to } = range(q, -7, 35);
  const subject = await resolveSubject(auth, q);
  const { items, lessonsOmitted } = await buildCalendar(auth, subject, from, to);
  return c.json({
    from,
    to,
    today: localDate(),
    subject: { kind: subject.kind, name: subject.name, subtitle: subject.subtitle, staffId: subject.staffId, studentId: subject.studentId },
    canManage: can(auth, 'calendar.manage'),
    lessonsOmitted,
    items,
  });
});

calendarRoutes.get('/calendar/upcoming', async (c) => {
  const auth = requirePerm(c, ...VIEW);
  const q = query(c, z.object({ limit: z.coerce.number().int().min(1).max(20).default(5), staffId: zUuid.optional(), studentId: zUuid.optional() }));
  const subject = await resolveSubject(auth, q);
  return c.json({ today: localDate(), subject: { kind: subject.kind, name: subject.name }, items: await upcoming(auth, subject, q.limit) });
});

/** iCalendar feed of the viewer's calendar (download / subscribe in Google, Outlook, Apple). */
calendarRoutes.get('/calendar/export.ics', async (c) => {
  const auth = requirePerm(c, ...VIEW);
  const q = query(c, rangeQuery);
  const { from, to } = range(q, -30, 180);
  const subject = await resolveSubject(auth, q);
  const { items } = await buildCalendar(auth, subject, from, to);
  const ics = toIcs(items, { name: `${subject.name} · Owlbrain`, timezone: currentLocale().timezone });
  const file = subject.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'calendar';
  return c.body(ics, 200, { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': `attachment; filename="${file}-calendar.ics"`, 'cache-control': 'no-store' });
});

/** Form options and the people picker capabilities. */
calendarRoutes.get('/calendar/meta', async (c) => {
  const auth = requirePerm(c, ...VIEW);
  const canManage = can(auth, 'calendar.manage');
  const data = await tenant(auth, async (tx) => {
    const r = (
      await tx.query<any>(
        `select (select institution_type from institutions where id = $1) as type,
           coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name, 'level', l.name) order by l.sort_order, c.name) from classes c join levels l on l.id = c.level_id), '[]') as classes`,
        [auth.institutionId],
      )
    ).rows[0];
    return { type: r.type, classes: canManage ? json<any[]>(r.classes) : [] };
  });
  return c.json({
    ...data,
    today: localDate(),
    canManage,
    canPickStaff: can(auth, 'staff.view'),
    canPickStudents: can(auth, 'students.view'),
    kinds: EVENT_KINDS,
    audiences: AUDIENCES,
  });
});

/** Staff and learners a leader may open the calendar of. */
calendarRoutes.get('/calendar/people', async (c) => {
  const auth = requirePerm(c, ...VIEW);
  const q = query(c, z.object({ q: z.string().trim().max(60).default('') }));
  const staffOk = can(auth, 'staff.view'), studentsOk = can(auth, 'students.view');
  if (!staffOk && !studentsOk) return c.json({ staff: [], students: [] });
  const like = `%${q.q.toLowerCase()}%`;
  const all = (sql: string, params: unknown[]) => tenant(auth, async (tx) => (await tx.query(sql, params)).rows);
  const [staff, students] = await Promise.all([
    staffOk
      ? all(`select id, full_name as name, job_title as subtitle from staff where status <> 'exited' and (lower(full_name) like $1 or lower(staff_no) like $1) order by full_name limit 20`, [like])
      : Promise.resolve([]),
    studentsOk
      ? all(
          `select s.id, s.first_name || ' ' || s.last_name as name, coalesce(c.name, 'No class') || ' · ' || s.admission_no as subtitle from students s left join classes c on c.id = s.class_id
           where s.status = 'active' and (lower(s.first_name || ' ' || s.last_name) like $1 or lower(s.admission_no) like $1) order by s.first_name, s.last_name limit 20`,
          [like],
        )
      : Promise.resolve([]),
  ]);
  return c.json({ staff, students });
});

// ───── School events (calendar.manage)
const eventSchema = z
  .object({
    title: z.string().trim().min(2, 'Give the event a title').max(160),
    description: zOptText(2000),
    kind: z.enum(EVENT_KINDS),
    startsOn: zDate,
    endsOn: zDate.optional().nullable(),
    allDay: z.boolean().default(true),
    startsAt: zTime.optional().nullable().or(z.literal('').transform(() => null)),
    endsAt: zTime.optional().nullable().or(z.literal('').transform(() => null)),
    location: zOptText(160),
    audience: z.enum(AUDIENCES).default('everyone'),
    classIds: z.array(zUuid).max(200).default([]),
  })
  .superRefine((v, ctx) => {
    const end = v.endsOn ?? v.startsOn;
    if (end < v.startsOn) ctx.addIssue({ code: 'custom', path: ['endsOn'], message: 'The event must end on or after the day it starts' });
    if (!v.allDay && !v.startsAt) ctx.addIssue({ code: 'custom', path: ['startsAt'], message: 'Add a start time, or mark the event as all day' });
    if (!v.allDay && v.startsAt && v.endsAt && end === v.startsOn && v.endsAt <= v.startsAt) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'The event must end after it starts' });
    if (v.audience === 'classes' && !v.classIds.length) ctx.addIssue({ code: 'custom', path: ['classIds'], message: 'Choose at least one class' });
    if (daysBetween(v.startsOn, end) > 366) ctx.addIssue({ code: 'custom', path: ['endsOn'], message: 'An event can last at most a year' });
  });
type EventInput = z.infer<typeof eventSchema>;

function eventValues(v: EventInput) {
  const allDay = v.allDay;
  return [
    v.title, v.description, v.kind, v.startsOn, v.endsOn ?? v.startsOn, allDay, allDay ? null : v.startsAt, allDay ? null : v.endsAt ?? null,
    v.location, v.audience, v.audience === 'classes' ? [...new Set(v.classIds)] : [],
  ];
}

async function checkClasses(tx: any, v: EventInput) {
  if (v.audience !== 'classes') return;
  const ids = [...new Set(v.classIds)];
  const n = (await tx.query(`select count(*)::int as n from classes where id = any($1::uuid[])`, [ids])).rows[0].n;
  if (n !== ids.length) throw new HttpError(422, 'Choose classes from this institution', { classIds: ['One or more classes were not found'] });
}

const returnEvent = async (tx: any, id: string) =>
  eventItem(
    (
      await tx.query(
        `select e.id, e.title, e.description, e.kind, e.starts_on::text as "startsOn", e.ends_on::text as "endsOn", e.all_day as "allDay",
           to_char(e.starts_at, 'HH24:MI') as "startsAt", to_char(e.ends_at, 'HH24:MI') as "endsAt", e.location, e.audience, e.class_ids as "classIds", u.full_name as "createdBy"
         from calendar_events e left join users u on u.id = e.created_by where e.id = $1`,
        [id],
      )
    ).rows[0],
  );

calendarRoutes.post('/calendar/events', async (c) => {
  const auth = requirePerm(c, 'calendar.manage');
  const v = await body(c, eventSchema);
  const item = await tenant(auth, async (tx) => {
    await checkClasses(tx, v);
    const id = (
      await tx.query<{ id: string }>(
        `insert into calendar_events (institution_id, title, description, kind, starts_on, ends_on, all_day, starts_at, ends_at, location, audience, class_ids, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::uuid[],$13) returning id`,
        [auth.institutionId, ...eventValues(v), auth.user.id],
      )
    ).rows[0].id;
    await audit(tx, auth, 'calendar_event.created', 'calendar_event', id, { title: v.title, kind: v.kind, startsOn: v.startsOn, audience: v.audience });
    return returnEvent(tx, id);
  });
  return c.json(item, 201);
});

calendarRoutes.put('/calendar/events/:id', async (c) => {
  const auth = requirePerm(c, 'calendar.manage');
  const id = zUuid.parse(c.req.param('id'));
  const v = await body(c, eventSchema);
  const item = await tenant(auth, async (tx) => {
    await checkClasses(tx, v);
    const r = await tx.query(
      `update calendar_events set title=$2, description=$3, kind=$4, starts_on=$5, ends_on=$6, all_day=$7, starts_at=$8, ends_at=$9, location=$10, audience=$11, class_ids=$12::uuid[], updated_at=now()
       where id = $1 returning id`,
      [id, ...eventValues(v)],
    );
    if (!r.rows.length) throw new HttpError(404, 'Event not found');
    await audit(tx, auth, 'calendar_event.updated', 'calendar_event', id, { title: v.title, startsOn: v.startsOn });
    return returnEvent(tx, id);
  });
  return c.json(item);
});

calendarRoutes.delete('/calendar/events/:id', async (c) => {
  const auth = requirePerm(c, 'calendar.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await tx.query<{ title: string }>(`delete from calendar_events where id = $1 returning title`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Event not found');
    await audit(tx, auth, 'calendar_event.deleted', 'calendar_event', id, { title: r.rows[0].title });
  });
  return c.json({ ok: true });
});

// ───── My profile: everything about the signed-in person, for every role
calendarRoutes.get('/profile', async (c) => {
  const auth = requireTenant(c);
  return c.json(await profileFor(auth));
});
