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
export type InstitutionType = 'primary' | 'comprehensive' | 'junior' | 'senior' | 'secondary' | 'tvet' | 'college' | 'university';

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
  stageLabel: string; // e.g. "CBE Comprehensive (PP1 – Grade 9)"
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
function make(base: { learner: [string, string]; teacher: [string, string]; subject: [string, string]; klass: [string, string]; level: string; period: string; head: string; guardian: string | [string, string]; reportCard: string; register: string; stageLabel: string }): Terms {
  const [g, gs] = Array.isArray(base.guardian) ? base.guardian : [base.guardian, `${base.guardian}s`];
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
  tvet: make({ learner: ['trainee', 'trainees'], teacher: ['trainer', 'trainers'], subject: ['unit', 'units'], klass: ['class', 'classes'], level: 'level', period: 'term', head: 'Principal', guardian: 'sponsor', reportCard: 'progress report', register: 'register', stageLabel: 'TVET (Levels 4 – 6)' }),
  college: make({ learner: ['student', 'students'], teacher: ['lecturer', 'lecturers'], subject: ['unit', 'units'], klass: ['class', 'classes'], level: 'level', period: 'term', head: 'Principal', guardian: 'sponsor', reportCard: 'progress report', register: 'register', stageLabel: 'College (Certificate & Diploma)' }),
  university: make({ learner: ['student', 'students'], teacher: ['lecturer', 'lecturers'], subject: ['unit', 'units'], klass: ['cohort', 'cohorts'], level: 'year of study', period: 'semester', head: 'Vice-Chancellor', guardian: 'sponsor', reportCard: 'transcript', register: 'attendance list', stageLabel: 'University (Years 1 – 4)' }),
};

// Kiswahili as used in Kenyan schools: mwanafunzi, mwalimu, darasa, muhula, mzazi, rejista…
const SHULE = { learner: ['mwanafunzi', 'wanafunzi'] as [string, string], teacher: ['mwalimu', 'walimu'] as [string, string], klass: ['darasa', 'madarasa'] as [string, string], level: 'gredi', period: 'muhula', guardian: ['mzazi', 'wazazi'] as [string, string], reportCard: 'ripoti', register: 'rejista' };
const ENEO: [string, string] = ['eneo la kujifunzia', 'maeneo ya kujifunzia'];
const SOMO: [string, string] = ['somo', 'masomo'];
const KITENGO: [string, string] = ['kitengo', 'vitengo'];
const MFADHILI: [string, string] = ['mfadhili', 'wafadhili'];

export const TERMS_SW: Record<InstitutionType, Terms> = {
  primary: make({ ...SHULE, subject: ENEO, head: 'Mwalimu Mkuu', stageLabel: 'Shule ya Msingi CBE (PP1 – Gredi 6)' }),
  comprehensive: make({ ...SHULE, subject: ENEO, head: 'Mkuu wa Shule', stageLabel: 'Shule Kamili CBE (PP1 – Gredi 9)' }),
  junior: make({ ...SHULE, subject: ENEO, head: 'Mkuu wa Shule', stageLabel: 'Shule ya Sekondari Msingi CBE (Gredi 7 – 9)' }),
  senior: make({ ...SHULE, subject: SOMO, head: 'Mkuu wa Shule', stageLabel: 'Shule ya Sekondari ya Juu CBE (Gredi 10 – 12)' }),
  secondary: make({ ...SHULE, subject: SOMO, level: 'kidato', head: 'Mkuu wa Shule', stageLabel: 'Sekondari (8-4-4, Kidato 1 – 4)' }),
  tvet: make({ ...SHULE, teacher: ['mkufunzi', 'wakufunzi'], subject: KITENGO, level: 'ngazi', head: 'Mkuu wa Taasisi', guardian: MFADHILI, reportCard: 'ripoti ya maendeleo', stageLabel: 'TVET (Ngazi 4 – 6)' }),
  college: make({ ...SHULE, teacher: ['mhadhiri', 'wahadhiri'], subject: KITENGO, level: 'ngazi', head: 'Mkuu wa Chuo', guardian: MFADHILI, reportCard: 'ripoti ya maendeleo', stageLabel: 'Chuo (Cheti na Stashahada)' }),
  university: make({ ...SHULE, teacher: ['mhadhiri', 'wahadhiri'], subject: KITENGO, klass: ['kundi', 'makundi'], level: 'mwaka wa masomo', head: 'Makamu wa Chansela', guardian: MFADHILI, reportCard: 'nakala ya matokeo', register: 'orodha ya mahudhurio', stageLabel: 'Chuo Kikuu (Mwaka 1 – 4)' }),
};

export const TYPE_ORDER: InstitutionType[] = ['primary', 'comprehensive', 'junior', 'senior', 'secondary', 'tvet', 'college', 'university'];
export const TYPE_NAME: Record<InstitutionType, string> = {
  primary: 'Primary school', comprehensive: 'Comprehensive school', junior: 'Junior school', senior: 'Senior / high school (CBE)',
  secondary: 'Secondary school (8-4-4)', tvet: 'TVET institute', college: 'College', university: 'University',
};

export function termsFor(type: string | null | undefined, lang: 'en' | 'sw' = 'en'): Terms {
  const table = lang === 'sw' ? TERMS_SW : TERMS;
  return table[(type as InstitutionType) ?? 'comprehensive'] ?? table.comprehensive;
}

export function useTerms(): Terms {
  const { me } = useAuth();
  return termsFor(me?.institution?.type);
}
