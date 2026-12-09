import { can, tenant, type TenantAuth } from '../../core/identity/context.js';
import { HttpError, forbidden } from '../../core/lib/http.js';
import { addDays, isWeekend, localDate, localMinutes } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';

/**
 * Personal calendar engine. A calendar belongs to a *subject* (the signed-in person, or a
 * staff member / learner a leader opened) and merges, at read time:
 *   school events meant for the subject's audience, term or semester dates, timetable
 *   lessons and cover duties, approved leave, assessment dates and fee due dates.
 * Every source is an independent read, run in parallel (each in its own RLS transaction),
 * so the calendar stays quick on a remote database.
 */

export const EVENT_KINDS = ['term', 'holiday', 'exam', 'meeting', 'sports', 'parents_day', 'trip', 'other'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const AUDIENCES = ['everyone', 'staff', 'parents', 'learners', 'classes'] as const;
export type Audience = (typeof AUDIENCES)[number];

export type ItemKind = EventKind | 'lesson' | 'cover' | 'leave' | 'assessment' | 'fee';

export interface CalendarItem {
  id: string;
  source: 'event' | 'period' | 'lesson' | 'cover' | 'leave' | 'assessment' | 'fee';
  kind: ItemKind;
  title: string;
  start: string; // YYYY-MM-DD (school-local)
  end: string; // inclusive
  allDay: boolean;
  startTime: string | null; // HH:MM
  endTime: string | null;
  location: string | null;
  detail: string | null;
  /** Set for school events: lets managers edit them. */
  event?: { id: string; kind: EventKind; audience: Audience; classIds: string[]; description: string | null; createdBy: string | null };
}

export interface Subject {
  kind: 'self' | 'staff' | 'student';
  name: string;
  subtitle: string;
  staffId: string | null;
  studentId: string | null;
  classId: string | null; // the learner's class
  children: { id: string; name: string; classId: string | null; className: string | null }[];
  /** Staff see every school event; others only those meant for them. */
  seesAllEvents: boolean;
  isParent: boolean;
  isLearner: boolean;
  classIds: string[]; // classes for 'classes'-audience events
  feeScope: 'school' | 'children' | 'none';
  teamLeave: boolean;
}

export const json = <T,>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
const STAFF_DASHBOARDS = ['principal', 'staff', 'teacher'];
const learnerName = `st.first_name || ' ' || st.last_name`;

/** Who the calendar is for, enforcing who may open whose calendar. */
export async function resolveSubject(auth: TenantAuth, q: { staffId?: string; studentId?: string }): Promise<Subject> {
  return tenant(auth, async (tx) => {
    const me = (
      await tx.query<any>(
        `select
           (select json_build_object('id', s.id, 'name', s.full_name, 'jobTitle', s.job_title) from staff s where s.user_id = $1 and s.status <> 'exited' limit 1) as staff,
           (select json_build_object('id', st.id, 'name', ${learnerName}, 'classId', st.class_id, 'className', c.name) from students st left join classes c on c.id = st.class_id where st.user_id = $1 limit 1) as student,
           coalesce((select json_agg(json_build_object('id', st.id, 'name', ${learnerName}, 'classId', st.class_id, 'className', c.name) order by st.first_name)
             from guardians g join student_guardians sg on sg.guardian_id = g.id join students st on st.id = sg.student_id left join classes c on c.id = st.class_id
             where g.user_id = $1 and st.status = 'active'), '[]') as children`,
        [auth.user.id],
      )
    ).rows[0];
    const myStaff = json<{ id: string; name: string; jobTitle: string } | null>(me.staff);
    const myStudent = json<{ id: string; name: string; classId: string | null; className: string | null } | null>(me.student);
    const children = json<Subject['children']>(me.children);

    if (q.staffId && q.staffId !== myStaff?.id) {
      if (!can(auth, 'staff.view')) throw forbidden('Only school leaders can open another staff member’s calendar');
      const s = (await tx.query<any>(`select id, full_name as name, job_title as "jobTitle" from staff where id = $1`, [q.staffId])).rows[0];
      if (!s) throw new HttpError(404, 'Staff member not found');
      return { kind: 'staff', name: s.name, subtitle: s.jobTitle, staffId: s.id, studentId: null, classId: null, children: [], seesAllEvents: true, isParent: false, isLearner: false, classIds: [], feeScope: 'none', teamLeave: false };
    }
    if (q.studentId && q.studentId !== myStudent?.id) {
      const child = children.find((c) => c.id === q.studentId);
      if (!child && !can(auth, 'students.view')) throw forbidden('Only school leaders can open another learner’s calendar');
      const s = (await tx.query<any>(`select st.id, ${learnerName} as name, st.class_id as "classId", c.name as "className" from students st left join classes c on c.id = st.class_id where st.id = $1`, [q.studentId])).rows[0];
      if (!s) throw new HttpError(404, 'Learner not found');
      return { kind: 'student', name: s.name, subtitle: s.className ?? 'No class', staffId: null, studentId: s.id, classId: s.classId, children: [], seesAllEvents: false, isParent: false, isLearner: true, classIds: s.classId ? [s.classId] : [], feeScope: 'none', teamLeave: false };
    }

    // The signed-in person's own calendar: every hat they wear in this institution.
    const isStaff = !!myStaff || auth.roles.some((r) => STAFF_DASHBOARDS.includes(r.dashboard));
    const classIds = [...new Set([myStudent?.classId, ...children.map((c) => c.classId)].filter((x): x is string => !!x))];
    const subtitle = myStaff?.jobTitle ?? (myStudent ? myStudent.className ?? 'Learner' : children.length ? `Parent of ${children.map((c) => c.name.split(' ')[0]).join(', ')}` : auth.activeRole?.name ?? '');
    return {
      kind: 'self',
      name: auth.user.fullName,
      subtitle,
      staffId: myStaff?.id ?? null,
      studentId: myStudent?.id ?? null,
      classId: myStudent?.classId ?? null,
      children,
      seesAllEvents: isStaff,
      isParent: children.length > 0,
      isLearner: !!myStudent,
      classIds,
      feeScope: can(auth, 'finance.view') && auth.modules.has('finance') ? 'school' : children.length && auth.modules.has('finance') ? 'children' : 'none',
      teamLeave: can(auth, 'leave.manage'),
    };
  });
}

const fmtShort = (d: string) => new Intl.DateTimeFormat('en-KE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
export const MAX_LESSON_DAYS = 120;

const eventCols = `e.id, e.title, e.description, e.kind, e.starts_on::text as "startsOn", e.ends_on::text as "endsOn", e.all_day as "allDay",
  to_char(e.starts_at, 'HH24:MI') as "startsAt", to_char(e.ends_at, 'HH24:MI') as "endsAt", e.location, e.audience, e.class_ids as "classIds", u.full_name as "createdBy"`;

export function eventItem(e: any): CalendarItem {
  return {
    id: `ev:${e.id}`,
    source: 'event',
    kind: e.kind,
    title: e.title,
    start: e.startsOn,
    end: e.endsOn,
    allDay: e.allDay,
    startTime: e.allDay ? null : e.startsAt,
    endTime: e.allDay ? null : e.endsAt,
    location: e.location,
    detail: e.description,
    event: { id: e.id, kind: e.kind, audience: e.audience, classIds: json<string[]>(e.classIds) ?? [], description: e.description, createdBy: e.createdBy },
  };
}

/** Builds the subject's calendar between two dates (inclusive). */
export async function buildCalendar(auth: TenantAuth, sub: Subject, from: string, to: string, opts: { lessons?: boolean } = {}) {
  const all = <T = any,>(sql: string, params: unknown[] = []) => tenant(auth, async (t: Tx) => (await t.query<T>(sql, params)).rows);
  const none = Promise.resolve([] as any[]);
  const withLessons = opts.lessons !== false && daysBetween(from, to) <= MAX_LESSON_DAYS && (!!sub.staffId || !!sub.classId);

  // Audience filter for school events (staff see them all).
  const evWhere = sub.seesAllEvents
    ? 'true'
    : `(e.audience = 'everyone' or (e.audience = 'parents' and $3::boolean) or (e.audience = 'learners' and ($3::boolean or $4::boolean)) or (e.audience = 'classes' and e.class_ids && $5::uuid[]))`;
  const evParams = sub.seesAllEvents ? [from, to] : [from, to, sub.isParent, sub.isLearner, sub.classIds];

  const [events, periods, holidays, slots, covers, leave, assessments, fees] = await Promise.all([
    all(`select ${eventCols} from calendar_events e left join users u on u.id = e.created_by where e.starts_on <= $2 and e.ends_on >= $1 and ${evWhere} order by e.starts_on, e.starts_at nulls first`, evParams),
    all(
      `select p.id, p.name, p.kind, y.name as year, p.starts_on::text as "startsOn", p.ends_on::text as "endsOn" from academic_periods p join academic_years y on y.id = p.academic_year_id
       where p.ends_on >= $1::date - ${MAX_LESSON_DAYS} and p.starts_on <= $2::date + ${MAX_LESSON_DAYS} order by p.starts_on`,
      [from, to],
    ),
    withLessons ? all<{ s: string; e: string }>(`select starts_on::text as s, ends_on::text as e from calendar_events where kind = 'holiday' and starts_on <= $2 and ends_on >= $1`, [from, to]) : none,
    withLessons
      ? all(
          `select ts.id, ts.weekday, ts.room, ts.teacher_id as "teacherId", c.name as "className", s.name as "subjectName", t.full_name as "teacherName",
             to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt", p.name as "periodName"
           from timetable_slots ts join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id join bell_periods p on p.id = ts.period_id
           left join staff t on t.id = ts.teacher_id
           where ${sub.staffId ? 'ts.teacher_id = $1' : 'ts.class_id = $1'} order by p.starts_at`,
          [sub.staffId ?? sub.classId],
        )
      : none,
    withLessons
      ? all(
          `select lc.slot_id as "slotId", lc.date::text as date, lc.cover_teacher_id as "coverId", ct.full_name as "coverName", lc.reason,
             ts.teacher_id as "teacherId", t.full_name as "teacherName", c.name as "className", s.name as "subjectName", ts.room,
             to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt"
           from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id
           join bell_periods p on p.id = ts.period_id join staff ct on ct.id = lc.cover_teacher_id left join staff t on t.id = ts.teacher_id
           where lc.date between $2 and $3 and ${sub.staffId ? '(lc.cover_teacher_id = $1 or ts.teacher_id = $1)' : 'ts.class_id = $1'}`,
          [sub.staffId ?? sub.classId, from, to],
        )
      : none,
    sub.staffId || sub.teamLeave
      ? all(
          `select l.id, l.staff_id as "staffId", s.full_name as "staffName", l.kind, l.starts_on::text as "startsOn", l.ends_on::text as "endsOn", l.working_days as "workingDays"
           from leave_requests l join staff s on s.id = l.staff_id
           where l.status = 'approved' and l.starts_on <= $2 and l.ends_on >= $1 ${sub.teamLeave ? '' : 'and l.staff_id = $3'} order by l.starts_on`,
          sub.teamLeave ? [from, to] : [from, to, sub.staffId],
        )
      : none,
    sub.staffId || sub.classIds.length
      ? all(
          `select min(a.id::text) as id, a.title, a.kind, a.assessed_on::text as date, c.name as "className", s.name as "subjectName"
           from assessments a join classes c on c.id = a.class_id join subjects s on s.id = a.subject_id
           where a.assessed_on between $1 and $2 and (($3::uuid is not null and exists (select 1 from class_subjects cs where cs.class_id = a.class_id and cs.subject_id = a.subject_id and cs.teacher_id = $3::uuid)) or a.class_id = any($4::uuid[]))
           group by a.title, a.kind, a.assessed_on, c.name, s.name order by a.assessed_on`,
          [from, to, sub.staffId, sub.classIds],
        )
      : none,
    sub.feeScope === 'school'
      ? all(
          `select fs.id, fs.name, fs.due_date::text as date, (select count(*) from invoices i where i.fee_structure_id = fs.id and i.status = 'open')::int as invoiced
           from fee_structures fs where fs.due_date between $1 and $2 order by fs.due_date`,
          [from, to],
        )
      : sub.feeScope === 'children' && sub.children.length
        ? all(
            `select i.id, i.description as name, i.due_date::text as date, i.amount::float8 as amount, ${learnerName} as child,
               (coalesce((select sum(amount) from invoices x where x.student_id = st.id and x.status = 'open'), 0)
                 - coalesce((select sum(amount) from payments p where p.student_id = st.id and p.status = 'confirmed'), 0)
                 + coalesce((select sum(amount) from finance_refunds r where r.student_id = st.id), 0))::float8 as balance
             from invoices i join students st on st.id = i.student_id
             where i.status = 'open' and i.due_date between $1 and $2 and i.student_id = any($3::uuid[]) order by i.due_date`,
            [from, to, sub.children.map((c) => c.id)],
          )
        : none,
  ]);

  const items: CalendarItem[] = events.map(eventItem);

  // Term / semester opening and closing days.
  for (const p of periods) {
    const label = `${p.name}${p.year && !p.name.includes(p.year) ? ` ${p.year}` : ''}`;
    if (p.startsOn >= from && p.startsOn <= to)
      items.push({ id: `period:${p.id}:start`, source: 'period', kind: 'term', title: `${label} opens`, start: p.startsOn, end: p.startsOn, allDay: true, startTime: null, endTime: null, location: null, detail: `${label} runs ${fmtShort(p.startsOn)} to ${fmtShort(p.endsOn)}` });
    if (p.endsOn >= from && p.endsOn <= to)
      items.push({ id: `period:${p.id}:end`, source: 'period', kind: 'term', title: `${label} closes`, start: p.endsOn, end: p.endsOn, allDay: true, startTime: null, endTime: null, location: null, detail: `${label} runs ${fmtShort(p.startsOn)} to ${fmtShort(p.endsOn)}` });
  }

  // Lessons: weekdays inside a term, outside holidays.
  if (withLessons && slots.length) {
    const inTerm = (d: string) => periods.some((p) => p.startsOn <= d && p.endsOn >= d);
    const isHoliday = (d: string) => (holidays as { s: string; e: string }[]).some((h) => h.s <= d && h.e >= d);
    const coverBySlotDate = new Map((covers as any[]).map((c) => [`${c.slotId}|${c.date}`, c]));
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (isWeekend(d) || !inTerm(d) || isHoliday(d)) continue;
      const wd = ((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
      for (const s of slots) {
        if (s.weekday !== wd) continue;
        const cover = coverBySlotDate.get(`${s.id}|${d}`);
        const byOther = sub.staffId && cover && cover.coverId !== sub.staffId;
        items.push({
          id: `lesson:${s.id}:${d}`,
          source: 'lesson',
          kind: 'lesson',
          title: sub.staffId ? `${s.subjectName} · ${s.className}` : s.subjectName,
          start: d,
          end: d,
          allDay: false,
          startTime: s.startsAt,
          endTime: s.endsAt,
          location: s.room,
          detail: byOther
            ? `Covered by ${cover.coverName}${cover.reason ? ` (${cover.reason})` : ''}`
            : cover && !sub.staffId
              ? `${s.periodName} · cover: ${cover.coverName}`
              : `${s.periodName}${!sub.staffId && s.teacherName ? ` · ${s.teacherName}` : ''}`,
        });
      }
    }
    // Cover duties: lessons this teacher takes for someone else.
    if (sub.staffId)
      for (const c of covers as any[])
        if (c.coverId === sub.staffId && c.teacherId !== sub.staffId)
          items.push({
            id: `cover:${c.slotId}:${c.date}`, source: 'cover', kind: 'cover', title: `Cover: ${c.subjectName} · ${c.className}`, start: c.date, end: c.date, allDay: false,
            startTime: c.startsAt, endTime: c.endsAt, location: c.room, detail: `Covering for ${c.teacherName ?? 'a colleague'}${c.reason ? ` (${c.reason})` : ''}`,
          });
  }

  for (const l of leave as any[]) {
    const own = l.staffId === sub.staffId;
    items.push({
      id: `leave:${l.id}`, source: 'leave', kind: 'leave', title: own ? `On ${l.kind} leave` : `${l.staffName}: ${l.kind} leave`, start: l.startsOn, end: l.endsOn, allDay: true,
      startTime: null, endTime: null, location: null, detail: `${l.workingDays} working day${l.workingDays === 1 ? '' : 's'}`,
    });
  }

  for (const a of assessments as any[])
    items.push({
      id: `assess:${a.id}`, source: 'assessment', kind: 'assessment', title: `${a.subjectName}: ${a.title}`, start: a.date, end: a.date, allDay: true,
      startTime: null, endTime: null, location: null, detail: `${a.className} · ${String(a.kind).replace('_', ' ')}`,
    });

  for (const f of fees as any[])
    items.push(
      sub.feeScope === 'school'
        ? { id: `fee:${f.id}`, source: 'fee', kind: 'fee', title: `Fees due: ${f.name}`, start: f.date, end: f.date, allDay: true, startTime: null, endTime: null, location: null, detail: `${f.invoiced} invoice${f.invoiced === 1 ? '' : 's'} issued` }
        : { id: `fee:${f.id}`, source: 'fee', kind: 'fee', title: `Fees due for ${String(f.child).split(' ')[0]}`, start: f.date, end: f.date, allDay: true, startTime: null, endTime: null, location: null, detail: f.balance > 0 ? `${f.name} · balance ${Math.round(f.balance).toLocaleString('en-KE')}` : `${f.name} · fully paid` },
    );

  // Homework due dates and published exam papers (teacher: work they set + invigilation; learner/parent: their classes).
  if (sub.staffId || sub.classIds.length) {
    const [homework, papers] = await Promise.all([
      all(
        `select h.id, h.title, h.kind, h.due_on::text as date, to_char(h.due_time, 'HH24:MI') as "dueTime", c.name as "className", s.name as "subjectName"
         from homework h join classes c on c.id = h.class_id join subjects s on s.id = h.subject_id
         where h.due_on between $1 and $2 and ((h.teacher_id = $3::uuid) or h.class_id = any($4::uuid[])) order by h.due_on`,
        [from, to, sub.staffId, sub.classIds],
      ).catch(() => []),
      all(
        `select p.id, p.date::text as date, to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt", p.room,
           s.name as "subjectName", c.name as "className", es.name as "sessionName",
           exists (select 1 from exam_invigilators iv where iv.paper_id = p.id and iv.staff_id = $3::uuid) as invigilating
         from exam_papers p join exam_sessions es on es.id = p.session_id and es.status = 'published'
         join subjects s on s.id = p.subject_id join classes c on c.id = p.class_id
         where p.date between $1 and $2 and (p.class_id = any($4::uuid[]) or exists (select 1 from exam_invigilators iv where iv.paper_id = p.id and iv.staff_id = $3::uuid))
         order by p.date, p.starts_at`,
        [from, to, sub.staffId, sub.classIds],
      ).catch(() => []),
    ]);
    for (const h of homework as any[])
      items.push({
        id: `homework:${h.id}`, source: 'assessment', kind: 'assessment', title: `Due: ${h.subjectName} ${String(h.kind)}`, start: h.date, end: h.date, allDay: !h.dueTime,
        startTime: h.dueTime ?? null, endTime: null, location: null, detail: `${h.title} · ${h.className}`,
      });
    for (const p of papers as any[])
      items.push({
        id: `exam:${p.id}`, source: 'assessment', kind: 'exam', title: p.invigilating ? `Invigilate: ${p.subjectName}` : `Exam: ${p.subjectName}`, start: p.date, end: p.date, allDay: false,
        startTime: p.startsAt, endTime: p.endsAt, location: p.room ?? null, detail: `${p.sessionName} · ${p.className}`,
      });
  }

  items.sort((a, b) => a.start.localeCompare(b.start) || Number(b.allDay) - Number(a.allDay) || (a.startTime ?? '').localeCompare(b.startTime ?? '') || a.title.localeCompare(b.title));
  return { items, lessonsOmitted: !withLessons && (!!sub.staffId || !!sub.classId) };
}

/** The next few things for the subject: today's remaining lessons, then everything else. */
export async function upcoming(auth: TenantAuth, sub: Subject, limit: number) {
  const today = localDate();
  const now = localMinutes();
  const { items } = await buildCalendar(auth, sub, today, addDays(today, 60));
  const mins = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 0);
  return items
    .filter((i) => i.end >= today)
    .filter((i) => !(i.source === 'lesson' || i.source === 'cover') || (i.start === today && mins(i.endTime) > now))
    .filter((i) => !(i.start === today && !i.allDay && i.endTime && mins(i.endTime) <= now))
    .slice(0, limit);
}

// ───── iCalendar export
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = (line: string) => {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 73) {
    out.push(rest.slice(0, 73));
    rest = ' ' + rest.slice(73);
  }
  out.push(rest);
  return out.join('\r\n');
};
const compact = (d: string) => d.replaceAll('-', '');

export function toIcs(items: CalendarItem[], opts: { name: string; timezone: string; host?: string }) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Owlbrain//Calendar//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsEsc(opts.name)}`, `X-WR-TIMEZONE:${opts.timezone}`];
  for (const i of items) {
    lines.push('BEGIN:VEVENT', `UID:${i.id.replace(/[^A-Za-z0-9:-]/g, '')}@eduos`, `DTSTAMP:${stamp}`);
    if (i.allDay || !i.startTime) {
      lines.push(`DTSTART;VALUE=DATE:${compact(i.start)}`, `DTEND;VALUE=DATE:${compact(addDays(i.end, 1))}`);
    } else {
      lines.push(`DTSTART;TZID=${opts.timezone}:${compact(i.start)}T${i.startTime.replace(':', '')}00`);
      lines.push(`DTEND;TZID=${opts.timezone}:${compact(i.end)}T${(i.endTime ?? i.startTime).replace(':', '')}00`);
    }
    lines.push(`SUMMARY:${icsEsc(i.title)}`, `CATEGORIES:${i.kind.toUpperCase()}`);
    if (i.location) lines.push(`LOCATION:${icsEsc(i.location)}`);
    if (i.detail) lines.push(`DESCRIPTION:${icsEsc(i.detail)}`);
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
