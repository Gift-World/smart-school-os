import type { Tx } from '../../core/db/client.js';
import { can, myStaffId, type TenantAuth } from '../../core/identity/context.js';
import { HttpError } from '../../core/lib/http.js';
import { subjectsILead } from '../departments/service.js';
import { RUBRIC_PRESETS, SUGGESTED_STRANDS, draftRemarks, levelForAverage, rescale, round2, type Band, type Rubric, type RubricLevel } from './cbe.js';

// ───── Setup (lazy, idempotent: new institutions get the default rubric on first use)
export async function insertDefaultRubrics(tx: Tx, institutionId: string) {
  for (const [scale, p] of Object.entries(RUBRIC_PRESETS))
    await tx.query(
      `insert into rubrics (institution_id, name, scale, levels, max_points, is_active) values ($1,$2,$3,$4::jsonb,$5,$6) on conflict (institution_id, scale) do nothing`,
      [institutionId, p.name, scale, JSON.stringify(p.levels), p.levels.length, scale === 'cbe4'],
    );
}

const toRubric = (r: any): Rubric => ({ id: r.id, name: r.name, scale: r.scale, levels: [...r.levels].sort((a: RubricLevel, b: RubricLevel) => b.points - a.points), maxPoints: r.max_points });

export async function activeRubric(tx: Tx, institutionId: string): Promise<Rubric> {
  let r = (await tx.query<any>(`select id, name, scale, levels, max_points from rubrics where institution_id = $1 and is_active limit 1`, [institutionId])).rows[0];
  if (!r) {
    await insertDefaultRubrics(tx, institutionId);
    r = (await tx.query<any>(`select id, name, scale, levels, max_points from rubrics where institution_id = $1 and is_active limit 1`, [institutionId])).rows[0];
    if (!r) {
      await tx.query(`update rubrics set is_active = true where institution_id = $1 and scale = 'cbe4'`, [institutionId]);
      r = (await tx.query<any>(`select id, name, scale, levels, max_points from rubrics where institution_id = $1 and is_active limit 1`, [institutionId])).rows[0];
    }
  }
  return toRubric(r);
}

export async function allRubrics(tx: Tx): Promise<(Rubric & { isActive: boolean })[]> {
  return (await tx.query<any>(`select id, name, scale, levels, max_points, is_active from rubrics order by max_points`)).rows.map((r) => ({ ...toRubric(r), isActive: r.is_active }));
}

export async function rubricById(tx: Tx, id: string): Promise<Rubric> {
  const r = (await tx.query<any>(`select id, name, scale, levels, max_points from rubrics where id = $1`, [id])).rows[0];
  if (!r) throw new HttpError(404, 'Rubric not found');
  return toRubric(r);
}

/** Load suggested strands for learning areas that have none yet. */
export async function insertSuggestedStrands(tx: Tx, institutionId: string, onlySubjectIds?: string[]) {
  const subs = (await tx.query<{ id: string; name: string }>(`select s.id, s.name from subjects s where s.institution_id = $1 and not exists (select 1 from strands t where t.subject_id = s.id)`, [institutionId])).rows;
  let n = 0;
  for (const s of subs) {
    if (onlySubjectIds && !onlySubjectIds.includes(s.id)) continue;
    const defs = SUGGESTED_STRANDS[s.name];
    if (!defs) continue;
    for (const [i, [strand, subStrands]] of defs.entries()) {
      const id = (await tx.query<{ id: string }>(`insert into strands (institution_id, subject_id, name, sort_order) values ($1,$2,$3,$4) returning id`, [institutionId, s.id, strand, i])).rows[0].id;
      n++;
      for (const [j, ss] of subStrands.entries()) await tx.query(`insert into strands (institution_id, subject_id, parent_id, name, sort_order) values ($1,$2,$3,$4,$5)`, [institutionId, s.id, id, ss, j]);
    }
  }
  return n;
}

export async function ensureStrands(tx: Tx, institutionId: string) {
  if (!(await tx.query(`select 1 from strands limit 1`)).rows.length) await insertSuggestedStrands(tx, institutionId);
}

// ───── Periods
export interface Period { id: string; name: string; startsOn: string; endsOn: string; isCurrent: boolean }
export async function resolvePeriod(tx: Tx, periodId?: string): Promise<Period> {
  const p = (
    await tx.query<Period>(
      `select id, name, starts_on as "startsOn", ends_on as "endsOn", is_current as "isCurrent" from academic_periods
       where ${periodId ? 'id = $1' : 'is_current'} order by starts_on desc limit 1`,
      periodId ? [periodId] : [],
    )
  ).rows[0];
  if (!p) throw new HttpError(periodId ? 404 : 422, periodId ? 'Term not found' : 'Set up the current term first (Setup → Academic structure)');
  return p;
}

export async function listPeriods(tx: Tx) {
  return (await tx.query<Period>(`select id, name, starts_on as "startsOn", ends_on as "endsOn", is_current as "isCurrent" from academic_periods order by starts_on desc limit 12`)).rows;
}

// ───── Access
/** Staff who see every class: managers, and report viewers who don't record (e.g. registrar). */
export function seesAllClasses(auth: TenantAuth) {
  return can(auth, 'assessments.manage') || (can(auth, 'reports.view') && !can(auth, 'assessments.record'));
}

export function isStaffViewer(auth: TenantAuth) {
  return can(auth, 'assessments.manage', 'assessments.record', 'reports.view');
}

/** SQL scope over class_subjects `cs` joined with classes `c`; $SID placeholder → staff id. */
export async function pairScope(tx: Tx, auth: TenantAuth): Promise<{ where: string; staffId: string | null }> {
  // $SID is always referenced (with a cast) so Postgres can type the parameter.
  if (seesAllClasses(auth)) return { where: '(true or $SID::uuid is null)', staffId: await myStaffId(tx, auth) };
  const staffId = await myStaffId(tx, auth);
  if (!staffId || !can(auth, 'assessments.record')) return { where: '(false and $SID::uuid is null)', staffId: null };
  // Heads of department also see their learning areas in every class. The ids come from our own query, never from input.
  const led = await subjectsILead(tx, auth);
  return { where: `(cs.teacher_id = $SID or c.class_teacher_id = $SID${led.length ? ` or cs.subject_id in (${led.map((id) => `'${id}'`).join(',')})` : ''})`, staffId };
}

export async function canRecord(tx: Tx, auth: TenantAuth, classId: string, subjectId: string) {
  if (can(auth, 'assessments.manage')) return true;
  if (!can(auth, 'assessments.record')) return false;
  const sid = await myStaffId(tx, auth);
  if (!sid) return false;
  return (
    await tx.query(
      `select 1 from classes c where c.id = $1 and (c.class_teacher_id = $3 or exists (select 1 from class_subjects cs where cs.class_id = c.id and cs.subject_id = $2 and cs.teacher_id = $3))`,
      [classId, subjectId, sid],
    )
  ).rows.length > 0;
}

export async function canSeeClass(tx: Tx, auth: TenantAuth, classId: string) {
  if (seesAllClasses(auth)) return true;
  if (!can(auth, 'assessments.record')) return false;
  const sid = await myStaffId(tx, auth);
  if (!sid) return false;
  const led = await subjectsILead(tx, auth);
  return (
    await tx.query(
      `select 1 from classes c where c.id = $1 and (c.class_teacher_id = $2 or exists (select 1 from class_subjects cs where cs.class_id = c.id and (cs.teacher_id = $2 or cs.subject_id = any($3::uuid[]))))`,
      [classId, sid, led],
    )
  ).rows.length > 0;
}

/**
 * Which of a class's results the caller may read: all of them (leaders, report viewers, the class
 * teacher), or only the learning areas they teach there or lead as head of department.
 */
export async function classResultsScope(tx: Tx, auth: TenantAuth, classId: string | null): Promise<'all' | string[]> {
  if (seesAllClasses(auth)) return 'all';
  const sid = await myStaffId(tx, auth);
  if (!sid || !classId) return [];
  if ((await tx.query(`select 1 from classes where id = $1 and class_teacher_id = $2`, [classId, sid])).rows.length) return 'all';
  const led = await subjectsILead(tx, auth);
  return (await tx.query<{ id: string }>(`select subject_id as id from class_subjects where class_id = $1 and (teacher_id = $2 or subject_id = any($3::uuid[]))`, [classId, sid, led])).rows.map((r) => r.id);
}

/** The same for one learner; their family and the learner always read everything. */
export async function resultsScope(tx: Tx, auth: TenantAuth, learner: LearnerRow): Promise<'all' | string[]> {
  if (isStaffViewer(auth)) {
    const s = await classResultsScope(tx, auth, learner.classId);
    if (s === 'all') return s;
    if (can(auth, 'children.view') && (await tx.query(`select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [learner.id, auth.user.id])).rows.length) return 'all';
    return s;
  }
  return 'all';
}

/** A report card cut down to the learning areas the reader may see. */
export function limitCard<T extends { areas: { subjectId: string }[]; overall: unknown; meanScorePct: unknown }>(card: T, scope: 'all' | string[]): T & { limited: boolean } {
  if (scope === 'all') return { ...card, limited: false };
  return { ...card, areas: card.areas.filter((a) => scope.includes(a.subjectId)), overall: null, meanScorePct: null, limited: true };
}

export interface LearnerRow { id: string; firstName: string; lastName: string; gender: string | null; admissionNo: string; upi: string | null; classId: string | null; className: string | null; levelName: string | null; classTeacherId: string | null }

/** The learner if the caller may see their assessment records (staff scope, guardian, or self). */
export async function visibleLearner(tx: Tx, auth: TenantAuth, studentId: string): Promise<LearnerRow | null> {
  const s = (
    await tx.query<LearnerRow>(
      `select s.id, s.first_name as "firstName", s.last_name as "lastName", s.gender, s.admission_no as "admissionNo", s.upi,
         s.class_id as "classId", c.name as "className", l.name as "levelName", c.class_teacher_id as "classTeacherId"
       from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id where s.id = $1`,
      [studentId],
    )
  ).rows[0];
  if (!s) return null;
  if (isStaffViewer(auth)) {
    if (seesAllClasses(auth)) return s;
    if (s.classId && (await canSeeClass(tx, auth, s.classId))) return s;
  }
  if (can(auth, 'children.view')) {
    const own = await tx.query(`select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id]);
    if (own.rows.length) return s;
  }
  if (can(auth, 'self.view')) {
    const me = await tx.query(`select 1 from students where id = $1 and user_id = $2`, [studentId, auth.user.id]);
    if (me.rows.length) return s;
  }
  return null;
}

export const gradeOf = (levelName: string | null) => {
  const m = /(\d+)/.exec(levelName ?? '');
  return m ? Number(m[1]) : null;
};

// ───── Aggregation
export interface AreaAgg { sum: number; n: number; strands: Map<string, { name: string; sum: number; n: number }> }

/** Term results for learners, rescaled to the active rubric: student → subject → aggregate. */
export async function termAggregates(tx: Tx, periodId: string, studentIds: string[], rubric: Rubric) {
  const out = new Map<string, Map<string, AreaAgg>>();
  if (!studentIds.length) return out;
  const rows = (
    await tx.query<{ student_id: string; subject_id: string; strand: string | null; points: number; max_points: number }>(
      `select r.student_id, a.subject_id, st.name as strand, r.points, rb.max_points
       from assessment_results r join assessments a on a.id = r.assessment_id join rubrics rb on rb.id = a.rubric_id
       left join strands st on st.id = a.strand_id
       where a.period_id = $1 and r.student_id = any($2::uuid[])`,
      [periodId, studentIds],
    )
  ).rows;
  for (const r of rows) {
    const p = rescale(r.points, r.max_points, rubric.maxPoints);
    let bySub = out.get(r.student_id);
    if (!bySub) out.set(r.student_id, (bySub = new Map()));
    let a = bySub.get(r.subject_id);
    if (!a) bySub.set(r.subject_id, (a = { sum: 0, n: 0, strands: new Map() }));
    a.sum += p;
    a.n++;
    const key = r.strand ?? 'General';
    const s = a.strands.get(key) ?? { name: key, sum: 0, n: 0 };
    s.sum += p;
    s.n++;
    a.strands.set(key, s);
  }
  return out;
}

export function levelSummary(rubric: Rubric, avg: number) {
  const l = levelForAverage(rubric, avg);
  return { avgPoints: round2(avg), level: l.code, levelLabel: l.label, band: l.band as Band };
}

// ───── Report card
export async function attendanceSummary(tx: Tx, studentId: string, period: Period) {
  const a = (
    await tx.query<{ present: number; late: number; absent: number; excused: number; total: number }>(
      `select count(*) filter (where status = 'present')::int as present, count(*) filter (where status = 'late')::int as late,
         count(*) filter (where status = 'absent')::int as absent, count(*) filter (where status = 'excused')::int as excused, count(*)::int as total
       from attendance_records where student_id = $1 and date between $2 and $3`,
      [studentId, period.startsOn, period.endsOn],
    )
  ).rows[0];
  return { ...a, rate: a.total ? Math.round((100 * (a.present + a.late)) / a.total) : null };
}

function areaComment(first: string, agg: { strands: { name: string; avgPoints: number; band: Band }[] }) {
  const s = [...agg.strands].sort((a, b) => b.avgPoints - a.avgPoints);
  if (!s.length) return '';
  const best = s[0];
  const low = s.at(-1)!;
  if (s.length === 1 || best.avgPoints - low.avgPoints < 0.5)
    return best.band === 'EE' ? `${first} is excelling across this learning area.` : best.band === 'ME' ? `${first} is meeting expectations across this learning area.` : `${first} needs more support across this learning area.`;
  return `${best.band === 'EE' ? 'Excellent' : best.band === 'ME' ? 'Confident' : 'Developing'} in ${best.name}; ${low.band === 'AE' || low.band === 'BE' ? 'needs more practice' : 'can grow further'} in ${low.name}.`;
}

export async function buildReportCard(tx: Tx, auth: TenantAuth, learner: LearnerRow, periodId?: string) {
  const period = await resolvePeriod(tx, periodId);
  const rubric = await activeRubric(tx, auth.institutionId);
  const inst = (await tx.query<any>(`select name, motto, logo_url as "logoUrl", phone, email, region, primary_color as "primaryColor" from institutions where id = $1`, [auth.institutionId])).rows[0];
  const agg = (await termAggregates(tx, period.id, [learner.id], rubric)).get(learner.id) ?? new Map<string, AreaAgg>();
  const classAreas = learner.classId
    ? (await tx.query<{ id: string; name: string; teacher: string | null }>(
        `select s.id, s.name, t.full_name as teacher from class_subjects cs join subjects s on s.id = cs.subject_id left join staff t on t.id = cs.teacher_id where cs.class_id = $1 order by s.name`,
        [learner.classId],
      )).rows
    : [];
  const extra = [...agg.keys()].filter((id) => !classAreas.some((a) => a.id === id));
  if (extra.length) classAreas.push(...(await tx.query<{ id: string; name: string; teacher: string | null }>(`select id, name, null as teacher from subjects where id = any($1::uuid[])`, [extra])).rows);
  const saved = (await tx.query<any>(`select class_teacher_remark, principal_remark, area_comments, updated_at from report_remarks where student_id = $1 and period_id = $2`, [learner.id, period.id])).rows[0];
  const areaComments: Record<string, string> = saved?.area_comments ?? {};
  // Score-based schools: average percentage on marked written tests, per learning area.
  const scores = (
    await tx.query<{ subject_id: string; pct: number; n: number }>(
      `select a.subject_id, avg(100.0 * r.score / a.max_score)::float8 as pct, count(*)::int as n
       from assessment_results r join assessments a on a.id = r.assessment_id
       where r.student_id = $1 and a.period_id = $2 and r.score is not null and a.max_score > 0 group by a.subject_id`,
      [learner.id, period.id],
    )
  ).rows;
  const portfolio = (await tx.query<{ subject_id: string; n: number }>(`select subject_id, count(*)::int as n from portfolio_items where student_id = $1 and (period_id = $2 or (period_id is null and evidence_date between $3 and $4)) group by subject_id`, [learner.id, period.id, period.startsOn, period.endsOn])).rows;

  const areas = classAreas.map((a) => {
    const g = agg.get(a.id);
    const strands = g ? [...g.strands.values()].map((s) => ({ name: s.name, assessments: s.n, ...levelSummary(rubric, s.sum / s.n) })).sort((x, y) => x.name.localeCompare(y.name)) : [];
    const overall = g ? levelSummary(rubric, g.sum / g.n) : null;
    return {
      subjectId: a.id,
      name: a.name,
      teacherName: a.teacher,
      assessments: g?.n ?? 0,
      overall,
      strands,
      portfolioItems: portfolio.find((p) => p.subject_id === a.id)?.n ?? 0,
      scorePct: (() => {
        const sc = scores.find((x) => x.subject_id === a.id);
        return sc ? Math.round(sc.pct * 10) / 10 : null;
      })(),
      comment: areaComments[a.id] ?? (overall ? areaComment(learner.firstName, { strands }) : ''),
      commentIsDraft: areaComments[a.id] == null,
    };
  });
  const assessed = areas.filter((a) => a.overall);
  const scored = areas.filter((a) => a.scorePct != null);
  const meanScorePct = scored.length ? Math.round((10 * scored.reduce((s, a) => s + a.scorePct!, 0)) / scored.length) / 10 : null;
  const overall = assessed.length ? levelSummary(rubric, assessed.reduce((s, a) => s + a.overall!.avgPoints, 0) / assessed.length) : null;
  const attendance = await attendanceSummary(tx, learner.id, period);
  const grade = gradeOf(learner.levelName);
  const draft = draftRemarks({
    firstName: learner.firstName,
    gender: learner.gender,
    grade,
    attendanceRate: attendance.rate,
    // Bands on the 4-level equivalent so the drafter's wording is scale-independent.
    areas: assessed.map((a) => ({ name: a.name, avg: rescale(a.overall!.avgPoints, rubric.maxPoints, 4), band: a.overall!.band })),
  });

  // What the caller may edit.
  const staffId = isStaffViewer(auth) ? await myStaffId(tx, auth) : null;
  const manage = can(auth, 'assessments.manage');
  const isClassTeacher = !!staffId && learner.classTeacherId === staffId;
  let editableAreas: string[] = [];
  if (manage || isClassTeacher) editableAreas = areas.map((a) => a.subjectId);
  else if (staffId && can(auth, 'assessments.record') && learner.classId)
    editableAreas = (await tx.query<{ subject_id: string }>(`select subject_id from class_subjects where class_id = $1 and teacher_id = $2`, [learner.classId, staffId])).rows.map((r) => r.subject_id);

  return {
    school: inst,
    learner: { id: learner.id, firstName: learner.firstName, lastName: learner.lastName, gender: learner.gender, admissionNo: learner.admissionNo, upi: learner.upi, className: learner.className, levelName: learner.levelName, grade },
    period,
    rubric: { name: rubric.name, scale: rubric.scale, maxPoints: rubric.maxPoints, levels: rubric.levels },
    overall,
    meanScorePct,
    /** Every learning area of the class has at least one result this term. */
    complete: areas.length > 0 && areas.every((a) => a.overall),
    areas,
    attendance,
    remarks: {
      classTeacher: saved?.class_teacher_remark ?? draft.classTeacher,
      classTeacherIsDraft: saved?.class_teacher_remark == null,
      principal: saved?.principal_remark ?? draft.principal,
      principalIsDraft: saved?.principal_remark == null,
      updatedAt: saved?.updated_at ?? null,
    },
    canEdit: { classTeacher: manage || isClassTeacher, principal: manage, areas: editableAreas },
  };
}

// ───── CSV
export function csvCell(v: unknown) {
  const s = v == null ? '' : String(v);
  // Neutralise spreadsheet formula injection and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
