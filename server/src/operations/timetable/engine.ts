import type { Tx } from '../../core/db/client.js';
import { addDays, isWeekend, localDate, localMinutes, timeToMinutes } from '../../core/lib/time.js';

/**
 * Timetable engine: bell schedule defaults, CBE lesson loads, the auto-generator and the
 * lesson-cover calculation. Every query filters by institution_id explicitly so the same
 * functions work in a tenant request (where RLS also applies) and in the system-context seed.
 */

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;

/** 1 = Monday … 7 = Sunday for a YYYY-MM-DD date. */
export function isoWeekday(date: string): number {
  const d = new Date(date + 'T00:00:00Z').getUTCDay();
  return d === 0 ? 7 : d;
}

/** Monday of the week containing `date` (a weekend date maps to the following Monday). */
export function weekStart(date: string): string {
  const wd = isoWeekday(date);
  return wd >= 6 ? addDays(date, 8 - wd) : addDays(date, 1 - wd);
}

/** Working days (Mon–Fri) between two dates inclusive. Public holidays are not excluded yet. */
export function workingDays(start: string, end: string): number {
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) if (!isWeekend(d)) n++;
  return n;
}

// ───── Bell schedule
export type PeriodKind = 'lesson' | 'break' | 'lunch' | 'assembly' | 'games';
export interface Period { id: string; name: string; startsAt: string; endsAt: string; kind: PeriodKind; sortOrder: number }

/** A typical Kenyan CBE day: 8 lessons of 40 minutes, a short break, a tea break and lunch. */
export const DEFAULT_PERIODS: { name: string; startsAt: string; endsAt: string; kind: PeriodKind }[] = [
  { name: 'Lesson 1', startsAt: '08:00', endsAt: '08:40', kind: 'lesson' },
  { name: 'Lesson 2', startsAt: '08:40', endsAt: '09:20', kind: 'lesson' },
  { name: 'Short break', startsAt: '09:20', endsAt: '09:30', kind: 'break' },
  { name: 'Lesson 3', startsAt: '09:30', endsAt: '10:10', kind: 'lesson' },
  { name: 'Lesson 4', startsAt: '10:10', endsAt: '10:50', kind: 'lesson' },
  { name: 'Tea break', startsAt: '10:50', endsAt: '11:20', kind: 'break' },
  { name: 'Lesson 5', startsAt: '11:20', endsAt: '12:00', kind: 'lesson' },
  { name: 'Lesson 6', startsAt: '12:00', endsAt: '12:40', kind: 'lesson' },
  { name: 'Lunch', startsAt: '12:40', endsAt: '14:00', kind: 'lunch' },
  { name: 'Lesson 7', startsAt: '14:00', endsAt: '14:40', kind: 'lesson' },
  { name: 'Lesson 8', startsAt: '14:40', endsAt: '15:20', kind: 'lesson' },
];

const periodCols = `id, name, to_char(starts_at, 'HH24:MI') as "startsAt", to_char(ends_at, 'HH24:MI') as "endsAt", kind, sort_order as "sortOrder"`;

export async function loadPeriods(tx: Tx, institutionId: string): Promise<Period[]> {
  return (await tx.query<Period>(`select ${periodCols} from bell_periods where institution_id = $1 order by sort_order, starts_at`, [institutionId])).rows;
}

/** Returns the bell schedule, creating the default one the first time. */
export async function ensurePeriods(tx: Tx, institutionId: string): Promise<Period[]> {
  const existing = await loadPeriods(tx, institutionId);
  if (existing.length) return existing;
  for (const [i, p] of DEFAULT_PERIODS.entries())
    await tx.query(`insert into bell_periods (institution_id, name, starts_at, ends_at, kind, sort_order) values ($1,$2,$3,$4,$5,$6)`, [institutionId, p.name, p.startsAt, p.endsAt, p.kind, i + 1]);
  return loadPeriods(tx, institutionId);
}

// ───── Weekly lesson loads (KICD-style defaults by stage; schools can edit them)
export const DEFAULT_LOADS: Record<string, Record<string, number>> = {
  pre_primary: { 'Language Activities': 5, 'Mathematical Activities': 5, 'Environmental Activities': 5, 'Creative Activities': 5, 'Religious Activities': 3 },
  lower_primary: { English: 5, Kiswahili: 4, 'Indigenous Language': 2, Mathematics: 5, 'Religious Education': 3, 'Environmental Activities': 4, 'Creative Activities': 7 },
  upper_primary: { English: 5, Kiswahili: 4, Mathematics: 5, 'Religious Education': 3, 'Science & Technology': 4, 'Agriculture & Nutrition': 4, 'Social Studies': 3, 'Creative Arts': 6 },
  junior: { English: 5, Kiswahili: 4, Mathematics: 5, 'Integrated Science': 5, 'Pre-Technical Studies': 4, 'Agriculture & Nutrition': 4, 'Social Studies': 3, 'Religious Education': 3, 'Creative Arts & Sports': 5 },
  // CBE Senior School: five core subjects plus three pathway electives (6 lessons each).
  senior: {
    English: 5, Kiswahili: 4, Mathematics: 5, 'Community Service Learning': 2, 'Physical Education': 2,
    Biology: 6, Chemistry: 6, Physics: 6, 'Computer Science': 6, Agriculture: 6, 'History & Citizenship': 6, Geography: 6, 'Business Studies': 6,
    'Christian Religious Education': 6, 'Literature in English': 6, 'Fine Arts': 6, 'Music & Dance': 6, 'Theatre & Film': 6, 'Sports & Recreation': 6,
  },
  // 8-4-4 (KCSE): Forms 1–2 take most subjects; Forms 3–4 drop to 7–8.
  secondary: {
    English: 5, Kiswahili: 4, Mathematics: 5, Biology: 3, Chemistry: 3, Physics: 3, 'History & Government': 3, Geography: 3, CRE: 3, IRE: 3,
    'Business Studies': 3, Agriculture: 3, 'Home Science': 3, 'Computer Studies': 3,
  },
  // TVET and university: one period is a two-hour session; common units meet once a week.
  tertiary: { 'Communication Skills': 1, Entrepreneurship: 1, 'Digital Literacy': 1, 'Occupational Safety & Health': 1, 'HIV/AIDS & Society': 1, 'Entrepreneurship & Innovation': 1 },
};
export const FALLBACK_LOAD = 4;
/** Fallback per stage when a subject has no default of its own (tertiary units: two sessions a week). */
export const STAGE_FALLBACK_LOAD: Record<string, number> = { tertiary: 2 };

export function defaultLoad(stage: string, subjectName: string) {
  return DEFAULT_LOADS[stage]?.[subjectName] ?? STAGE_FALLBACK_LOAD[stage] ?? FALLBACK_LOAD;
}

/** Effective lessons per week: school overrides first, then the defaults. Keyed `${stage}|${subjectId}`. */
export async function loadOverrides(tx: Tx, institutionId: string): Promise<Map<string, number>> {
  const rows = (await tx.query<{ stage: string; subject_id: string; n: number }>(`select stage, subject_id, lessons_per_week as n from lesson_loads where institution_id = $1`, [institutionId])).rows;
  return new Map(rows.map((r) => [`${r.stage}|${r.subject_id}`, r.n]));
}

// ───── Auto-generator
export interface PlannedSlot {
  classId: string; className: string; weekday: number; periodId: string; periodName: string;
  subjectId: string; subjectName: string; teacherId: string | null; teacherName: string | null; room: string | null;
}
export interface GenerationResult {
  classes: number;
  lessons: number;
  slots: PlannedSlot[];
  unplaced: { classId: string; className: string; subjectName: string; teacherName: string | null; missing: number; reason: string }[];
  warnings: string[];
}

interface Unit { classId: string; className: string; room: string | null; subjectId: string; subjectName: string; teacherId: string | null; teacherName: string | null; count: number }

/**
 * Builds a timetable for the given classes (all classes when `classIds` is null) from
 * class_subjects and weekly loads. Lessons already timetabled for other classes block
 * their teachers. Deterministic, so a preview matches what "apply" writes.
 */
export async function generateTimetable(tx: Tx, institutionId: string, classIds: string[] | null): Promise<GenerationResult> {
  const periods = (await ensurePeriods(tx, institutionId)).filter((p) => p.kind === 'lesson');
  const classes = (
    await tx.query<{ id: string; name: string; stage: string; room: string | null }>(
      `select c.id, c.name, l.stage, c.room from classes c join levels l on l.id = c.level_id
       where c.institution_id = $1 ${classIds ? 'and c.id = any($2::uuid[])' : ''} order by l.sort_order, c.name`,
      classIds ? [institutionId, classIds] : [institutionId],
    )
  ).rows;
  const ids = classes.map((c) => c.id);
  const result: GenerationResult = { classes: classes.length, lessons: 0, slots: [], unplaced: [], warnings: [] };
  if (!classes.length) return result;
  if (!periods.length) {
    result.warnings.push('The bell schedule has no lesson periods. Add lessons to the bell schedule first.');
    return result;
  }
  const overrides = await loadOverrides(tx, institutionId);
  const cs = (
    await tx.query<{ class_id: string; subject_id: string; subject_name: string; teacher_id: string | null; teacher_name: string | null }>(
      `select cs.class_id, cs.subject_id, s.name as subject_name, cs.teacher_id, t.full_name as teacher_name
       from class_subjects cs join subjects s on s.id = cs.subject_id left join staff t on t.id = cs.teacher_id and t.status <> 'exited'
       where cs.institution_id = $1 and cs.class_id = any($2::uuid[]) order by s.name`,
      [institutionId, ids],
    )
  ).rows;
  const byClass = new Map(classes.map((c) => [c.id, c]));
  const units: Unit[] = [];
  for (const r of cs) {
    const c = byClass.get(r.class_id)!;
    const count = overrides.get(`${c.stage}|${r.subject_id}`) ?? defaultLoad(c.stage, r.subject_name);
    if (count <= 0) continue;
    const teacherId = r.teacher_name ? r.teacher_id : null;
    units.push({ classId: c.id, className: c.name, room: c.room, subjectId: r.subject_id, subjectName: r.subject_name, teacherId, teacherName: teacherId ? r.teacher_name : null, count });
    if (!teacherId) result.warnings.push(`${c.name} ${r.subject_name} has no teacher yet. Its lessons are placed without a teacher.`);
  }
  for (const c of classes) {
    const total = units.filter((u) => u.classId === c.id).reduce((a, u) => a + u.count, 0);
    if (!units.some((u) => u.classId === c.id)) result.warnings.push(`${c.name} has no learning areas allocated. Add them in Classes first.`);
    else if (total > periods.length * 5) result.warnings.push(`${c.name} needs ${total} lessons a week but the bell schedule has only ${periods.length * 5}.`);
  }

  // Teachers' lessons in classes we are not regenerating stay where they are.
  const teacherBusy = new Set<string>();
  const external = (
    await tx.query<{ teacher_id: string; weekday: number; period_id: string }>(
      `select teacher_id, weekday, period_id from timetable_slots where institution_id = $1 and teacher_id is not null and not (class_id = any($2::uuid[]))`,
      [institutionId, ids],
    )
  ).rows;
  for (const e of external) teacherBusy.add(`${e.teacher_id}|${e.weekday}|${e.period_id}`);

  // Hardest first: teachers with the heaviest load, then learning areas with most lessons.
  const teacherLoad = new Map<string, number>();
  for (const u of units) if (u.teacherId) teacherLoad.set(u.teacherId, (teacherLoad.get(u.teacherId) ?? 0) + u.count);
  for (const e of external) teacherLoad.set(e.teacher_id, (teacherLoad.get(e.teacher_id) ?? 0) + 1);
  units.sort((a, b) => (teacherLoad.get(b.teacherId ?? '') ?? 0) - (teacherLoad.get(a.teacherId ?? '') ?? 0) || b.count - a.count || a.className.localeCompare(b.className) || a.subjectName.localeCompare(b.subjectName));

  type P = { unit: number; d: number; p: number };
  const classAt = new Map<string, P>();
  const subjDay = new Map<string, number>();
  const classDay = new Map<string, number>();
  const placed: P[] = [];
  const inc = (m: Map<string, number>, k: string, by: number) => m.set(k, (m.get(k) ?? 0) + by);
  const free = (u: Unit, d: number, p: number) =>
    !classAt.has(`${u.classId}|${d}|${p}`) && (!u.teacherId || !teacherBusy.has(`${u.teacherId}|${d}|${periods[p].id}`)) && (subjDay.get(`${u.classId}|${u.subjectId}|${d}`) ?? 0) < 2;
  const put = (pl: P) => {
    const u = units[pl.unit];
    classAt.set(`${u.classId}|${pl.d}|${pl.p}`, pl);
    if (u.teacherId) teacherBusy.add(`${u.teacherId}|${pl.d}|${periods[pl.p].id}`);
    inc(subjDay, `${u.classId}|${u.subjectId}|${pl.d}`, 1);
    inc(classDay, `${u.classId}|${pl.d}`, 1);
  };
  const lift = (pl: P) => {
    const u = units[pl.unit];
    classAt.delete(`${u.classId}|${pl.d}|${pl.p}`);
    if (u.teacherId) teacherBusy.delete(`${u.teacherId}|${pl.d}|${periods[pl.p].id}`);
    inc(subjDay, `${u.classId}|${u.subjectId}|${pl.d}`, -1);
    inc(classDay, `${u.classId}|${pl.d}`, -1);
  };
  const P_N = periods.length;

  const tryPlace = (ui: number, k: number): boolean => {
    const u = units[ui];
    // Spread across the week: days with fewest lessons of this learning area first, then lightest days.
    const days = [1, 2, 3, 4, 5].sort(
      (a, b) =>
        (subjDay.get(`${u.classId}|${u.subjectId}|${a}`) ?? 0) - (subjDay.get(`${u.classId}|${u.subjectId}|${b}`) ?? 0) ||
        (classDay.get(`${u.classId}|${a}`) ?? 0) - (classDay.get(`${u.classId}|${b}`) ?? 0) ||
        ((a + ui + k) % 5) - ((b + ui + k) % 5),
    );
    const offset = (ui * 3 + k * 2) % P_N; // vary the time of day a learning area falls on
    for (const d of days)
      for (let i = 0; i < P_N; i++) {
        const p = (offset + i) % P_N;
        if (free(u, d, p)) {
          const pl = { unit: ui, d, p };
          put(pl);
          placed.push(pl);
          return true;
        }
      }
    // Repair: take a period where the teacher is free but the class is busy, and move that lesson elsewhere.
    for (const d of days)
      for (let p = 0; p < P_N; p++) {
        const blocker = classAt.get(`${u.classId}|${d}|${p}`);
        if (!blocker) continue;
        if (u.teacherId && teacherBusy.has(`${u.teacherId}|${d}|${periods[p].id}`)) continue;
        if ((subjDay.get(`${u.classId}|${u.subjectId}|${d}`) ?? 0) >= 2) continue;
        const bu = units[blocker.unit];
        if (bu.subjectId === u.subjectId) continue;
        lift(blocker);
        let moved = false;
        for (let d2 = 1; d2 <= 5 && !moved; d2++)
          for (let p2 = 0; p2 < P_N && !moved; p2++) {
            if ((d2 === d && p2 === p) || !free(bu, d2, p2)) continue;
            blocker.d = d2;
            blocker.p = p2;
            put(blocker);
            moved = true;
          }
        if (!moved) {
          put(blocker);
          continue;
        }
        if (free(u, d, p)) {
          const pl = { unit: ui, d, p };
          put(pl);
          placed.push(pl);
          return true;
        }
      }
    return false;
  };

  const missing = new Map<number, number>();
  const maxCount = Math.max(...units.map((u) => u.count));
  for (let k = 0; k < maxCount; k++)
    for (let ui = 0; ui < units.length; ui++) {
      const u = units[ui];
      if (u.count <= k) continue;
      if (k >= 10 || !tryPlace(ui, k)) missing.set(ui, (missing.get(ui) ?? 0) + 1);
    }

  for (const [ui, n] of missing) {
    const u = units[ui];
    result.unplaced.push({
      classId: u.classId, className: u.className, subjectName: u.subjectName, teacherName: u.teacherName, missing: n,
      reason: u.count > 10 ? 'More than 10 lessons a week cannot fit with at most 2 a day' : u.teacherName ? `No period left where both ${u.className} and ${u.teacherName} are free` : `No free period left for ${u.className}`,
    });
  }
  result.slots = placed
    .map((pl) => {
      const u = units[pl.unit];
      return { classId: u.classId, className: u.className, weekday: pl.d, periodId: periods[pl.p].id, periodName: periods[pl.p].name, subjectId: u.subjectId, subjectName: u.subjectName, teacherId: u.teacherId, teacherName: u.teacherName, room: u.room, _p: pl.p };
    })
    .sort((a, b) => a.className.localeCompare(b.className) || a.weekday - b.weekday || a._p - b._p)
    .map(({ _p, ...s }) => s);
  result.lessons = result.slots.length;
  return result;
}

/** Replaces the timetable of the generated classes with the plan. */
export async function applyTimetable(tx: Tx, institutionId: string, classIds: string[], slots: PlannedSlot[]) {
  if (!classIds.length) return;
  await tx.query(`delete from timetable_slots where institution_id = $1 and class_id = any($2::uuid[])`, [institutionId, classIds]);
  for (let i = 0; i < slots.length; i += 100) {
    const chunk = slots.slice(i, i + 100);
    const params: unknown[] = [];
    const values = chunk.map((s) => {
      params.push(institutionId, s.classId, s.weekday, s.periodId, s.subjectId, s.teacherId, s.room);
      const b = params.length - 7;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7})`;
    });
    await tx.query(`insert into timetable_slots (institution_id, class_id, weekday, period_id, subject_id, teacher_id, room) values ${values.join(',')}`, params);
  }
}

// ───── Lesson cover
export interface CoverSuggestion { teacherId: string; name: string; sameSubject: boolean; lessonsToday: number }
export interface CoverLesson {
  slotId: string; periodId: string; periodName: string; startsAt: string; endsAt: string; sortOrder: number;
  classId: string; className: string; subjectId: string; subjectName: string; room: string | null;
  teacherId: string; teacherName: string; reason: 'leave' | 'not_clocked_in'; reasonLabel: string;
  cover: { id: string; teacherId: string; teacherName: string } | null;
  suggestions: CoverSuggestion[];
}
export interface CoverDay {
  date: string; weekday: number; isToday: boolean; schoolStartsAt: string; checkedClockIns: boolean;
  away: { staffId: string; name: string; reason: 'leave' | 'not_clocked_in'; label: string }[];
  lessons: CoverLesson[];
}

const LEAVE_LABEL: Record<string, string> = { annual: 'Annual leave', sick: 'Sick leave', maternity: 'Maternity leave', paternity: 'Paternity leave', compassionate: 'Compassionate leave', study: 'Study leave', other: 'Leave' };

/** Staff who are away on `date`: approved leave, or (today, after school start) not clocked in. */
export async function awayStaff(tx: Tx, institutionId: string, date: string) {
  const away = new Map<string, { staffId: string; name: string; reason: 'leave' | 'not_clocked_in'; label: string }>();
  const leave = (
    await tx.query<{ staff_id: string; name: string; kind: string }>(
      `select l.staff_id, s.full_name as name, l.kind from leave_requests l join staff s on s.id = l.staff_id
       where l.institution_id = $1 and l.status = 'approved' and $2::date between l.starts_on and l.ends_on`,
      [institutionId, date],
    )
  ).rows;
  for (const l of leave) away.set(l.staff_id, { staffId: l.staff_id, name: l.name, reason: 'leave', label: LEAVE_LABEL[l.kind] ?? 'Leave' });
  const policy = (await tx.query<{ starts: string }>(`select to_char(school_starts_at, 'HH24:MI') as starts from attendance_policies where institution_id = $1`, [institutionId])).rows[0];
  const schoolStartsAt = policy?.starts ?? '07:30';
  const isToday = date === localDate();
  const checkedClockIns = isToday && localMinutes() >= timeToMinutes(schoolStartsAt);
  if (checkedClockIns) {
    const missing = (
      await tx.query<{ id: string; name: string }>(
        `select s.id, s.full_name as name from staff s where s.institution_id = $1 and s.status <> 'exited' and s.is_teaching
           and not exists (select 1 from staff_attendance a where a.staff_id = s.id and a.date = $2 and a.clock_in_at is not null)`,
        [institutionId, date],
      )
    ).rows;
    for (const m of missing) if (!away.has(m.id)) away.set(m.id, { staffId: m.id, name: m.name, reason: 'not_clocked_in', label: `Not clocked in by ${schoolStartsAt}` });
  }
  const onLeaveStatus = (await tx.query<{ id: string; name: string }>(`select id, full_name as name from staff where institution_id = $1 and status = 'on_leave'`, [institutionId])).rows;
  for (const s of onLeaveStatus) if (!away.has(s.id)) away.set(s.id, { staffId: s.id, name: s.name, reason: 'leave', label: 'On leave' });
  return { away, schoolStartsAt, isToday, checkedClockIns };
}

/** Lessons on `date` whose teacher is away, with ranked cover suggestions. */
export async function coverDay(tx: Tx, institutionId: string, date: string): Promise<CoverDay> {
  const weekday = isoWeekday(date);
  const { away, schoolStartsAt, isToday, checkedClockIns } = await awayStaff(tx, institutionId, date);
  const base: CoverDay = { date, weekday, isToday, schoolStartsAt, checkedClockIns, away: [...away.values()].sort((a, b) => a.name.localeCompare(b.name)), lessons: [] };
  if (weekday > 5) return base;

  const slots = (
    await tx.query<any>(
      `select ts.id, ts.period_id, ts.class_id, c.name as class_name, ts.subject_id, s.name as subject_name, ts.teacher_id, t.full_name as teacher_name, ts.room,
         p.name as period_name, to_char(p.starts_at, 'HH24:MI') as starts_at, to_char(p.ends_at, 'HH24:MI') as ends_at, p.sort_order
       from timetable_slots ts join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id join bell_periods p on p.id = ts.period_id
       left join staff t on t.id = ts.teacher_id
       where ts.institution_id = $1 and ts.weekday = $2 order by p.sort_order, c.name`,
      [institutionId, weekday],
    )
  ).rows;
  const covers = (
    await tx.query<any>(
      `select lc.id, lc.slot_id, lc.cover_teacher_id, t.full_name as teacher_name, ts.period_id
       from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id join staff t on t.id = lc.cover_teacher_id
       where lc.institution_id = $1 and lc.date = $2`,
      [institutionId, date],
    )
  ).rows;
  const coverBySlot = new Map(covers.map((c: any) => [c.slot_id, c]));

  // Who is busy in which period, and how many lessons each teacher has that day.
  const busy = new Set<string>();
  const load = new Map<string, number>();
  for (const s of slots) if (s.teacher_id && !away.has(s.teacher_id)) { busy.add(`${s.teacher_id}|${s.period_id}`); load.set(s.teacher_id, (load.get(s.teacher_id) ?? 0) + 1); }
  for (const c of covers) { busy.add(`${c.cover_teacher_id}|${c.period_id}`); load.set(c.cover_teacher_id, (load.get(c.cover_teacher_id) ?? 0) + 1); }

  const teachers = (await tx.query<{ id: string; name: string }>(`select id, full_name as name from staff where institution_id = $1 and status = 'active' and is_teaching order by full_name`, [institutionId])).rows;
  const subjectTeachers = new Map<string, Set<string>>();
  const st = (
    await tx.query<{ subject_id: string; teacher_id: string }>(
      `select subject_id, teacher_id from class_subjects where institution_id = $1 and teacher_id is not null
       union select subject_id, teacher_id from timetable_slots where institution_id = $1 and teacher_id is not null`,
      [institutionId],
    )
  ).rows;
  for (const r of st) (subjectTeachers.get(r.subject_id) ?? subjectTeachers.set(r.subject_id, new Set()).get(r.subject_id)!).add(r.teacher_id);

  for (const s of slots) {
    if (!s.teacher_id || !away.has(s.teacher_id)) continue;
    const a = away.get(s.teacher_id)!;
    const cover = coverBySlot.get(s.id);
    const same = subjectTeachers.get(s.subject_id) ?? new Set();
    const suggestions = teachers
      .filter((t) => !away.has(t.id) && !busy.has(`${t.id}|${s.period_id}`))
      .map((t) => ({ teacherId: t.id, name: t.name, sameSubject: same.has(t.id), lessonsToday: load.get(t.id) ?? 0 }))
      .sort((x, y) => Number(y.sameSubject) - Number(x.sameSubject) || x.lessonsToday - y.lessonsToday || x.name.localeCompare(y.name))
      .slice(0, 5);
    base.lessons.push({
      slotId: s.id, periodId: s.period_id, periodName: s.period_name, startsAt: s.starts_at, endsAt: s.ends_at, sortOrder: s.sort_order,
      classId: s.class_id, className: s.class_name, subjectId: s.subject_id, subjectName: s.subject_name, room: s.room,
      teacherId: s.teacher_id, teacherName: s.teacher_name, reason: a.reason, reasonLabel: a.label,
      cover: cover ? { id: cover.id, teacherId: cover.cover_teacher_id, teacherName: cover.teacher_name } : null,
      suggestions,
    });
  }
  return base;
}
