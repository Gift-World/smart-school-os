import type { Tx } from '../../core/db/client.js';
import { can, myStaffId, type TenantAuth } from '../../core/identity/context.js';

/**
 * Who leads what. A head of department (or their assistant) looks after the learning areas in
 * their department: results, missing marks and exam papers, in every class. It is a duty given on
 * the Departments page, not a sign-in role, so a teacher can head one department and belong to others.
 */

let ready = false;
/** Until database update 0032 is applied there are no departments to lead: everything else keeps working. */
export async function departmentsReady(tx: Tx): Promise<boolean> {
  if (ready) return true;
  return (ready = !!(await tx.query<{ t: string | null }>(`select to_regclass('department_members')::text as t`)).rows[0]?.t);
}

export interface MyDepartment {
  id: string;
  name: string;
  role: 'head' | 'assistant' | 'member';
}

export async function myDepartments(tx: Tx, auth: TenantAuth): Promise<MyDepartment[]> {
  if (!(await departmentsReady(tx))) return [];
  const staffId = await myStaffId(tx, auth);
  if (!staffId) return [];
  return (
    await tx.query<MyDepartment>(
      `select d.id, d.name, m.role from department_members m join departments d on d.id = m.department_id where m.staff_id = $1
       order by array_position(array['head','assistant','member'], m.role), d.name`,
      [staffId],
    )
  ).rows;
}

/** Learning areas in the departments the caller leads. */
export async function subjectsILead(tx: Tx, auth: TenantAuth): Promise<string[]> {
  if (!(await departmentsReady(tx))) return [];
  return (
    await tx.query<{ id: string }>(
      `select distinct ds.subject_id as id from department_members m join staff s on s.id = m.staff_id join department_subjects ds on ds.department_id = m.department_id
       where s.user_id = $1 and s.status <> 'exited' and m.role in ('head', 'assistant')`,
      [auth.user.id],
    )
  ).rows.map((r) => r.id);
}

/** May the caller look after this department (its people, results and papers)? Leaders may look after all of them. */
export async function leadsDepartment(tx: Tx, auth: TenantAuth, departmentId: string): Promise<boolean> {
  if (can(auth, 'assessments.manage')) return true;
  return (await myDepartments(tx, auth)).some((d) => d.id === departmentId && d.role !== 'member');
}

/** The people who lead the department a learning area belongs to (they approve its exam papers). */
export async function leadersOfSubject(tx: Tx, subjectId: string): Promise<{ staffId: string; userId: string | null; name: string; role: string }[]> {
  if (!(await departmentsReady(tx))) return [];
  return (
    await tx.query<any>(
      `select s.id as "staffId", s.user_id as "userId", s.full_name as name, m.role from department_subjects ds join department_members m on m.department_id = ds.department_id
       join staff s on s.id = m.staff_id where ds.subject_id = $1 and m.role in ('head', 'assistant') and s.status <> 'exited' order by m.role desc, s.full_name`,
      [subjectId],
    )
  ).rows;
}
