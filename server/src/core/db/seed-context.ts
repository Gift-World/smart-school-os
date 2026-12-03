import type { Tx } from './client.js';

/**
 * What the core demo seed hands each module's seed function, once per sample institution:
 * Mwangaza Comprehensive (the main demo school) and one fully populated school of every
 * other type (primary, CBE senior, 8-4-4 secondary, TVET, university). Module seeds add
 * their own realistic data on top and must cope with every `type`: e.g. a university has
 * semesters, cohorts named "BSc Computer Science · Year 2", units with codes, lecturers and
 * sponsors instead of parents, and no bus driver or cook.
 */
export type SupportRole = 'driver' | 'cook' | 'security' | 'nurse' | 'librarian';

export interface DemoContext {
  institutionId: string;
  /** Institution type: module seeds must produce sensible data for every type. */
  type: 'primary' | 'comprehensive' | 'junior' | 'senior' | 'secondary' | 'tvet' | 'college' | 'university';
  schoolName: string;
  today: string; // YYYY-MM-DD, school-local
  pastDays: string[]; // past school days, oldest first (excludes today)
  yearId: string;
  periodId: string; // current term or semester ("Term 3" / "Semester 3")
  levels: Record<string, { id: string; stage: string }>; // by name, e.g. "Grade 4", "Form 3", "Year 2", "Level 6 (Diploma)"
  subjects: Record<string, string>; // subject id by name
  /** grade: the number in the level name (Grade 4 → 4, Form 3 → 3, Year 2 → 2, Level 6 → 6; PP1/PP2 → 0). */
  classes: { id: string; name: string; grade: number; stage: string; teacherId: string | null }[];
  students: { id: string; classId: string; classIdx: number }[];
  teachers: { id: string; name: string; subjects: string[] }[]; // teaching staff (teachers, trainers, lecturers); [0] is the demo teacher
  staffIds: { principal: string; deputy: string; bursar: string; all: string[] };
  users: { principal: string; deputy: string; bursar: string; teacher: string; parent: string }; // parent: a sponsor at the university
  parentChildren: string[]; // student ids of the demo parent's children (may be empty)
  /** Support staff with accounts, by role (bus driver, cook…). Missing roles are simply absent. */
  support: Partial<Record<SupportRole, { staffId: string; userId: string }>>;
  rand: () => number; // deterministic PRNG
}

export type DemoSeed = (tx: Tx, ctx: DemoContext) => Promise<void>;
