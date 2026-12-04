import type { Tx } from '../../core/db/client.js';
import { can, myStaffId, type TenantAuth } from '../../core/identity/context.js';
import { HttpError } from '../../core/lib/http.js';
import { localDate, localMinutes } from '../../core/lib/time.js';

/**
 * Homework access and status rules, shared by the routes and the dashboard cards.
 *
 * - Leaders (homework.manage plus a school-wide academic permission) set and mark work for any class.
 * - Teachers with homework.manage set and mark work only for a class + learning area they teach
 *   (class_subjects.teacher_id) or for any learning area of a class they are class teacher of.
 * - Viewers with students.view (e.g. registrar) can read everything but change nothing.
 * - Guardians see their own children's work (children.view), learners their own (self.view).
 */

export const KINDS = ['homework', 'assignment', 'project', 'reading', 'practical', 'cat'] as const;
export type Kind = (typeof KINDS)[number];
export type SubStatus = 'not_started' | 'submitted' | 'late' | 'returned' | 'missing';

export const YOUNG_STAGES = ['pre_primary', 'lower_primary', 'upper_primary'];

export function isLeader(auth: TenantAuth) {
  return can(auth, 'homework.manage') && can(auth, 'assessments.manage', 'exams.manage', 'classes.manage');
}
export function seesAllHomework(auth: TenantAuth) {
  return isLeader(auth) || can(auth, 'students.view');
}
export function isHomeworkStaff(auth: TenantAuth) {
  return can(auth, 'homework.manage') || seesAllHomework(auth);
}

/** SQL fragment over homework `h` joined with classes `c`: rows the caller (staff) may see. $SID → staff id. */
export async function staffScope(tx: Tx, auth: TenantAuth): Promise<{ where: string; staffId: string | null }> {
  const staffId = await myStaffId(tx, auth);
  if (seesAllHomework(auth)) return { where: '(true or $SID::uuid is null)', staffId };
  if (!staffId || !can(auth, 'homework.manage')) return { where: '(false and $SID::uuid is null)', staffId: null };
  return {
    where: `(h.teacher_id = $SID or c.class_teacher_id = $SID or exists (select 1 from class_subjects cs where cs.class_id = h.class_id and cs.subject_id = h.subject_id and cs.teacher_id = $SID))`,
    staffId,
  };
}

/** May the caller set or mark homework for this class + learning area? */
export async function canTeach(tx: Tx, auth: TenantAuth, classId: string, subjectId: string): Promise<boolean> {
  if (!can(auth, 'homework.manage')) return false;
  if (isLeader(auth)) return true;
  const sid = await myStaffId(tx, auth);
  if (!sid) return false;
  return (
    await tx.query(
      `select 1 from classes c where c.id = $1 and (c.class_teacher_id = $3 or exists (select 1 from class_subjects cs where cs.class_id = c.id and cs.subject_id = $2 and cs.teacher_id = $3))`,
      [classId, subjectId, sid],
    )
  ).rows.length > 0;
}

export type Relation = { kind: 'guardian'; guardianId: string } | { kind: 'self' };

/** Is the signed-in user this learner's guardian, or the learner? Otherwise 404 (no leaks). */
export async function relationTo(tx: Tx, auth: TenantAuth, studentId: string): Promise<Relation> {
  if (can(auth, 'children.view')) {
    const g = (await tx.query<{ id: string }>(`select g.id from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2 limit 1`, [studentId, auth.user.id])).rows[0];
    if (g) return { kind: 'guardian', guardianId: g.id };
  }
  if (can(auth, 'self.view')) {
    if ((await tx.query('select 1 from students where id = $1 and user_id = $2', [studentId, auth.user.id])).rows.length) return { kind: 'self' };
  }
  throw new HttpError(404, 'Learner not found');
}

/** The learners the caller follows as guardian or is (portal users). */
export async function myLearners(tx: Tx, auth: TenantAuth) {
  return (
    await tx.query<{ id: string; firstName: string; lastName: string; classId: string | null; className: string | null; stage: string | null; relation: 'guardian' | 'self' }>(
      `select s.id, s.first_name as "firstName", s.last_name as "lastName", s.class_id as "classId", c.name as "className", l.stage,
         case when s.user_id = $1 then 'self' else 'guardian' end as relation
       from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id
       where s.status = 'active' and (
         ($2 and exists (select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id and g.user_id = $1))
         or ($3 and s.user_id = $1))
       order by s.date_of_birth desc nulls last, s.first_name`,
      [auth.user.id, can(auth, 'children.view'), can(auth, 'self.view')],
    )
  ).rows;
}

// ───── Time and status
/** "YYYY-MM-DDTHH:MM" now, school-local. Comparable as a string with dueKey(). */
export function nowKey() {
  const m = localMinutes();
  return `${localDate()}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
export const dueKey = (dueOn: string, dueTime: string) => `${dueOn}T${dueTime.slice(0, 5)}`;

export interface SubRow {
  submittedAt: string | null;
  isLate: boolean;
  returnedAt: string | null;
}

export function statusOf(sub: SubRow | null | undefined, due: string, now = nowKey()): SubStatus {
  if (sub?.returnedAt) return 'returned';
  if (sub?.submittedAt) return sub.isLate ? 'late' : 'submitted';
  return now > due ? 'missing' : 'not_started';
}

export const KIND_LABEL: Record<Kind, string> = {
  homework: 'Homework',
  assignment: 'Assignment',
  project: 'Project',
  reading: 'Reading',
  practical: 'Practical task',
  cat: 'CAT',
};

/** Rubric levels for "level" grading: the school's active rubric, or the CBE four levels. */
export async function gradingLevels(tx: Tx): Promise<{ code: string; label: string }[]> {
  const r = (await tx.query<{ levels: any }>(`select levels from rubrics where is_active limit 1`)).rows[0];
  const levels = r ? (typeof r.levels === 'string' ? JSON.parse(r.levels) : r.levels) : null;
  if (Array.isArray(levels) && levels.length)
    return [...levels].sort((a: any, b: any) => b.points - a.points).map((l: any) => ({ code: String(l.code), label: String(l.label ?? l.code) }));
  return [
    { code: 'EE', label: 'Exceeding expectations' },
    { code: 'ME', label: 'Meeting expectations' },
    { code: 'AE', label: 'Approaching expectations' },
    { code: 'BE', label: 'Below expectations' },
  ];
}

const HW_COLS = `h.id, h.class_id as "classId", c.name as "className", l.stage, h.subject_id as "subjectId", s.name as "subjectName",
    h.teacher_id as "teacherId", t.full_name as "teacherName", h.kind, h.title, h.instructions, h.set_on as "setOn", h.due_on as "dueOn",
    to_char(h.due_time, 'HH24:MI') as "dueTime", h.grading, h.max_score::float8 as "maxScore", h.submission_type as "submissionType",
    h.resources, h.status, h.created_at as "createdAt", h.updated_at as "updatedAt"`;
const HW_FROM = `from homework h join classes c on c.id = h.class_id join levels l on l.id = c.level_id join subjects s on s.id = h.subject_id
  left join staff t on t.id = h.teacher_id`;

/** Base homework select (alias h, classes c, subjects s, staff t, levels l), plus extra columns and joins. */
export const hwSelect = (extraCols = '', extraJoins = '') => `select ${HW_COLS}${extraCols ? `, ${extraCols}` : ''} ${HW_FROM} ${extraJoins}`;

/** Per-homework counts over the active learners of its class. */
export const HW_COUNTS = `
  left join lateral (
    select count(*)::int as learners,
      count(sb.submitted_at)::int as "handedIn",
      count(*) filter (where sb.submitted_at is not null and sb.returned_at is null)::int as "toMark",
      count(sb.returned_at)::int as returned,
      count(*) filter (where sb.is_late)::int as late
    from students x left join homework_submissions sb on sb.homework_id = h.id and sb.student_id = x.id
    where x.class_id = h.class_id and x.status = 'active'
  ) agg on true`;

/** Homework rows with roster counts (learners, handedIn, toMark, returned, late). */
export const HW_WITH_COUNTS = hwSelect('agg.*', HW_COUNTS);

export function withCounts<T extends { dueOn: string; dueTime: string; learners: number; handedIn: number }>(r: T, now = nowKey()) {
  const overdue = now > dueKey(r.dueOn, r.dueTime);
  return { ...r, resources: parseJson(r as any), overdue, missing: overdue ? Math.max(0, r.learners - r.handedIn) : 0 };
}

function parseJson(r: { resources: unknown }) {
  const v = r.resources;
  return typeof v === 'string' ? JSON.parse(v) : (v ?? []);
}
export const parseResources = (v: unknown): { title: string; url: string }[] => (typeof v === 'string' ? JSON.parse(v) : ((v as any) ?? []));
