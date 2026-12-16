import { Hono } from 'hono';
import { z } from 'zod';
import { audit, can, requireTenant, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import type { Tx } from '../../core/db/client.js';
import { body, forbidden, HttpError, notFound, zUuid } from '../../core/lib/http.js';
import { photoColumnReady, photoUrl } from '../../core/identity/photo.js';
import { round2, type Rubric } from '../assessments/cbe.js';
import { activeRubric, levelSummary } from '../assessments/service.js';
import { departmentsReady } from './service.js';
import { comparison, groupBy, learnerStats, missingMarks, pairStats, score, type PairStat } from './performance.js';

/**
 * Recognition: teachers, classes, departments and learners who stand out.
 * Suggestions rank by how far people have moved, so a teacher with a weaker class can win too, and
 * only school leaders see them. Nothing is shown to anyone until a leader chooses to share it.
 */
export const recognitionRoutes = new Hono<Env>();

type Kind = 'teacher' | 'class' | 'department' | 'learner';
export interface Suggestion {
  kind: Kind;
  id: string;
  name: string;
  detail: string | null;
  basis: 'improved' | 'results';
  title: string;
  reason: string;
  change: number | null;
  avgPoints: number | null;
  level: string | null;
  results: number;
}

const leads = (auth: TenantAuth) => can(auth, 'assessments.manage') && auth.modules.has('cbe');
const TARGET: Record<Kind, { column: string; table: string }> = {
  teacher: { column: 'staff_id', table: 'staff' },
  class: { column: 'class_id', table: 'classes' },
  department: { column: 'department_id', table: 'departments' },
  learner: { column: 'student_id', table: 'students' },
};

/** "from Approaching to Meeting expectation", or "from 2.4 to 2.8 out of 4" when the level is the same. */
function moved(rubric: Rubric, before: number, now: number) {
  const a = levelSummary(rubric, before);
  const b = levelSummary(rubric, now);
  return a.level === b.level ? `from ${round2(before)} to ${round2(now)} out of ${rubric.maxPoints}` : `from ${a.levelLabel} to ${b.levelLabel}`;
}

async function suggest(tx: Tx, auth: TenantAuth) {
  const rubric = await activeRubric(tx, auth.institutionId);
  const cmp = await comparison(tx);
  const rows = await pairStats(tx, rubric, cmp);
  const since = cmp.since ?? '';
  const step = rubric.maxPoints / 20; // smaller moves are noise
  const good = rubric.levels.filter((l) => l.band === 'ME' || l.band === 'EE').reduce((m, l) => Math.min(m, l.points), rubric.maxPoints) - 0.5;
  const out: Suggestion[] = [];

  const add = (kind: Kind, least: number, groups: { id: string; name: string; detail: string | null; rows: PairStat[] }[], words: { improved: string; results: string }) => {
    const scored = groups.map((g) => ({ ...g, s: score(rubric, g.rows, least) })).filter((g) => g.s.results >= least);
    const put = (g: (typeof scored)[number], basis: Suggestion['basis'], reason: string) =>
      out.push({ kind, id: g.id, name: g.name, detail: g.detail, basis, title: words[basis], reason, change: g.s.change, avgPoints: g.s.avgPoints, level: g.s.level, results: g.s.results });
    scored
      .filter((g) => (g.s.change ?? 0) >= step)
      .sort((a, b) => b.s.change! - a.s.change!)
      .slice(0, 3)
      .forEach((g) => put(g, 'improved', `Results moved ${moved(rubric, g.s.beforePoints!, g.s.beforePoints! + g.s.change!)} ${since}.`));
    const best = scored.filter((g) => (g.s.avgPoints ?? 0) >= good).sort((a, b) => b.s.avgPoints! - a.s.avgPoints!)[0];
    if (best && !out.some((o) => o.kind === kind && o.id === best.id)) put(best, 'results', `The strongest results this term: ${best.s.levelLabel}.`);
  };

  const teaching = rows.filter((r) => r.teacherId);
  add(
    'teacher',
    12,
    [...groupBy(teaching, (r) => r.teacherId!)].map(([id, rs]) => ({ id, name: rs[0].teacher!, detail: [...new Set(rs.map((r) => r.subject))].slice(0, 3).join(', '), rows: rs })),
    { improved: 'Teacher who lifted results most', results: 'Outstanding teacher' },
  );
  add(
    'class',
    15,
    [...groupBy(rows, (r) => r.classId)].map(([id, rs]) => ({ id, name: rs[0].className, detail: null, rows: rs })),
    { improved: 'Most improved class', results: 'Outstanding class' },
  );
  const homes = (await tx.query<{ id: string; name: string; subjectId: string }>(`select d.id, d.name, ds.subject_id as "subjectId" from department_subjects ds join departments d on d.id = ds.department_id`)).rows;
  add(
    'department',
    20,
    [...groupBy(homes, (h) => h.id)].map(([id, hs]) => ({ id, name: hs[0].name, detail: null, rows: rows.filter((r) => hs.some((h) => h.subjectId === r.subjectId)) })),
    { improved: 'Most improved department', results: 'Outstanding department' },
  );

  const gain = (l: { now: number; before: number | null }) => l.now - l.before!;
  (await learnerStats(tx, rubric, cmp))
    .filter((l) => l.n >= 3 && l.nBefore >= 3 && l.before != null && gain(l) >= step)
    .sort((a, b) => gain(b) - gain(a))
    .slice(0, 8)
    .forEach((l) =>
      out.push({
        kind: 'learner', id: l.id, name: l.name, detail: l.className, basis: 'improved', title: 'Most improved learner', reason: `Results moved ${moved(rubric, l.before!, l.now)} ${since}.`,
        change: round2(gain(l)), avgPoints: round2(l.now), level: levelSummary(rubric, l.now).level, results: l.n + l.nBefore,
      }),
    );

  // Having every mark in on time is worth saying too.
  const late = new Set((await missingMarks(tx, cmp.period.id)).map((m) => m.teacherId));
  const onTime = [...groupBy(teaching, (r) => r.teacherId!)]
    .filter(([id, rs]) => !late.has(id) && rs.reduce((n, r) => n + r.nAll, 0) >= 30)
    .map(([, rs]) => rs[0].teacher!)
    .sort();
  return { suggestions: out, since: cmp.since, period: cmp.period, onTime, scale: rubric.maxPoints };
}

recognitionRoutes.get('/recognition/suggestions', async (c) => {
  const auth = requireTenant(c);
  if (!leads(auth)) throw forbidden('Only school leaders see suggestions');
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await departmentsReady(tx))) return { available: false, suggestions: [] };
      const r = await suggest(tx, auth);
      const shared = (await tx.query<any>(`select coalesce(staff_id, class_id, department_id, student_id) as id from recognitions where created_at > now() - interval '60 days'`)).rows;
      return { available: true, ...r, suggestions: r.suggestions.map((s) => ({ ...s, shared: shared.some((x) => x.id === s.id) })) };
    }),
  );
});

/** What the school has shared. Families see the ones marked for families, and no other child's name. */
recognitionRoutes.get('/recognition', async (c) => {
  const auth = requireTenant(c);
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await departmentsReady(tx))) return { available: false, canShare: false, items: [] };
      const photo = await photoColumnReady(tx);
      const items = (
        await tx.query<any>(
          `select r.id, r.kind, r.title, r.reason, r.created_at as "createdAt", r.show_families as "showFamilies", coalesce(st.full_name, c.name, d.name, s.first_name || ' ' || s.last_name) as name,
             sc.name as "className", st.user_id as "userId", r.student_id as "studentId", r.class_id as "classId", r.department_id as "departmentId", p.name as period, ${photo ? 'u.photo_updated_at' : 'null'} as "photoAt"
           from recognitions r left join staff st on st.id = r.staff_id left join users u on u.id = st.user_id left join classes c on c.id = r.class_id left join departments d on d.id = r.department_id
           left join students s on s.id = r.student_id left join classes sc on sc.id = s.class_id left join academic_periods p on p.id = r.period_id
           where r.created_at > now() - interval '400 days' and ($1 or (r.show_families and (r.student_id is null or s.user_id = $2
             or exists (select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = r.student_id and g.user_id = $2))))
           order by r.created_at desc limit 60`,
          [can(auth, 'attendance.clock', 'staff.view'), auth.user.id],
        )
      ).rows.map(({ photoAt, ...r }) => ({ ...r, photoUrl: r.userId ? photoUrl(r.userId, photoAt) : null }));
      return { available: true, canShare: leads(auth), items };
    }),
  );
});

recognitionRoutes.post('/recognition', async (c) => {
  const auth = requireTenant(c);
  if (!leads(auth)) throw forbidden('Only school leaders can share recognition');
  const input = await body(
    c,
    z.object({
      kind: z.enum(['teacher', 'class', 'department', 'learner']),
      id: zUuid,
      title: z.string().trim().min(2, 'Give it a title').max(80),
      reason: z.string().trim().min(2, 'Say why').max(280),
      showFamilies: z.boolean().default(false),
      change: z.number().nullable().default(null),
      results: z.number().int().nonnegative().default(0),
    }),
  );
  const { column, table } = TARGET[input.kind];
  const id = await tenant(auth, async (tx) => {
    if (!(await departmentsReady(tx))) throw new HttpError(503, 'Recognition is almost ready: the school database needs update 0032.');
    if (!(await tx.query(`select 1 from ${table} where id = $1`, [input.id])).rows.length) throw notFound(input.kind === 'class' ? 'Class' : input.kind === 'department' ? 'Department' : 'Person');
    const period = (await tx.query<{ id: string }>(`select id from academic_periods where is_current limit 1`)).rows[0]?.id ?? null;
    const r = (
      await tx.query<{ id: string }>(
        `insert into recognitions (institution_id, kind, ${column}, period_id, title, reason, evidence, show_families, published_by) values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) returning id`,
        [auth.institutionId, input.kind, input.id, period, input.title, input.reason, JSON.stringify({ change: input.change, results: input.results }), input.showFamilies, auth.user.id],
      )
    ).rows[0].id;
    await audit(tx, auth, 'recognition.shared', input.kind, input.id, { title: input.title, showFamilies: input.showFamilies });
    return r;
  });
  return c.json({ id }, 201);
});

recognitionRoutes.delete('/recognition/:id', async (c) => {
  const auth = requireTenant(c);
  if (!leads(auth)) throw forbidden();
  const id = zUuid.safeParse(c.req.param('id'));
  if (!id.success) throw notFound('Recognition');
  await tenant(auth, async (tx) => {
    if (!(await tx.query(`delete from recognitions where id = $1 returning id`, [id.data])).rows.length) throw notFound('Recognition');
    await audit(tx, auth, 'recognition.removed', 'recognition', id.data);
  });
  return c.json({ ok: true });
});
