/**
 * Development seed. Creates two fully populated, isolated institutions with realistic
 * Kenyan data, plus a handful of smaller EduOS Network peer schools.
 * Demo sign-in accounts and their shared development password are documented
 * in README.md ("Demo accounts"). These are test-only values.
 */
import { withSystem, type Tx } from './client.js';
import { hashPassword } from '../identity/crypto.js';
import { createInstitution } from '../tenancy/bootstrap.js';
import { presetFor, type InstitutionType } from '../../operations/academics/presets.js';
import { localDate, addDays, lastSchoolDays, clock } from '../lib/time.js';
import { DEMO_SEEDS } from './seed-hooks.js';
import type { DemoContext } from './seed-context.js';

export const DEMO_PASSWORD = 'SchoolDemo2026';

// Deterministic PRNG so every reset produces the same school.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const F = ['Wanjiru', 'Akinyi', 'Chebet', 'Njeri', 'Atieno', 'Wambui', 'Nafula', 'Kerubo', 'Achieng', 'Mumbua', 'Nyokabi', 'Jepkosgei', 'Moraa', 'Awino', 'Wairimu', 'Halima', 'Amina', 'Faith', 'Mercy', 'Joy', 'Esther', 'Sharon', 'Purity', 'Ivy', 'Tracy', 'Abigail', 'Neema', 'Zawadi', 'Imani', 'Nasimiyu'];
const M = ['Kiprono', 'Otieno', 'Mwangi', 'Kamau', 'Odhiambo', 'Wekesa', 'Mutua', 'Kipchoge', 'Omondi', 'Njoroge', 'Barasa', 'Kibet', 'Onyango', 'Mohamed', 'Hassan', 'Brian', 'Kevin', 'Dennis', 'Ian', 'Victor', 'Collins', 'Elvis', 'Ryan', 'Ethan', 'Allan', 'Daniel', 'Samuel', 'Baraka', 'Jabari', 'Amani'];
const S = ['Kamau', 'Otieno', 'Wanjiku', 'Mwangi', 'Ochieng', 'Kiprotich', 'Njoroge', 'Wafula', 'Mutua', 'Omondi', 'Kariuki', 'Chepkoech', 'Odhiambo', 'Kimani', 'Muthoni', 'Barasa', 'Onyango', 'Ndung\'u', 'Kiplagat', 'Wekesa', 'Nyambura', 'Maina', 'Owino', 'Juma', 'Ali', 'Rotich', 'Kosgei', 'Gitau', 'Mueni', 'Langat'];

async function insertMany(tx: Tx, table: string, cols: string[], rows: unknown[][]) {
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    const params: unknown[] = [];
    const values = chunk.map((r) => '(' + r.map((v) => (params.push(v), `$${params.length}`)).join(',') + ')').join(',');
    await tx.query(`insert into ${table} (${cols.join(',')}) values ${values}`, params);
  }
}

async function user(tx: Tx, email: string, fullName: string, hash: string, phone: string | null = null, platformAdmin = false) {
  return (await tx.query<{ id: string }>(`insert into users (email, full_name, phone, password_hash, is_platform_admin) values ($1,$2,$3,$4,$5) returning id`, [email, fullName, phone, hash, platformAdmin])).rows[0].id;
}

async function applyStructure(tx: Tx, instId: string, type: InstitutionType, today: string, onlyLevels?: string[]) {
  const p = presetFor(type);
  const year = today.slice(0, 4);
  // Current term spans "today" so the demo always shows a live school day.
  const t3s = addDays(today, -45), t3e = addDays(today, 16);
  const periods = [
    ['Term 1', `${year}-01-05`, `${year}-04-02`],
    ['Term 2', `${year}-04-27`, `${year}-07-31`],
    ['Term 3', t3s, t3e],
  ];
  const y = (await tx.query<{ id: string }>(`insert into academic_years (institution_id, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,true) returning id`, [instId, year, `${year}-01-05`, t3e])).rows[0].id;
  for (const [name, s, e] of periods)
    await tx.query(`insert into academic_periods (institution_id, academic_year_id, kind, name, starts_on, ends_on, is_current) values ($1,$2,'term',$3,$4,$5,$6)`, [instId, y, name, s, e, name === 'Term 3']);
  const levels: Record<string, { id: string; stage: string }> = {};
  for (const [i, l] of p.levels.entries()) {
    if (onlyLevels && !onlyLevels.includes(l.name)) continue;
    levels[l.name] = { id: (await tx.query<{ id: string }>(`insert into levels (institution_id, name, stage, sort_order) values ($1,$2,$3,$4) returning id`, [instId, l.name, l.stage, i])).rows[0].id, stage: l.stage };
  }
  const subjects: Record<string, string> = {};
  for (const s of p.subjects) subjects[s.name] = (await tx.query<{ id: string }>(`insert into subjects (institution_id, name, kind, stages) values ($1,$2,$3,$4) returning id`, [instId, s.name, s.kind, s.stages])).rows[0].id;
  for (const d of p.departments) await tx.query(`insert into departments (institution_id, name) values ($1,$2)`, [instId, d]);
  return { yearId: y, levels, subjects };
}

export async function seedDemo() {
  const hash = await hashPassword(DEMO_PASSWORD);
  const today = localDate(clock.now());
  const days = lastSchoolDays(today, 16); // 15 past school days + today
  const past = days.slice(0, -1);
  const isTodaySchoolDay = days.at(-1) === today;
  const R = rng(20261203);
  const pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)];

  await withSystem(async (tx) => {
    await user(tx, 'admin@eduos.test', 'Platform Administrator', hash, null, true);

    // ══════════════ Institution A: Mwangaza Comprehensive School ══════════════
    const A = await createInstitution(tx, { name: 'Mwangaza Comprehensive School', type: 'comprehensive', curriculum: 'CBE', region: 'Nairobi', phone: '+254722000111', email: 'info@mwangaza.test', motto: 'Light for every learner' });
    await tx.query(`update institutions set primary_color = '#2563eb' where id = $1`, [A.id]);
    await tx.query(`update attendance_policies set configured = true, school_starts_at = '07:30', staff_clock_in_by = '07:30', register_cutoff_minutes = 60 where institution_id = $1`, [A.id]);
    const st = await applyStructure(tx, A.id, 'comprehensive', today);
    const dept = Object.fromEntries((await tx.query<any>('select id, name from departments where institution_id = $1', [A.id])).rows.map((r) => [r.name, r.id]));

    const member = (uid: string, role: string) => tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [A.id, uid, A.roleIds[role]]);
    let staffN = 0;
    const staffRow = async (fullName: string, jobTitle: string, opts: { userId?: string; email?: string; phone?: string; teaching?: boolean; dept?: string; tsc?: boolean } = {}) =>
      (
        await tx.query<{ id: string }>(
          `insert into staff (institution_id, user_id, staff_no, full_name, email, phone, tsc_no, job_title, is_teaching, department_id, employment_type) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
          [A.id, opts.userId ?? null, `STF-${String(++staffN).padStart(3, '0')}`, fullName, opts.email ?? null, opts.phone ?? `+2547${String(10000000 + Math.floor(R() * 89999999))}`, opts.tsc === false ? null : String(500000 + Math.floor(R() * 400000)), jobTitle, opts.teaching ?? true, opts.dept ? dept[opts.dept] : null, opts.teaching === false ? 'permanent' : pick(['permanent', 'permanent', 'permanent', 'bom'])],
        )
      ).rows[0].id;

    const uPrincipal = await user(tx, 'principal@mwangaza.test', 'Grace Wanjiku Mwangi', hash, '+254722100200');
    await member(uPrincipal, 'owner');
    await member(uPrincipal, 'principal');
    const sPrincipal = await staffRow('Grace Wanjiku Mwangi', 'Principal', { userId: uPrincipal, email: 'principal@mwangaza.test', teaching: false, dept: 'Administration' });
    const uDeputy = await user(tx, 'deputy@mwangaza.test', 'Peter Otieno Ochieng', hash);
    await member(uDeputy, 'deputy');
    const sDeputy = await staffRow('Peter Otieno Ochieng', 'Deputy Principal', { userId: uDeputy, email: 'deputy@mwangaza.test', dept: 'Mathematics' });
    const uBursar = await user(tx, 'bursar@mwangaza.test', 'Faith Chebet Rono', hash);
    await member(uBursar, 'finance');
    const sBursar = await staffRow('Faith Chebet Rono', 'Bursar', { userId: uBursar, email: 'bursar@mwangaza.test', teaching: false, dept: 'Administration', tsc: false });

    const uTeacher = await user(tx, 'teacher@mwangaza.test', 'Mary Wanjiru Kamau', hash);
    await member(uTeacher, 'teacher');
    const teacherDefs: [string, string, string[], string?][] = [
      ['Mary Wanjiru Kamau', 'Languages', ['English', 'Indigenous Language'], uTeacher],
      ['John Kiprotich Langat', 'Sciences', ['Integrated Science', 'Science & Technology']],
      ['Esther Nafula Wafula', 'Languages', ['Kiswahili']],
      ['David Omondi Owino', 'Mathematics', ['Mathematics']],
      ['Lucy Njeri Kariuki', 'Humanities', ['Social Studies', 'Religious Education']],
      ['Hassan Ali Juma', 'Mathematics', ['Mathematics', 'Pre-Technical Studies']],
      ['Rose Achieng Onyango', 'Creative Arts & Sports', ['Creative Arts', 'Creative Arts & Sports']],
      ['Samuel Mutua Mueni', 'Sciences', ['Agriculture & Nutrition', 'Integrated Science']],
      ['Agnes Moraa Kerubo', 'Languages', ['English', 'Kiswahili']],
      ['Joseph Barasa Wekesa', 'Humanities', ['Social Studies', 'Religious Education']],
      ['Caroline Jepkosgei Rotich', 'Sciences', ['Science & Technology', 'Environmental Activities']],
      ['Michael Njoroge Gitau', 'Creative Arts & Sports', ['Creative Arts & Sports', 'Pre-Technical Studies']],
    ];
    const teachers: { id: string; name: string; subjects: string[] }[] = [];
    for (const [name, d, subs, uid] of teacherDefs) {
      const email = uid ? 'teacher@mwangaza.test' : `${name.split(' ')[0].toLowerCase()}.${name.split(' ').at(-1)!.toLowerCase()}@mwangaza.test`;
      teachers.push({ id: await staffRow(name, 'Teacher', { userId: uid, email, dept: d }), name, subjects: subs });
    }
    const support = [await staffRow('Daniel Kibet Kosgei', 'Lab Technician', { teaching: false, tsc: false }), await staffRow('Mercy Wambui Maina', 'Librarian', { teaching: false, tsc: false })];

    // Classes (Grade 9 Blue deliberately has no class teacher → setup insight).
    const classDefs: [string, string, string | null][] = [
      ['Grade 4', 'East', teachers[10].id],
      ['Grade 4', 'West', teachers[8].id],
      ['Grade 5', 'East', teachers[4].id],
      ['Grade 6', 'East', teachers[6].id],
      ['Grade 7', 'Blue', teachers[1].id],
      ['Grade 8', 'Blue', teachers[0].id],
      ['Grade 9', 'Blue', null],
    ];
    const classes: { id: string; name: string; grade: number; stage: string; teacher: string | null }[] = [];
    for (const [lvl, stream, ct] of classDefs) {
      const L = st.levels[lvl];
      const name = `${lvl} ${stream}`;
      const id = (await tx.query<{ id: string }>(`insert into classes (institution_id, level_id, academic_year_id, name, stream, room, capacity, class_teacher_id) values ($1,$2,$3,$4,$5,$6,45,$7) returning id`, [A.id, L.id, st.yearId, name, stream, `Room ${classes.length + 4}`, ct])).rows[0].id;
      classes.push({ id, name, grade: Number(lvl.split(' ')[1]), stage: L.stage, teacher: ct });
      // Subject allocations: match teachers by specialty, leave a few gaps on purpose.
      const subs = (await tx.query<any>(`select id, name from subjects where institution_id = $1 and $2 = any(stages)`, [A.id, L.stage])).rows;
      for (const [i, s] of subs.entries()) {
        const candidates = teachers.filter((t) => t.subjects.includes(s.name));
        const teacher = name === 'Grade 9 Blue' && i % 3 === 0 ? null : candidates.length ? candidates[(classes.length + i) % candidates.length].id : null;
        await tx.query(`insert into class_subjects (institution_id, class_id, subject_id, teacher_id) values ($1,$2,$3,$4)`, [A.id, id, s.id, teacher]);
      }
    }

    // Learners + guardians + consent.
    let adm = 2100;
    const students: { id: string; classIdx: number; risk: number }[] = [];
    const guardianByPhone: string[] = [];
    for (const [ci, cls] of classes.entries()) {
      const n = 23 + Math.floor(R() * 6);
      for (let k = 0; k < n; k++) {
        const female = R() < 0.51;
        const first = female ? pick(F) : pick(M);
        const last = pick(S);
        const birthYear = Number(today.slice(0, 4)) - (cls.grade + 5) - (R() < 0.2 ? 1 : 0);
        const dob = `${birthYear}-${String(1 + Math.floor(R() * 12)).padStart(2, '0')}-${String(1 + Math.floor(R() * 28)).padStart(2, '0')}`;
        const sid = (
          await tx.query<{ id: string }>(
            `insert into students (institution_id, admission_no, upi, first_name, last_name, gender, date_of_birth, class_id, admitted_on) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
            [A.id, String(++adm), `A${String(Math.floor(R() * 1e6)).padStart(6, '0')}${female ? 'F' : 'M'}`, first, last, female ? 'female' : 'male', dob, cls.id, `${Number(today.slice(0, 4)) - (cls.grade - 3 > 0 ? cls.grade - 3 : 0)}-01-08`],
          )
        ).rows[0].id;
        const siblingOf = guardianByPhone.length && R() < 0.08 ? pick(guardianByPhone) : null;
        let gid = siblingOf;
        if (!gid) {
          const gFemale = R() < 0.6;
          gid = (
            await tx.query<{ id: string }>(`insert into guardians (institution_id, full_name, phone, relationship) values ($1,$2,$3,$4) returning id`, [
              A.id, `${gFemale ? pick(F) : pick(M)} ${last}`, `+2547${String(10000000 + Math.floor(R() * 89999999))}`, gFemale ? 'mother' : 'father',
            ])
          ).rows[0].id;
          guardianByPhone.push(gid);
        }
        await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary) values ($1,$2,$3,true)`, [A.id, sid, gid]);
        await insertMany(tx, 'consents', ['institution_id', 'student_id', 'guardian_id', 'purpose', 'granted', 'recorded_by'], [
          [A.id, sid, gid, 'core_records', true, uPrincipal],
          [A.id, sid, gid, 'parent_portal', true, uPrincipal],
          [A.id, sid, gid, 'sms_notifications', R() < 0.9, uPrincipal],
          [A.id, sid, gid, 'photos', R() < 0.7, uPrincipal],
        ]);
        students.push({ id: sid, classIdx: ci, risk: R() < 0.035 ? 0.4 : 0.03 });
      }
    }

    // Parent with two children (Grade 4 East + Grade 8 Blue), and learner accounts.
    const uParent = await user(tx, 'parent@mwangaza.test', 'Jane Akinyi Odhiambo', hash, '+254711222333');
    await member(uParent, 'parent');
    const gParent = (await tx.query<{ id: string }>(`insert into guardians (institution_id, user_id, full_name, phone, email, relationship) values ($1,$2,'Jane Akinyi Odhiambo','+254711222333','parent@mwangaza.test','mother') returning id`, [A.id, uParent])).rows[0].id;
    const parentChildren: string[] = [];
    const kid = async (classIdx: number, first: string, gender: string, dob: string, userId: string | null) => {
      const id = (await tx.query<{ id: string }>(`insert into students (institution_id, user_id, admission_no, first_name, last_name, gender, date_of_birth, class_id) values ($1,$2,$3,$4,'Odhiambo',$5,$6,$7) returning id`, [A.id, userId, String(++adm), first, gender, dob, classes[classIdx].id])).rows[0].id;
      await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary) values ($1,$2,$3,true)`, [A.id, id, gParent]);
      for (const p of ['core_records', 'parent_portal', 'sms_notifications'])
        await tx.query(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_by) values ($1,$2,$3,$4,true,$5)`, [A.id, id, gParent, p, uPrincipal]);
      students.push({ id, classIdx, risk: 0.03 });
      parentChildren.push(id);
      return id;
    };
    const uKid4 = await user(tx, 'learner@mwangaza.test', 'Zawadi Odhiambo', hash);
    await member(uKid4, 'student');
    await kid(0, 'Zawadi', 'female', `${Number(today.slice(0, 4)) - 9}-03-14`, uKid4);
    const uKid8 = await user(tx, 'student@mwangaza.test', 'Baraka Odhiambo', hash);
    await member(uKid8, 'student');
    await kid(5, 'Baraka', 'male', `${Number(today.slice(0, 4)) - 13}-07-02`, uKid8);

    // Learner attendance: 15 past school days + today (some registers still missing today).
    const notTakenToday = new Set([2, 6]); // Grade 5 East, Grade 9 Blue
    const rows: unknown[][] = [];
    const markerFor = (ci: number) => (classes[ci].teacher ? null : uDeputy);
    for (const d of days) {
      const isToday = d === today;
      for (const s of students) {
        if (isToday && (!isTodaySchoolDay || notTakenToday.has(s.classIdx))) continue;
        const dip = s.classIdx === 3 && past.slice(-4).includes(d) ? 0.17 : 0; // Grade 6 East illness cluster this week
        const r = R();
        const status = r < s.risk + dip ? 'absent' : r < s.risk + dip + 0.04 ? 'late' : 'present';
        const note = status === 'absent' && R() < 0.3 ? pick(['Unwell (guardian called)', 'Hospital appointment', 'Family function', null]) : null;
        rows.push([A.id, s.id, classes[s.classIdx].id, d, status, note, 'manual', markerFor(s.classIdx) ?? uTeacher, `${d}T05:${String(10 + Math.floor(R() * 40)).padStart(2, '0')}:00Z`]);
      }
    }
    await insertMany(tx, 'attendance_records', ['institution_id', 'student_id', 'class_id', 'date', 'status', 'note', 'method', 'recorded_by', 'recorded_at'], rows);

    // Staff clock-ins: mostly on time, one habitually late teacher, two absent today.
    const allStaff = [sPrincipal, sDeputy, sBursar, ...teachers.map((t) => t.id), ...support];
    const lateHabit = teachers[5].id;
    const absentToday = new Set([teachers[4].id, teachers[9].id]); // incl. class teacher of Grade 5 East
    const srows: unknown[][] = [];
    for (const d of days) {
      for (const sid of allStaff) {
        if (d === today && absentToday.has(sid)) continue;
        if (R() < 0.02) continue; // occasional absence
        const late = sid === lateHabit ? R() < 0.45 : R() < 0.06;
        const mins = late ? 7 * 60 + 35 + Math.floor(R() * 40) : 6 * 60 + 40 + Math.floor(R() * 48);
        const inAt = new Date(`${d}T00:00:00+03:00`);
        inAt.setMinutes(mins);
        const outAt = d === today ? null : new Date(inAt.getTime() + (9 * 60 + Math.floor(R() * 60)) * 60000).toISOString();
        srows.push([A.id, sid, d, inAt.toISOString(), outAt, R() < 0.85 ? 'qr' : 'manual', late ? 'late' : 'on_time', false]);
      }
    }
    await insertMany(tx, 'staff_attendance', ['institution_id', 'staff_id', 'date', 'clock_in_at', 'clock_out_at', 'method', 'status', 'self_reported'], srows);

    // Pending invitation for a teacher without an account (shows "invite pending").
    await tx.query(`insert into invitations (institution_id, email, full_name, role_id, staff_id, token_hash, invited_by, expires_at) values ($1,$2,$3,$4,$5,'seed-not-a-real-token-hash',$6, now() + interval '7 days')`, [
      A.id, 'john.langat@mwangaza.test', 'John Kiprotich Langat', A.roleIds.teacher, teachers[1].id, uPrincipal,
    ]);

    const ann: [string, string, string[], number][] = [
      ['Term 3 assessment week', 'Formative assessments for Grades 4–9 run next week. Class teachers should confirm that learner portfolios are up to date by Friday.', ['staff'], 2],
      ['Parents’ day: Saturday 9:00 am', 'We warmly invite all parents and guardians to meet class teachers, view learner portfolios and discuss progress. Tea will be served in the hall.', ['all'], 4],
      ['Health notice: flu cases in Grade 6', 'Several Grade 6 learners have flu-like symptoms. Please keep unwell children at home and inform the class teacher. Handwashing stations are available at every block.', ['parents', 'staff'], 1],
    ];
    for (const [title, body, audience, ago] of ann)
      await tx.query(`insert into announcements (institution_id, title, body, audience, published_by, published_at) values ($1,$2,$3,$4,$5, now() - ($6 || ' days')::interval)`, [A.id, title, body, audience, uPrincipal, String(ago)]);
    await tx.query(`insert into audit_log (institution_id, actor_user_id, action, entity, entity_id, data) values ($1,$2,'seed.loaded','institution',$3,'{"note":"Demo data"}')`, [A.id, uPrincipal, A.id]);

    // Module demo data (timetable, assessments, fees, messages) on top of the core school.
    const ctx: DemoContext = {
      institutionId: A.id,
      type: 'comprehensive',
      schoolName: 'Mwangaza Comprehensive School',
      support: {},
      today,
      pastDays: past,
      yearId: st.yearId,
      periodId: (await tx.query<{ id: string }>(`select id from academic_periods where institution_id = $1 and is_current`, [A.id])).rows[0].id,
      levels: st.levels,
      subjects: st.subjects,
      classes: classes.map((c) => ({ id: c.id, name: c.name, grade: c.grade, stage: c.stage, teacherId: c.teacher })),
      students: students.map((s) => ({ id: s.id, classId: classes[s.classIdx].id, classIdx: s.classIdx })),
      teachers,
      staffIds: { principal: sPrincipal, deputy: sDeputy, bursar: sBursar, all: allStaff },
      users: { principal: uPrincipal, deputy: uDeputy, bursar: uBursar, teacher: uTeacher, parent: uParent },
      parentChildren,
      rand: R,
    };
    for (const seed of DEMO_SEEDS) await seed(tx, ctx);

    // ══════════════ Institution B: Lakeview Senior School (isolation tenant) ══════════════
    const B = await createInstitution(tx, { name: 'Lakeview Senior School', type: 'senior', curriculum: 'CBE', region: 'Kisumu', motto: 'Excellence and integrity' });
    await tx.query(`update institutions set primary_color = '#0f766e' where id = $1`, [B.id]);
    const stB = await applyStructure(tx, B.id, 'senior', today, ['Grade 10', 'Grade 11']);
    const uB = await user(tx, 'principal@lakeview.test', 'Thomas Ouma Okello', hash);
    await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3),($1,$2,$4)`, [B.id, uB, B.roleIds.owner, B.roleIds.principal]);
    await tx.query(`insert into staff (institution_id, user_id, staff_no, full_name, email, job_title, is_teaching) values ($1,$2,'STF-001','Thomas Ouma Okello','principal@lakeview.test','Principal',false)`, [B.id, uB]);
    let admB = 500;
    for (const lvl of ['Grade 10', 'Grade 11']) {
      const cid = (await tx.query<{ id: string }>(`insert into classes (institution_id, level_id, academic_year_id, name, stream) values ($1,$2,$3,$4,'STEM') returning id`, [B.id, stB.levels[lvl].id, stB.yearId, `${lvl} STEM`])).rows[0].id;
      for (let k = 0; k < 10; k++) {
        const female = R() < 0.5;
        await tx.query(`insert into students (institution_id, admission_no, first_name, last_name, gender, class_id) values ($1,$2,$3,$4,$5,$6)`, [B.id, String(++admB), female ? pick(F) : pick(M), pick(S), female ? 'female' : 'male', cid]);
      }
    }

    // ══════════════ EduOS Network ══════════════
    // Mwangaza opts in; Lakeview stays private (the default). A handful of smaller peer
    // schools share anonymised aggregates so benchmarks clear the k-anonymity threshold.
    await tx.query(
      `insert into network_profiles (institution_id, listed, share_benchmarks, headline, about, highlights, open_to, updated_by)
       values ($1, true, true, $2, $3, $4, $5, $6)`,
      [A.id, 'A comprehensive CBE school in Embakasi, Grades 4–9',
        'We run a strong Junior School science programme and a weekly reading hour. Happy to host peer visits for schools starting Grade 9 pathways.',
        ['Junior School science labs', 'Weekly reading hour', 'Grade 9 pathway guidance'], ['peer_visits', 'resource_sharing', 'joint_events'], uPrincipal],
    );
    const peerDefs: [string, InstitutionType, string, number, number, string, string[], string[]][] = [
      ['Riverside Junior School', 'junior', 'Nairobi', 0.95, 0.9, 'Junior School in Kasarani focused on STEM clubs', ['Robotics club', 'Parent reading circles'], ['peer_visits', 'joint_events']],
      ['Tumaini Comprehensive School', 'comprehensive', 'Kiambu', 0.92, 0.8, 'Day school in Thika with a growing Junior School', ['Agriculture project', 'Music festival finalists'], ['resource_sharing', 'teacher_exchange']],
      ['Bidii Primary School', 'primary', 'Nakuru', 0.9, 0.86, 'Public primary school with 30 years of community roots', ['School feeding programme'], ['peer_visits', 'resource_sharing']],
      ['Uzima Comprehensive School', 'comprehensive', 'Mombasa', 0.88, 0.75, 'Coastal comprehensive school, PP1 to Grade 9', ['Swimming programme', 'Kiswahili drama'], ['joint_events']],
      ['Elimu Bora Academy', 'comprehensive', 'Machakos', 0.94, 0.92, 'Private comprehensive school with small classes', ['Coding from Grade 4', 'Mentorship programme'], ['peer_visits', 'teacher_exchange']],
      ['Upendo Junior School', 'junior', 'Kisumu', 0.86, 0.7, 'Junior School by the lake, strong in sports', ['Athletics', 'Environmental club'], ['joint_events', 'resource_sharing']],
      ['Nuru Comprehensive School', 'comprehensive', 'Nairobi', 0.91, 0.84, 'Comprehensive school in Kibra building digital literacy', ['Community library', 'Digital literacy lab'], ['resource_sharing', 'peer_visits']],
    ];
    const peerIds: string[] = [];
    for (const [pi, [name, type, region, attRate, punctRate, headline, highlights, openTo]] of peerDefs.entries()) {
      const P = await createInstitution(tx, { name, type, curriculum: 'CBE', region, email: `info@${name.split(' ')[0].toLowerCase()}.test` });
      peerIds.push(P.id);
      const lv = type === 'junior' ? ['Grade 7', 'Grade 8'] : ['Grade 5', 'Grade 6'];
      const stP = await applyStructure(tx, P.id, type, today, lv);
      const staffIds: string[] = [];
      for (let k = 0; k < 4; k++)
        staffIds.push((await tx.query<{ id: string }>(`insert into staff (institution_id, staff_no, full_name, job_title, is_teaching) values ($1,$2,$3,'Teacher',true) returning id`, [P.id, `STF-${k + 1}`, `${pick([...F, ...M])} ${pick(S)}`])).rows[0].id);
      const att: unknown[][] = [];
      for (const [li, lvl] of lv.entries()) {
        const cid = (await tx.query<{ id: string }>(`insert into classes (institution_id, level_id, academic_year_id, name, stream, class_teacher_id) values ($1,$2,$3,$4,'A',$5) returning id`, [P.id, stP.levels[lvl].id, stP.yearId, `${lvl} A`, staffIds[li]])).rows[0].id;
        // Some peers miss the odd register, so register completion varies between schools.
        const markedDays = past.filter(() => R() < 0.99 - pi * 0.02);
        for (let k = 0; k < 14; k++) {
          const female = R() < 0.5;
          const sid = (await tx.query<{ id: string }>(`insert into students (institution_id, admission_no, first_name, last_name, gender, class_id) values ($1,$2,$3,$4,$5,$6) returning id`, [P.id, String(1000 * (pi + 1) + li * 100 + k), female ? pick(F) : pick(M), pick(S), female ? 'female' : 'male', cid])).rows[0].id;
          for (const d of markedDays) {
            const r = R();
            att.push([P.id, sid, cid, d, r < attRate ? (r < attRate - 0.05 ? 'present' : 'late') : 'absent']);
          }
        }
      }
      await insertMany(tx, 'attendance_records', ['institution_id', 'student_id', 'class_id', 'date', 'status'], att);
      const sa: unknown[][] = [];
      for (const sid of staffIds)
        for (const d of past) {
          const onTime = R() < punctRate;
          sa.push([P.id, sid, d, `${d}T04:${onTime ? '20' : '50'}:00Z`, onTime ? 'on_time' : 'late']);
        }
      await insertMany(tx, 'staff_attendance', ['institution_id', 'staff_id', 'date', 'clock_in_at', 'status'], sa);
      await tx.query(
        `insert into network_profiles (institution_id, listed, share_benchmarks, headline, highlights, open_to) values ($1, true, true, $2, $3, $4)`,
        [P.id, headline, highlights, openTo],
      );
    }
    const peerUser = await user(tx, 'head@elimubora.test', 'Ruth Wangari Ndegwa', hash);
    const peerRole = (await tx.query<{ id: string }>(`select id from roles where institution_id = $1 and key = 'principal'`, [peerIds[4]])).rows[0].id;
    await tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [peerIds[4], peerUser, peerRole]);
    await tx.query(
      `insert into network_connections (from_institution_id, to_institution_id, purpose, message, created_by, created_at) values ($1,$2,'peer_visits',$3,$4, now() - interval '1 day')`,
      [peerIds[4], A.id, 'We are opening Grade 9 next year and would love to visit your Junior School science labs with two of our teachers. Any Thursday in the next month works for us.', peerUser],
    );
    await tx.query(
      `insert into network_connections (from_institution_id, to_institution_id, purpose, message, status, created_by, responded_by, created_at, responded_at)
       values ($1,$2,'resource_sharing',$3,'accepted',$4,$4, now() - interval '9 days', now() - interval '7 days')`,
      [A.id, peerIds[6], 'Could we share Grade 6 Kiswahili reading materials? We have a set of graded readers we can lend in return.', uPrincipal],
    );
  });
}
