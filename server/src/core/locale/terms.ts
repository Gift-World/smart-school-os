/**
 * Server-side wording per institution type (mirrors web/src/lib/terms.ts). Insight and
 * assistant text is written in school words; `localiseText()` rewrites it for TVET,
 * colleges and universities (students/trainees, lecturers/trainers, cohorts, sponsors…).
 */
type Pair = [RegExp, string];

const TERTIARY_COMMON: Pair[] = [
  [/\bGuardians\b/g, 'Sponsors'],
  [/\bguardians\b/g, 'sponsors'],
  [/\bGuardian\b/g, 'Sponsor'],
  [/\bguardian\b/g, 'sponsor'],
  [/\bparents\b/g, 'sponsors'],
  [/\bclass registers\b/g, 'attendance lists'],
  [/\bclass register\b/g, 'attendance list'],
  [/\bregisters\b/g, 'attendance lists'],
  [/\bregister\b/g, 'attendance list'],
];

const UNIVERSITY: Pair[] = [
  ...TERTIARY_COMMON,
  [/\bClass teachers\b/g, 'Cohort coordinators'],
  [/\bclass teachers\b/g, 'cohort coordinators'],
  [/\bClass teacher\b/g, 'Cohort coordinator'],
  [/\bclass teacher\b/g, 'cohort coordinator'],
  [/\bDeputy Principal\b/g, 'Deputy Vice-Chancellor'],
  [/\bPrincipal\b/g, 'Vice-Chancellor'],
  [/\bLearners\b/g, 'Students'],
  [/\blearners\b/g, 'students'],
  [/\bLearner\b/g, 'Student'],
  [/\blearner\b/g, 'student'],
  [/\bTeachers\b/g, 'Lecturers'],
  [/\bteachers\b/g, 'lecturers'],
  [/\bTeacher\b/g, 'Lecturer'],
  [/\bteacher\b/g, 'lecturer'],
  [/\bclasses\b/g, 'cohorts'],
  [/\bClasses\b/g, 'Cohorts'],
  [/\blearning areas?\b/g, (m: string) => (m.endsWith('s') ? 'units' : 'unit')] as unknown as Pair,
  [/\bterm\b/g, 'semester'],
];

const TVET: Pair[] = [
  ...TERTIARY_COMMON,
  [/\bClass teachers\b/g, 'Class trainers'],
  [/\bclass teachers\b/g, 'class trainers'],
  [/\bLearners\b/g, 'Trainees'],
  [/\blearners\b/g, 'trainees'],
  [/\bLearner\b/g, 'Trainee'],
  [/\blearner\b/g, 'trainee'],
  [/\bTeachers\b/g, 'Trainers'],
  [/\bteachers\b/g, 'trainers'],
  [/\bTeacher\b/g, 'Trainer'],
  [/\bteacher\b/g, 'trainer'],
  [/\blearning areas?\b/g, (m: string) => (m.endsWith('s') ? 'units' : 'unit')] as unknown as Pair,
];

const COLLEGE: Pair[] = [
  ...TERTIARY_COMMON,
  [/\bLearners\b/g, 'Students'],
  [/\blearners\b/g, 'students'],
  [/\bLearner\b/g, 'Student'],
  [/\blearner\b/g, 'student'],
  [/\bTeachers\b/g, 'Lecturers'],
  [/\bteachers\b/g, 'lecturers'],
  [/\bTeacher\b/g, 'Lecturer'],
  [/\bteacher\b/g, 'lecturer'],
  [/\blearning areas?\b/g, (m: string) => (m.endsWith('s') ? 'units' : 'unit')] as unknown as Pair,
];

const SECONDARY: Pair[] = [
  [/\bLearners\b/g, 'Students'],
  [/\blearners\b/g, 'students'],
  [/\bLearner\b/g, 'Student'],
  [/\blearner\b/g, 'student'],
  [/\blearning areas?\b/g, (m: string) => (m.endsWith('s') ? 'subjects' : 'subject')] as unknown as Pair,
];

const COMBINED: Pair[] = [
  [/\blearning areas?\b/g, (m: string) => (m.endsWith('s') ? 'subjects' : 'subject')] as unknown as Pair,
  [/\bLearning areas?\b/g, (m: string) => (m.endsWith('s') ? 'Subjects' : 'Subject')] as unknown as Pair,
];

const BY_TYPE: Record<string, Pair[]> = { combined: COMBINED, international: COMBINED, university: UNIVERSITY, college: COLLEGE, tvet: TVET, senior: SECONDARY, secondary: SECONDARY };

/** Rewrite school wording for the institution type. Schools (primary, junior, comprehensive) are unchanged. */
export function localiseText(text: string, type: string | null | undefined): string {
  const pairs = BY_TYPE[type ?? ''];
  if (!pairs || !text) return text;
  let out = text;
  for (const [re, rep] of pairs) out = out.replace(re, rep as any);
  return out;
}

/** Apply localiseText to every string field of an object (one level deep, plus arrays of {label,value}). */
export function localiseDeep<T>(value: T, type: string | null | undefined): T {
  if (!BY_TYPE[type ?? '']) return value;
  const walk = (v: any): any => {
    if (typeof v === 'string') return localiseText(v, type);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o: any = {};
      for (const [k, x] of Object.entries(v)) o[k] = k === 'href' || k === 'key' || k === 'id' || k === 'category' || k === 'status' || k === 'source' ? x : walk(x);
      return o;
    }
    return v;
  };
  return walk(value);
}
