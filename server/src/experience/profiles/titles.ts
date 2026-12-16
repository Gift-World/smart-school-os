import type { Tx } from '../../core/db/client.js';

/**
 * What a person is called, built from what the school has recorded: their job, titles the school
 * has confirmed, the department they head, the class they look after and what they teach. Nobody
 * can type themselves a title. "Teacher" on its own becomes "Maths teacher".
 */
export interface Titles {
  /** Most important first: ["Director of Studies", "Head of Humanities", "History teacher"] */
  titles: string[];
  subjects: string[];
  departments: { id: string; name: string; role: 'head' | 'assistant' | 'member' }[];
  staffId: string | null;
}
const NONE: Titles = { titles: [], subjects: [], departments: [], staffId: null };
const GENERIC = /^(teacher|trainer|lecturer|tutor|instructor)$/i;
const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

let ready = false;
/** Keyed "institutionId:userId". Call in system context for people at other schools. */
export async function titlesFor(tx: Tx, pairs: { institutionId: string; userId: string }[]): Promise<Record<string, Titles>> {
  if (!pairs.length) return {};
  ready ||= !!(await tx.query<{ t: string | null }>(`select to_regclass('staff_titles')::text as t`)).rows[0]?.t;
  const rows = (
    await tx.query<any>(
      `select s.id, p.inst, p.uid, (select i.institution_type from institutions i where i.id = p.inst) as type, ${ready ? 'coalesce(s.job_title, w.job)' : 's.job_title'} as job,
         (select json_agg(x.name order by x.n desc, x.name) from (select su.name, count(*) as n from class_subjects cs join subjects su on su.id = cs.subject_id where cs.teacher_id = s.id group by su.name) x) as subjects,
         (select string_agg(c.name, ', ' order by c.name) from classes c where c.class_teacher_id = s.id) as classes
         ${
           ready
             ? `, (select json_agg(t.title order by t.created_at) from staff_titles t where t.staff_id = s.id and t.status = 'confirmed') as extra,
         (select json_agg(json_build_object('id', d.id, 'name', d.name, 'role', m.role) order by array_position(array['head','assistant','member'], m.role), d.name)
            from department_members m join departments d on d.id = m.department_id where m.staff_id = s.id) as departments`
             : ''
         }
       from unnest($1::uuid[], $2::uuid[]) as p(inst, uid) left join staff s on s.institution_id = p.inst and s.user_id = p.uid and s.status <> 'exited'
       ${ready ? 'join school_people w on w.institution_id = p.inst and w.user_id = p.uid' : 'where s.id is not null'}`,
      [pairs.map((p) => p.institutionId), pairs.map((p) => p.userId)],
    )
  ).rows;
  const json = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v) ?? [];
  return Object.fromEntries(
    rows.map((r) => {
      const subjects: string[] = json(r.subjects);
      const departments: Titles['departments'] = json(r.departments);
      const teaches = subjects.length ? `${list(subjects.slice(0, 2))} ${r.type === 'tvet' ? 'trainer' : r.type === 'college' || r.type === 'university' ? 'lecturer' : 'teacher'}` : null;
      const titles = [
        ...(GENERIC.test(r.job) && teaches ? [] : [r.job]),
        ...json(r.extra),
        ...departments.filter((d) => d.role !== 'member').map((d) => (/^(school|faculty) of/i.test(d.name) ? `${d.role === 'head' ? 'Dean' : 'Assistant dean'}, ${d.name}` : `${d.role === 'head' ? 'Head' : 'Assistant head'} of ${d.name}`)),
        ...(teaches ? [teaches] : []),
        ...(r.classes ? [`${r.type === 'university' ? 'Cohort coordinator' : r.type === 'tvet' ? 'Class trainer' : r.type === 'college' ? 'Class lecturer' : 'Class teacher'}, ${r.classes}`] : []),
      ];
      return [`${r.inst}:${r.uid}`, { titles: [...new Set(titles.map(String))], subjects, departments, staffId: r.id }];
    }),
  );
}
export const titlesOf = (all: Record<string, Titles>, institutionId: string, userId: string) => all[`${institutionId}:${userId}`] ?? NONE;

/** Titles only a school can give. People may not use them in their own words about themselves. */
export const OFFICIAL =
  /\b(principal|head ?teacher|head ?master|head ?mistress|deputy|director|bursar|registrar|h\.?o\.?d\.?|head of|senior teacher|senior master|dean|chancellor|chaplain|proprietor|owner|accountant|matron|nurse|librarian)\b/i;
