/** Grading, GPA and academic standing for higher education. Pure functions; scales are per-institution data. */

export interface GradeBand {
  letter: string;
  label: string;
  min: number; // lowest final mark (0–100) for this grade
  points: number; // grade points (A = 4 … E/F = 0)
  pass: boolean;
}

/** University default: A ≥ 70, B ≥ 60, C ≥ 50, D ≥ 40, E fail. */
export const UNIVERSITY_SCALE: GradeBand[] = [
  { letter: 'A', label: 'Excellent', min: 70, points: 4, pass: true },
  { letter: 'B', label: 'Good', min: 60, points: 3, pass: true },
  { letter: 'C', label: 'Satisfactory', min: 50, points: 2, pass: true },
  { letter: 'D', label: 'Pass', min: 40, points: 1, pass: true },
  { letter: 'E', label: 'Fail', min: 0, points: 0, pass: false },
];

/** TVET / CBET wording: distinction, credit, pass, not yet competent. */
export const TVET_SCALE: GradeBand[] = [
  { letter: 'D', label: 'Distinction', min: 80, points: 4, pass: true },
  { letter: 'C', label: 'Credit', min: 65, points: 3, pass: true },
  { letter: 'P', label: 'Pass', min: 50, points: 2, pass: true },
  { letter: 'NYC', label: 'Not yet competent', min: 0, points: 0, pass: false },
];

export const defaultScaleFor = (type: string) => (type === 'tvet' || type === 'college' ? TVET_SCALE : UNIVERSITY_SCALE);

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Final mark from CAT and exam percentages with configurable weights (e.g. 30 / 70). Null until both exist. */
export function finalMark(cat: number | null, exam: number | null, catWeight: number, examWeight: number): number | null {
  if (cat === null || exam === null || cat === undefined || exam === undefined) return null;
  return r2((cat * catWeight + exam * examWeight) / (catWeight + examWeight));
}

export function gradeFor(mark: number | null, scale: GradeBand[]): GradeBand | null {
  if (mark === null) return null;
  const sorted = [...scale].sort((a, b) => b.min - a.min);
  return sorted.find((b) => mark >= b.min) ?? sorted.at(-1) ?? null;
}

/** Credit-weighted grade point average. Units without a grade are ignored. */
export function gpa(units: { credits: number; points: number | null }[]): { gpa: number | null; credits: number; qualityPoints: number } {
  let credits = 0, qp = 0;
  for (const u of units) {
    if (u.points === null || u.points === undefined) continue;
    credits += u.credits;
    qp += u.credits * u.points;
  }
  return { gpa: credits ? r2(qp / credits) : null, credits, qualityPoints: r2(qp) };
}

export type Standing = 'good' | 'supplementary' | 'probation' | 'pending';
export const STANDING_LABEL: Record<Standing, string> = {
  good: 'Good standing', supplementary: 'Supplementary or retake required', probation: 'Academic probation', pending: 'No graded units yet',
};

/** Probation when CGPA is below the threshold; otherwise supplementary when any unit is failed and not yet passed. */
export function standingFor(cgpa: number | null, failedOutstanding: number, probationBelow: number): Standing {
  if (cgpa === null) return 'pending';
  if (cgpa < probationBelow) return 'probation';
  if (failedOutstanding > 0) return 'supplementary';
  return 'good';
}
