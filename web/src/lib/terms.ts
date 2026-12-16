import { useAuth } from './auth';

/**
 * Words change with the institution type: a university has students, lecturers, units and
 * semesters; a CBE primary school has learners, teachers, learning areas and terms.
 * Use `const t = useTerms()` and write `t.learners`, `t.Teacher`, `t.subjects`…
 *
 * Kiswahili words live here too (TERMS_SW). useTerms() stays English for the pages that are
 * not translated yet; translated pages get the words through useT() (lib/i18n), which fills
 * {learners}, {Teacher}, {klass}… in its strings with the words for the active language.
 */
export type InstitutionType = 'primary' | 'comprehensive' | 'junior' | 'senior' | 'secondary' | 'combined' | 'international' | 'tvet' | 'college' | 'university';

export interface Terms {
  learner: string; learners: string; Learner: string; Learners: string;
  teacher: string; teachers: string; Teacher: string; Teachers: string;
  subject: string; subjects: string; Subject: string; Subjects: string;
  klass: string; classes: string; Class: string; Classes: string;
  level: string; Level: string;
  period: string; Period: string;
  head: string; // principal / headteacher / vice-chancellor
  guardian: string; Guardian: string; guardians: string;
  reportCard: string; ReportCard: string;
  register: string;
  /** Departments in a school, schools or faculties in a university. */
  division: string; divisions: string; Division: string; Divisions: string;
  divisionHead: string; // Head of department, dean
  homework: string; Homework: string;
  stageLabel: string; // e.g. "CBE Comprehensive (PP1 – Grade 9)"
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
function make(base: { homework?: string; division?: [string, string]; divisionHead?: string; learner: [string, string]; teacher: [string, string]; subject: [string, string]; klass: [string, string]; level: string; period: string; head: string; guardian: string | [string, string]; reportCard: string; register: string; stageLabel: string }): Terms {
  const [g, gs] = Array.isArray(base.guardian) ? base.guardian : [base.guardian, `${base.guardian}s`];
  const [d, ds] = base.division ?? ['department', 'departments'];
  const [l, ls] = base.learner, [t, ts] = base.teacher, [s, ss] = base.subject, [k, ks] = base.klass;
  return {
    learner: l, learners: ls, Learner: cap(l), Learners: cap(ls),
    teacher: t, teachers: ts, Teacher: cap(t), Teachers: cap(ts),
    subject: s, subjects: ss, Subject: cap(s), Subjects: cap(ss),
    klass: k, classes: ks, Class: cap(k), Classes: cap(ks),
    level: base.level, Level: cap(base.level),
    period: base.period, Period: cap(base.period),
    head: base.head,
    guardian: g, Guardian: cap(g), guardians: gs,
    reportCard: base.reportCard, ReportCard: cap(base.reportCard),
    register: base.register,
    division: d, divisions: ds, Division: cap(d), Divisions: cap(ds), divisionHead: base.divisionHead ?? 'Head', homework: base.homework ?? 'homework', Homework: cap(base.homework ?? 'homework'),
    stageLabel: base.stageLabel,
  };
}

const SCHOOL = { learner: ['learner', 'learners'] as [string, string], teacher: ['teacher', 'teachers'] as [string, string], klass: ['class', 'classes'] as [string, string], level: 'grade', period: 'term', guardian: 'parent', reportCard: 'report card', register: 'register' };

export const TERMS: Record<InstitutionType, Terms> = {
  primary: make({ ...SCHOOL, subject: ['learning area', 'learning areas'], head: 'Headteacher', stageLabel: 'CBE Primary (PP1 – Grade 6)' }),
  comprehensive: make({ ...SCHOOL, subject: ['learning area', 'learning areas'], head: 'Principal', stageLabel: 'CBE Comprehensive (PP1 – Grade 9)' }),
  junior: make({ ...SCHOOL, subject: ['learning area', 'learning areas'], head: 'Principal', stageLabel: 'CBE Junior School (Grade 7 – 9)' }),
  senior: make({ ...SCHOOL, learner: ['student', 'students'], subject: ['subject', 'subjects'], head: 'Principal', stageLabel: 'CBE Senior School (Grade 10 – 12, pathways)' }),
  secondary: make({ ...SCHOOL, learner: ['student', 'students'], subject: ['subject', 'subjects'], level: 'form', head: 'Principal', stageLabel: 'Secondary (8-4-4, Form 1 – 4)' }),
  combined: make({ ...SCHOOL, subject: ['subject', 'subjects'], head: 'Principal', stageLabel: 'School with more than one section' }),
  international: make({ ...SCHOOL, subject: ['subject', 'subjects'], level: 'year group', head: 'Head of School', reportCard: 'school report', stageLabel: 'International school (Cambridge)' }),
  tvet: make({ learner: ['trainee', 'trainees'], teacher: ['trainer', 'trainers'], subject: ['unit', 'units'], klass: ['class', 'classes'], level: 'level', period: 'term', head: 'Principal', guardian: 'sponsor', reportCard: 'progress report', register: 'register', stageLabel: 'TVET (Levels 4 – 6)', homework: 'assignments' }),
  college: make({ learner: ['student', 'students'], teacher: ['lecturer', 'lecturers'], subject: ['unit', 'units'], klass: ['class', 'classes'], level: 'level', period: 'term', head: 'Principal', guardian: 'sponsor', reportCard: 'progress report', register: 'register', stageLabel: 'College (Certificate & Diploma)', homework: 'assignments' }),
  university: make({ learner: ['student', 'students'], teacher: ['lecturer', 'lecturers'], subject: ['unit', 'units'], klass: ['cohort', 'cohorts'], level: 'year of study', period: 'semester', head: 'Vice-Chancellor', guardian: 'sponsor', reportCard: 'transcript', register: 'attendance list', stageLabel: 'University (Years 1 – 4)', division: ['school', 'schools'], divisionHead: 'Dean', homework: 'assignments' }),
};

// Kiswahili as used in Kenyan schools: mwanafunzi, mwalimu, darasa, muhula, mzazi, rejista…
const SHULE = { homework: 'kazi ya nyumbani', learner: ['mwanafunzi', 'wanafunzi'] as [string, string], teacher: ['mwalimu', 'walimu'] as [string, string], klass: ['darasa', 'madarasa'] as [string, string], level: 'gredi', period: 'muhula', guardian: ['mzazi', 'wazazi'] as [string, string], reportCard: 'ripoti', register: 'rejista' };
const ENEO: [string, string] = ['eneo la kujifunzia', 'maeneo ya kujifunzia'];
const SOMO: [string, string] = ['somo', 'masomo'];
const KITENGO: [string, string] = ['kitengo', 'vitengo'];
const MFADHILI: [string, string] = ['mfadhili', 'wafadhili'];
const IDARA: [string, string] = ['idara', 'idara'];

export const TERMS_SW: Record<InstitutionType, Terms> = {
  primary: make({ ...SHULE, division: IDARA, subject: ENEO, head: 'Mwalimu Mkuu', stageLabel: 'Shule ya Msingi CBE (PP1 – Gredi 6)' }),
  comprehensive: make({ ...SHULE, division: IDARA, subject: ENEO, head: 'Mkuu wa Shule', stageLabel: 'Shule Kamili CBE (PP1 – Gredi 9)' }),
  junior: make({ ...SHULE, division: IDARA, subject: ENEO, head: 'Mkuu wa Shule', stageLabel: 'Shule ya Sekondari Msingi CBE (Gredi 7 – 9)' }),
  senior: make({ ...SHULE, division: IDARA, subject: SOMO, head: 'Mkuu wa Shule', stageLabel: 'Shule ya Sekondari ya Juu CBE (Gredi 10 – 12)' }),
  secondary: make({ ...SHULE, division: IDARA, subject: SOMO, level: 'kidato', head: 'Mkuu wa Shule', stageLabel: 'Sekondari (8-4-4, Kidato 1 – 4)' }),
  combined: make({ ...SHULE, division: IDARA, subject: SOMO, head: 'Mkuu wa Shule', stageLabel: 'Shule yenye sehemu zaidi ya moja' }),
  international: make({ ...SHULE, division: IDARA, subject: SOMO, level: 'mwaka', head: 'Mkuu wa Shule', stageLabel: 'Shule ya Kimataifa (Cambridge)' }),
  tvet: make({ ...SHULE, division: IDARA, teacher: ['mkufunzi', 'wakufunzi'], subject: KITENGO, level: 'ngazi', head: 'Mkuu wa Taasisi', guardian: MFADHILI, reportCard: 'ripoti ya maendeleo', stageLabel: 'TVET (Ngazi 4 – 6)', homework: 'kazi za masomo' }),
  college: make({ ...SHULE, division: IDARA, teacher: ['mhadhiri', 'wahadhiri'], subject: KITENGO, level: 'ngazi', head: 'Mkuu wa Chuo', guardian: MFADHILI, reportCard: 'ripoti ya maendeleo', stageLabel: 'Chuo (Cheti na Stashahada)', homework: 'kazi za masomo' }),
  university: make({ ...SHULE, teacher: ['mhadhiri', 'wahadhiri'], subject: KITENGO, klass: ['kundi', 'makundi'], level: 'mwaka wa masomo', head: 'Makamu wa Chansela', guardian: MFADHILI, reportCard: 'nakala ya matokeo', register: 'orodha ya mahudhurio', stageLabel: 'Chuo Kikuu (Mwaka 1 – 4)', division: ['kitivo', 'vitivo'], divisionHead: 'Mkuu wa kitivo', homework: 'kazi za masomo' }),
};

export const TYPE_ORDER: InstitutionType[] = ['primary', 'comprehensive', 'junior', 'senior', 'secondary', 'combined', 'international', 'tvet', 'college', 'university'];
export const TYPE_NAME: Record<InstitutionType, string> = {
  primary: 'Primary school', comprehensive: 'Comprehensive school', junior: 'Junior school', senior: 'Senior / high school (CBE)',
  secondary: 'Secondary school (8-4-4)', combined: 'School with several sections', international: 'International school', tvet: 'TVET institute', college: 'College', university: 'University',
};

const DIVISION: Record<string, [string, string, string]> = { department: ['department', 'departments', 'Head'], school: ['school', 'schools', 'Dean'], faculty: ['faculty', 'faculties', 'Dean'] };

/** divisionWord is what this school calls its academic groups, when it differs from its type's usual word. */
export function termsFor(type: string | null | undefined, lang: 'en' | 'sw' = 'en', divisionWord?: string | null): Terms {
  const table = lang === 'sw' ? TERMS_SW : TERMS;
  const base = table[(type as InstitutionType) ?? 'comprehensive'] ?? table.comprehensive;
  const d = lang === 'en' && divisionWord ? DIVISION[divisionWord] : null;
  return d ? { ...base, division: d[0], divisions: d[1], Division: cap(d[0]), Divisions: cap(d[1]), divisionHead: d[2] } : base;
}

export function useTerms(): Terms {
  const { me } = useAuth();
  return termsFor(me?.institution?.type, 'en', me?.institution?.divisionWord);
}
