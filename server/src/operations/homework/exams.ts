import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, forbidden, zDate, zUuid } from '../../core/lib/http.js';
import { addDays, isWeekend, localDate, timeToMinutes } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { myLearners } from './service.js';

/**
 * Exam timetables: sessions ("End of Term 3 Exams", "KCSE Mocks", "Semester 3 Finals") hold papers
 * per class + learning area with a date, time, room and invigilators. Clashes (a class sitting two
 * papers at once, a room double-booked, an invigilator in two rooms) are refused with a 409 that
 * names the clash. A draft can be suggested from the classes' learning areas and the free days.
 * Published sessions are visible to learners and parents (their papers) and staff (duties).
 */
export const examRoutes = new Hono<Env>();

const UUID = '{[0-9a-fA-F-]{36}}';
const idParam = (c: Context<Env>) => {
  const r = zUuid.safeParse(c.req.param('id'));
  if (!r.success) throw new HttpError(404, 'Not found');
  return r.data;
};
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const optText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const fmtDay = (date: string) => new Intl.DateTimeFormat('en-KE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const manager = (c: Context<Env>) => requirePerm(c, 'exams.manage');
const viewer = (c: Context<Env>) => requirePerm(c, 'exams.manage', 'timetable.view', 'children.view', 'self.view');

// ───── Loading
const SESSION_COLS = `es.id, es.name, es.starts_on as "startsOn", es.ends_on as "endsOn", es.notes, es.status, es.published_at as "publishedAt",
  es.period_id as "periodId", ap.name as "periodName", es.created_at as "createdAt"`;

const PAPER_SELECT = `
  select p.id, p.session_id as "sessionId", p.class_id as "classId", c.name as "className", lv.name as "levelName", lv.sort_order as "levelOrder",
    p.subject_id as "subjectId", s.name as "subjectName", s.code as "subjectCode", p.label, p.date, to_char(p.starts_at, 'HH24:MI') as "startsAt",
    to_char(p.ends_at, 'HH24:MI') as "endsAt", p.room, p.notes,
    coalesce((select json_agg(json_build_object('staffId', st.id, 'name', st.full_name) order by st.full_name)
              from exam_invigilators ei join staff st on st.id = ei.staff_id where ei.paper_id = p.id), '[]') as invigilators
  from exam_papers p join classes c on c.id = p.class_id join levels lv on lv.id = c.level_id join subjects s on s.id = p.subject_id`;

const parsePaper = (r: any) => ({ ...r, invigilators: typeof r.invigilators === 'string' ? JSON.parse(r.invigilators) : r.invigilators });

async function sessionById(tx: Tx, id: string) {
  const s = (await tx.query<any>(`select ${SESSION_COLS} from exam_sessions es left join academic_periods ap on ap.id = es.period_id where es.id = $1`, [id])).rows[0];
  if (!s) throw new HttpError(404, 'Exam session not found');
  return s;
}

async function papersOf(tx: Tx, sessionId: string, where = '', params: unknown[] = []) {
  return (await tx.query<any>(`${PAPER_SELECT} where p.session_id = $1 ${where} order by p.date, p.starts_at, lv.sort_order, c.name`, [sessionId, ...params])).rows.map(parsePaper);
}

// ───── Clash detection
interface PaperDraft {
  id?: string;
  classId: string;
  subjectId: string;
  date: string;
  startsAt: string;
  endsAt: string;
  room: string | null;
  invigilatorIds: string[];
}

/** Throws 409 naming the first clash with any other paper (any session) on the same day. */
async function assertNoClash(tx: Tx, p: PaperDraft) {
  const others = (
    await tx.query<any>(
      `select p.id, p.class_id, c.name as class_name, p.subject_id, s.name as subject_name, p.label, p.room, to_char(p.starts_at, 'HH24:MI') as starts_at, to_char(p.ends_at, 'HH24:MI') as ends_at,
         array(select staff_id from exam_invigilators where paper_id = p.id) as staff_ids
       from exam_papers p join classes c on c.id = p.class_id join subjects s on s.id = p.subject_id
       where p.date = $1 and p.starts_at < $3::time and p.ends_at > $2::time and ($4::uuid is null or p.id <> $4)`,
      [p.date, p.startsAt, p.endsAt, p.id ?? null],
    )
  ).rows;
  const when = (o: any) => `${o.starts_at}–${o.ends_at} on ${fmtDay(p.date)}`;
  const what = (o: any) => `${o.subject_name}${o.label ? ` ${o.label}` : ''}`;
  const joint = (o: any) => o.subject_id === p.subjectId && o.starts_at === p.startsAt && o.ends_at === p.endsAt; // one sitting in a shared hall
  const sameRoom = (o: any) => !!p.room && !!o.room && o.room.trim().toLowerCase() === p.room.trim().toLowerCase();
  for (const o of others)
    if (o.class_id === p.classId) throw new HttpError(409, `${o.class_name} already sits ${what(o)} at ${when(o)}`, { clash: 'class', paperId: o.id });
  for (const o of others)
    if (sameRoom(o) && !joint(o)) throw new HttpError(409, `${o.room} is already booked for ${o.class_name} ${what(o)} at ${when(o)}`, { clash: 'room', paperId: o.id });
  if (p.invigilatorIds.length) {
    const names = new Map((await tx.query<{ id: string; full_name: string }>(`select id, full_name from staff where id = any($1::uuid[])`, [p.invigilatorIds])).rows.map((r) => [r.id, r.full_name]));
    if (names.size !== new Set(p.invigilatorIds).size) throw new HttpError(422, 'Choose invigilators from the staff list', { invigilatorIds: ['Unknown staff'] });
    for (const o of others) {
      const staffIds: string[] = typeof o.staff_ids === 'string' ? o.staff_ids.replace(/[{}]/g, '').split(',').filter(Boolean) : o.staff_ids;
      const both = p.invigilatorIds.find((s) => staffIds.includes(s));
      if (both && !(sameRoom(o) && joint(o)))
        throw new HttpError(409, `${names.get(both)} is already invigilating ${o.class_name} ${what(o)}${o.room ? ` in ${o.room}` : ''} at ${when(o)}`, { clash: 'invigilator', paperId: o.id });
    }
  }
}

async function savePaper(tx: Tx, auth: TenantAuth, sessionId: string, p: PaperDraft & { label: string | null; notes: string | null }) {
  await assertNoClash(tx, p);
  let id = p.id;
  if (id) {
    await tx.query(`update exam_papers set class_id = $2, subject_id = $3, label = $4, date = $5, starts_at = $6, ends_at = $7, room = $8, notes = $9 where id = $1`, [id, p.classId, p.subjectId, p.label, p.date, p.startsAt, p.endsAt, p.room, p.notes]);
    await tx.query(`delete from exam_invigilators where paper_id = $1`, [id]);
  } else {
    id = (
      await tx.query<{ id: string }>(
        `insert into exam_papers (institution_id, session_id, class_id, subject_id, label, date, starts_at, ends_at, room, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [auth.institutionId, sessionId, p.classId, p.subjectId, p.label, p.date, p.startsAt, p.endsAt, p.room, p.notes],
      )
    ).rows[0].id;
  }
  for (const sid of new Set(p.invigilatorIds)) await tx.query(`insert into exam_invigilators (institution_id, paper_id, staff_id) values ($1,$2,$3)`, [auth.institutionId, id, sid]);
  return id!;
}

// ════════════════ Meta (for building a timetable)
examRoutes.get('/exams/meta', async (c) => {
  const auth = manager(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const classes = (
        await tx.query<any>(
          `select c.id, c.name, c.room, lv.id as "levelId", lv.name as "levelName", lv.stage,
             coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name, 'teacherId', cs.teacher_id) order by s.name)
                       from class_subjects cs join subjects s on s.id = cs.subject_id where cs.class_id = c.id), '[]') as subjects
           from classes c join levels lv on lv.id = c.level_id order by lv.sort_order, c.name`,
        )
      ).rows.map((r) => ({ ...r, subjects: typeof r.subjects === 'string' ? JSON.parse(r.subjects) : r.subjects }));
      const staff = (await tx.query<any>(`select id, full_name as name, is_teaching as "isTeaching" from staff where status <> 'exited' order by is_teaching desc, full_name`)).rows;
      const periods = (await tx.query<any>(`select id, name, starts_on as "startsOn", ends_on as "endsOn", is_current as "isCurrent" from academic_periods order by starts_on desc limit 6`)).rows;
      const rooms = (await tx.query<{ room: string }>(`select distinct room from (select room from classes union select room from exam_papers) r where room is not null order by room`)).rows.map((r) => r.room);
      return { classes, staff, periods, rooms, today: localDate() };
    }),
  );
});

// ════════════════ Sessions
examRoutes.get('/exams/sessions', async (c) => {
  const auth = viewer(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const all = can(auth, 'exams.manage');
      const rows = (
        await tx.query<any>(
          `select ${SESSION_COLS},
             (select count(*)::int from exam_papers p where p.session_id = es.id) as papers,
             (select count(distinct p.class_id)::int from exam_papers p where p.session_id = es.id) as classes,
             (select count(*)::int from exam_papers p where p.session_id = es.id and not exists (select 1 from exam_invigilators i where i.paper_id = p.id)) as "withoutInvigilator"
           from exam_sessions es left join academic_periods ap on ap.id = es.period_id
           where ($1 or es.status = 'published') order by es.starts_on desc limit 50`,
          [all],
        )
      ).rows;
      return { canManage: all, today: localDate(), sessions: rows };
    }),
  );
});

const zSession = z.object({
  name: z.string().trim().min(2, 'Name the exam session').max(120),
  startsOn: zDate,
  endsOn: zDate,
  periodId: zUuid.optional().nullable(),
  notes: optText(2000),
});

examRoutes.post('/exams/sessions', async (c) => {
  const auth = manager(c);
  const input = await body(c, zSession);
  if (input.endsOn < input.startsOn) throw new HttpError(422, 'The session must end on or after it starts', { endsOn: ['Before the start'] });
  const s = await tenant(auth, async (tx) => {
    const periodId = input.periodId ?? (await tx.query<{ id: string }>(`select id from academic_periods where is_current limit 1`)).rows[0]?.id ?? null;
    const id = (
      await tx.query<{ id: string }>(`insert into exam_sessions (institution_id, period_id, name, starts_on, ends_on, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [
        auth.institutionId, periodId, input.name, input.startsOn, input.endsOn, input.notes, auth.user.id,
      ])
    ).rows[0].id;
    await audit(tx, auth, 'exam_session.created', 'exam_session', id, { name: input.name });
    return sessionById(tx, id);
  });
  return c.json(s, 201);
});

examRoutes.patch(`/exams/sessions/:id${UUID}`, async (c) => {
  const auth = manager(c);
  const id = idParam(c);
  const input = await body(c, zSession.partial());
  return c.json(
    await tenant(auth, async (tx) => {
      const s = await sessionById(tx, id);
      const startsOn = input.startsOn ?? s.startsOn;
      const endsOn = input.endsOn ?? s.endsOn;
      if (endsOn < startsOn) throw new HttpError(422, 'The session must end on or after it starts', { endsOn: ['Before the start'] });
      await tx.query(`update exam_sessions set name = $2, starts_on = $3, ends_on = $4, notes = $5, period_id = $6 where id = $1`, [
        id, input.name ?? s.name, startsOn, endsOn, input.notes !== undefined ? input.notes : s.notes, input.periodId !== undefined ? input.periodId : s.periodId,
      ]);
      await audit(tx, auth, 'exam_session.updated', 'exam_session', id, input);
      return sessionById(tx, id);
    }),
  );
});

examRoutes.post(`/exams/sessions/:id${UUID}/publish`, async (c) => {
  const auth = manager(c);
  const id = idParam(c);
  const input = await body(c, z.object({ publish: z.boolean().default(true) }));
  return c.json(
    await tenant(auth, async (tx) => {
      await sessionById(tx, id);
      if (input.publish && !(await tx.query(`select 1 from exam_papers where session_id = $1 limit 1`, [id])).rows.length) throw new HttpError(422, 'Add at least one paper before publishing');
      await tx.query(`update exam_sessions set status = $2, published_at = case when $2 = 'published' then now() end where id = $1`, [id, input.publish ? 'published' : 'draft']);
      await audit(tx, auth, input.publish ? 'exam_session.published' : 'exam_session.unpublished', 'exam_session', id);
      return sessionById(tx, id);
    }),
  );
});

examRoutes.post(`/exams/sessions/:id${UUID}/delete`, async (c) => {
  const auth = manager(c);
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const s = await sessionById(tx, id);
    await tx.query(`delete from exam_sessions where id = $1`, [id]);
    await audit(tx, auth, 'exam_session.deleted', 'exam_session', id, { name: s.name });
  });
  return c.json({ ok: true });
});

/** Session + papers. Managers see drafts; everyone else only published sessions (learners/parents: their classes). */
examRoutes.get(`/exams/sessions/:id${UUID}`, async (c) => {
  const auth = viewer(c);
  const id = idParam(c);
  return c.json(
    await tenant(auth, async (tx) => {
      const s = await sessionById(tx, id);
      const manage = can(auth, 'exams.manage');
      if (!manage && s.status !== 'published') throw new HttpError(404, 'Exam session not found');
      const staffId = await myStaffId(tx, auth);
      let papers: any[];
      if (manage || can(auth, 'timetable.view')) papers = await papersOf(tx, id);
      else {
        const classIds = (await myLearners(tx, auth)).map((l) => l.classId).filter(Boolean);
        papers = await papersOf(tx, id, 'and p.class_id = any($2::uuid[])', [classIds]);
      }
      return {
        session: s,
        canManage: manage,
        papers: papers.map((p) => ({ ...p, mine: !!staffId && p.invigilators.some((i: any) => i.staffId === staffId) })),
      };
    }),
  );
});

// ════════════════ Papers
const zPaper = z.object({
  subjectId: zUuid,
  label: optText(60),
  date: zDate,
  startsAt: zTime,
  endsAt: zTime,
  room: optText(80),
  notes: optText(500),
  invigilatorIds: z.array(zUuid).max(6).default([]),
});

function checkTimes(i: { startsAt: string; endsAt: string }) {
  if (i.endsAt <= i.startsAt) throw new HttpError(422, 'The paper must end after it starts', { endsAt: ['Before the start'] });
}

examRoutes.post(`/exams/sessions/:id${UUID}/papers`, async (c) => {
  const auth = manager(c);
  const sessionId = idParam(c);
  const input = await body(c, zPaper.extend({ classIds: z.array(zUuid).min(1, 'Choose at least one class').max(30) }));
  checkTimes(input);
  const out = await tenant(auth, async (tx) => {
    const s = await sessionById(tx, sessionId);
    if (input.date < s.startsOn || input.date > s.endsOn) throw new HttpError(422, `Pick a date between ${fmtDay(s.startsOn)} and ${fmtDay(s.endsOn)}`, { date: ['Outside the session'] });
    const classes = (await tx.query<{ id: string; room: string | null }>(`select id, room from classes where id = any($1::uuid[])`, [input.classIds])).rows;
    if (classes.length !== new Set(input.classIds).size) throw new HttpError(422, 'Class not found', { classIds: ['Not found'] });
    if (!(await tx.query('select 1 from subjects where id = $1', [input.subjectId])).rows.length) throw new HttpError(422, 'Choose a learning area', { subjectId: ['Not found'] });
    const ids: string[] = [];
    for (const cl of classes) {
      const id = await savePaper(tx, auth, sessionId, { ...input, classId: cl.id, room: input.room ?? (classes.length === 1 || cl.room ? cl.room : null) });
      ids.push(id);
    }
    await audit(tx, auth, 'exam_paper.created', 'exam_session', sessionId, { subjectId: input.subjectId, date: input.date, classes: ids.length });
    return papersOf(tx, sessionId, 'and p.id = any($2::uuid[])', [ids]);
  });
  return c.json({ papers: out }, 201);
});

examRoutes.patch(`/exams/papers/:id${UUID}`, async (c) => {
  const auth = manager(c);
  const id = idParam(c);
  const input = await body(c, zPaper.partial().extend({ classId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const cur = (await tx.query<any>(`${PAPER_SELECT} where p.id = $1`, [id])).rows.map(parsePaper)[0];
      if (!cur) throw new HttpError(404, 'Paper not found');
      const s = await sessionById(tx, cur.sessionId);
      const next = {
        id,
        classId: input.classId ?? cur.classId,
        subjectId: input.subjectId ?? cur.subjectId,
        label: input.label !== undefined ? input.label : cur.label,
        date: input.date ?? cur.date,
        startsAt: input.startsAt ?? cur.startsAt,
        endsAt: input.endsAt ?? cur.endsAt,
        room: input.room !== undefined ? input.room : cur.room,
        notes: input.notes !== undefined ? input.notes : cur.notes,
        invigilatorIds: input.invigilatorIds ?? cur.invigilators.map((i: any) => i.staffId),
      };
      checkTimes(next);
      if (next.date < s.startsOn || next.date > s.endsOn) throw new HttpError(422, `Pick a date between ${fmtDay(s.startsOn)} and ${fmtDay(s.endsOn)}`, { date: ['Outside the session'] });
      await savePaper(tx, auth, cur.sessionId, next);
      await audit(tx, auth, 'exam_paper.updated', 'exam_paper', id, input);
      return (await papersOf(tx, cur.sessionId, 'and p.id = $2', [id]))[0];
    }),
  );
});

examRoutes.post(`/exams/papers/:id${UUID}/delete`, async (c) => {
  const auth = manager(c);
  const id = idParam(c);
  await tenant(auth, async (tx) => {
    const r = await tx.query(`delete from exam_papers where id = $1 returning session_id`, [id]);
    if (!r.rows.length) throw new HttpError(404, 'Paper not found');
    await audit(tx, auth, 'exam_paper.deleted', 'exam_paper', id);
  });
  return c.json({ ok: true });
});

// ════════════════ Suggest a draft timetable
interface SlotPlan { starts: string[]; minutes: number; perDay: number }
function slotPlan(stage: string): SlotPlan {
  if (stage === 'pre_primary' || stage === 'lower_primary') return { starts: ['08:30', '10:30'], minutes: 60, perDay: 2 };
  if (stage === 'upper_primary' || stage === 'junior') return { starts: ['08:30', '11:00', '14:00'], minutes: 90, perDay: 2 };
  if (stage === 'tertiary') return { starts: ['09:00', '14:00'], minutes: 120, perDay: 2 };
  return { starts: ['08:00', '11:00', '14:00'], minutes: 120, perDay: 2 }; // senior, secondary
}

export interface SuggestedPaper {
  classId: string; className: string; subjectId: string; subjectName: string; date: string; startsAt: string; endsAt: string; room: string | null;
  invigilatorIds: string[]; invigilatorNames: string[];
}

/**
 * Greedy draft: every class of a level sits a learning area at the same time (one sitting),
 * at most two papers a day per class, spread evenly over the free school days of the session
 * (weekends and calendar holidays skipped). Each paper gets one invigilator who is free then,
 * is not the class's teacher of that learning area, and has the fewest duties so far.
 */
export async function suggestTimetable(tx: Tx, institutionId: string, sessionId: string, classIds?: string[]) {
  // Every query names the institution too, so the demo seed (system context, no RLS) stays in one school.
  const s = await sessionById(tx, sessionId);
  const holidays = (await tx.query<{ starts_on: string; ends_on: string }>(`select starts_on, ends_on from calendar_events where institution_id = $3 and kind = 'holiday' and ends_on >= $1 and starts_on <= $2`, [s.startsOn, s.endsOn, institutionId])).rows;
  const days: string[] = [];
  for (let d = s.startsOn; d <= s.endsOn; d = addDays(d, 1)) if (!isWeekend(d) && !holidays.some((h) => d >= h.starts_on && d <= h.ends_on)) days.push(d);
  const classes = (
    await tx.query<{ id: string; name: string; room: string | null; level_id: string; stage: string }>(
      `select c.id, c.name, c.room, c.level_id, lv.stage from classes c join levels lv on lv.id = c.level_id
       where c.institution_id = $2 and ($1::uuid[] is null or c.id = any($1::uuid[])) and exists (select 1 from students x where x.class_id = c.id and x.status = 'active')
       order by lv.sort_order, c.name`,
      [classIds?.length ? classIds : null, institutionId],
    )
  ).rows;
  const cs = (await tx.query<{ class_id: string; subject_id: string; name: string; teacher_id: string | null }>(`select cs.class_id, cs.subject_id, s.name, cs.teacher_id from class_subjects cs join subjects s on s.id = cs.subject_id where cs.institution_id = $1 order by s.name`, [institutionId])).rows;
  const staff = (await tx.query<{ id: string; full_name: string }>(`select id, full_name from staff where institution_id = $1 and is_teaching and status = 'active' order by full_name`, [institutionId])).rows;
  // Existing papers on these days (this and other sessions) block classes, rooms and invigilators.
  const existing = (
    await tx.query<any>(
      `select p.session_id, p.class_id, p.subject_id, p.date, to_char(p.starts_at, 'HH24:MI') as starts_at, to_char(p.ends_at, 'HH24:MI') as ends_at, p.room,
         array(select staff_id::text from exam_invigilators where paper_id = p.id) as staff_ids
       from exam_papers p where p.institution_id = $3 and p.date between $1 and $2`,
      [s.startsOn, s.endsOn, institutionId],
    )
  ).rows.map((r) => ({ ...r, staff_ids: typeof r.staff_ids === 'string' ? r.staff_ids.replace(/[{}]/g, '').split(',').filter(Boolean) : r.staff_ids }));
  type Busy = { date: string; from: number; to: number };
  const overlaps = (a: Busy, b: Busy) => a.date === b.date && a.from < b.to && b.from < a.to;
  const busyClass = new Map<string, Busy[]>();
  const busyStaff = new Map<string, Busy[]>();
  const busyRoom = new Map<string, Busy[]>();
  const push = (m: Map<string, Busy[]>, k: string, b: Busy) => m.set(k, [...(m.get(k) ?? []), b]);
  const done = new Set<string>();
  for (const e of existing) {
    const b = { date: e.date, from: timeToMinutes(e.starts_at), to: timeToMinutes(e.ends_at) };
    push(busyClass, e.class_id, b);
    if (e.room) push(busyRoom, e.room.toLowerCase(), b);
    for (const st of e.staff_ids) push(busyStaff, st, b);
    if (e.session_id === sessionId) done.add(`${e.class_id}|${e.subject_id}`);
  }
  const load = new Map<string, number>();
  const papers: SuggestedPaper[] = [];
  const unplaced: { className: string; subjectName: string; reason: string }[] = [];
  const perDay = new Map<string, number>(); // class|date → papers

  const byLevel = new Map<string, typeof classes>();
  for (const c of classes) byLevel.set(c.level_id, [...(byLevel.get(c.level_id) ?? []), c]);
  for (const group of byLevel.values()) {
    const plan = slotPlan(group[0].stage);
    const positions = days.flatMap((date) => plan.starts.map((start) => ({ date, from: timeToMinutes(start), to: timeToMinutes(start) + plan.minutes })));
    const subjects = [...new Map(cs.filter((x) => group.some((g) => g.id === x.class_id)).map((x) => [x.subject_id, x.name])).entries()]
      .filter(([sid]) => group.some((g) => !done.has(`${g.id}|${sid}`) && cs.some((x) => x.class_id === g.id && x.subject_id === sid)));
    if (!subjects.length) continue;
    // Spread evenly: subject i prefers position floor(i * positions / subjects), then the next free one.
    for (const [i, [subjectId, subjectName]] of subjects.entries()) {
      const sitting = group.filter((g) => !done.has(`${g.id}|${subjectId}`) && cs.some((x) => x.class_id === g.id && x.subject_id === subjectId));
      const preferred = Math.floor((i * positions.length) / subjects.length);
      let placed = false;
      for (let k = 0; k < positions.length && !placed; k++) {
        const pos = positions[(preferred + k) % positions.length];
        const ok = sitting.every(
          (g) => (perDay.get(`${g.id}|${pos.date}`) ?? 0) < plan.perDay && !(busyClass.get(g.id) ?? []).some((b) => overlaps(b, pos)) && !(g.room && (busyRoom.get(g.room.toLowerCase()) ?? []).some((b) => overlaps(b, pos))),
        );
        if (!ok) continue;
        const pickedStaff: { id: string; name: string }[] = [];
        for (const g of sitting) {
          const own = cs.find((x) => x.class_id === g.id && x.subject_id === subjectId)?.teacher_id;
          const cand = staff
            .filter((st) => st.id !== own && !pickedStaff.some((p) => p.id === st.id) && !(busyStaff.get(st.id) ?? []).some((b) => overlaps(b, pos)))
            .sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.full_name.localeCompare(b.full_name))[0];
          pickedStaff.push(cand ? { id: cand.id, name: cand.full_name } : { id: '', name: '' });
        }
        for (const [j, g] of sitting.entries()) {
          const inv = pickedStaff[j];
          papers.push({
            classId: g.id, className: g.name, subjectId, subjectName, date: pos.date, startsAt: hhmm(pos.from), endsAt: hhmm(pos.to), room: g.room,
            invigilatorIds: inv.id ? [inv.id] : [], invigilatorNames: inv.id ? [inv.name] : [],
          });
          push(busyClass, g.id, pos);
          if (g.room) push(busyRoom, g.room.toLowerCase(), pos);
          if (inv.id) {
            push(busyStaff, inv.id, pos);
            load.set(inv.id, (load.get(inv.id) ?? 0) + 1);
          }
          perDay.set(`${g.id}|${pos.date}`, (perDay.get(`${g.id}|${pos.date}`) ?? 0) + 1);
        }
        placed = true;
      }
      if (!placed) for (const g of sitting) unplaced.push({ className: g.name, subjectName, reason: days.length ? 'No free slot left in the session window' : 'No school days in the session window' });
    }
  }
  papers.sort((a, b) => a.date.localeCompare(b.date) || a.startsAt.localeCompare(b.startsAt) || a.className.localeCompare(b.className));
  return { session: s, days, papers, unplaced };
}

examRoutes.post(`/exams/sessions/:id${UUID}/suggest`, async (c) => {
  const auth = manager(c);
  const id = idParam(c);
  const input = await body(c, z.object({ classIds: z.array(zUuid).max(200).optional(), apply: z.boolean().default(false) }));
  return c.json(
    await tenant(auth, async (tx) => {
      const plan = await suggestTimetable(tx, auth.institutionId, id, input.classIds);
      if (input.apply) {
        for (const p of plan.papers) await savePaper(tx, auth, id, { ...p, label: null, notes: null });
        await audit(tx, auth, 'exam_session.suggested_applied', 'exam_session', id, { papers: plan.papers.length });
      }
      return { applied: input.apply, days: plan.days, papers: plan.papers, unplaced: plan.unplaced };
    }),
  );
});

// ════════════════ Mine: learners' / children's papers and staff invigilation duties
examRoutes.get('/exams/mine', async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, 'exams.manage', 'timetable.view', 'children.view', 'self.view')) throw forbidden();
  const q = query(c, z.object({ studentId: zUuid.optional() }));
  return c.json(
    await tenant(auth, async (tx) => {
      const today = localDate();
      const since = addDays(today, -14);
      const learners = can(auth, 'children.view', 'self.view') ? (await myLearners(tx, auth)).filter((l) => !q.studentId || l.id === q.studentId) : [];
      if (q.studentId && !learners.length) throw new HttpError(404, 'Learner not found');
      const out = [];
      for (const l of learners) {
        const papers = l.classId
          ? (
              await tx.query<any>(
                `${PAPER_SELECT} join exam_sessions es on es.id = p.session_id
                 where p.class_id = $1 and es.status = 'published' and es.ends_on >= $2 order by p.date, p.starts_at`,
                [l.classId, since],
              )
            ).rows.map(parsePaper)
          : [];
        const sessions = (await tx.query<any>(`select ${SESSION_COLS} from exam_sessions es left join academic_periods ap on ap.id = es.period_id where es.id = any($1::uuid[]) order by es.starts_on`, [[...new Set(papers.map((p) => p.sessionId))]])).rows;
        out.push({ ...l, sessions: sessions.map((s) => ({ ...s, papers: papers.filter((p) => p.sessionId === s.id) })) });
      }
      const staffId = await myStaffId(tx, auth);
      const duties = staffId
        ? (
            await tx.query<any>(
              `${PAPER_SELECT} join exam_sessions es on es.id = p.session_id
               where exists (select 1 from exam_invigilators i where i.paper_id = p.id and i.staff_id = $1) and p.date >= $2 and (es.status = 'published' or $3)
               order by p.date, p.starts_at`,
              [staffId, since, can(auth, 'exams.manage')],
            )
          ).rows.map(parsePaper)
        : [];
      return { today, learners: out, duties };
    }),
  );
});
