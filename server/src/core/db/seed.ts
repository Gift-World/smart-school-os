import { seedDemoProfiles } from '../../experience/profiles/demo.js';
/**
 * Development seed. Creates fully populated, isolated sample institutions with realistic
 * Kenyan data (Mwangaza Comprehensive plus one school of every other type: primary, CBE
 * senior, 8-4-4 secondary, TVET and university), the minimal Lakeview isolation tenant,
 * a handful of smaller Owlbrain Network peer schools, and Charles, the overall admin who is
 * Owner and Principal in every sample institution (Principal only in Mwangaza).
 * Demo sign-in accounts and their shared development password are documented
 * in README.md ("Demo accounts"). These are test-only values.
 */
import { withSystem, type Tx } from './client.js';
import { hashPassword } from '../identity/crypto.js';
import { createInstitution } from '../tenancy/bootstrap.js';
import { presetFor, departmentKind, type InstitutionType } from '../../operations/academics/presets.js';
import { sickTeacherIndex } from '../../operations/timetable/seed.js';
import { randomUUID } from 'node:crypto';
import { localDate, addDays, lastSchoolDays, clock } from '../lib/time.js';
import { DEMO_SEEDS } from './seed-hooks.js';
import type { DemoContext, SupportRole } from './seed-context.js';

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
  const sem = p.periodKind === 'semester';
  const periods = sem
    ? [['Semester 1', `${year}-01-12`, `${year}-04-30`], ['Semester 2', `${year}-05-11`, `${year}-08-28`], ['Semester 3', t3s, t3e]]
    : [['Term 1', `${year}-01-05`, `${year}-04-02`], ['Term 2', `${year}-04-27`, `${year}-07-31`], ['Term 3', t3s, t3e]];
  const y = (await tx.query<{ id: string }>(`insert into academic_years (institution_id, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,true) returning id`, [instId, year, `${year}-01-05`, t3e])).rows[0].id;
  for (const [i, [name, s, e]] of periods.entries())
    await tx.query(`insert into academic_periods (institution_id, academic_year_id, kind, name, starts_on, ends_on, is_current) values ($1,$2,$3,$4,$5,$6,$7)`, [instId, y, sem ? 'semester' : 'term', name, s, e, i === 2]);
  const levels: Record<string, { id: string; stage: string }> = {};
  for (const [i, l] of p.levels.entries()) {
    if (onlyLevels && !onlyLevels.includes(l.name)) continue;
    levels[l.name] = { id: (await tx.query<{ id: string }>(`insert into levels (institution_id, name, stage, sort_order) values ($1,$2,$3,$4) returning id`, [instId, l.name, l.stage, i])).rows[0].id, stage: l.stage };
  }
  const subjects: Record<string, string> = {};
  for (const s of p.subjects) subjects[s.name] = (await tx.query<{ id: string }>(`insert into subjects (institution_id, name, code, kind, stages) values ($1,$2,$3,$4,$5) returning id`, [instId, s.name, s.code ?? null, s.kind, s.stages])).rows[0].id;
  for (const d of p.departments) await tx.query(`insert into departments (institution_id, name, kind) values ($1,$2,$3)`, [instId, d, departmentKind(d)]);
  return { yearId: y, levels, subjects };
}

// ══════════════ Sample institutions: one fully populated school of every other type ══════════════

/** Staff clock-in rows: mostly on time, the odd late morning; staff in `absentToday` do not clock in today. */
function clockIns(instId: string, staffIds: string[], days: string[], today: string, R: () => number, absentToday: Set<string>, lateHabit?: string) {
  const rows: unknown[][] = [];
  for (const d of days)
    for (const sid of staffIds) {
      if (d === today && absentToday.has(sid)) continue;
      if (d !== today && R() < 0.02) continue;
      const late = sid === lateHabit ? R() < 0.4 : R() < 0.05;
      const mins = late ? 7 * 60 + 35 + Math.floor(R() * 40) : 6 * 60 + 35 + Math.floor(R() * 50);
      const inAt = new Date(`${d}T00:00:00+03:00`);
      inAt.setMinutes(mins);
      const outAt = d === today ? null : new Date(inAt.getTime() + (9 * 60 + Math.floor(R() * 60)) * 60000).toISOString();
      rows.push([instId, sid, d, inAt.toISOString(), outAt, R() < 0.85 ? 'qr' : 'manual', late ? 'late' : 'on_time', false]);
    }
  return rows;
}

type Person = [fullName: string, jobTitle: string];
interface SampleClass { level: string; name: string; stream: string; teacher: number; size: number; room: string; subjects?: string[] }
interface SampleSchool {
  key: string; // email domain: principal@<key>.test
  name: string;
  type: Exclude<InstitutionType, 'combined' | 'international'>;
  curriculum: string;
  region: string;
  motto: string;
  color: string;
  phone: string;
  seed: number;
  startsAt: string;
  staffPrefix: string;
  tsc: boolean;
  principal: Person;
  deputy: Person;
  bursar: Person;
  teacherTitle: string;
  /** [0] is the demo teacher (teacher@<key>.test); an `email` gives that teacher an account too. */
  teachers: { name: string; dept: string; subjects: string[]; email?: string }[];
  support: Partial<Record<SupportRole, Person>>;
  others: Person[];
  classes: SampleClass[];
  age: (grade: number) => number;
  admissionNo: (cls: SampleClass, grade: number, seq: number, year: number) => string;
  upi: boolean;
  guardianRel: (R: () => number, female: boolean) => string;
  parent: { name: string; phone: string; relationship: string; children: { classIdx: number; first: string; gender: 'female' | 'male'; account: boolean }[] };
  risk: number;
  notTakenToday: number[];
  announcements: [title: string, body: string, audience: string[], daysAgo: number][];
}

/** Whole years a learner in this grade has been at the institution (for admitted_on). */
const yearsIn = (type: InstitutionType, grade: number) =>
  type === 'primary' ? grade : type === 'secondary' ? grade - 1 : type === 'senior' ? grade - 10 : type === 'university' ? grade - 1 : 0;
const gradeOf = (level: string) => (level.startsWith('PP') ? 0 : Number(/\d+/.exec(level)?.[0] ?? 0));
const parentRel = (R: () => number, female: boolean) => (R() < 0.08 ? 'guardian' : female ? 'mother' : 'father');

const SAMPLE_SCHOOLS: SampleSchool[] = [
  // ───────────── Primary (PP1–Grade 6, CBE learning areas)
  {
    key: 'hekima', name: 'Hekima Primary School', type: 'primary', curriculum: 'CBE', region: 'Nakuru', motto: 'Wisdom begins here', color: '#16a34a', phone: '+254722400100',
    seed: 1101, startsAt: '07:45', staffPrefix: 'HPS', tsc: true,
    principal: ['Margaret Wanjiru Kibe', 'Headteacher'], deputy: ['Daniel Kiplagat Too', 'Deputy Headteacher'], bursar: ['Caroline Akoth Ochieng', 'Bursar'],
    teacherTitle: 'Teacher',
    teachers: [
      { name: 'Naomi Wairimu Gathoni', dept: 'Languages', subjects: ['English', 'Kiswahili', 'Indigenous Language'] },
      { name: 'Esther Muthoni Kinyua', dept: 'Languages', subjects: ['Language Activities', 'Mathematical Activities', 'Environmental Activities', 'Creative Activities', 'Religious Activities'] },
      { name: 'Beatrice Atieno Ouma', dept: 'Languages', subjects: ['Language Activities', 'Mathematical Activities', 'Environmental Activities', 'Creative Activities', 'Religious Activities'] },
      { name: 'Joseph Kamau Ndirangu', dept: 'Mathematics', subjects: ['Mathematics', 'Environmental Activities', 'Creative Activities'] },
      { name: 'Lilian Chepngetich Bett', dept: 'Languages', subjects: ['English', 'Kiswahili', 'Indigenous Language', 'Religious Education'] },
      { name: 'Patrick Mutiso Musyoka', dept: 'Mathematics', subjects: ['Mathematics', 'Creative Activities', 'Creative Arts'] },
      { name: 'Agnes Nekesa Simiyu', dept: 'Sciences', subjects: ['Science & Technology', 'Agriculture & Nutrition'], email: 'agnes.simiyu@hekima.test' },
      { name: 'Kennedy Otieno Okoth', dept: 'Humanities', subjects: ['Mathematics', 'Social Studies'] },
      { name: 'Ruth Njambi Waweru', dept: 'Humanities', subjects: ['English', 'Religious Education', 'Social Studies'] },
      { name: 'Stephen Kipkemboi Rotich', dept: 'Creative Arts & Sports', subjects: ['Creative Arts', 'Agriculture & Nutrition', 'Environmental Activities'] },
    ],
    support: {
      driver: ['Peter Mwaura Kimani', 'School Bus Driver'], cook: ['Josephine Kemunto Nyakundi', 'Head Cook'], security: ['Samson Ole Sankale', 'Security Guard'],
      nurse: ['Gladys Jeptoo Kirui', 'School Nurse'], librarian: ['Brian Ochieng Owuor', 'Librarian'],
    },
    others: [['Francis Mutua Kilonzo', 'Groundsman'], ['Jane Wangari Mugo', 'Cleaner']],
    classes: [
      { level: 'PP1', name: 'PP1 Green', stream: 'Green', teacher: 1, size: 9, room: 'ECDE 1' },
      { level: 'PP2', name: 'PP2 Green', stream: 'Green', teacher: 2, size: 10, room: 'ECDE 2' },
      { level: 'Grade 1', name: 'Grade 1 Green', stream: 'Green', teacher: 3, size: 10, room: 'Room 1' },
      { level: 'Grade 2', name: 'Grade 2 Green', stream: 'Green', teacher: 4, size: 9, room: 'Room 2' },
      { level: 'Grade 3', name: 'Grade 3 Green', stream: 'Green', teacher: 5, size: 10, room: 'Room 3' },
      { level: 'Grade 4', name: 'Grade 4 Green', stream: 'Green', teacher: 0, size: 10, room: 'Room 4' },
      { level: 'Grade 5', name: 'Grade 5 Green', stream: 'Green', teacher: 6, size: 9, room: 'Room 5' },
      { level: 'Grade 6', name: 'Grade 6 Green', stream: 'Green', teacher: 7, size: 10, room: 'Room 6' },
    ],
    age: (g) => g + 5, admissionNo: (_c, _g, n) => String(4100 + n), upi: true, guardianRel: parentRel,
    parent: { name: 'Lucy Wambui Njoroge', phone: '+254711300401', relationship: 'mother', children: [{ classIdx: 6, first: 'Wanjiru', gender: 'female', account: true }, { classIdx: 3, first: 'Amani', gender: 'male', account: false }] },
    risk: 0.03, notTakenToday: [4],
    announcements: [
      ['Grade 6 KPSEA practice papers', 'Grade 6 learners sit KPSEA practice papers next Tuesday and Wednesday. Please ensure they come with a geometry set and two pencils.', ['parents', 'staff'], 2],
      ['Sports day on Friday', 'Our inter-house sports day starts at 9:00 am on Friday. PP1 and PP2 learners have their own races at 10:30 am. Parents are welcome.', ['all'], 4],
      ['School bus: new Lanet route', 'From Monday the school bus adds a Lanet stop at 6:50 am. Ask the office for the updated route card.', ['parents'], 6],
    ],
  },
  // ───────────── CBE Senior School (Grade 10–12, pathways)
  {
    key: 'imara', name: 'Imara Senior School', type: 'senior', curriculum: 'CBE', region: 'Uasin Gishu', motto: 'Strength through knowledge', color: '#7c3aed', phone: '+254722400200',
    seed: 2202, startsAt: '07:30', staffPrefix: 'ISS', tsc: true,
    principal: ['Joseph Kiprono Tanui', 'Principal'], deputy: ['Alice Wanjiku Ndung’u', 'Deputy Principal (Academics)'], bursar: ['Robert Kipchumba Ruto', 'Bursar'],
    teacherTitle: 'Teacher',
    teachers: [
      { name: 'Winnie Chepkemoi Kiprop', dept: 'Languages', subjects: ['English', 'Literature in English'] },
      { name: 'Geoffrey Kibet Cheruiyot', dept: 'Mathematics', subjects: ['Mathematics'] },
      { name: 'Sarah Jebet Kosgei', dept: 'Sciences', subjects: ['Biology', 'Chemistry'], email: 'sarah.kosgei@imara.test' },
      { name: 'Felix Odhiambo Ogola', dept: 'Sciences', subjects: ['Physics', 'Mathematics'] },
      { name: 'Hellen Nasimiyu Barasa', dept: 'Languages', subjects: ['Kiswahili', 'Christian Religious Education'] },
      { name: 'Collins Kiprotich Sang', dept: 'Technical & Applied Sciences', subjects: ['Computer Science', 'Physics'] },
      { name: 'Janet Wangui Macharia', dept: 'Humanities & Social Sciences', subjects: ['History & Citizenship', 'Geography'] },
      { name: 'Moses Lagat Kiptanui', dept: 'Creative Arts & Sports', subjects: ['Physical Education', 'Sports & Recreation', 'Community Service Learning'] },
      { name: 'Eunice Awuor Odera', dept: 'Sciences', subjects: ['Chemistry', 'Biology'] },
      { name: 'Dominic Wafula Makokha', dept: 'Humanities & Social Sciences', subjects: ['Business Studies', 'Geography', 'Community Service Learning'] },
      { name: 'Irene Mumbi Gachanja', dept: 'Creative Arts & Sports', subjects: ['Music & Dance', 'Fine Arts', 'English'] },
    ],
    support: {
      driver: ['Wilson Kiptoo Chirchir', 'School Bus Driver'], cook: ['Rose Chelagat Biwott', 'Head Cook'], security: ['Benard Simiyu Wanyonyi', 'Security Supervisor'],
      nurse: ['Pauline Jepchumba Keter', 'School Nurse'], librarian: ['Daniel Omwenga Nyamweya', 'Librarian'],
    },
    others: [['Kipchirchir Arap Korir', 'Lab Technician'], ['Mary Jelagat Rono', 'Matron']],
    classes: [
      { level: 'Grade 10', name: 'Grade 10 STEM', stream: 'STEM', teacher: 1, size: 15, room: 'Block A1', subjects: ['Biology', 'Chemistry', 'Physics'] },
      { level: 'Grade 10', name: 'Grade 10 Social Sciences', stream: 'Social Sciences', teacher: 4, size: 13, room: 'Block A2', subjects: ['History & Citizenship', 'Geography', 'Business Studies'] },
      { level: 'Grade 11', name: 'Grade 11 STEM', stream: 'STEM', teacher: 0, size: 14, room: 'Block B1', subjects: ['Chemistry', 'Physics', 'Computer Science'] },
      { level: 'Grade 11', name: 'Grade 11 Arts & Sports', stream: 'Arts & Sports Science', teacher: 7, size: 12, room: 'Block B2', subjects: ['Sports & Recreation', 'Music & Dance', 'Fine Arts'] },
      { level: 'Grade 12', name: 'Grade 12 STEM', stream: 'STEM', teacher: 2, size: 14, room: 'Block C1', subjects: ['Biology', 'Chemistry', 'Computer Science'] },
      { level: 'Grade 12', name: 'Grade 12 Social Sciences', stream: 'Social Sciences', teacher: 6, size: 13, room: 'Block C2', subjects: ['History & Citizenship', 'Christian Religious Education', 'Literature in English'] },
    ],
    age: (g) => g + 5, admissionNo: (_c, g, n) => `IM/${g}/${String(n).padStart(3, '0')}`, upi: true, guardianRel: parentRel,
    parent: { name: 'Esther Jeruto Kipsang', phone: '+254711300402', relationship: 'mother', children: [{ classIdx: 4, first: 'Kevin', gender: 'male', account: true }, { classIdx: 1, first: 'Faith', gender: 'female', account: false }] },
    risk: 0.025, notTakenToday: [3],
    announcements: [
      ['Grade 10 pathway review', 'Grade 10 learners meet their pathway advisers on Thursday to review subject choices for Grade 11. Parents may book a call with the Career Guidance office.', ['all'], 2],
      ['Science fair entries', 'STEM learners: county science and engineering fair entries close next Friday. See Mrs Kosgei in the Chemistry lab.', ['staff'], 3],
      ['Closing day and fees', 'School closes for the holiday on the date in the calendar. Please clear the balance of this term’s fees before closing day.', ['parents'], 5],
    ],
  },
  // ───────────── 8-4-4 Secondary (Form 1–4, KCSE; being phased out)
  {
    key: 'kisima', name: 'Kisima Secondary School', type: 'secondary', curriculum: '8-4-4 (KCSE, phasing out)', region: 'Meru', motto: 'Drink deep from the well of knowledge', color: '#b45309', phone: '+254722400300',
    seed: 3303, startsAt: '07:15', staffPrefix: 'KSS', tsc: true,
    principal: ['Francis Mugambi Kiogora', 'Principal'], deputy: ['Grace Karimi Muthomi', 'Deputy Principal'], bursar: ['Silas Kimathi Mwirigi', 'Bursar'],
    teacherTitle: 'Teacher',
    teachers: [
      { name: 'Ann Kawira Mutwiri', dept: 'Languages', subjects: ['English', 'CRE'] },
      { name: 'Gerald Mwenda Kirimi', dept: 'Mathematics', subjects: ['Mathematics', 'Physics'], email: 'gerald.kirimi@kisima.test' },
      { name: 'Purity Nkatha Murungi', dept: 'Sciences', subjects: ['Biology', 'Chemistry'] },
      { name: 'Lawrence Gitonga Mbaabu', dept: 'Languages', subjects: ['Kiswahili', 'History & Government'] },
      { name: 'Doreen Kendi Mugambi', dept: 'Sciences', subjects: ['Chemistry', 'Physics', 'Mathematics'] },
      { name: 'Martin Muriuki Kaburu', dept: 'Humanities', subjects: ['Geography', 'Business Studies'] },
      { name: 'Caroline Makena Kinoti', dept: 'Technical & Applied Subjects', subjects: ['Agriculture', 'Biology'] },
      { name: 'Timothy Koome Mwiti', dept: 'Technical & Applied Subjects', subjects: ['Computer Studies', 'Mathematics'] },
      { name: 'Jane Gacheri Riungu', dept: 'Languages', subjects: ['English', 'Kiswahili'] },
      { name: 'Isaac Mutuma Gikunda', dept: 'Humanities', subjects: ['History & Government', 'CRE', 'Geography'] },
    ],
    support: {
      driver: ['John Murithi Kaaria', 'School Bus Driver'], cook: ['Mary Nkirote Kobia', 'Head Cook'], security: ['Patrick Mutwiri Ntongai', 'Security Guard'],
      nurse: ['Lydia Kagendo Muriithi', 'School Nurse'], librarian: ['Evans Mutugi Njagi', 'Librarian'],
    },
    others: [['Japheth Mwenda Kiriinya', 'Lab Technician']],
    classes: [
      { level: 'Form 1', name: 'Form 1 East', stream: 'East', teacher: 1, size: 18, room: 'F1 East',
        subjects: ['English', 'Kiswahili', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'History & Government', 'Geography', 'CRE', 'Business Studies', 'Agriculture'] },
      { level: 'Form 2', name: 'Form 2 East', stream: 'East', teacher: 3, size: 19, room: 'F2 East',
        subjects: ['English', 'Kiswahili', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'History & Government', 'Geography', 'CRE', 'Business Studies', 'Agriculture'] },
      { level: 'Form 3', name: 'Form 3 East', stream: 'East', teacher: 0, size: 19, room: 'F3 East',
        subjects: ['English', 'Kiswahili', 'Mathematics', 'Biology', 'Chemistry', 'Physics', 'History & Government', 'CRE', 'Agriculture', 'Computer Studies'] },
      { level: 'Form 4', name: 'Form 4 East', stream: 'East', teacher: 2, size: 18, room: 'F4 East',
        subjects: ['English', 'Kiswahili', 'Mathematics', 'Biology', 'Chemistry', 'Geography', 'CRE', 'Business Studies', 'Computer Studies'] },
    ],
    age: (g) => g + 13, admissionNo: (_c, _g, n) => String(6200 + n), upi: true, guardianRel: parentRel,
    parent: { name: 'Charity Kananu Muthuri', phone: '+254711300403', relationship: 'mother', children: [{ classIdx: 3, first: 'Brian', gender: 'male', account: true }, { classIdx: 1, first: 'Joy', gender: 'female', account: false }] },
    risk: 0.03, notTakenToday: [1],
    announcements: [
      ['8-4-4 transition notice', 'Kisima follows the 8-4-4 (KCSE) curriculum, which Kenya is phasing out as CBE learners reach Senior School. Current Form 1 to Form 4 students complete KCSE as planned.', ['all'], 7],
      ['Form 4 KCSE rehearsal', 'Form 4 students sit KCSE rehearsal papers from Monday. Practicals for Biology and Chemistry run in the afternoons.', ['parents', 'staff'], 2],
      ['Academic clinic on Saturday', 'Subject teachers hold an academic clinic for Form 3 and Form 4 parents on Saturday from 9:00 am.', ['parents'], 4],
    ],
  },
  // ───────────── TVET (KNQF Levels 4–6)
  {
    key: 'mlima', name: 'Mlima Technical and Vocational College', type: 'tvet', curriculum: 'CBET (KNQF Levels 4–6)', region: 'Kiambu', motto: 'Skills for life and work', color: '#0369a1', phone: '+254722400400',
    seed: 4404, startsAt: '08:00', staffPrefix: 'MTVC', tsc: false,
    principal: ['Elizabeth Nyambura Gichuru', 'Principal'], deputy: ['Paul Kamande Mungai', 'Deputy Principal (Academics)'], bursar: ['Ann Wambui Kiragu', 'Finance Officer'],
    teacherTitle: 'Trainer',
    teachers: [
      { name: 'Lydia Wangeci Ndegwa', dept: 'ICT', subjects: ['Computer Networking', 'Database Management'] },
      { name: 'Peter Njuguna Gitau', dept: 'ICT', subjects: ['Web Design & Development', 'Systems Analysis & Design', 'Digital Literacy'] },
      { name: 'Mercy Wairimu Kinuthia', dept: 'Business Studies', subjects: ['Principles of Management', 'Business Law', 'Principles of Marketing'] },
      { name: 'James Mburu Karanja', dept: 'Business Studies', subjects: ['Financial Accounting', 'Entrepreneurship'] },
      { name: 'Samuel Kariuki Njenga', dept: 'Electrical & Electronic Engineering', subjects: ['Electrical Installation Technology', 'Electrical Principles'], email: 'samuel.njenga@mlima.test' },
      { name: 'Dennis Macharia Wainaina', dept: 'Electrical & Electronic Engineering', subjects: ['Technical Drawing', 'Workshop Technology', 'Occupational Safety & Health'] },
      { name: 'Joseph Kung’u Mwaura', dept: 'Building & Civil Engineering', subjects: ['Plumbing Technology', 'Pipe Fitting & Installation', 'Building Materials'] },
      { name: 'Teresia Njeri Gachie', dept: 'Hospitality & Institutional Management', subjects: ['Food Production', 'Kitchen Hygiene & Safety'] },
      { name: 'Monica Wanjiku Kiarie', dept: 'Hospitality & Institutional Management', subjects: ['Food & Beverage Service', 'Communication Skills', 'Entrepreneurship'] },
      { name: 'Anthony Kimani Ngugi', dept: 'Liberal Studies', subjects: ['Communication Skills', 'Digital Literacy', 'Occupational Safety & Health'] },
    ],
    support: {
      driver: ['Simon Gathogo Kuria', 'Institute Driver'], cook: ['Hannah Wanjiru Muriuki', 'Catering Supervisor'], security: ['Julius Ochieng Agutu', 'Security Officer'],
      nurse: ['Rachel Wanjira Mbugua', 'Institute Nurse'], librarian: ['George Mwangi Thuo', 'Librarian'],
    },
    others: [['Stanley Kinyanjui Mbugua', 'Workshop Technician'], ['Catherine Wanjiku Gathii', 'Registrar']],
    classes: [
      { level: 'Level 6 (Diploma)', name: 'Diploma in ICT · Level 6', stream: 'ICT', teacher: 0, size: 17, room: 'ICT Lab 1',
        subjects: ['Computer Networking', 'Database Management', 'Web Design & Development', 'Systems Analysis & Design', 'Communication Skills', 'Entrepreneurship', 'Digital Literacy'] },
      { level: 'Level 6 (Diploma)', name: 'Diploma in Business Management · Level 6', stream: 'Business Studies', teacher: 2, size: 16, room: 'Lecture Hall 2',
        subjects: ['Principles of Management', 'Financial Accounting', 'Business Law', 'Principles of Marketing', 'Communication Skills', 'Entrepreneurship', 'Digital Literacy'] },
      { level: 'Level 5 (Craft Certificate)', name: 'Certificate in Electrical Installation · Level 5', stream: 'Electrical & Electronic Engineering', teacher: 4, size: 16, room: 'Electrical Workshop',
        subjects: ['Electrical Installation Technology', 'Electrical Principles', 'Technical Drawing', 'Workshop Technology', 'Communication Skills', 'Occupational Safety & Health', 'Digital Literacy'] },
      { level: 'Level 5 (Craft Certificate)', name: 'Certificate in Plumbing · Level 5', stream: 'Building & Civil Engineering', teacher: 6, size: 14, room: 'Plumbing Workshop',
        subjects: ['Plumbing Technology', 'Pipe Fitting & Installation', 'Building Materials', 'Technical Drawing', 'Occupational Safety & Health', 'Communication Skills'] },
      { level: 'Level 4 (Artisan)', name: 'Artisan in Food & Beverage · Level 4', stream: 'Hospitality & Institutional Management', teacher: 7, size: 15, room: 'Training Kitchen',
        subjects: ['Food Production', 'Food & Beverage Service', 'Kitchen Hygiene & Safety', 'Occupational Safety & Health', 'Entrepreneurship'] },
    ],
    age: (g) => g + 14, admissionNo: (c, g, n) => `MTVC/${c.stream.split(/[ &]/)[0].slice(0, 3).toUpperCase()}/L${g}/${String(n).padStart(3, '0')}`, upi: false,
    guardianRel: (R, female) => (R() < 0.15 ? 'sponsor' : female ? 'mother' : 'father'),
    parent: { name: 'Susan Njeri Kahiga', phone: '+254711300404', relationship: 'mother', children: [{ classIdx: 2, first: 'Ian', gender: 'male', account: true }, { classIdx: 4, first: 'Tracy', gender: 'female', account: false }] },
    risk: 0.05, notTakenToday: [3],
    announcements: [
      ['CDACC assessment dates', 'Level 5 and Level 6 trainees: TVET CDACC competency assessments start in two weeks. Confirm your registration with the Registrar by Friday.', ['all'], 2],
      ['Industrial attachment placements', 'Trainees due for attachment next term should collect placement letters from the Liaison Office. Employers in Thika and Ruiru have confirmed 40 slots.', ['all'], 5],
      ['Workshop safety audit', 'Heads of department: the annual workshop safety audit is on Wednesday. Please make sure PPE registers are up to date.', ['staff'], 1],
    ],
  },
  // ───────────── University (semesters, schools, programmes, cohorts, coded units)
  {
    key: 'kilele', name: 'Kilele University', type: 'university', curriculum: 'University (semester system)', region: 'Machakos', motto: 'Reaching higher', color: '#be123c', phone: '+254722400500',
    seed: 5505, startsAt: '08:00', staffPrefix: 'KU', tsc: false,
    principal: ['Prof. Jacob Musyoki Mutinda', 'Vice-Chancellor'], deputy: ['Prof. Anne Ndunge Mwangangi', 'Deputy Vice-Chancellor (Academic Affairs)'], bursar: ['Stephen Muli Kitavi', 'Finance Officer'],
    teacherTitle: 'Lecturer',
    teachers: [
      { name: 'Dr. Catherine Mwende Musyoka', dept: 'School of Computing & Informatics', subjects: ['Data Structures & Algorithms', 'Introduction to Programming', 'Object-Oriented Programming'] },
      { name: 'Prof. Peter Mutua Kilonzo', dept: 'School of Computing & Informatics', subjects: ['Artificial Intelligence', 'Distributed Systems', 'Final Year Project'] },
      { name: 'Dr. Josephine Ndinda Mutiso', dept: 'School of Computing & Informatics', subjects: ['Database Systems', 'Software Engineering', 'Information Security'] },
      { name: 'Brian Kiprop Ngetich', dept: 'School of Computing & Informatics', subjects: ['Operating Systems', 'Computer Networks', 'Computer Organisation'] },
      { name: 'Dr. Agnes Mueni Wambua', dept: 'School of Computing & Informatics', subjects: ['Discrete Mathematics', 'Calculus I', 'Probability & Statistics'], email: 'agnes.wambua@kilele.test' },
      { name: 'Kelvin Otieno Ouma', dept: 'School of Computing & Informatics', subjects: ['Mobile Application Development', 'Introduction to Programming', 'Final Year Project'] },
      { name: 'Dr. Lucy Kavata Nzioka', dept: 'School of Business & Economics', subjects: ['Principles of Accounting', 'Financial Accounting'] },
      { name: 'Daniel Musau Kioko', dept: 'School of Business & Economics', subjects: ['Microeconomics', 'Macroeconomics', 'Business Mathematics'] },
      { name: 'Faith Mwikali Kyalo', dept: 'School of Business & Economics', subjects: ['Introduction to Management', 'Principles of Marketing', 'Business Law', 'Entrepreneurship & Innovation'] },
      { name: 'Joshua Kimeu Nthenge', dept: 'Common University Units', subjects: ['Communication Skills', 'HIV/AIDS & Society', 'Entrepreneurship & Innovation'] },
    ],
    // Universities in the demo skip the bus driver and cook (catering is outsourced).
    support: { security: ['Wycliffe Mutinda Mbithi', 'Chief Security Officer'], nurse: ['Beatrice Kanini Muema', 'Health Centre Nurse'], librarian: ['Ruth Mbithe Ndolo', 'University Librarian'] },
    others: [['Dr. Simon Kituku Nzomo', 'Academic Registrar'], ['Rose Nduku Mumo', 'Dean of Students']],
    classes: [
      { level: 'Year 1', name: 'BSc Computer Science · Year 1', stream: 'BSc Computer Science', teacher: 4, size: 15, room: 'LH 1',
        subjects: ['Introduction to Programming', 'Discrete Mathematics', 'Computer Organisation', 'Calculus I', 'Communication Skills', 'HIV/AIDS & Society'] },
      { level: 'Year 2', name: 'BSc Computer Science · Year 2', stream: 'BSc Computer Science', teacher: 0, size: 14, room: 'LH 2',
        subjects: ['Data Structures & Algorithms', 'Object-Oriented Programming', 'Database Systems', 'Probability & Statistics', 'Entrepreneurship & Innovation'] },
      { level: 'Year 3', name: 'BSc Computer Science · Year 3', stream: 'BSc Computer Science', teacher: 2, size: 13, room: 'Computing Lab 1',
        subjects: ['Operating Systems', 'Computer Networks', 'Software Engineering', 'Mobile Application Development'] },
      { level: 'Year 4', name: 'BSc Computer Science · Year 4', stream: 'BSc Computer Science', teacher: 1, size: 12, room: 'Computing Lab 2',
        subjects: ['Artificial Intelligence', 'Distributed Systems', 'Information Security', 'Final Year Project'] },
      { level: 'Year 1', name: 'Bachelor of Commerce · Year 1', stream: 'Bachelor of Commerce', teacher: 6, size: 15, room: 'LH 3',
        subjects: ['Principles of Accounting', 'Microeconomics', 'Business Mathematics', 'Introduction to Management', 'Communication Skills', 'HIV/AIDS & Society'] },
      { level: 'Year 2', name: 'Bachelor of Commerce · Year 2', stream: 'Bachelor of Commerce', teacher: 7, size: 13, room: 'LH 4',
        subjects: ['Financial Accounting', 'Business Law', 'Principles of Marketing', 'Macroeconomics', 'Entrepreneurship & Innovation'] },
    ],
    age: (g) => g + 18,
    admissionNo: (c, g, n, y) => `${c.stream.startsWith('BSc') ? 'CSC' : 'BCM'}/${String(n).padStart(4, '0')}/${y - g + 1}`,
    upi: false,
    guardianRel: (R, female) => (R() < 0.3 ? 'sponsor' : female ? 'mother' : 'father'),
    parent: { name: 'Peter Kyalo Ndambuki', phone: '+254711300405', relationship: 'sponsor', children: [{ classIdx: 1, first: 'Ivy', gender: 'female', account: true }] },
    risk: 0.07, notTakenToday: [3],
    announcements: [
      ['End of semester examinations', 'End of semester examinations start in two weeks. Students with fee balances must clear them to receive examination cards.', ['all'], 3],
      ['Senate: results processing', 'Lecturers: CAT marks for all units must be uploaded by Friday so that departments can process provisional results.', ['staff'], 1],
      ['Career fair at the Great Hall', 'Over 30 employers, including banks and tech companies, exhibit at the Great Hall on Thursday from 10:00 am. Fourth years should bring CVs.', ['all'], 6],
    ],
  },
];

async function seedSampleSchool(tx: Tx, def: SampleSchool, hash: string, today: string, days: string[]): Promise<string> {
  const R = rng(def.seed);
  const pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)];
  const past = days.slice(0, -1);
  const isTodaySchoolDay = days.at(-1) === today;
  const year = Number(today.slice(0, 4));
  const mail = (local: string) => `${local}@${def.key}.test`;
  const phone = () => `+2547${String(10000000 + Math.floor(R() * 89999999))}`;

  const I = await createInstitution(tx, { name: def.name, type: def.type, curriculum: def.curriculum, region: def.region, phone: def.phone, email: mail('info'), motto: def.motto });
  await tx.query(`update institutions set primary_color = $2 where id = $1`, [I.id, def.color]);
  await tx.query(`update attendance_policies set configured = true, school_starts_at = $2, staff_clock_in_by = $2, register_cutoff_minutes = 60 where institution_id = $1`, [I.id, def.startsAt]);
  const st = await applyStructure(tx, I.id, def.type, today, [...new Set(def.classes.map((c) => c.level))]);
  const dept = Object.fromEntries((await tx.query<any>('select id, name from departments where institution_id = $1', [I.id])).rows.map((r) => [r.name, r.id]));
  const member = (uid: string, role: string) => tx.query(`insert into memberships (institution_id, user_id, role_id) values ($1,$2,$3)`, [I.id, uid, I.roleIds[role]]);
  let staffN = 0;
  const staffRow = async (fullName: string, jobTitle: string, o: { userId?: string; email?: string; teaching?: boolean; dept?: string } = {}) =>
    (
      await tx.query<{ id: string }>(
        `insert into staff (institution_id, user_id, staff_no, full_name, email, phone, tsc_no, job_title, is_teaching, department_id, employment_type) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
        [I.id, o.userId ?? null, `${def.staffPrefix}-${String(++staffN).padStart(3, '0')}`, fullName, o.email ?? null, phone(), def.tsc && o.teaching !== false ? String(500000 + Math.floor(R() * 400000)) : null, jobTitle,
         o.teaching ?? true, o.dept ? (dept[o.dept] ?? null) : null, o.teaching === false ? 'permanent' : pick(['permanent', 'permanent', 'permanent', def.tsc ? 'bom' : 'contract'])],
      )
    ).rows[0].id;
  const account = async (email: string, fullName: string, role: string) => {
    const uid = await user(tx, email, fullName, hash);
    await member(uid, role);
    return uid;
  };

  // Leadership
  const uPrincipal = await account(mail('principal'), def.principal[0], 'principal');
  const sPrincipal = await staffRow(def.principal[0], def.principal[1], { userId: uPrincipal, email: mail('principal'), teaching: false, dept: 'Administration' });
  const uDeputy = await account(mail('deputy'), def.deputy[0], 'deputy');
  const sDeputy = await staffRow(def.deputy[0], def.deputy[1], { userId: uDeputy, email: mail('deputy'), teaching: false, dept: 'Administration' });
  const uBursar = await account(mail('bursar'), def.bursar[0], 'finance');
  const sBursar = await staffRow(def.bursar[0], def.bursar[1], { userId: uBursar, email: mail('bursar'), teaching: false, dept: def.type === 'university' ? 'Finance Office' : 'Administration' });

  // Teachers / trainers / lecturers
  const teachers: { id: string; name: string; subjects: string[]; userId: string | null }[] = [];
  for (const [i, t] of def.teachers.entries()) {
    const email = i === 0 ? mail('teacher') : t.email;
    const uid = email ? await account(email, t.name, 'teacher') : null;
    const id = await staffRow(t.name, def.teacherTitle, { userId: uid ?? undefined, email: email ?? mail(t.name.replace(/^(Dr|Prof)\. /, '').split(' ').filter((_, k, a) => k === 0 || k === a.length - 1).join('.').toLowerCase().replace(/[^a-z.]/g, '')), dept: t.dept });
    teachers.push({ id, name: t.name, subjects: t.subjects, userId: uid });
  }
  const uTeacher = teachers[0].userId!;

  // Support staff with accounts, and other staff without
  const support: DemoContext['support'] = {};
  for (const [role, [fullName, title]] of Object.entries(def.support) as [SupportRole, Person][]) {
    const uid = await account(mail(role), fullName, role);
    support[role] = { staffId: await staffRow(fullName, title, { userId: uid, email: mail(role), teaching: false, dept: 'Administration' }), userId: uid };
  }
  const others: string[] = [];
  for (const [fullName, title] of def.others) {
    // The matron signs in as the house parent (demo of the boarding house view).
    const login = title === 'Matron' ? { userId: await account(mail('matron'), fullName, 'house_parent'), email: mail('matron') } : {};
    others.push(await staffRow(fullName, title, { ...login, teaching: false, dept: title.includes('Registrar') && dept.Registry ? 'Registry' : 'Administration' }));
  }

  // Classes / cohorts with class teachers (year advisers) and subject allocations
  const classes: { id: string; name: string; grade: number; stage: string; teacher: string | null; def: SampleClass }[] = [];
  for (const [ci, c] of def.classes.entries()) {
    const L = st.levels[c.level];
    const teacher = teachers[c.teacher].id;
    const id = (await tx.query<{ id: string }>(`insert into classes (institution_id, level_id, academic_year_id, name, stream, room, capacity, class_teacher_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [I.id, L.id, st.yearId, c.name, c.stream, c.room, def.type === 'university' ? 120 : 45, teacher])).rows[0].id;
    classes.push({ id, name: c.name, grade: gradeOf(c.level), stage: L.stage, teacher, def: c });
    const all = (await tx.query<{ id: string; name: string }>(`select id, name from subjects where institution_id = $1 and $2 = any(stages) order by name`, [I.id, L.stage])).rows;
    // CBE Senior: core subjects (no pathway) plus the class's three electives.
    const core = def.type === 'senior' ? presetFor('senior').subjects.filter((s) => !s.pathway).map((s) => s.name) : [];
    const wanted = c.subjects ? [...core, ...c.subjects] : all.map((s) => s.name);
    const rows: unknown[][] = [];
    for (const [i, s] of all.filter((s) => wanted.includes(s.name)).entries()) {
      const own = teachers[c.teacher].subjects.includes(s.name) && i % 2 === 0 ? teachers[c.teacher] : null;
      const candidates = teachers.filter((t) => t.subjects.includes(s.name));
      const t = own ?? (candidates.length ? candidates[(ci + i) % candidates.length] : null);
      rows.push([I.id, id, s.id, t?.id ?? null]);
    }
    await insertMany(tx, 'class_subjects', ['institution_id', 'class_id', 'subject_id', 'teacher_id'], rows);
  }

  // Learners / trainees / students, guardians or sponsors, consents
  const students: { id: string; classIdx: number; risk: number }[] = [];
  const studentRows: unknown[][] = [], guardianRows: unknown[][] = [], linkRows: unknown[][] = [], consentRows: unknown[][] = [];
  const guardianIds: string[] = [];
  let seq = 0;
  for (const [ci, c] of classes.entries()) {
    for (let k = 0; k < c.def.size; k++) {
      const female = R() < 0.5;
      let first = female ? pick(F) : pick(M);
      const last = pick(S);
      if (last === 'Odhiambo' && (first === 'Baraka' || first === 'Zawadi')) first = female ? 'Imani' : 'Jabari'; // reserved for the Mwangaza demo family
      const birthYear = year - def.age(c.grade) - (R() < 0.25 ? 1 : 0);
      const dob = `${birthYear}-${String(1 + Math.floor(R() * 12)).padStart(2, '0')}-${String(1 + Math.floor(R() * 28)).padStart(2, '0')}`;
      const sid = randomUUID();
      seq++;
      studentRows.push([sid, I.id, null, def.admissionNo(c.def, c.grade, seq, year), def.upi ? `${def.key[0].toUpperCase()}${String(Math.floor(R() * 1e6)).padStart(6, '0')}${female ? 'F' : 'M'}` : null, first, last, female ? 'female' : 'male', dob, c.id, `${year - yearsIn(def.type, c.grade)}-01-08`]);
      let gid = guardianIds.length && R() < 0.06 ? pick(guardianIds) : null;
      if (!gid) {
        gid = randomUUID();
        const gFemale = R() < 0.6;
        guardianRows.push([gid, I.id, null, `${gFemale ? pick(F) : pick(M)} ${last}`, phone(), null, def.guardianRel(R, gFemale)]);
        guardianIds.push(gid);
      }
      linkRows.push([I.id, sid, gid, true]);
      consentRows.push([I.id, sid, gid, 'core_records', true, uPrincipal], [I.id, sid, gid, 'parent_portal', true, uPrincipal], [I.id, sid, gid, 'sms_notifications', R() < 0.9, uPrincipal], [I.id, sid, gid, 'photos', R() < 0.7, uPrincipal]);
      students.push({ id: sid, classIdx: ci, risk: R() < 0.04 ? def.risk * 10 : def.risk });
    }
  }

  // Demo parent (sponsor at the university) with children, one of whom has a learner account
  const uParent = await account(mail('parent'), def.parent.name, 'parent');
  const gParent = randomUUID();
  const surname = def.parent.name.split(' ').at(-1)!;
  guardianRows.push([gParent, I.id, uParent, def.parent.name, def.parent.phone, mail('parent'), def.parent.relationship]);
  const parentChildren: string[] = [];
  for (const ch of def.parent.children) {
    const c = classes[ch.classIdx];
    const uid = ch.account ? await account(mail('student'), `${ch.first} ${surname}`, 'student') : null;
    const sid = randomUUID();
    seq++;
    studentRows.push([sid, I.id, uid, def.admissionNo(c.def, c.grade, seq, year), null, ch.first, surname, ch.gender, `${year - def.age(c.grade)}-05-${String(10 + ch.classIdx).padStart(2, '0')}`, c.id, `${year - 1}-01-08`]);
    linkRows.push([I.id, sid, gParent, true]);
    for (const p of ['core_records', 'parent_portal', 'sms_notifications']) consentRows.push([I.id, sid, gParent, p, true, uPrincipal]);
    students.push({ id: sid, classIdx: ch.classIdx, risk: def.risk });
    parentChildren.push(sid);
  }
  await insertMany(tx, 'students', ['id', 'institution_id', 'user_id', 'admission_no', 'upi', 'first_name', 'last_name', 'gender', 'date_of_birth', 'class_id', 'admitted_on'], studentRows);
  await insertMany(tx, 'guardians', ['id', 'institution_id', 'user_id', 'full_name', 'phone', 'email', 'relationship'], guardianRows);
  await insertMany(tx, 'student_guardians', ['institution_id', 'student_id', 'guardian_id', 'is_primary'], linkRows);
  await insertMany(tx, 'consents', ['institution_id', 'student_id', 'guardian_id', 'purpose', 'granted', 'recorded_by'], consentRows);

  // Attendance: past school days + today (one class's register is still missing today)
  const notTaken = new Set(def.notTakenToday);
  const markerOf = (ci: number) => teachers.find((t) => t.id === classes[ci].teacher)?.userId ?? uDeputy;
  const att: unknown[][] = [];
  for (const d of days) {
    const isToday = d === today;
    for (const s of students) {
      if (isToday && (!isTodaySchoolDay || notTaken.has(s.classIdx))) continue;
      const r = R();
      const status = r < s.risk ? 'absent' : r < s.risk + 0.04 ? 'late' : 'present';
      const note = status === 'absent' && R() < 0.3 ? pick(['Unwell (guardian called)', 'Hospital appointment', 'Family function', null]) : null;
      att.push([I.id, s.id, classes[s.classIdx].id, d, status, note, 'manual', markerOf(s.classIdx), `${d}T05:${String(10 + Math.floor(R() * 40)).padStart(2, '0')}:00Z`]);
    }
  }
  await insertMany(tx, 'attendance_records', ['institution_id', 'student_id', 'class_id', 'date', 'status', 'note', 'method', 'recorded_by', 'recorded_at'], att);

  // Staff clock-ins: the teacher on sick leave today has not clocked in.
  const supportIds = Object.values(support).map((x) => x!.staffId);
  const allStaff = [sPrincipal, sDeputy, sBursar, ...teachers.map((t) => t.id), ...supportIds, ...others];
  const sick = teachers[sickTeacherIndex(teachers.length)].id;
  await insertMany(tx, 'staff_attendance', ['institution_id', 'staff_id', 'date', 'clock_in_at', 'clock_out_at', 'method', 'status', 'self_reported'], clockIns(I.id, allStaff, days, today, R, new Set([sick]), teachers[5].id));

  for (const [title, body, audience, ago] of def.announcements)
    await tx.query(`insert into announcements (institution_id, title, body, audience, published_by, published_at) values ($1,$2,$3,$4,$5, now() - ($6 || ' days')::interval)`, [I.id, title, body, audience, uPrincipal, String(ago)]);
  await tx.query(`insert into audit_log (institution_id, actor_user_id, action, entity, entity_id, data) values ($1,$2,'seed.loaded','institution',$3,'{"note":"Demo data"}')`, [I.id, uPrincipal, I.id]);

  const ctx: DemoContext = {
    institutionId: I.id,
    type: def.type,
    schoolName: def.name,
    support,
    today,
    pastDays: past,
    yearId: st.yearId,
    periodId: (await tx.query<{ id: string }>(`select id from academic_periods where institution_id = $1 and is_current`, [I.id])).rows[0].id,
    levels: st.levels,
    subjects: st.subjects,
    classes: classes.map((c) => ({ id: c.id, name: c.name, grade: c.grade, stage: c.stage, teacherId: c.teacher })),
    students: students.map((s) => ({ id: s.id, classId: classes[s.classIdx].id, classIdx: s.classIdx })),
    teachers: teachers.map(({ id, name, subjects }) => ({ id, name, subjects })),
    staffIds: { principal: sPrincipal, deputy: sDeputy, bursar: sBursar, all: allStaff },
    users: { principal: uPrincipal, deputy: uDeputy, bursar: uBursar, teacher: uTeacher, parent: uParent },
    parentChildren,
    rand: R,
  };
  for (const seed of DEMO_SEEDS) await seed(tx, ctx);
  return I.id;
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
    const uCharles = await user(tx, 'charles@eduos.test', 'Charles · Super Admin', hash, null, true);
    const charlesIn: string[] = []; // sample institutions, Mwangaza first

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
    const uRose = await user(tx, 'rose.onyango@mwangaza.test', 'Rose Achieng Onyango', hash);
    await member(uRose, 'teacher');
    const uCaroline = await user(tx, 'caroline.rotich@mwangaza.test', 'Caroline Jepkosgei Rotich', hash);
    await member(uCaroline, 'teacher');
    const teacherDefs: [string, string, string[], string?][] = [
      ['Mary Wanjiru Kamau', 'Languages', ['English', 'Indigenous Language'], uTeacher],
      ['John Kiprotich Langat', 'Sciences', ['Integrated Science', 'Science & Technology']],
      ['Esther Nafula Wafula', 'Languages', ['Kiswahili']],
      ['David Omondi Owino', 'Mathematics', ['Mathematics']],
      ['Lucy Njeri Kariuki', 'Humanities', ['Social Studies', 'Religious Education']],
      ['Hassan Ali Juma', 'Mathematics', ['Mathematics', 'Pre-Technical Studies']],
      ['Rose Achieng Onyango', 'Creative Arts & Sports', ['Creative Arts', 'Creative Arts & Sports'], uRose],
      ['Samuel Mutua Mueni', 'Sciences', ['Agriculture & Nutrition', 'Integrated Science']],
      ['Agnes Moraa Kerubo', 'Languages', ['English', 'Kiswahili']],
      ['Joseph Barasa Wekesa', 'Humanities', ['Social Studies', 'Religious Education']],
      ['Caroline Jepkosgei Rotich', 'Sciences', ['Science & Technology', 'Environmental Activities'], uCaroline],
      ['Michael Njoroge Gitau', 'Creative Arts & Sports', ['Creative Arts & Sports', 'Pre-Technical Studies']],
    ];
    const teachers: { id: string; name: string; subjects: string[] }[] = [];
    for (const [name, d, subs, uid] of teacherDefs) {
      const email = uid === uTeacher ? 'teacher@mwangaza.test' : `${name.split(' ')[0].toLowerCase()}.${name.split(' ').at(-1)!.toLowerCase()}@mwangaza.test`;
      teachers.push({ id: await staffRow(name, 'Teacher', { userId: uid, email, dept: d }), name, subjects: subs });
    }
    const uLibrarian = await user(tx, 'librarian@mwangaza.test', 'Mercy Wambui Maina', hash);
    await member(uLibrarian, 'librarian');
    const support = [await staffRow('Daniel Kibet Kosgei', 'Lab Technician', { teaching: false, tsc: false }), await staffRow('Mercy Wambui Maina', 'Librarian', { teaching: false, tsc: false, userId: uLibrarian, email: 'librarian@mwangaza.test' })];
    // Support staff with accounts (explicit phones and no TSC numbers: no PRNG draws, so the rest of the school is unchanged).
    const supportCtx: DemoContext['support'] = { librarian: { staffId: support[1], userId: uLibrarian } };
    const mwSupport: [SupportRole, string, string, string][] = [
      ['driver', 'Joseph Mwangi Kinyanjui', 'School Bus Driver', '+254722318840'],
      ['cook', 'Alice Wanjiku Njeri', 'Head Cook', '+254722318841'],
      ['security', 'Samuel Ole Kantai', 'Security Supervisor', '+254722318842'],
      ['nurse', 'Beatrice Moraa Nyaboke', 'School Nurse', '+254722318843'],
    ];
    for (const [role, fullName, title, phone] of mwSupport) {
      const email = `${role}@mwangaza.test`;
      const uid = await user(tx, email, fullName, hash, phone);
      await member(uid, role);
      supportCtx[role] = { staffId: await staffRow(fullName, title, { userId: uid, email, phone, teaching: false, tsc: false, dept: 'Administration' }), userId: uid };
    }

    // Storekeeper with an account (explicit phone: no PRNG draws).
    const uStore = await user(tx, 'storekeeper@mwangaza.test', 'Peter Otieno Ochieng', hash, '+254722318845');
    await member(uStore, 'storekeeper');
    await staffRow('Peter Otieno Ochieng', 'Storekeeper', { userId: uStore, email: 'storekeeper@mwangaza.test', phone: '+254722318845', teaching: false, tsc: false, dept: 'Administration' });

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
    // Support staff with accounts clock in every day (own PRNG, so the shared sequence is untouched).
    const supportIds = Object.values(supportCtx).map((x) => x!.staffId).filter((id) => id !== support[1]);
    await insertMany(tx, 'staff_attendance', ['institution_id', 'staff_id', 'date', 'clock_in_at', 'clock_out_at', 'method', 'status', 'self_reported'], clockIns(A.id, supportIds, days, today, rng(4242), new Set()));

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
      support: supportCtx,
      today,
      pastDays: past,
      yearId: st.yearId,
      periodId: (await tx.query<{ id: string }>(`select id from academic_periods where institution_id = $1 and is_current`, [A.id])).rows[0].id,
      levels: st.levels,
      subjects: st.subjects,
      classes: classes.map((c) => ({ id: c.id, name: c.name, grade: c.grade, stage: c.stage, teacherId: c.teacher })),
      students: students.map((s) => ({ id: s.id, classId: classes[s.classIdx].id, classIdx: s.classIdx })),
      teachers,
      staffIds: { principal: sPrincipal, deputy: sDeputy, bursar: sBursar, all: [...allStaff, ...supportIds] },
      users: { principal: uPrincipal, deputy: uDeputy, bursar: uBursar, teacher: uTeacher, parent: uParent },
      parentChildren,
      rand: R,
    };
    for (const seed of DEMO_SEEDS) await seed(tx, ctx);
    charlesIn.push(A.id);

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

    // ══════════════ Owlbrain Network ══════════════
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

    // ══════════════ Sample institutions of every other type (not in the network) ══════════════
    for (const def of SAMPLE_SCHOOLS) charlesIn.push(await seedSampleSchool(tx, def, hash, today, days));

    // A guardian of siblings has one consent decision per purpose (all rows share recorded_at,
    // so differing rows would make "latest consent" ambiguous).
    await tx.query(
      `update consents c set granted = x.g from (
         select guardian_id, purpose, bool_and(granted) as g from consents group by guardian_id, purpose having count(distinct granted) > 1
       ) x where c.guardian_id = x.guardian_id and c.purpose = x.purpose`,
    );

    // ══════════════ Charles: overall admin, Owner and Principal in every sample institution ══════════════
    // Memberships are back-dated in order so that signing in lands in Mwangaza first. In Mwangaza
    // he is Principal only: Grace stays the single Owner (the roles editor relies on that).
    for (const [i, instId] of charlesIn.entries())
      await tx.query(
        `insert into memberships (institution_id, user_id, role_id, created_at)
         select $1, $2, r.id, now() - (($3::int * 2 + (r.key = 'principal')::int) || ' minutes')::interval from roles r
         where r.institution_id = $1 and (r.key = 'principal' or (r.key = 'owner' and $1 <> $4))`,
        [instId, uCharles, 100 - i, A.id],
      );
    // Everything this seed creates is demo data: password-free demo sign-in may reach it, and it
    // never mixes with real schools that register later.
    await tx.query('update institutions set is_demo = true');
    await seedDemoProfiles(tx);
  });
}
