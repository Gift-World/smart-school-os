import { can, tenant, type TenantAuth } from '../../core/identity/context.js';
import { addDays, isWeekend, localDate, localMinutes } from '../../core/lib/time.js';
import { workingDays } from '../timetable/engine.js';
import { RUBRIC_PRESETS, levelForAverage, rescale, round2, type Rubric, type RubricLevel } from '../assessments/cbe.js';
import { json } from './service.js';

/**
 * "My profile": everything about the signed-in person in this institution, for every role.
 * One identity read, then the role-specific facts in parallel.
 */

const LEAVE_DEFAULTS: Record<string, number | null> = { annual: 21, sick: 30, maternity: 65, paternity: 10, compassionate: 5, study: 10, other: null };
const LEAVE_LABEL: Record<string, string> = { annual: 'Annual', sick: 'Sick', maternity: 'Maternity', paternity: 'Paternity', compassionate: 'Compassionate', study: 'Study', other: 'Other' };

export async function profileFor(auth: TenantAuth) {
  const all = <T = any,>(sql: string, params: unknown[] = []) => tenant(auth, async (t) => (await t.query<T>(sql, params)).rows);
  const today = localDate();
  const year = today.slice(0, 4);

  const [id] = await all(
    `select u.email, u.full_name as "fullName", u.phone, u.created_at as "createdAt", u.last_login_at as "lastLoginAt",
       (select row_to_json(x) from (select s.id, s.staff_no as "staffNo", s.full_name as "fullName", s.email, s.phone, s.tsc_no as "tscNo", s.job_title as "jobTitle",
          d.name as department, s.employment_type as "employmentType", s.is_teaching as "isTeaching", s.status, s.created_at::date::text as "since"
          from staff s left join departments d on d.id = s.department_id where s.user_id = u.id and s.status <> 'exited' limit 1) x) as staff,
       (select row_to_json(x) from (select st.id, st.first_name || ' ' || st.last_name as name, st.admission_no as "admissionNo", st.upi, st.gender, st.date_of_birth::text as "dateOfBirth",
          st.admitted_on::text as "admittedOn", st.status, c.id as "classId", c.name as "className", l.name as "levelName", t.full_name as "classTeacher", t.phone as "classTeacherPhone"
          from students st left join classes c on c.id = st.class_id left join levels l on l.id = c.level_id left join staff t on t.id = c.class_teacher_id where st.user_id = u.id limit 1) x) as student,
       coalesce((select json_agg(row_to_json(x)) from (select g.id, g.full_name as "fullName", g.phone, g.email, g.relationship from guardians g where g.user_id = u.id) x), '[]') as guardians,
       coalesce((select json_agg(row_to_json(x)) from (select distinct on (st.id) st.id, st.first_name || ' ' || st.last_name as name, st.admission_no as "admissionNo", st.gender,
          c.id as "classId", c.name as "className", t.full_name as "classTeacher", t.phone as "classTeacherPhone"
          from guardians g join student_guardians sg on sg.guardian_id = g.id join students st on st.id = sg.student_id left join classes c on c.id = st.class_id left join staff t on t.id = c.class_teacher_id
          where g.user_id = u.id and st.status = 'active' order by st.id) x), '[]') as children,
       (select row_to_json(x) from (select p.id, p.name, p.kind, p.starts_on::text as "startsOn", p.ends_on::text as "endsOn" from academic_periods p where p.is_current limit 1) x) as period,
       (select row_to_json(x) from (select i.name, i.institution_type as type, i.email, i.phone, i.motto, i.region from institutions i where i.id = $2) x) as institution
     from users u where u.id = $1`,
    [auth.user.id, auth.institutionId],
  );
  const staff = json<any>(id.staff);
  const student = json<any>(id.student);
  const guardians = json<any[]>(id.guardians);
  const children = json<any[]>(id.children).sort((a, b) => a.name.localeCompare(b.name));
  const period = json<any>(id.period);
  const institution = json<any>(id.institution);
  const termStart = period?.startsOn ?? addDays(today, -90);
  const learnerIds = [...new Set([student?.id, ...children.map((c) => c.id)].filter(Boolean))] as string[];
  const showFees = auth.modules.has('finance') && (learnerIds.length > 0);
  const wd = ((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7) + 1;
  const none = Promise.resolve([] as any[]);

  const [classTeacherOf, teaching, lessonsToday, coversToday, entitlements, leaveRows, staffAtt, att, results, rubricRows, fees, myGuardians, subjects, lastAssessed] = await Promise.all([
    staff ? all(`select c.id, c.name, (select count(*) from students s where s.class_id = c.id and s.status = 'active')::int as learners from classes c join levels l on l.id = c.level_id where c.class_teacher_id = $1 order by l.sort_order, c.name`, [staff.id]) : none,
    staff
      ? all(
          `select c.id as "classId", c.name as "className", s.name as "subjectName", (select count(*) from students x where x.class_id = c.id and x.status = 'active')::int as learners
           from class_subjects cs join classes c on c.id = cs.class_id join subjects s on s.id = cs.subject_id join levels l on l.id = c.level_id where cs.teacher_id = $1 order by l.sort_order, c.name, s.name`,
          [staff.id],
        )
      : none,
    staff && wd <= 5
      ? all(
          `select ts.id, c.name as "className", s.name as "subjectName", ts.room, p.name as "periodName", to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt",
             ct.full_name as "coveredBy"
           from timetable_slots ts join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id join bell_periods p on p.id = ts.period_id
           left join lesson_covers lc on lc.slot_id = ts.id and lc.date = $3 left join staff ct on ct.id = lc.cover_teacher_id
           where ts.teacher_id = $1 and ts.weekday = $2 order by p.starts_at`,
          [staff.id, wd, today],
        )
      : none,
    staff
      ? all(
          `select ts.id, c.name as "className", s.name as "subjectName", ts.room, p.name as "periodName", to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt",
             t.full_name as "coveringFor"
           from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id
           join bell_periods p on p.id = ts.period_id left join staff t on t.id = ts.teacher_id where lc.cover_teacher_id = $1 and lc.date = $2`,
          [staff.id, today],
        )
      : none,
    staff ? all<{ kind: string; days: number | null }>(`select kind, days_per_year as days from leave_entitlements`) : none,
    staff
      ? all(
          `select kind, status, starts_on::text as s, ends_on::text as e, working_days as "workingDays" from leave_requests
           where staff_id = $1 and status in ('approved','pending') and ends_on >= $2::date order by starts_on`,
          [staff.id, `${year}-01-01`],
        )
      : none,
    staff
      ? all(
          `select count(*) filter (where status = 'on_time')::int as "onTime", count(*) filter (where status = 'late')::int as late, count(*)::int as days,
             round(avg(extract(epoch from (clock_in_at at time zone $3)::time) / 60))::int as "avgMinutes"
           from staff_attendance where staff_id = $1 and date >= $2 and clock_in_at is not null`,
          [staff.id, termStart, auth.locale.timezone],
        )
      : none,
    learnerIds.length
      ? all(
          `select student_id as id, count(*) filter (where status='present')::int as present, count(*) filter (where status='late')::int as late,
             count(*) filter (where status='absent')::int as absent, count(*) filter (where status='excused')::int as excused, count(*)::int as total
           from attendance_records where student_id = any($1::uuid[]) and date >= $2 group by student_id`,
          [learnerIds, termStart],
        )
      : none,
    learnerIds.length && period
      ? all(
          `select r.student_id as id, s.name as subject, r.points, rb.max_points as max from assessment_results r join assessments a on a.id = r.assessment_id
           join rubrics rb on rb.id = a.rubric_id join subjects s on s.id = a.subject_id where a.period_id = $2 and r.student_id = any($1::uuid[])`,
          [learnerIds, period.id],
        )
      : none,
    learnerIds.length ? all(`select id, name, scale, levels, max_points as "maxPoints" from rubrics where is_active limit 1`) : none,
    showFees
      ? all(
          `select s.id, coalesce((select sum(amount) from invoices i where i.student_id = s.id and i.status = 'open'), 0)::float8 as billed,
             coalesce((select sum(amount) from payments p where p.student_id = s.id and p.status = 'confirmed'), 0)::float8 as paid,
             coalesce((select sum(amount) from finance_refunds r where r.student_id = s.id), 0)::float8 as refunded,
             (select min(due_date)::text from invoices i where i.student_id = s.id and i.status = 'open' and i.due_date >= $2) as "nextDue"
           from students s where s.id = any($1::uuid[])`,
          [learnerIds, today],
        )
      : none,
    student
      ? all(
          `select g.full_name as "fullName", g.phone, g.email, g.relationship, sg.is_primary as "isPrimary" from student_guardians sg join guardians g on g.id = sg.guardian_id
           where sg.student_id = $1 order by sg.is_primary desc, g.full_name`,
          [student.id],
        )
      : none,
    student?.classId
      ? all(`select s.name, t.full_name as teacher from class_subjects cs join subjects s on s.id = cs.subject_id left join staff t on t.id = cs.teacher_id where cs.class_id = $1 order by s.name`, [student.classId])
      : none,
    learnerIds.length
      ? all(
          `select r.student_id as id, max(a.assessed_on)::text as date from assessment_results r join assessments a on a.id = r.assessment_id where r.student_id = any($1::uuid[]) group by r.student_id`,
          [learnerIds],
        )
      : none,
  ]);

  // ── Learner summaries (own record and children)
  const rubric: Rubric = rubricRows[0]
    ? { id: rubricRows[0].id, name: rubricRows[0].name, scale: rubricRows[0].scale, maxPoints: rubricRows[0].maxPoints, levels: [...json<RubricLevel[]>(rubricRows[0].levels)].sort((a, b) => b.points - a.points) }
    : { id: '', name: RUBRIC_PRESETS.cbe4.name, scale: 'cbe4', maxPoints: RUBRIC_PRESETS.cbe4.levels.length, levels: [...RUBRIC_PRESETS.cbe4.levels].sort((a, b) => b.points - a.points) };
  const summary = (sid: string) => {
    const a = att.find((x: any) => x.id === sid);
    const attendance = a ? { ...a, id: undefined, rate: a.total ? Math.round((100 * (a.present + a.late)) / a.total) : null } : { present: 0, late: 0, absent: 0, excused: 0, total: 0, rate: null };
    const mine = results.filter((r: any) => r.id === sid);
    const bySubject = new Map<string, { sum: number; n: number }>();
    for (const r of mine) {
      const s = bySubject.get(r.subject) ?? { sum: 0, n: 0 };
      s.sum += rescale(r.points, r.max, rubric.maxPoints);
      s.n++;
      bySubject.set(r.subject, s);
    }
    const subjectsOut = [...bySubject.entries()]
      .map(([name, s]) => {
        const avg = s.sum / s.n;
        const l = levelForAverage(rubric, avg);
        return { name, avgPoints: round2(avg), level: l.code, levelLabel: l.label, band: l.band, assessments: s.n };
      })
      .sort((x, y) => y.avgPoints - x.avgPoints);
    const overallAvg = subjectsOut.length ? subjectsOut.reduce((t, s) => t + s.avgPoints, 0) / subjectsOut.length : null;
    const overall = overallAvg == null ? null : (() => { const l = levelForAverage(rubric, overallAvg); return { avgPoints: round2(overallAvg), level: l.code, levelLabel: l.label, band: l.band }; })();
    const f = fees.find((x: any) => x.id === sid);
    return {
      attendance,
      results: {
        period: period ? period.name : null,
        maxPoints: rubric.maxPoints,
        overall,
        subjects: subjectsOut,
        strongest: subjectsOut[0]?.name ?? null,
        needsSupport: subjectsOut.length > 1 ? subjectsOut[subjectsOut.length - 1].name : null,
        lastAssessedOn: lastAssessed.find((x: any) => x.id === sid)?.date ?? null,
      },
      fees: f ? { billed: f.billed, paid: f.paid, balance: round2(f.billed - f.paid + f.refunded), nextDue: f.nextDue } : null,
    };
  };

  // ── Leave balance for staff
  let leave = null;
  if (staff) {
    const ent: Record<string, number | null> = { ...LEAVE_DEFAULTS };
    for (const e of entitlements) ent[e.kind] = e.days;
    const from = `${year}-01-01`, to = `${year}-12-31`;
    const used: Record<string, { used: number; pending: number }> = {};
    for (const r of leaveRows) {
      if (r.s > to) continue;
      const n = workingDays(r.s < from ? from : r.s, r.e > to ? to : r.e);
      const u = (used[r.kind] ??= { used: 0, pending: 0 });
      if (r.status === 'approved') u.used += n;
      else u.pending += n;
    }
    const balances = Object.keys(LEAVE_DEFAULTS)
      .filter((k) => k === 'annual' || k === 'sick' || used[k])
      .map((k) => ({ kind: k, label: LEAVE_LABEL[k], entitled: ent[k], used: used[k]?.used ?? 0, pending: used[k]?.pending ?? 0, remaining: ent[k] == null ? null : Math.max(0, (ent[k] ?? 0) - (used[k]?.used ?? 0)) }));
    leave = {
      year: Number(year),
      balances,
      upcoming: leaveRows.filter((r: any) => r.e >= today).map((r: any) => ({ kind: r.kind, label: LEAVE_LABEL[r.kind], status: r.status, startsOn: r.s, endsOn: r.e, workingDays: r.workingDays })),
      onLeaveToday: leaveRows.some((r: any) => r.status === 'approved' && r.s <= today && r.e >= today),
    };
  }

  const now = localMinutes();
  const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const todayLessons = staff
    ? [...lessonsToday.map((l: any) => ({ ...l, isCover: false })), ...coversToday.map((l: any) => ({ ...l, isCover: true }))]
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
        .map((l) => ({ ...l, state: mins(l.endsAt) <= now ? 'done' : mins(l.startsAt) <= now ? 'now' : 'next' }))
    : [];

  return {
    today,
    isSchoolDay: !isWeekend(today),
    user: { fullName: id.fullName, email: id.email, phone: id.phone, memberSince: id.createdAt, lastLoginAt: id.lastLoginAt },
    institution,
    period,
    roles: auth.roles.map((r) => ({ name: r.name, key: r.key, dashboard: r.dashboard, active: r.id === auth.activeRole?.id })),
    can: { calendar: can(auth, 'calendar.view', 'calendar.manage'), leave: can(auth, 'leave.request', 'leave.manage') && auth.modules.has('staff'), finance: auth.modules.has('finance') },
    staff: staff
      ? {
          ...staff,
          classTeacherOf,
          teaching,
          subjects: [...new Set(teaching.map((t: any) => t.subjectName))],
          todayLessons,
          leave,
          punctuality: staffAtt[0] ? { ...staffAtt[0], avgClockIn: staffAtt[0].avgMinutes == null ? null : `${String(Math.floor(staffAtt[0].avgMinutes / 60)).padStart(2, '0')}:${String(staffAtt[0].avgMinutes % 60).padStart(2, '0')}`, rate: staffAtt[0].days ? Math.round((100 * staffAtt[0].onTime) / staffAtt[0].days) : null, since: termStart } : null,
        }
      : null,
    student: student ? { ...student, guardians: myGuardians, subjects, ...summary(student.id) } : null,
    guardian: guardians.length || children.length ? { records: guardians, children: children.map((ch) => ({ ...ch, ...summary(ch.id) })) } : null,
  };
}
