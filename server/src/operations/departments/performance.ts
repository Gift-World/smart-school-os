import type { Tx } from '../../core/db/client.js';
import { localDate } from '../../core/lib/time.js';
import { round2, type Rubric } from '../assessments/cbe.js';
import { levelSummary, listPeriods, resolvePeriod } from '../assessments/service.js';

/**
 * How classes, teachers, departments and learners are doing, and how far they have moved.
 * Everything is on the school's current scale. "Change" compares this term with the last one; when
 * last term has too few results it compares the later half of this term with the earlier half.
 */
export interface Span {
  from: string;
  to: string;
}
export interface Comparison {
  period: { id: string; name: string };
  now: Span;
  before: Span | null;
  mode: 'terms' | 'halves' | null;
  /** "since Term 2", "since the first half of Term 3" */
  since: string | null;
}

const ENOUGH = 20; // results needed before a whole term is worth comparing with

export async function comparison(tx: Tx): Promise<Comparison> {
  const periods = await listPeriods(tx); // newest first
  const current = await resolvePeriod(tx);
  const n = new Map(
    (await tx.query<{ id: string; n: number }>(`select a.period_id as id, count(r.*)::int as n from assessments a join assessment_results r on r.assessment_id = a.id group by a.period_id`)).rows.map((r) => [r.id, r.n]),
  );
  // Early in a new term there is little to show yet: stay on the last term that has results.
  const at = Math.max(0, periods.findIndex((p) => p.startsOn <= current.startsOn && (n.get(p.id) ?? 0) >= ENOUGH));
  const p = periods[at] && (n.get(periods[at].id) ?? 0) ? periods[at] : current;
  const prev = periods.find((x) => x.startsOn < p.startsOn);
  const base = { period: { id: p.id, name: p.name } };
  const whole = { from: p.startsOn, to: p.endsOn };
  if (prev && (n.get(prev.id) ?? 0) >= ENOUGH) return { ...base, now: whole, before: { from: prev.startsOn, to: prev.endsOn }, mode: 'terms', since: `since ${prev.name}` };
  const mid = (
    await tx.query<{ d: string | null; lo: string | null; hi: string | null }>(
      `select percentile_disc(0.5) within group (order by a.assessed_on)::text as d, min(a.assessed_on)::text as lo, max(a.assessed_on)::text as hi
       from assessment_results r join assessments a on a.id = r.assessment_id where a.period_id = $1 and a.assessed_on <= $2`,
      [p.id, localDate()],
    )
  ).rows[0];
  if (!mid?.d || mid.lo === mid.hi) return { ...base, now: whole, before: null, mode: null, since: null };
  const day = new Date(`${mid.d}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  let before = { from: p.startsOn, to: day.toISOString().slice(0, 10) };
  let from = mid.d;
  if (before.to < mid.lo!) {
    // Most results are from the very first day: that day is "before".
    before = { from: p.startsOn, to: mid.d };
    day.setUTCDate(day.getUTCDate() + 2);
    from = day.toISOString().slice(0, 10);
  }
  return { ...base, now: { from, to: p.endsOn }, before, mode: 'halves', since: `since the first half of ${p.name}` };
}

const POINTS = `(1 + (r.points - 1) * ($1::float8 - 1) / nullif(rb.max_points - 1, 0))`;
/** $1 scale max, $2–$3 now, $4–$5 before */
const spanParams = (rubric: Rubric, c: Comparison) => [rubric.maxPoints, c.now.from, c.now.to, c.before?.from ?? null, c.before?.to ?? null];
const NOW = `a.assessed_on between $2::date and $3::date`;
const BEFORE = `a.assessed_on between $4::date and $5::date`;

export interface PairStat {
  classId: string;
  className: string;
  subjectId: string;
  subject: string;
  teacherId: string | null;
  teacher: string | null;
  now: number | null;
  n: number;
  before: number | null;
  nBefore: number;
  all: number | null;
  nAll: number;
}

/** One row for every class and learning area with results in the comparison window. */
export async function pairStats(tx: Tx, rubric: Rubric, c: Comparison, subjectIds?: string[]): Promise<PairStat[]> {
  return (
    await tx.query<PairStat>(
      `select a.class_id as "classId", c.name as "className", a.subject_id as "subjectId", su.name as subject, cs.teacher_id as "teacherId", t.full_name as teacher,
         avg(${POINTS}) filter (where ${NOW})::float8 as now, count(*) filter (where ${NOW})::int as n,
         avg(${POINTS}) filter (where ${BEFORE})::float8 as before, count(*) filter (where ${BEFORE})::int as "nBefore",
         avg(${POINTS})::float8 as "all", count(*)::int as "nAll"
       from assessment_results r join assessments a on a.id = r.assessment_id join rubrics rb on rb.id = a.rubric_id
       join classes c on c.id = a.class_id join subjects su on su.id = a.subject_id
       left join class_subjects cs on cs.class_id = a.class_id and cs.subject_id = a.subject_id left join staff t on t.id = cs.teacher_id
       where a.assessed_on between coalesce($4::date, $2::date) and $3::date and ($6::uuid[] is null or a.subject_id = any($6))
       group by a.class_id, c.name, a.subject_id, su.name, cs.teacher_id, t.full_name order by su.name, c.name`,
      [...spanParams(rubric, c), subjectIds ?? null],
    )
  ).rows;
}

export interface Score {
  results: number;
  avgPoints: number | null;
  level: string | null;
  levelLabel: string | null;
  band: 'EE' | 'ME' | 'AE' | 'BE' | null;
  change: number | null;
  /** Where they were, for "from 2.4 to 2.9". */
  beforePoints: number | null;
}

/** Combine class/subject rows into one score, weighted by the number of results. */
export function score(rubric: Rubric, rows: PairStat[], least = 1): Score {
  const sum = (v: 'now' | 'before' | 'all', n: 'n' | 'nBefore' | 'nAll') => {
    let s = 0;
    let k = 0;
    for (const r of rows) if (r[v] != null) (s += r[v]! * r[n]), (k += r[n]);
    return { avg: k ? s / k : null, k };
  };
  const now = sum('now', 'n');
  const before = sum('before', 'nBefore');
  // Nothing in the later half yet: show where they stand, without a change.
  const shown = now.avg ?? sum('all', 'nAll').avg;
  const s = shown == null ? null : levelSummary(rubric, shown);
  const fair = now.k >= least && before.k >= least && now.avg != null && before.avg != null;
  return {
    results: sum('all', 'nAll').k,
    avgPoints: s?.avgPoints ?? null,
    level: s?.level ?? null,
    levelLabel: s?.levelLabel ?? null,
    band: (s?.band as Score['band']) ?? null,
    change: fair ? round2(now.avg! - before.avg!) : null,
    beforePoints: fair ? round2(before.avg!) : null,
  };
}

export const groupBy = <T, K>(rows: T[], key: (r: T) => K) => {
  const m = new Map<K, T[]>();
  for (const r of rows) (m.get(key(r)) ?? m.set(key(r), []).get(key(r))!).push(r);
  return m;
};

export interface LearnerStat {
  id: string;
  name: string;
  classId: string | null;
  className: string | null;
  now: number;
  n: number;
  before: number | null;
  nBefore: number;
  weakest: string | null;
}

/** Each active learner's average in the window, optionally in some learning areas only. */
export async function learnerStats(tx: Tx, rubric: Rubric, c: Comparison, subjectIds?: string[]): Promise<LearnerStat[]> {
  return (
    await tx.query<LearnerStat>(
      `with g as (
         select r.student_id, a.subject_id, sum(${POINTS}) filter (where ${NOW}) as s_now, count(*) filter (where ${NOW}) as n_now,
           sum(${POINTS}) filter (where ${BEFORE}) as s_before, count(*) filter (where ${BEFORE}) as n_before
         from assessment_results r join assessments a on a.id = r.assessment_id join rubrics rb on rb.id = a.rubric_id
         where a.assessed_on between coalesce($4::date, $2::date) and $3::date and ($6::uuid[] is null or a.subject_id = any($6)) group by 1, 2),
       l as (
         select g.student_id, sum(s_now) / nullif(sum(n_now), 0) as now, sum(n_now)::int as n, sum(s_before) / nullif(sum(n_before), 0) as before, sum(n_before)::int as n_before,
           (array_agg(su.name order by s_now / nullif(n_now, 0) nulls last))[1] as weakest
         from g join subjects su on su.id = g.subject_id group by g.student_id having sum(n_now) > 0)
       select s.id, s.first_name || ' ' || s.last_name as name, c.id as "classId", c.name as "className",
         l.now::float8 as now, l.n, l.before::float8 as before, l.n_before as "nBefore", l.weakest
       from l join students s on s.id = l.student_id and s.status = 'active' left join classes c on c.id = s.class_id`,
      [...spanParams(rubric, c), subjectIds ?? null],
    )
  ).rows;
}

/** Average per week, for a line on a chart. */
export async function weekly(tx: Tx, rubric: Rubric, c: Comparison, subjectIds?: string[]) {
  return (
    await tx.query<{ date: string; value: number; school: number }>(
      `select date_trunc('week', a.assessed_on)::date::text as date,
         round(avg(${POINTS}) filter (where $4::uuid[] is null or a.subject_id = any($4))::numeric, 2)::float8 as value, round(avg(${POINTS})::numeric, 2)::float8 as school
       from assessment_results r join assessments a on a.id = r.assessment_id join rubrics rb on rb.id = a.rubric_id
       where a.assessed_on between $2::date and $3::date group by 1 having count(*) filter (where $4::uuid[] is null or a.subject_id = any($4)) > 0 order by 1`,
      [rubric.maxPoints, c.before?.from ?? c.now.from, c.now.to, subjectIds ?? null],
    )
  ).rows;
}

export interface MissingMarks {
  assessmentId: string;
  title: string;
  assessedOn: string;
  classId: string;
  className: string;
  subjectId: string;
  subject: string;
  teacherId: string | null;
  teacher: string | null;
  missing: number;
  learners: number;
}

/** Assessments already sat that still have learners without a mark. */
export async function missingMarks(tx: Tx, periodId: string, subjectIds?: string[]): Promise<MissingMarks[]> {
  return (
    await tx.query<MissingMarks>(
      `with due as (select id, title, assessed_on, class_id, subject_id from assessments where period_id = $1 and assessed_on <= $2::date and ($3::uuid[] is null or subject_id = any($3))),
         sizes as (select class_id, count(*)::int as n from students where status = 'active' group by class_id),
         done as (select r.assessment_id, count(*)::int as n from assessment_results r join due on due.id = r.assessment_id join students s on s.id = r.student_id and s.class_id = due.class_id and s.status = 'active' group by 1)
       select a.id as "assessmentId", a.title, a.assessed_on::text as "assessedOn", c.id as "classId", c.name as "className", su.id as "subjectId", su.name as subject,
         cs.teacher_id as "teacherId", t.full_name as teacher, z.n as learners, z.n - coalesce(d.n, 0) as missing
       from due a join sizes z on z.class_id = a.class_id left join done d on d.assessment_id = a.id join classes c on c.id = a.class_id join subjects su on su.id = a.subject_id
       left join class_subjects cs on cs.class_id = a.class_id and cs.subject_id = a.subject_id left join staff t on t.id = cs.teacher_id
       where z.n > coalesce(d.n, 0) order by a.assessed_on, c.name`,
      [periodId, localDate(), subjectIds ?? null],
    )
  ).rows;
}
