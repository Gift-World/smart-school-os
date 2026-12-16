import type { Tx } from '../../core/db/client.js';
import { can, myStaffId, type TenantAuth } from '../../core/identity/context.js';
import { subjectsILead } from '../departments/service.js';

/**
 * What one staff member may see about one learner. Being able to find a learner is not the same as
 * reading everything about them: each job sees the part it needs. Someone with several jobs gets
 * everything those jobs need together.
 *
 *   Principal, deputy, owner      everything
 *   Registrar / school office     personal details, family, attendance, results
 *   Class teacher                 own class: personal details, family, attendance, results, health alerts
 *   Head of department            class and results in the department's learning areas
 *   Subject teacher               class and results in the learning areas they teach that class
 *   Bursar                        fees and family contacts
 *   Nurse                         health, date of birth and family contacts
 *   Librarian                     name, class and books
 *   Transport manager             bus, stop and who may pick up
 */
export interface LearnerAccess {
  personal: boolean;
  family: boolean;
  attendance: boolean;
  /** 'all', or the learning areas they may see results for, or none. */
  results: 'all' | string[] | null;
  fees: boolean;
  health: boolean;
  /** Allergies and conditions a class teacher must know about, without the sick-bay record. */
  healthAlerts: boolean;
  transport: boolean;
  library: boolean;
  consents: boolean;
  everything: boolean;
}

export const NO_ACCESS: LearnerAccess = { personal: false, family: false, attendance: false, results: null, fees: false, health: false, healthAlerts: false, transport: false, library: false, consents: false, everything: false };
const ALL_ACCESS: LearnerAccess = { personal: true, family: true, attendance: true, results: 'all', fees: true, health: true, healthAlerts: true, transport: true, library: true, consents: true, everything: true };

export const runsSchool = (auth: TenantAuth) => can(auth, 'assessments.manage') && can(auth, 'students.view');

export async function learnerAccess(tx: Tx, auth: TenantAuth, learner: { classId: string | null }): Promise<LearnerAccess | null> {
  const money = can(auth, 'finance.view', 'finance.collect', 'finance.manage');
  if (runsSchool(auth)) return { ...ALL_ACCESS, fees: money };
  const a: LearnerAccess = { ...NO_ACCESS };
  let found = can(auth, 'students.view', 'students.manage');
  if (can(auth, 'students.manage')) Object.assign(a, { personal: true, family: true, attendance: true, consents: true, transport: true });
  if (can(auth, 'students.manage') && can(auth, 'reports.view')) a.results = 'all';
  if (can(auth, 'attendance.view')) a.attendance = true;
  if (found && money) Object.assign(a, { fees: true, family: true });
  if (can(auth, 'health.manage')) Object.assign(a, { health: true, healthAlerts: true, personal: true, family: true });
  if (can(auth, 'library.manage')) a.library = true;
  if (can(auth, 'transport.manage')) Object.assign(a, { transport: true, family: true });

  const staffId = can(auth, 'students.view.assigned', 'assessments.record') ? await myStaffId(tx, auth) : null;
  if (staffId && learner.classId) {
    const r = (
      await tx.query<{ mine: boolean; subjects: string[] | null }>(
        `select class_teacher_id = $2 as mine, (select array_agg(subject_id) from class_subjects where class_id = c.id and teacher_id = $2) as subjects from classes c where c.id = $1`,
        [learner.classId, staffId],
      )
    ).rows[0];
    const led = await subjectsILead(tx, auth);
    const here = led.length
      ? (await tx.query<{ id: string }>(`select subject_id as id from class_subjects where class_id = $1 and subject_id = any($2::uuid[])`, [learner.classId, led])).rows.map((x) => x.id)
      : [];
    if (r?.mine) {
      Object.assign(a, { personal: true, family: true, attendance: true, results: 'all', healthAlerts: true, transport: true, consents: true });
      found = true;
    }
    const subjects = [...new Set([...(r?.subjects ?? []), ...here])];
    if (subjects.length) {
      found = true;
      a.attendance = true; // an absence explains a missing mark
      if (a.results !== 'all') a.results = subjects;
    }
  }
  return found ? a : null;
}
