import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, myStaffId, type Env } from '../../core/identity/context.js';
import { body, HttpError } from '../../core/lib/http.js';
import { localDate, lastSchoolDays, localMinutes, timeToMinutes } from '../../core/lib/time.js';
import { computeInsights } from '../../intelligence/insights/engine.js';
import { getPolicy } from '../../operations/attendance/routes.js';
import type { Tx } from '../../core/db/client.js';

export const dashboardRoutes = new Hono<Env>();

async function announcementsFor(tx: Tx, audiences: string[], limit = 5) {
  return (
    await tx.query(
      `select a.id, a.title, a.body, a.audience, a.published_at as "publishedAt", u.full_name as "publishedBy"
       from announcements a left join users u on u.id = a.published_by where a.audience && $1 order by a.published_at desc limit $2`,
      [audiences, limit],
    )
  ).rows;
}

async function currentPeriod(tx: Tx) {
  return (await tx.query<any>(`select name, starts_on as "startsOn", ends_on as "endsOn" from academic_periods where is_current limit 1`)).rows[0] ?? null;
}

// ───── Principal command center: "What is happening in my school right now?"
dashboardRoutes.get('/dashboard/principal', async (c) => {
  const auth = requirePerm(c, 'insights.view', 'attendance.view');
  const today = localDate();
  const days = lastSchoolDays(today, 15);
  const data = await tenant(auth, async (tx) => {
    const counts = (
      await tx.query<any>(`select
        (select count(*) from students where status='active')::int as learners,
        (select count(*) from students where status='active' and gender='female')::int as girls,
        (select count(*) from staff where status='active')::int as staff,
        (select count(*) from staff where status='active' and is_teaching)::int as teachers,
        (select count(*) from classes)::int as classes`)
    ).rows[0];
    const todayStudents = (
      await tx.query<any>(
        `select count(*) filter (where status='present')::int as present, count(*) filter (where status='late')::int as late,
           count(*) filter (where status='absent')::int as absent, count(*) filter (where status='excused')::int as excused,
           count(distinct class_id)::int as registers from attendance_records where date = $1`,
        [today],
      )
    ).rows[0];
    const policy = await getPolicy(tx);
    const todayStaff = (
      await tx.query<any>(
        `select count(*) filter (where sa.clock_in_at is not null)::int as clocked_in, count(*) filter (where sa.status='late')::int as late,
           count(*) filter (where sa.status='leave')::int as on_leave, count(*) filter (where sa.clock_out_at is not null)::int as clocked_out
         from staff s left join staff_attendance sa on sa.staff_id = s.id and sa.date = $1 where s.status='active'`,
        [today],
      )
    ).rows[0];
    const trend = (
      await tx.query<any>(
        `select date, round(100.0 * count(*) filter (where status in ('present','late')) / nullif(count(*),0), 1)::float as rate, count(*)::int as marked
         from attendance_records where date between $1 and $2 group by date order by date`,
        [days[0], today],
      )
    ).rows;
    const staffTrend = (
      await tx.query<any>(
        `select sa.date, round(100.0 * count(*) filter (where sa.clock_in_at is not null) / nullif((select count(*) from staff where status='active'),0), 1)::float as rate
         from staff_attendance sa where sa.date between $1 and $2 group by sa.date order by sa.date`,
        [days[0], today],
      )
    ).rows;
    const byClass = (
      await tx.query<any>(
        `select c.id, c.name, (select count(*) from students s where s.class_id = c.id and s.status='active')::int as learners,
           count(a.id)::int as marked, count(a.id) filter (where a.status in ('present','late'))::int as present
         from classes c join levels l on l.id = c.level_id left join attendance_records a on a.class_id = c.id and a.date = $1
         group by c.id, l.sort_order order by l.sort_order, c.name`,
        [today],
      )
    ).rows;
    const absentToday = (
      await tx.query<any>(
        `select s.id, s.first_name || ' ' || s.last_name as name, c.name as class, a.note
         from attendance_records a join students s on s.id = a.student_id left join classes c on c.id = s.class_id
         where a.date = $1 and a.status = 'absent' order by c.name, name limit 12`,
        [today],
      )
    ).rows;
    const insights = await computeInsights(tx, today);
    const checklist = (
      await tx.query<any>(`select (select count(*) from levels)::int as levels, (select count(*) from classes)::int as classes,
        (select count(*) from students)::int as students, (select configured from attendance_policies limit 1) as attendance`)
    ).rows[0];
    return {
      today,
      period: await currentPeriod(tx),
      counts,
      students: { ...todayStudents, registersExpected: byClass.filter((b: any) => b.learners > 0).length },
      staff: { ...todayStaff, total: counts.staff, clockInBy: policy.staffClockInBy, pastClockInDeadline: localMinutes() > timeToMinutes(policy.staffClockInBy) },
      trend: days.map((d) => ({ date: d, rate: trend.find((t: any) => t.date === d)?.rate ?? null, staffRate: staffTrend.find((t: any) => t.date === d)?.rate ?? null })),
      byClass,
      absentToday,
      insights,
      setupIncomplete: !checklist.levels || !checklist.classes || !checklist.students || !checklist.attendance,
      announcements: await announcementsFor(tx, ['all', 'staff']),
      finance: null, // Phase 4: fee collection & balances (M-Pesa). Not faked.
    };
  });
  return c.json(data);
});

dashboardRoutes.post('/insights/:key/status', async (c) => {
  const auth = requirePerm(c, 'insights.manage');
  const key = z.string().regex(/^[a-z_]{3,40}$/).parse(c.req.param('key'));
  const input = await body(c, z.object({ status: z.enum(['open', 'acknowledged', 'resolved']), note: z.string().trim().max(300).optional() }));
  await tenant(auth, async (tx) => {
    await tx.query(
      `insert into insight_states (institution_id, insight_key, for_date, status, note, updated_by) values ($1,$2,$3,$4,$5,$6)
       on conflict (institution_id, insight_key, for_date) do update set status = excluded.status, note = excluded.note, updated_by = excluded.updated_by, updated_at = now()`,
      [auth.institutionId, key, localDate(), input.status, input.note ?? null, auth.user.id],
    );
    await audit(tx, auth, 'insight.status_changed', 'insight', key, input);
  });
  return c.json({ ok: true });
});

// ───── Teacher
dashboardRoutes.get('/dashboard/teacher', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'classes.view');
  const today = localDate();
  const window = lastSchoolDays(today, 10);
  const data = await tenant(auth, async (tx) => {
    const staffId = await myStaffId(tx, auth);
    if (!staffId) return { staff: null };
    const staff = (await tx.query<any>(`select id, full_name as "fullName", job_title as "jobTitle", staff_no as "staffNo" from staff where id = $1`, [staffId])).rows[0];
    const clockToday = (await tx.query<any>(`select clock_in_at as "clockInAt", clock_out_at as "clockOutAt", status from staff_attendance where staff_id = $1 and date = $2`, [staffId, today])).rows[0] ?? null;
    const classes = (
      await tx.query<any>(
        `select c.id, c.name, l.stage, c.class_teacher_id = $1 as "isClassTeacher",
           (select string_agg(sub.name, ', ' order by sub.name) from class_subjects cs join subjects sub on sub.id = cs.subject_id where cs.class_id = c.id and cs.teacher_id = $1) as "mySubjects",
           (select count(*) from students s where s.class_id = c.id and s.status='active')::int as learners,
           exists(select 1 from attendance_records a where a.class_id = c.id and a.date = $2) as "registerTaken",
           (select round(100.0 * count(*) filter (where a.status in ('present','late')) / nullif(count(*),0))::int from attendance_records a where a.class_id = c.id and a.date between $3 and $2) as "rate10d"
         from classes c join levels l on l.id = c.level_id
         where c.class_teacher_id = $1 or exists(select 1 from class_subjects cs where cs.class_id = c.id and cs.teacher_id = $1)
         order by "isClassTeacher" desc, l.sort_order, c.name`,
        [staffId, today, window[0]],
      )
    ).rows;
    const attention = (
      await tx.query<any>(
        `select s.id, s.first_name || ' ' || s.last_name as name, c.name as class, count(*)::int as absences
         from attendance_records a join students s on s.id = a.student_id join classes c on c.id = s.class_id
         where c.class_teacher_id = $1 and a.status = 'absent' and a.date between $2 and $3
         group by s.id, c.name having count(*) >= 2 order by absences desc limit 8`,
        [staffId, window[0], today],
      )
    ).rows;
    return { today, staff, clockToday, classes, attention, period: await currentPeriod(tx), announcements: await announcementsFor(tx, ['all', 'staff']) };
  });
  return c.json(data);
});

// ───── Learner
dashboardRoutes.get('/dashboard/student', async (c) => {
  const auth = requirePerm(c, 'self.view');
  const data = await tenant(auth, async (tx) => {
    const s = (
      await tx.query<any>(
        `select s.id, s.first_name as "firstName", s.last_name as "lastName", s.admission_no as "admissionNo", c.id as "classId", c.name as "className", l.stage,
           t.full_name as "classTeacher"
         from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id left join staff t on t.id = c.class_teacher_id
         where s.user_id = $1`,
        [auth.user.id],
      )
    ).rows[0];
    if (!s) throw new HttpError(404, 'No learner record is linked to this account');
    return { student: s, ...(await learnerSummary(tx, s.id, s.classId)), announcements: await announcementsFor(tx, ['all', 'students']) };
  });
  return c.json(data);
});

async function learnerSummary(tx: Tx, studentId: string, classId: string | null) {
  const today = localDate();
  const period = await currentPeriod(tx);
  const from = period?.startsOn ?? lastSchoolDays(today, 30)[0];
  const att = (
    await tx.query<any>(
      `select count(*) filter (where status='present')::int as present, count(*) filter (where status='late')::int as late,
         count(*) filter (where status='absent')::int as absent, count(*) filter (where status='excused')::int as excused, count(*)::int as total
       from attendance_records where student_id = $1 and date >= $2`,
      [studentId, from],
    )
  ).rows[0];
  const recent = (await tx.query(`select date, status from attendance_records where student_id = $1 order by date desc limit 10`, [studentId])).rows;
  const todayStatus = (await tx.query<any>(`select status, recorded_at as "recordedAt" from attendance_records where student_id = $1 and date = $2`, [studentId, today])).rows[0] ?? null;
  const subjects = classId
    ? (await tx.query(`select sub.name, t.full_name as teacher from class_subjects cs join subjects sub on sub.id = cs.subject_id left join staff t on t.id = cs.teacher_id where cs.class_id = $1 order by sub.name`, [classId])).rows
    : [];
  return { period, attendance: { ...att, rate: att.total ? Math.round((100 * (att.present + att.late)) / att.total) : null }, recent, todayStatus, subjects };
}

// ───── Parent / guardian (only linked children)
dashboardRoutes.get('/dashboard/parent', async (c) => {
  const auth = requirePerm(c, 'children.view');
  const data = await tenant(auth, async (tx) => {
    const kids = (
      await tx.query<any>(
        `select s.id, s.first_name as "firstName", s.last_name as "lastName", s.admission_no as "admissionNo", c.id as "classId", c.name as "className",
           t.full_name as "classTeacher", t.phone as "classTeacherPhone"
         from guardians g join student_guardians sg on sg.guardian_id = g.id join students s on s.id = sg.student_id
         left join classes c on c.id = s.class_id left join staff t on t.id = c.class_teacher_id
         where g.user_id = $1 and s.status = 'active' order by s.first_name`,
        [auth.user.id],
      )
    ).rows;
    const children = [];
    for (const k of kids) children.push({ ...k, ...(await learnerSummary(tx, k.id, k.classId)) });
    return { children, announcements: await announcementsFor(tx, ['all', 'parents']) };
  });
  return c.json(data);
});
