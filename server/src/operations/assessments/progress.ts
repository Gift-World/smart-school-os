import type { Tx } from '../../core/db/client.js';
import type { TenantAuth } from '../../core/identity/context.js';
import { rescale, round2 } from './cbe.js';
import { activeRubric, attendanceSummary, isStaffViewer, levelSummary, listPeriods, type LearnerRow } from './service.js';

type Trend = 'up' | 'down' | 'steady' | null;

/**
 * How one learner has done over time: overall, per learning area and per term, on the school's
 * current scale. The class average is for staff only: families see their own child, not a ranking.
 */
export async function learnerProgress(tx: Tx, auth: TenantAuth, learner: LearnerRow, scope: 'all' | string[] = 'all') {
  const rubric = await activeRubric(tx, auth.institutionId);
  const staff = isStaffViewer(auth);
  const rows = (
    await tx.query<any>(
      `select a.id, a.assessed_on::text as date, a.title, a.kind, a.period_id as "periodId", a.subject_id as "subjectId", su.name as subject, r.points, rb.max_points as "maxPoints",
         r.level_code as level, r.score::float8 as score, a.max_score::float8 as "maxScore",
         (select avg(x.points)::float8 from assessment_results x where x.assessment_id = a.id) as "classPoints"
       from assessment_results r join assessments a on a.id = r.assessment_id join rubrics rb on rb.id = a.rubric_id join subjects su on su.id = a.subject_id
       where r.student_id = $1 and ($2::uuid[] is null or a.subject_id = any($2)) order by a.assessed_on, a.created_at`,
      [learner.id, scope === 'all' ? null : scope],
    )
  ).rows.map((r) => ({ ...r, value: rescale(r.points, r.maxPoints, rubric.maxPoints), classValue: r.classPoints == null ? null : rescale(r.classPoints, r.maxPoints, rubric.maxPoints) }));

  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  // Later half against earlier half; small wobbles and fewer than four results say nothing.
  const trendOf = (xs: number[]): Trend => {
    if (xs.length < 4) return null;
    const half = Math.floor(xs.length / 2);
    const d = avg(xs.slice(-half))! - avg(xs.slice(0, half))!;
    const step = rubric.maxPoints / 16;
    return d >= step ? 'up' : d <= -step ? 'down' : 'steady';
  };

  // One point per week for a short history, one per month for a long one.
  const span = rows.length ? (Date.parse(rows.at(-1).date) - Date.parse(rows[0].date)) / 86_400_000 : 0;
  const bucket = (d: string) => {
    if (span > 150) return d.slice(0, 7) + '-01';
    const t = new Date(d + 'T00:00:00Z');
    t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
    return t.toISOString().slice(0, 10);
  };
  const line = new Map<string, { own: number[]; cls: number[] }>();
  for (const r of rows) {
    const b = line.get(bucket(r.date)) ?? { own: [], cls: [] };
    b.own.push(r.value);
    if (r.classValue != null) b.cls.push(r.classValue);
    line.set(bucket(r.date), b);
  }

  const subjects = [...new Set(rows.map((r) => r.subjectId as string))].map((id) => {
    const mine = rows.filter((r) => r.subjectId === id);
    const values = mine.map((r) => r.value as number);
    return {
      id,
      name: mine[0].subject as string,
      ...levelSummary(rubric, avg(values.slice(-3))!), // where they are now: the last three results
      trend: trendOf(values),
      results: mine.map((r) => ({ id: r.id, date: r.date, title: r.title, kind: r.kind, value: round2(r.value), level: r.level, score: r.score, maxScore: r.maxScore })),
    };
  });
  subjects.sort((a, b) => b.avgPoints - a.avgPoints || a.name.localeCompare(b.name));

  const terms = [];
  for (const p of (await listPeriods(tx)).reverse()) {
    const v = rows.filter((r) => r.periodId === p.id).map((r) => r.value as number);
    const att = await attendanceSummary(tx, learner.id, p);
    if (v.length || att.total) terms.push({ id: p.id, name: p.name, isCurrent: p.isCurrent, results: v.length, attendance: att.rate, ...(v.length ? levelSummary(rubric, avg(v)!) : { avgPoints: null, level: null, levelLabel: null, band: null }) });
  }

  return {
    learner: { id: learner.id, firstName: learner.firstName, lastName: learner.lastName },
    scale: { max: rubric.maxPoints, levels: rubric.levels.map((l) => ({ code: l.code, label: l.label, points: l.points, band: l.band })) },
    results: rows.length,
    limited: scope !== 'all',
    trend: trendOf(rows.map((r) => r.value)),
    every: span > 150 ? 'month' : 'week',
    line: [...line].map(([date, b]) => ({ date, value: round2(avg(b.own)!), ...(staff && b.cls.length ? { classAvg: round2(avg(b.cls)!) } : {}) })),
    subjects,
    terms,
  };
}
