import type { DemoSeed } from '../../core/db/seed-context.js';
import type { Tx } from '../../core/db/client.js';
import { prngFrom } from '../payroll/seed.js';
import { TVET_SCALE, UNIVERSITY_SCALE } from './grading.js';
import { marksFromAssessments, regrade, settingsFor } from './service.js';

type U = [code: string, name: string];
/** Units taken in the two earlier semesters (university) or terms (TVET), by programme and year/level. */
const PAST_UNITS: Record<string, Record<number, [U[], U[]]>> = {
  'BSc Computer Science': {
    1: [[['CSC 101', 'Fundamentals of Computing'], ['MAT 101', 'Foundation Mathematics'], ['UCU 100', 'Study and Library Skills'], ['PHY 101', 'Physics for Computing']],
        [['CSC 102', 'Problem Solving & Programming Logic'], ['MAT 102', 'Linear Algebra I'], ['CSC 104', 'Web Fundamentals'], ['STA 101', 'Descriptive Statistics']]],
    2: [[['CSC 201', 'Computer Architecture'], ['MAT 201', 'Calculus II'], ['CSC 202', 'Systems Analysis'], ['STA 201', 'Statistical Methods']],
        [['CSC 203', 'Theory of Computation'], ['CSC 204', 'Human Computer Interaction'], ['MAT 202', 'Numerical Methods'], ['CSC 205', 'Visual Programming']]],
    3: [[['CSC 301', 'Compiler Construction'], ['CSC 302', 'Computer Graphics'], ['CSC 303', 'Advanced Databases'], ['CSC 304', 'Research Methods']],
        [['CSC 305', 'Cloud Computing'], ['CSC 306', 'Machine Learning Foundations'], ['CSC 307', 'IT Project Management'], ['CSC 308', 'Industrial Attachment']]],
    4: [[['CSC 401', 'Data Mining'], ['CSC 402', 'Computer Vision'], ['CSC 403', 'ICT Law & Ethics'], ['CSC 404', 'Embedded Systems']],
        [['CSC 405', 'Parallel Computing'], ['CSC 406', 'Blockchain Technologies'], ['CSC 407', 'Cybersecurity Operations'], ['CSC 408', 'Project Proposal Seminar']]],
  },
  'Bachelor of Commerce': {
    1: [[['BCM 101', 'Introduction to Business'], ['BCM 102', 'Business Communication'], ['UCU 100', 'Study and Library Skills'], ['BCM 103', 'Introduction to Economics']],
        [['BCM 104', 'Principles of Costing'], ['BCM 105', 'Business Statistics I'], ['BCM 106', 'Office Administration'], ['BCM 107', 'Computer Applications in Business']]],
    2: [[['BCM 201', 'Intermediate Accounting'], ['BCM 202', 'Organisational Behaviour'], ['BCM 203', 'Business Statistics II'], ['BCM 204', 'Human Resource Management']],
        [['BCM 205', 'Cost Accounting'], ['BCM 206', 'Public Finance'], ['BCM 207', 'Consumer Behaviour'], ['BCM 208', 'Company Law']]],
  },
  ICT: { 0: [[['ICT 501', 'Computer Applications'], ['ICT 502', 'Computer Hardware Maintenance'], ['ICT 503', 'Introduction to Programming']], [['ICT 504', 'Operating Systems Administration'], ['ICT 505', 'Structured Programming'], ['ICT 506', 'Graphic Design']]] },
  'Business Studies': { 0: [[['BUS 501', 'Office Practice'], ['BUS 502', 'Business Calculations'], ['BUS 503', 'Introduction to Economics']], [['BUS 504', 'Customer Service'], ['BUS 505', 'Bookkeeping'], ['BUS 506', 'Records Management']]] },
  'Electrical & Electronic Engineering': { 0: [[['EEE 401', 'Basic Electricity'], ['EEE 402', 'Engineering Mathematics I'], ['EEE 403', 'Hand Tools & Measurement']], [['EEE 404', 'Domestic Wiring'], ['EEE 405', 'Electronics Fundamentals'], ['EEE 406', 'Engineering Mathematics II']]] },
  'Building & Civil Engineering': { 0: [[['BCE 401', 'Basic Masonry'], ['BCE 402', 'Building Science'], ['BCE 403', 'Trade Calculations']], [['BCE 404', 'Sanitary Fittings'], ['BCE 405', 'Drainage Systems'], ['BCE 406', 'Estimating & Costing']]] },
  'Hospitality & Institutional Management': { 0: [[['HOS 301', 'Food Science & Nutrition'], ['HOS 302', 'Basic Culinary Skills'], ['HOS 303', 'Life Skills']], [['HOS 304', 'Pastry & Baking'], ['HOS 305', 'Housekeeping Operations'], ['HOS 306', 'Customer Care in Hospitality']]] },
};

const iso = (date: string, n: number) => {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/**
 * Higher education only (university, TVET, college): unit offerings for the current and two earlier
 * semesters/terms, a registration window that is open now, registrations for every student (a few
 * awaiting approval), published grades for past semesters (with two students on probation) and
 * provisional CAT marks for the current semester pulled from recorded assessments.
 */
export const seedRegistration: DemoSeed = async (tx: Tx, ctx) => {
  if (!['university', 'tvet', 'college'].includes(ctx.type)) return;
  const R = prngFrom(`registration:${ctx.schoolName}`);
  const I = ctx.institutionId;
  const uni = ctx.type === 'university';
  const credit = (name: string) => (uni ? (/project/i.test(name) ? 6 : 3) : 5);

  await tx.query(
    `insert into registration_settings (institution_id, cat_weight, exam_weight, min_credits, max_credits, probation_below, grade_scale) values ($1,30,70,$2,$3,2.0,$4)`,
    [I, uni ? 12 : 15, uni ? 24 : 40, JSON.stringify(uni ? UNIVERSITY_SCALE : TVET_SCALE)],
  );
  const settings = await settingsFor(tx, I, ctx.type);

  const periods = (await tx.query<{ id: string; s: string; e: string }>(`select id, starts_on::text as s, ends_on::text as e from academic_periods where institution_id = $1 and academic_year_id = $2 order by starts_on`, [I, ctx.yearId])).rows;
  const past = periods.filter((p) => p.id !== ctx.periodId).slice(-2);
  const cur = periods.find((p) => p.id === ctx.periodId)!;
  await tx.query(`insert into registration_windows (institution_id, period_id, opens_on, closes_on) values ($1,$2,$3,$4)`, [I, cur.id, iso(cur.s, -7), iso(ctx.today, 7)]);
  for (const p of past) await tx.query(`insert into registration_windows (institution_id, period_id, opens_on, closes_on) values ($1,$2,$3,$4)`, [I, p.id, iso(p.s, -7), iso(p.s, 14)]);

  const classes = (await tx.query<{ id: string; stream: string | null }>(`select id, stream from classes where institution_id = $1`, [I])).rows;
  const streamOf = new Map(classes.map((c) => [c.id, c.stream ?? '']));
  const students = ctx.students;
  // Ability per student; two students (never the demo family) struggle enough for probation.
  const ability = new Map<string, number>();
  for (const s of students) ability.set(s.id, uni ? 50 + R() * 30 : 55 + R() * 30);
  const strugglers = students.filter((s) => !ctx.parentChildren.includes(s.id));
  for (const s of [strugglers[3], strugglers[Math.floor(strugglers.length / 2) + 1]]) if (s) ability.set(s.id, uni ? 36 : 42);
  for (const id of ctx.parentChildren) ability.set(id, 68);

  const offeringRows: unknown[][] = [];
  const regRows: unknown[][] = [];
  const newId = () => crypto.randomUUID();
  const demoStudent = ctx.parentChildren[0];

  for (const [ci, cls] of ctx.classes.entries()) {
    const cs = (await tx.query<{ subject_id: string; teacher_id: string | null; name: string }>(`select cs.subject_id, cs.teacher_id, s.name from class_subjects cs join subjects s on s.id = cs.subject_id where cs.class_id = $1 order by s.code nulls last, s.name`, [cls.id])).rows;
    const lecturers = [...new Set(cs.map((x) => x.teacher_id).filter(Boolean))] as string[];
    const roster = students.filter((s) => s.classId === cls.id);

    // Current semester: the cohort's units; most registrations approved, a few awaiting the registrar.
    for (const [k, u] of cs.entries()) {
      const oid = newId();
      offeringRows.push([oid, I, cur.id, u.subject_id, cls.id, u.teacher_id, credit(u.name), uni ? 40 : 30, '{}', false]);
      for (const s of roster) {
        const pending = s.id === demoStudent ? k === cs.length - 1 : R() < 0.08;
        regRows.push([I, oid, s.id, pending ? 'pending' : 'approved', ctx.users.principal, `${iso(cur.s, -3 + Math.floor(R() * 10))}T07:00:00Z`, null, null]);
      }
    }

    // Two earlier semesters/terms with published grades.
    const plan = PAST_UNITS[streamOf.get(cls.id) ?? '']?.[uni ? cls.grade : 0];
    if (!plan) continue;
    for (const [pi, p] of past.entries()) {
      for (const [k, [code, name]] of plan[pi].entries()) {
        await tx.query(`insert into subjects (institution_id, name, code, kind, stages) values ($1,$2,$3,$4,'{tertiary}') on conflict (institution_id, name) do nothing`, [I, name, code, uni ? 'course' : 'unit']);
        const sid = (await tx.query<{ id: string }>(`select id from subjects where institution_id = $1 and name = $2`, [I, name])).rows[0].id;
        const oid = newId();
        offeringRows.push([oid, I, p.id, sid, cls.id, lecturers[(k + pi + ci) % Math.max(1, lecturers.length)] ?? cls.teacherId, credit(name), uni ? 40 : 30, '{}', true]);
        for (const s of roster) {
          const a = ability.get(s.id)!;
          const cat = clamp(a + (R() - 0.45) * 22);
          const exam = clamp(a + (R() - 0.5) * 26);
          regRows.push([I, oid, s.id, 'approved', ctx.users.principal, `${iso(p.s, -2)}T07:00:00Z`, cat, exam]);
        }
      }
    }
  }
  // An open elective with few places, so the capacity rule is visible (not taken by the demo student yet).
  if (uni) {
    await tx.query(`insert into subjects (institution_id, name, code, kind, stages) values ($1,'Kenyan Sign Language I','UCU 105','course','{tertiary}') on conflict (institution_id, name) do nothing`, [I]);
    const sid = (await tx.query<{ id: string }>(`select id from subjects where institution_id = $1 and name = 'Kenyan Sign Language I'`, [I])).rows[0].id;
    const oid = newId();
    offeringRows.push([oid, I, cur.id, sid, null, ctx.teachers[9]?.id ?? ctx.teachers[0].id, 3, 6, '{}', false]);
    for (const s of students.filter((x) => x.id !== demoStudent).slice(5, 9)) regRows.push([I, oid, s.id, 'approved', ctx.users.principal, `${cur.s}T07:00:00Z`, null, null]);
  }

  for (let i = 0; i < offeringRows.length; i += 300) {
    const chunk = offeringRows.slice(i, i + 300);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(',')})`).join(',');
    await tx.query(`insert into unit_offerings (id, institution_id, period_id, subject_id, class_id, lecturer_id, credit_hours, capacity, prerequisite_ids, results_published) values ${values}`, params);
  }
  for (let i = 0; i < regRows.length; i += 400) {
    const chunk = regRows.slice(i, i + 400);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(',')})`).join(',');
    await tx.query(`insert into unit_registrations (institution_id, offering_id, student_id, status, registered_by, registered_at, cat_mark, exam_mark) values ${values}`, params);
  }

  // Grades for every offering; CAT (and any exam) marks for the current semester come from recorded assessments.
  const offerings = (await tx.query<{ id: string; classId: string | null; subjectId: string; periodId: string }>(`select id, class_id as "classId", subject_id as "subjectId", period_id as "periodId" from unit_offerings where institution_id = $1`, [I])).rows;
  for (const o of offerings) {
    if (o.periodId === cur.id) {
      for (const [studentId, m] of await marksFromAssessments(tx, o))
        await tx.query(`update unit_registrations set cat_mark = $3, exam_mark = $4 where offering_id = $1 and student_id = $2 and status = 'approved'`, [o.id, studentId, m.cat, null]);
    }
    await regrade(tx, o.id, settings);
  }
  await tx.query(`update unit_registrations set decided_by = $2, decided_at = registered_at + interval '1 day' where institution_id = $1 and status = 'approved'`, [I, ctx.users.principal]);
};
