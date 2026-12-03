import type { Tx } from './client.js';

/**
 * What the core demo seed hands each module's seed function for the main demo school
 * (Mwangaza Comprehensive). Module seeds add their own realistic data on top.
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
  periodId: string; // current term (Term 3)
  levels: Record<string, { id: string; stage: string }>; // by name, e.g. "Grade 4"
  subjects: Record<string, string>; // subject id by name
  classes: { id: string; name: string; grade: number; stage: string; teacherId: string | null }[];
  students: { id: string; classId: string; classIdx: number }[];
  teachers: { id: string; name: string; subjects: string[] }[]; // teaching staff ids
  staffIds: { principal: string; deputy: string; bursar: string; all: string[] };
  users: { principal: string; deputy: string; bursar: string; teacher: string; parent: string };
  parentChildren: string[]; // student ids of the demo parent's children (may be empty)
  /** Support staff with accounts, by role (bus driver, cook…). Missing roles are simply absent. */
  support: Partial<Record<SupportRole, { staffId: string; userId: string }>>;
  rand: () => number; // deterministic PRNG
}

export type DemoSeed = (tx: Tx, ctx: DemoContext) => Promise<void>;
