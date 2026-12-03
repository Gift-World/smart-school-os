import { randomUUID } from 'node:crypto';
import type { Tx } from '../../core/db/client.js';
import type { DemoSeed } from '../../core/db/seed-context.js';
import { addDays, isWeekend } from '../../core/lib/time.js';
import { RUBRIC_PRESETS, draftRemarks, levelForScore, type Band, type Rubric } from './cbe.js';
import { insertDefaultRubrics, insertSuggestedStrands } from './service.js';

async function insertMany(tx: Tx, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 300) {
    const chunk = rows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk.map((r) => '(' + r.map((v) => (params.push(v), `$${params.length}`)).join(',') + ')').join(',');
    await tx.query(`insert into ${table} (${cols.join(',')}) values ${values}`, params);
  }
}

const schoolDay = (d: string) => {
  while (isWeekend(d)) d = addDays(d, -1);
  return d;
};

const COMMENTS: Record<Band, string[]> = {
  EE: ['Excellent reasoning and clear explanations.', 'Went beyond the task; very creative work.', 'Confident and accurate throughout.'],
  ME: ['Good work; keep it up.', 'Understands the concept well.'],
  AE: ['Needs more practice; improving steadily.', 'Understands with support; revise at home.'],
  BE: ['Needs one-to-one support with this sub-strand.', 'Struggled today; we will revisit this together.'],
};

const PORTFOLIO: Record<string, [string, string][]> = {
  Mathematics: [['Fractions chart', 'Made a fraction wall from paper strips and explained equivalent fractions to the group.'], ['Shop project', 'Priced items for the class shop and calculated change correctly.']],
  English: [['My best composition', 'A two-page story, “The Day the River Rose”, with clear paragraphs.'], ['Book review', 'Reviewed a class reader and presented it orally.']],
  Kiswahili: [['Insha: Siku ya Michezo', 'Insha fupi yenye mpangilio mzuri.']],
  'Integrated Science': [['Water filter experiment', 'Built a sand and charcoal filter and recorded observations.']],
  'Science & Technology': [['Seed germination journal', 'Daily drawings and notes on bean seeds over two weeks.']],
  'Creative Arts': [['Collage: My community', 'Collage made from recycled magazines.']],
  'Creative Arts & Sports': [['Beadwork bracelet', 'Designed a pattern and explained the colour choices.']],
  'Social Studies': [['Map of our county', 'Hand-drawn map showing major towns and rivers.']],
  'Pre-Technical Studies': [['Wooden pencil holder', 'Measured, cut and joined pieces safely in the workshop.']],
  'Agriculture & Nutrition': [['Kitchen garden', 'Planted sukuma wiki and recorded growth weekly.']],
};

/** CBE institutions get rubric-based observations, tasks and projects; the others get scored tests. */
const CBE_TYPES = new Set(['primary', 'comprehensive', 'junior', 'senior']);

/** Score-based assessment plans (8-4-4, TVET, university): [kind, title, max score, weeks ago]. */
const SCORED: Record<string, [kind: 'written_test' | 'project' | 'summative', title: string, max: number, weeksAgo: number][]> = {
  secondary: [['written_test', 'Opener exam', 50, 6], ['written_test', 'Mid-term exam', 100, 3], ['summative', 'End of term exam', 100, 0]],
  tvet: [['written_test', 'Theory CAT', 30, 5], ['project', 'Practical assessment', 50, 3], ['summative', 'End of term exam', 100, 0]],
  college: [['written_test', 'CAT 1', 30, 5], ['written_test', 'CAT 2', 30, 2], ['summative', 'End of term exam', 100, 0]],
  university: [['written_test', 'CAT 1', 30, 5], ['written_test', 'CAT 2', 30, 2], ['summative', 'End of semester examination', 70, 0]],
};

/**
 * Demo results: most learners ME, some EE/AE, a few BE, consistent per learner. CBE schools
 * get observations, tasks, projects and an end-of-term assessment on the CBE rubric; 8-4-4,
 * TVET and university get scored CATs and exams (levels derived from the percentage).
 */
export const seedAssessments: DemoSeed = async (tx, ctx) => {
  const inst = ctx.institutionId;
  const R = ctx.rand;
  const cbe = CBE_TYPES.has(ctx.type);
  const scored = SCORED[ctx.type] ?? SCORED.secondary;
  const gauss = () => (R() + R() + R() - 1.5) / 0.5; // ~N(0,1)
  await insertDefaultRubrics(tx, inst);
  const rr = (await tx.query<any>(`select id, name, scale, levels, max_points from rubrics where institution_id = $1 and scale = 'cbe4'`, [inst])).rows[0];
  const rubric: Rubric = { id: rr.id, name: rr.name, scale: 'cbe4', levels: RUBRIC_PRESETS.cbe4.levels, maxPoints: 4 };
  await insertSuggestedStrands(tx, inst);
  const strands = (await tx.query<{ id: string; subject_id: string; parent_id: string | null; name: string }>(`select id, subject_id, parent_id, name from strands where institution_id = $1 order by sort_order`, [inst])).rows;
  const pairs = (
    await tx.query<{ class_id: string; subject_id: string; name: string; code: string | null; teacher_id: string | null }>(
      `select cs.class_id, cs.subject_id, s.name, s.code, cs.teacher_id from class_subjects cs join subjects s on s.id = cs.subject_id where cs.institution_id = $1 order by s.name`,
      [inst],
    )
  ).rows;
  const maryStaff = (await tx.query<{ id: string }>(`select id from staff where user_id = $1`, [ctx.users.teacher])).rows[0]?.id;
  const subjectId = Object.fromEntries(Object.entries(ctx.subjects));

  // Learner ability profiles (consistent across learning areas).
  const [zawadi, baraka] = ctx.parentChildren;
  const ability = new Map<string, number>();
  for (const s of ctx.students) {
    const r = R();
    ability.set(s.id, r < 0.1 ? 3.65 : r < 0.2 ? 1.95 : 3.05 + gauss() * 0.18);
  }
  if (zawadi) ability.set(zawadi, 3.45);
  if (baraka) ability.set(baraka, 2.95);
  const subjOffset = new Map<string, number>();
  const offsetFor = (sid: string, subj: string) => {
    const k = `${sid}:${subj}`;
    if (!subjOffset.has(k)) subjOffset.set(k, gauss() * 0.18);
    return subjOffset.get(k)!;
  };
  // Baraka: strong in Maths and Science, still growing in Kiswahili.
  subjOffset.set(`${baraka}:${subjectId['Mathematics']}`, 0.75);
  subjOffset.set(`${baraka}:${subjectId['Integrated Science']}`, 0.6);
  subjOffset.set(`${baraka}:${subjectId['Kiswahili']}`, -0.95);
  subjOffset.set(`${zawadi}:${subjectId['Mathematics']}`, -0.7);

  const studentsByClass = new Map<string, string[]>();
  for (const s of ctx.students) studentsByClass.set(s.classId, [...(studentsByClass.get(s.classId) ?? []), s.id]);
  const className = new Map(ctx.classes.map((c) => [c.id, c.name]));

  const assessmentRows: unknown[][] = [];
  const resultRows: unknown[][] = [];
  const kinds = ['observation', 'formative', 'written_test', 'project', 'formative', 'summative'] as const;
  // The latest assessment in one of the demo teacher's classes is part-recorded (pending demo):
  // Grade 8 Blue English in Mwangaza, the demo teacher's first allocation elsewhere.
  const partialPair = pairs.find((p) => !!maryStaff && p.teacher_id === maryStaff && className.get(p.class_id) === 'Grade 8 Blue' && p.name === 'English') ??
    pairs.find((p) => !!maryStaff && p.teacher_id === maryStaff && (studentsByClass.get(p.class_id)?.length ?? 0) > 6);
  for (const p of pairs) {
    const cname = className.get(p.class_id)!;
    const learners = studentsByClass.get(p.class_id) ?? [];
    if (!learners.length) continue;
    // Gaps on purpose: unassigned learning areas in Grade 9 Blue have nothing recorded.
    if (!p.teacher_id && cname === 'Grade 9 Blue') continue;
    const stale = (cname === 'Grade 6 East' && p.name === 'Creative Arts') || (cname === 'Grade 5 East' && p.name === 'Social Studies');
    const isMary = !!maryStaff && p.teacher_id === maryStaff;
    const createdBy = isMary ? ctx.users.teacher : null;
    const tops = strands.filter((s) => s.subject_id === p.subject_id && !s.parent_id);
    if (!cbe) {
      // Scored CATs and exams; a few units have no exam marks yet.
      for (const [k, [kind, label, maxScore, weeksAgo]] of scored.entries()) {
        const last = k === scored.length - 1;
        if (last && p !== partialPair && R() < 0.25) continue;
        const date = schoolDay(addDays(ctx.today, -weeksAgo * 7 - Math.floor(R() * 3)));
        const id = randomUUID();
        assessmentRows.push([id, inst, p.class_id, p.subject_id, ctx.periodId, rubric.id, null, null, kind, `${p.code ? `${p.code} ` : ''}${p.name}: ${label}`, date, maxScore, createdBy]);
        const partial = last && p === partialPair;
        let count = 0;
        for (const sid of learners) {
          if (partial && !ctx.parentChildren.includes(sid) && count >= Math.ceil(learners.length * 0.6)) continue;
          count++;
          const v = (ability.get(sid) ?? 2.9) + offsetFor(sid, p.subject_id) + gauss() * 0.4;
          const pts = Math.max(1, Math.min(4, Math.round(v)));
          const band = { 4: [76, 96], 3: [52, 74], 2: [30, 49], 1: [10, 28] }[pts as 1 | 2 | 3 | 4];
          const score = Math.round(((band[0] + R() * (band[1] - band[0])) * maxScore) / 100);
          const l = levelForScore(rubric, score, maxScore);
          resultRows.push([inst, id, sid, l.code, l.points, score, R() < 0.06 ? COMMENTS[l.code as Band][Math.floor(R() * COMMENTS[l.code as Band].length)] : null, createdBy, `${date}T12:00:00Z`]);
        }
      }
      continue;
    }
    const n = (ctx.type === 'comprehensive' ? 4 : 2) + Math.floor(R() * 3);
    for (let k = 0; k < n; k++) {
      const kind = k === n - 1 ? 'summative' : kinds[k % (kinds.length - 1)];
      const span = stale ? 22 : 40;
      const date = schoolDay(addDays(ctx.today, -(stale ? 18 : 0) - Math.round(span - (span * (k + 0.5)) / n)));
      const strand = tops.length ? tops[k % tops.length] : null;
      const subs = strand ? strands.filter((s) => s.parent_id === strand.id) : [];
      const sub = subs.length ? subs[Math.floor(R() * subs.length)] : null;
      const maxScore = kind === 'written_test' ? 50 : null;
      const title =
        kind === 'summative' ? `End of term ${p.name} assessment` : kind === 'project' ? `${strand?.name ?? p.name} project` : kind === 'observation' ? `Observation: ${sub?.name ?? strand?.name ?? p.name}` : kind === 'written_test' ? `${sub?.name ?? strand?.name ?? p.name} quiz` : `${sub?.name ?? strand?.name ?? p.name} task`;
      const id = randomUUID();
      assessmentRows.push([id, inst, p.class_id, p.subject_id, ctx.periodId, rubric.id, kind === 'summative' ? null : (strand?.id ?? null), kind === 'summative' ? null : (sub?.id ?? null), kind, title, date, maxScore, createdBy]);

      const last = k === n - 1;
      const partial = last && p === partialPair;
      let count = 0;
      for (const sid of learners) {
        const pc = ctx.parentChildren.includes(sid);
        if (partial && !pc && count >= 18) continue;
        count++;
        const v = (ability.get(sid) ?? 2.9) + offsetFor(sid, p.subject_id) + gauss() * 0.45;
        let points = Math.max(1, Math.min(4, Math.round(v)));
        let score: number | null = null;
        let code = rubric.levels.find((l) => l.points === points)!.code;
        if (maxScore) {
          const band = { 4: [76, 98], 3: [52, 74], 2: [28, 48], 1: [8, 23] }[points as 1 | 2 | 3 | 4];
          score = Math.round(((band[0] + R() * (band[1] - band[0])) * maxScore) / 100);
          const l = levelForScore(rubric, score, maxScore);
          points = l.points;
          code = l.code;
        }
        const band = code as Band;
        const comment = R() < (band === 'ME' ? 0.04 : 0.25) ? COMMENTS[band][Math.floor(R() * COMMENTS[band].length)] : null;
        resultRows.push([inst, id, sid, code, points, score, comment, createdBy, `${date}T12:00:00Z`]);
      }
    }
  }
  await insertMany(tx, 'assessments', ['id', 'institution_id', 'class_id', 'subject_id', 'period_id', 'rubric_id', 'strand_id', 'sub_strand_id', 'kind', 'title', 'assessed_on', 'max_score', 'created_by'], assessmentRows);
  await insertMany(tx, 'assessment_results', ['institution_id', 'assessment_id', 'student_id', 'level_code', 'points', 'score', 'comment', 'recorded_by', 'recorded_at'], resultRows);

  // Portfolio evidence: the demo children plus a sprinkling across classes.
  const portfolioRows: unknown[][] = [];
  const addEvidence = (sid: string, classId: string, max: number) => {
    const offered = pairs.filter((p) => p.class_id === classId && PORTFOLIO[p.name]);
    for (const p of offered.slice(0, max)) {
      const [title, note] = PORTFOLIO[p.name][Math.floor(R() * PORTFOLIO[p.name].length)];
      portfolioRows.push([inst, sid, p.subject_id, ctx.periodId, title, note, schoolDay(addDays(ctx.today, -Math.floor(3 + R() * 35))), p.teacher_id === maryStaff ? ctx.users.teacher : ctx.users.deputy]);
    }
  };
  if (!cbe) return;
  for (const sid of ctx.parentChildren) addEvidence(sid, ctx.students.find((s) => s.id === sid)!.classId, 4);
  for (const s of ctx.students) if (!ctx.parentChildren.includes(s.id) && R() < 0.12) addEvidence(s.id, s.classId, 1);
  await insertMany(tx, 'portfolio_items', ['institution_id', 'student_id', 'subject_id', 'period_id', 'title', 'note', 'evidence_date', 'added_by'], portfolioRows);

  // Saved (drafted, then reviewed) remarks for the demo children; others are drafted on read.
  for (const sid of ctx.parentChildren) {
    const l = (await tx.query<any>(`select s.first_name, s.gender, lv.name as level from students s join classes c on c.id = s.class_id join levels lv on lv.id = c.level_id where s.id = $1`, [sid])).rows[0];
    const areas = (
      await tx.query<{ name: string; avg: number }>(
        `select sub.name, avg(r.points)::float as avg from assessment_results r join assessments a on a.id = r.assessment_id join subjects sub on sub.id = a.subject_id
         where r.student_id = $1 and a.period_id = $2 group by sub.name`,
        [sid, ctx.periodId],
      )
    ).rows.map((a) => ({ name: a.name, avg: a.avg, band: rubric.levels.find((x) => x.points === Math.max(1, Math.min(4, Math.round(a.avg))))!.band }));
    const att = (await tx.query<{ rate: number | null }>(`select round(100.0 * count(*) filter (where status in ('present','late')) / nullif(count(*),0))::int as rate from attendance_records where student_id = $1`, [sid])).rows[0];
    const d = draftRemarks({ firstName: l.first_name, gender: l.gender, grade: Number(/\d+/.exec(l.level)?.[0] ?? 0) || null, areas, attendanceRate: att.rate });
    await tx.query(
      `insert into report_remarks (institution_id, student_id, period_id, class_teacher_remark, principal_remark, class_teacher_by, principal_by) values ($1,$2,$3,$4,$5,$6,$7)`,
      [inst, sid, ctx.periodId, d.classTeacher, d.principal, ctx.users.teacher, ctx.users.principal],
    );
  }
};
