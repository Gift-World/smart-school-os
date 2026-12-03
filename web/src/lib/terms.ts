import { useAuth } from './auth';

/**
 * Words change with the institution type: a university has students, lecturers, units and
 * semesters; a CBE primary school has learners, teachers, learning areas and terms.
 * Use `const t = useTerms()` and write `t.learners`, `t.Teacher`, `t.subjects`…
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
  guardian: string; Guardian: string;
  reportCard: string; ReportCard: string;
  register: string;
  stageLabel: string; // e.g. "CBE Comprehensive (PP1 – Grade 9)"
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
function make(base: { learner: [string, string]; teacher: [string, string]; subject: [string, string]; klass: [string, string]; level: string; period: string; head: string; guardian: string; reportCard: string; register: string; stageLabel: string }): Terms {
  const [l, ls] = base.learner, [t, ts] = base.teacher, [s, ss] = base.subject, [k, ks] = base.klass;
  return {
    learner: l, learners: ls, Learner: cap(l), Learners: cap(ls),
    teacher: t, teachers: ts, Teacher: cap(t), Teachers: cap(ts),
    subject: s, subjects: ss, Subject: cap(s), Subjects: cap(ss),
    klass: k, classes: ks, Class: cap(k), Classes: cap(ks),
    level: base.level, Level: cap(base.level),
    period: base.period, Period: cap(base.period),
    head: base.head,
    guardian: base.guardian, Guardian: cap(base.guardian),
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

export const TYPE_ORDER: InstitutionType[] = ['primary', 'comprehensive', 'junior', 'senior', 'secondary', 'tvet', 'college', 'university'];
export const TYPE_NAME: Record<InstitutionType, string> = {
  primary: 'Primary school', comprehensive: 'Comprehensive school', junior: 'Junior school', senior: 'Senior / high school (CBE)',
  secondary: 'Secondary school (8-4-4)', tvet: 'TVET institute', college: 'College', university: 'University',
};

export function termsFor(type: string | null | undefined): Terms {
  return TERMS[(type as InstitutionType) ?? 'comprehensive'] ?? TERMS.comprehensive;
}

export function useTerms(): Terms {
  const { me } = useAuth();
  return termsFor(me?.institution?.type);
}
