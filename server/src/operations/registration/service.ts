import { createHash } from 'node:crypto';
import type { Tx } from '../../core/db/client.js';
import { can, type TenantAuth } from '../../core/identity/context.js';
import { HttpError } from '../../core/lib/http.js';
import { defaultScaleFor, finalMark, gpa, gradeFor, passMarkOf, standingFor, STANDING_LABEL, type GradeBand, type Standing } from './grading.js';

export const TERTIARY = ['university', 'tvet', 'college'];

export interface RegSettings {
  catWeight: number;
  examWeight: number;
  minCredits: number;
  maxCredits: number;
  probationBelow: number;
  gradeScale: GradeBand[];
  /** Highest final mark a passed supplementary earns; null = the pass mark. */
  supCap: number | null;
  /** Lowest passing final mark (derived from the grade scale). */
  passMark: number;
}

export async function institutionType(tx: Tx, institutionId: string): Promise<string> {
  return (await tx.query<{ t: string }>(`select institution_type as t from institutions where id = $1`, [institutionId])).rows[0]?.t ?? 'comprehensive';
}

/** Higher education only: schools get a 404 for every registration endpoint. */
export async function requireTertiary(tx: Tx, auth: TenantAuth) {
  const t = await institutionType(tx, auth.institutionId);
  if (!TERTIARY.includes(t)) throw new HttpError(404, 'Unit registration is only available for universities, colleges and TVET institutions');
  return t;
}

export async function settingsFor(tx: Tx, institutionId: string, type: string): Promise<RegSettings> {
  const r = (
    await tx.query<any>(
      `select cat_weight::float8 as "catWeight", exam_weight::float8 as "examWeight", min_credits::float8 as "minCredits", max_credits::float8 as "maxCredits",
         probation_below::float8 as "probationBelow", grade_scale as "gradeScale", sup_cap::float8 as "supCap" from registration_settings where institution_id = $1`,
      [institutionId],
    )
  ).rows[0];
  const s = r ?? { catWeight: 30, examWeight: 70, minCredits: type === 'university' ? 12 : 10, maxCredits: type === 'university' ? 24 : 30, probationBelow: 2, gradeScale: defaultScaleFor(type), supCap: null };
  return { ...s, supCap: s.supCap ?? null, passMark: passMarkOf(s.gradeScale) };
}

export async function currentPeriod(tx: Tx) {
  return (await tx.query<{ id: string; name: string; kind: string; startsOn: string; endsOn: string }>(`select id, name, kind, starts_on::text as "startsOn", ends_on::text as "endsOn" from academic_periods where is_current limit 1`)).rows[0] ?? null;
}

export async function windowFor(tx: Tx, periodId: string, today: string) {
  const w = (await tx.query<{ opensOn: string; closesOn: string }>(`select opens_on::text as "opensOn", closes_on::text as "closesOn" from registration_windows where period_id = $1`, [periodId])).rows[0];
  if (!w) return { opensOn: null, closesOn: null, state: 'not_set' as const };
  return { ...w, state: today < w.opensOn ? ('upcoming' as const) : today > w.closesOn ? ('closed' as const) : ('open' as const) };
}

/** The student if the caller may see their registration and results (registrar/leaders, the student, their sponsor). */
export async function visibleStudent(tx: Tx, auth: TenantAuth, studentId: string) {
  const s = (
    await tx.query<any>(
      `select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", s.gender, s.date_of_birth::text as "dateOfBirth", s.admitted_on::text as "admittedOn",
         s.status, s.user_id as "userId", s.class_id as "classId", c.name as "className", c.stream as programme, l.name as "levelName"
       from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id where s.id = $1`,
      [studentId],
    )
  ).rows[0];
  if (!s) return null;
  if (can(auth, 'registration.manage')) return s;
  if (can(auth, 'self.view') && s.userId === auth.user.id) return s;
  if (can(auth, 'children.view')) {
    const own = await tx.query(`select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id]);
    if (own.rows.length) return s;
  }
  return null;
}

export interface UnitRow {
  registrationId: string;
  offeringId: string;
  periodId: string;
  periodName: string;
  periodStart: string;
  periodEnd: string;
  yearName: string;
  subjectId: string;
  code: string | null;
  name: string;
  credits: number;
  lecturer: string | null;
  status: string;
  override: boolean;
  cat: number | null;
  exam: number | null;
  final: number | null;
  grade: string | null;
  points: number | null;
  published: boolean;
  pass: boolean | null;
  /** Set when a published supplementary pass replaced the original grade. */
  supplementary?: { mark: number; sitOn: string } | null;
}

/** All of a student's registrations (pending/approved), grouped by period with GPA, plus CGPA and standing. */
export async function academicRecord(tx: Tx, studentId: string, settings: RegSettings, opts: { publishedOnly?: boolean } = {}) {
  const rows = (
    await tx.query<any>(
      `select r.id as "registrationId", o.id as "offeringId", p.id as "periodId", p.name as "periodName", p.starts_on::text as "periodStart", p.ends_on::text as "periodEnd",
         y.name as "yearName", sub.id as "subjectId", sub.code, sub.name, o.credit_hours::float8 as credits, st.full_name as lecturer, r.status, r.override,
         r.cat_mark::float8 as cat, r.exam_mark::float8 as exam, r.final_mark::float8 as final, r.grade, r.grade_points::float8 as points, o.results_published as published
       from unit_registrations r join unit_offerings o on o.id = r.offering_id join academic_periods p on p.id = o.period_id join academic_years y on y.id = p.academic_year_id
       join subjects sub on sub.id = o.subject_id left join staff st on st.id = o.lecturer_id
       where r.student_id = $1 and r.status in ('pending','approved') order by p.starts_on, sub.code nulls last, sub.name`,
      [studentId],
    )
  ).rows as UnitRow[];
  const passOf = new Map(settings.gradeScale.map((g) => [g.letter, g.pass]));
  // Published supplementary passes replace the failed attempt's grade (with the capped mark).
  const sups = new Map(
    (
      await tx.query<{ registrationId: string; mark: number; final: number; grade: string; points: number; sitOn: string }>(
        `select e.registration_id as "registrationId", e.mark::float8 as mark, e.final_mark::float8 as final, e.grade, e.grade_points::float8 as points, ss.sits_on::text as "sitOn"
         from supplementary_entries e join supplementary_sittings ss on ss.id = e.sitting_id
         where e.student_id = $1 and ss.results_published and e.final_mark is not null and not e.absent order by ss.sits_on`,
        [studentId],
      )
    ).rows.map((x) => [x.registrationId, x]),
  );
  for (const u of rows) {
    if (opts.publishedOnly && !u.published) {
      u.final = null; u.grade = null; u.points = null; u.exam = null;
    }
    u.pass = u.grade ? (passOf.get(u.grade) ?? (u.points ?? 0) > 0) : null;
    const sup = u.published && u.pass === false ? sups.get(u.registrationId) : undefined;
    if (sup && passOf.get(sup.grade)) {
      u.final = sup.final; u.grade = sup.grade; u.points = sup.points; u.pass = true;
      u.supplementary = { mark: sup.mark, sitOn: sup.sitOn };
    }
  }
  const periods: { periodId: string; name: string; yearName: string; startsOn: string; endsOn: string; units: UnitRow[]; gpa: number | null; credits: number; registeredCredits: number }[] = [];
  for (const u of rows) {
    let p = periods.find((x) => x.periodId === u.periodId);
    if (!p) periods.push((p = { periodId: u.periodId, name: u.periodName, yearName: u.yearName, startsOn: u.periodStart, endsOn: u.periodEnd, units: [], gpa: null, credits: 0, registeredCredits: 0 }));
    p.units.push(u);
  }
  const graded = (us: UnitRow[]) => us.filter((u) => u.published && u.status === 'approved' && u.points !== null).map((u) => ({ credits: u.credits, points: u.points }));
  for (const p of periods) {
    const g = gpa(graded(p.units));
    p.gpa = g.gpa;
    p.credits = g.credits;
    p.registeredCredits = p.units.reduce((s, u) => s + u.credits, 0);
  }
  const all = gpa(graded(rows));
  // A failed unit stays on the supplementary/retake list until a later attempt passes.
  const failed = new Map<string, UnitRow>();
  for (const u of rows.filter((x) => x.published && x.pass !== null)) {
    if (u.pass) failed.delete(u.subjectId);
    else failed.set(u.subjectId, u);
  }
  const standing: Standing = standingFor(all.gpa, failed.size, settings.probationBelow);
  return { periods, cgpa: all.gpa, creditsEarned: rows.filter((u) => u.published && u.pass).reduce((s, u) => s + u.credits, 0), creditsAttempted: all.credits, standing, standingLabel: STANDING_LABEL[standing], failed: [...failed.values()] };
}

/** Recompute final mark and grade for registrations of an offering from their CAT and exam marks. */
export async function regrade(tx: Tx, offeringId: string, settings: RegSettings) {
  const regs = (await tx.query<{ id: string; cat: number | null; exam: number | null }>(`select id, cat_mark::float8 as cat, exam_mark::float8 as exam from unit_registrations where offering_id = $1`, [offeringId])).rows;
  for (const r of regs) {
    const f = finalMark(r.cat, r.exam, settings.catWeight, settings.examWeight);
    const g = gradeFor(f, settings.gradeScale);
    await tx.query(`update unit_registrations set final_mark = $2, grade = $3, grade_points = $4 where id = $1`, [r.id, f, g?.letter ?? null, g?.points ?? null]);
  }
}

/**
 * CAT and exam percentages from recorded assessment results for the offering's cohort, unit and period:
 * CATs = written tests, projects and formative work with a max score; exam = summative assessments.
 */
export async function marksFromAssessments(tx: Tx, o: { classId: string | null; subjectId: string; periodId: string }) {
  if (!o.classId) return new Map<string, { cat: number | null; exam: number | null }>();
  const rows = (
    await tx.query<{ student_id: string; kind: string; score: number; max: number }>(
      `select ar.student_id, a.kind, ar.score::float8 as score, a.max_score::float8 as max from assessment_results ar join assessments a on a.id = ar.assessment_id
       where a.class_id = $1 and a.subject_id = $2 and a.period_id = $3 and a.max_score is not null and ar.score is not null`,
      [o.classId, o.subjectId, o.periodId],
    )
  ).rows;
  const acc = new Map<string, { cs: number; cm: number; es: number; em: number }>();
  for (const r of rows) {
    const a = acc.get(r.student_id) ?? { cs: 0, cm: 0, es: 0, em: 0 };
    if (r.kind === 'summative') { a.es += r.score; a.em += r.max; } else { a.cs += r.score; a.cm += r.max; }
    acc.set(r.student_id, a);
  }
  const out = new Map<string, { cat: number | null; exam: number | null }>();
  for (const [sid, a] of acc) out.set(sid, { cat: a.cm ? Math.round((1000 * a.cs) / a.cm) / 10 : null, exam: a.em ? Math.round((1000 * a.es) / a.em) / 10 : null });
  return out;
}

/** Short, stable verification code for a transcript (changes when the results change). */
export function verificationCode(institutionId: string, studentId: string, fingerprint: string) {
  const h = createHash('sha256').update(`${institutionId}:${studentId}:${fingerprint}`).digest('hex').toUpperCase();
  return `${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}`;
}
