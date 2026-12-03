import type { DemoSeed } from '../../core/db/seed-context.js';
import { addDays } from '../../core/lib/time.js';
import { applyTimetable, ensurePeriods, generateTimetable, workingDays } from './engine.js';

type Bell = [name: string, startsAt: string, endsAt: string, kind: 'lesson' | 'break' | 'lunch'];

/** Tertiary bell schedules: two-hour sessions (TVET) and lectures (university). */
const TERTIARY_BELLS: Record<string, Bell[]> = {
  tvet: [
    ['Session 1', '08:00', '10:00', 'lesson'],
    ['Tea break', '10:00', '10:30', 'break'],
    ['Session 2', '10:30', '12:30', 'lesson'],
    ['Lunch', '12:30', '14:00', 'lunch'],
    ['Session 3', '14:00', '16:00', 'lesson'],
    ['Session 4', '16:00', '18:00', 'lesson'],
  ],
  university: [
    ['Lecture 1', '07:00', '09:00', 'lesson'],
    ['Lecture 2', '09:00', '11:00', 'lesson'],
    ['Lecture 3', '11:00', '13:00', 'lesson'],
    ['Lunch', '13:00', '14:00', 'lunch'],
    ['Lecture 4', '14:00', '16:00', 'lesson'],
    ['Lecture 5', '16:00', '18:00', 'lesson'],
  ],
};
TERTIARY_BELLS.college = TERTIARY_BELLS.tvet;

/** Index of the teacher who is on approved sick leave today (the core seed keeps them from clocking in). */
export const sickTeacherIndex = (teachers: number) => (teachers > 9 ? 9 : teachers - 1);

/**
 * Demo data: the bell schedule, a generated timetable for every class, leave requests (one
 * approved covering today for a teacher who has not clocked in, one pending, one in the past)
 * and a pending attendance correction from the demo teacher. Works for every institution type.
 */
export const seedTimetable: DemoSeed = async (tx, ctx) => {
  const inst = ctx.institutionId;
  const bells = TERTIARY_BELLS[ctx.type];
  if (bells && !(await tx.query(`select 1 from bell_periods where institution_id = $1 limit 1`, [inst])).rows.length)
    for (const [i, [name, s, e, kind]] of bells.entries())
      await tx.query(`insert into bell_periods (institution_id, name, starts_at, ends_at, kind, sort_order) values ($1,$2,$3,$4,$5,$6)`, [inst, name, s, e, kind, i + 1]);
  await ensurePeriods(tx, inst);
  const plan = await generateTimetable(tx, inst, null);
  await applyTimetable(tx, inst, ctx.classes.map((c) => c.id), plan.slots);

  // Leave. In Mwangaza teachers 4 and 9 do not clock in today; teacher 9 is on approved sick leave.
  const t = ctx.teachers;
  if (t.length >= 4) {
    const leave = async (staffId: string, kind: string, s: string, e: string, reason: string, status: string, note: string | null, ago: number) =>
      tx.query(
        `insert into leave_requests (institution_id, staff_id, kind, starts_on, ends_on, working_days, reason, status, requested_by, decided_by, decided_at, decision_note, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,(select user_id from staff where id = $2),$9,$10,$11, now() - ($12 || ' days')::interval)`,
        [inst, staffId, kind, s, e, workingDays(s, e), reason, status, status === 'pending' ? null : ctx.users.deputy, status === 'pending' ? null : new Date().toISOString(), note, String(ago)],
      );
    await leave(t[sickTeacherIndex(t.length)].id, 'sick', ctx.today, addDays(ctx.today, 1), 'Doctor’s note: two days of bed rest', 'approved', 'Get well soon. Cover arranged by the deputy.', 0);
    await leave(t[3].id, 'annual', addDays(ctx.today, 14), addDays(ctx.today, 18), 'Family wedding in Kisumu', 'pending', null, 1);
    const pastStart = ctx.pastDays[Math.max(0, ctx.pastDays.length - 10)];
    await leave(t[2].id, 'compassionate', pastStart, addDays(pastStart, 1), 'Bereavement in the family', 'approved', 'Our condolences.', 12);
  }

  // A pending attendance correction from the demo teacher for her own class (Grade 8 Blue in Mwangaza).
  const teacherStaff = (await tx.query<{ id: string }>(`select id from staff where institution_id = $1 and user_id = $2`, [inst, ctx.users.teacher])).rows[0]?.id;
  const own = ctx.classes.find((c) => c.name === 'Grade 8 Blue') ?? ctx.classes.find((c) => teacherStaff && c.teacherId === teacherStaff) ?? ctx.classes[0];
  const day = ctx.pastDays.at(-1);
  if (day && own) {
    const rec = (
      await tx.query<{ student_id: string; status: string }>(
        `select student_id, status from attendance_records where institution_id = $1 and class_id = $2 and date = $3
         order by (status = 'absent') desc, student_id limit 1`,
        [inst, own.id, day],
      )
    ).rows[0];
    if (rec) {
      const to = rec.status === 'late' ? 'present' : 'late';
      await tx.query(
        `insert into attendance_corrections (institution_id, student_id, class_id, date, session, from_status, to_status, reason, status, requested_by)
         values ($1,$2,$3,$4,'morning',$5,$6,$7,'pending',$8)`,
        [inst, rec.student_id, own.id, day, rec.status, to, 'Arrived at 8:10 after the register was submitted; the gate book confirms it.', ctx.users.teacher],
      );
    }
  }
};
