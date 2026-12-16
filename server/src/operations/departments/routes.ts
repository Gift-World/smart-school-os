import { Hono } from 'hono';
import { z } from 'zod';
import { audit, can, myStaffId, requireTenant, tenant, type Env, type TenantAuth } from '../../core/identity/context.js';
import type { Tx } from '../../core/db/client.js';
import { body, forbidden, HttpError, isUniqueViolation, notFound, zUuid } from '../../core/lib/http.js';
import { photoUrl, photoColumnReady } from '../../core/identity/photo.js';
import { presetFor, type InstitutionType } from '../academics/presets.js';
import { activeRubric } from '../assessments/service.js';
import { round2 } from '../assessments/cbe.js';
import { departmentsReady, leadsDepartment, myDepartments } from './service.js';
import { comparison, groupBy, learnerStats, missingMarks, pairStats, score, weekly } from './performance.js';
import { departmentChanged } from './group.js';

/**
 * Departments: who is in them, what they teach and how they are doing.
 *   - Any staff member sees the departments, their people and learning areas.
 *   - Results are for school leaders (every department) and for the people who lead that department.
 *   - Leaders who run academics or staff set departments up.
 */
export const departmentRoutes = new Hono<Env>();

const isStaff = (auth: TenantAuth) => can(auth, 'attendance.clock', 'staff.view', 'classes.view');
const canManage = (auth: TenantAuth) => can(auth, 'academics.manage');
const seesResults = (auth: TenantAuth) => can(auth, 'assessments.manage') && auth.modules.has('cbe');
const idOf = (c: any) => {
  const r = zUuid.safeParse(c.req.param('id'));
  if (!r.success) throw notFound('Department');
  return r.data;
};

async function open(tx: Tx) {
  if (!(await departmentsReady(tx))) throw new HttpError(503, 'Departments are almost ready: the school database needs update 0032.');
}

/** First visit: give each learning area a home, so the page is useful before anyone sets it up. */
async function ensureSubjects(tx: Tx, auth: TenantAuth) {
  if ((await tx.query('select 1 from department_subjects limit 1')).rows.length) return;
  await tx.query('select eduos_default_department_subjects($1)', [auth.institutionId]);
  const type = (await tx.query<{ t: InstitutionType }>('select institution_type as t from institutions where id = $1', [auth.institutionId])).rows[0].t;
  const placed = (presetFor(type)?.subjects ?? []).filter((s) => s.department);
  for (const s of placed)
    await tx.query(
      `insert into department_subjects (institution_id, department_id, subject_id) select $1, d.id, s.id from departments d join subjects s on s.name = $3 where d.name = $2
         and not exists (select 1 from department_subjects x where x.subject_id = s.id) on conflict do nothing`,
      [auth.institutionId, s.department, s.name],
    );
}

const MEMBERS = `
  select m.department_id as "departmentId", m.role, s.id as "staffId", s.user_id as "userId", s.full_name as name, s.job_title as title, u.photo_updated_at as "photoAt",
    (select string_agg(distinct su.name, ', ') from class_subjects cs join subjects su on su.id = cs.subject_id where cs.teacher_id = s.id) as teaches
  from department_members m join staff s on s.id = m.staff_id left join users u on u.id = s.user_id where s.status <> 'exited'`;

async function members(tx: Tx, departmentId?: string) {
  const sql = (await photoColumnReady(tx)) ? MEMBERS : MEMBERS.replace('u.photo_updated_at', 'null');
  return (
    await tx.query<any>(`${sql} and ($1::uuid is null or m.department_id = $1) order by array_position(array['head','assistant','member'], m.role), s.full_name`, [departmentId ?? null])
  ).rows.map(({ photoAt, ...m }) => ({ ...m, photoUrl: m.userId ? photoUrl(m.userId, photoAt) : null }));
}

departmentRoutes.get('/departments', async (c) => {
  const auth = requireTenant(c);
  if (!isStaff(auth)) throw forbidden();
  return c.json(
    await tenant(auth, async (tx) => {
      if (!(await departmentsReady(tx))) return { available: false, departments: [] };
      await ensureSubjects(tx, auth);
      const rows = (await tx.query<any>(`select id, name, kind, about, color from departments order by kind = 'administrative', name`)).rows;
      const subjects = (await tx.query<any>(`select ds.department_id as "departmentId", s.id, s.name from department_subjects ds join subjects s on s.id = ds.subject_id order by s.name`)).rows;
      const people = await members(tx);
      const mine = await myDepartments(tx, auth);
      const leads = new Set(mine.filter((d) => d.role !== 'member').map((d) => d.id));
      const all = seesResults(auth);
      let cmp = null;
      let scores: any[] = [];
      let missing: any[] = [];
      let scale = null;
      if ((all || (leads.size && auth.modules.has('cbe'))) && rows.length) {
        const rubric = await activeRubric(tx, auth.institutionId);
        cmp = await comparison(tx);
        scores = await pairStats(tx, rubric, cmp);
        missing = await missingMarks(tx, cmp.period.id);
        scale = { max: rubric.maxPoints, levels: rubric.levels.map(({ code, label, points, band }) => ({ code, label, points, band })) };
        rows.forEach((d) => {
          if (!all && !leads.has(d.id)) return;
          const ids = subjects.filter((s) => s.departmentId === d.id).map((s) => s.id);
          if (!ids.length) return;
          d.score = score(rubric, scores.filter((r) => ids.includes(r.subjectId)), 15);
          d.missing = missing.filter((m) => ids.includes(m.subjectId)).reduce((n, m) => n + m.missing, 0);
        });
      }
      const homeless = canManage(auth)
        ? (await tx.query(`select s.id, s.name from subjects s where not exists (select 1 from department_subjects d where d.subject_id = s.id) order by s.name`)).rows
        : [];
      return {
        available: true,
        canManage: canManage(auth),
        comparesAll: all,
        since: cmp?.since ?? null,
        period: cmp?.period ?? null,
        scale,
        noDepartment: homeless,
        departments: rows.map((d) => ({
          ...d,
          score: d.score ?? null,
          missing: d.missing ?? null,
          myRole: mine.find((m) => m.id === d.id)?.role ?? null,
          subjects: subjects.filter((s) => s.departmentId === d.id).map(({ id, name }) => ({ id, name })),
          head: people.find((p) => p.departmentId === d.id && p.role === 'head') ?? null,
          people: people.filter((p) => p.departmentId === d.id).length,
          faces: people.filter((p) => p.departmentId === d.id).slice(0, 5).map(({ name, photoUrl }) => ({ name, photoUrl })),
        })),
      };
    }),
  );
});

departmentRoutes.get('/departments/:id', async (c) => {
  const auth = requireTenant(c);
  if (!isStaff(auth)) throw forbidden();
  const id = idOf(c);
  return c.json(
    await tenant(auth, async (tx) => {
      await open(tx);
      await ensureSubjects(tx, auth);
      const d = (await tx.query<any>(`select id, name, kind, about, color from departments where id = $1`, [id])).rows[0];
      if (!d) throw notFound('Department');
      const people = (await members(tx, id)).map(({ departmentId: _d, ...p }) => p);
      const subjects = (await tx.query<{ id: string; name: string }>(`select s.id, s.name from department_subjects ds join subjects s on s.id = ds.subject_id where ds.department_id = $1 order by s.name`, [id])).rows;
      const mine = (await myDepartments(tx, auth)).find((m) => m.id === id)?.role ?? null;
      const base = { ...d, people, subjects, myRole: mine, canManage: canManage(auth), canLead: canManage(auth) || (await leadsDepartment(tx, auth, id)), results: null as any };
      if (!auth.modules.has('cbe') || !(await leadsDepartment(tx, auth, id)) || !subjects.length) return base;

      const ids = subjects.map((s) => s.id);
      const rubric = await activeRubric(tx, auth.institutionId);
      const cmp = await comparison(tx);
      const rows = await pairStats(tx, rubric, cmp, ids);
      const missing = await missingMarks(tx, cmp.period.id, ids);
      const gaps = (f: (m: (typeof missing)[number]) => boolean) => missing.filter(f).reduce((n, m) => n + m.missing, 0);
      const learners = await learnerStats(tx, rubric, cmp, ids);
      const point = (n: number | null) => (n == null ? null : round2(n));
      const asLearner = (l: (typeof learners)[number]) => ({
        id: l.id, name: l.name, className: l.className, weakest: l.weakest, avgPoints: point(l.now),
        band: rubric.levels.find((x) => x.points === Math.max(1, Math.min(rubric.maxPoints, Math.round(l.now))))?.band ?? null,
        change: l.before != null && l.n >= 2 && l.nBefore >= 2 ? round2(l.now - l.before) : null,
      });
      const step = rubric.maxPoints / 16;
      const teachers = [...groupBy(rows.filter((r) => r.teacherId), (r) => r.teacherId!)].map(([staffId, rs]) => ({
        staffId, name: rs[0].teacher!, photoUrl: people.find((p) => p.staffId === staffId)?.photoUrl ?? null, inDepartment: people.some((p) => p.staffId === staffId),
        subjects: [...new Set(rs.map((r) => r.subject))], classes: [...new Set(rs.map((r) => r.className))],
        score: score(rubric, rs, 8), missing: gaps((m) => m.teacherId === staffId),
      }));
      base.results = {
        period: cmp.period,
        since: cmp.since,
        scale: { max: rubric.maxPoints, levels: rubric.levels.map(({ code, label, points, band }) => ({ code, label, points, band })) },
        score: score(rubric, rows, 15),
        line: await weekly(tx, rubric, cmp, ids),
        missing: { total: gaps(() => true), list: missing.slice(0, 30) },
        subjects: subjects.map((s) => {
          const rs = rows.filter((r) => r.subjectId === s.id);
          return {
            ...s, score: score(rubric, rs, 8), missing: gaps((m) => m.subjectId === s.id),
            classes: rs.map((r) => ({ classId: r.classId, name: r.className, teacher: r.teacher, score: score(rubric, [r], 5) })).sort((a, b) => (b.score.avgPoints ?? 0) - (a.score.avgPoints ?? 0)),
          };
        }),
        teachers: teachers.sort((a, b) => a.name.localeCompare(b.name)),
        help: learners.filter((l) => l.n >= 2 || l.n + l.nBefore >= 2).map(asLearner).filter((l) => l.band === 'BE' || l.band === 'AE').sort((a, b) => a.avgPoints! - b.avgPoints!).slice(0, 12),
        improving: learners.map(asLearner).filter((l) => l.change != null && l.change >= step).sort((a, b) => b.change! - a.change!).slice(0, 6),
        learners: learners.length,
      };
      return base;
    }),
  );
});

// ───── Setting up
const zDepartment = z.object({
  name: z.string().trim().min(2, 'Give it a name').max(60),
  about: z.string().trim().max(400).optional().nullable().transform((v) => v || null),
  kind: z.enum(['academic', 'administrative']).default('academic'),
});
const manager = (c: any) => {
  const auth = requireTenant(c);
  if (!canManage(auth)) throw forbidden('Only school leaders can change departments');
  return auth;
};

departmentRoutes.post('/departments', async (c) => {
  const auth = manager(c);
  const input = await body(c, zDepartment);
  try {
    const id = await tenant(auth, async (tx) => {
      await open(tx);
      const r = (await tx.query<{ id: string }>(`insert into departments (institution_id, name, kind, about) values ($1,$2,$3,$4) returning id`, [auth.institutionId, input.name, input.kind, input.about])).rows[0];
      await audit(tx, auth, 'department.created', 'department', r.id, { name: input.name });
      return r.id;
    });
    return c.json({ id }, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'There is already a department with that name', { name: ['Already used'] });
    throw e;
  }
});

departmentRoutes.patch('/departments/:id', async (c) => {
  const auth = manager(c);
  const id = idOf(c);
  const input = await body(c, zDepartment.partial().extend({ subjectIds: z.array(zUuid).max(200).optional(), members: z.array(z.object({ staffId: zUuid, role: z.enum(['head', 'assistant', 'member']) })).max(300).optional() }));
  if ((input.members ?? []).filter((m) => m.role === 'head').length > 1) throw new HttpError(422, 'A department has one head. Make the others assistants.');
  try {
    await tenant(auth, async (tx) => {
      await open(tx);
      const d = (await tx.query(`select 1 from departments where id = $1 for update`, [id])).rows[0];
      if (!d) throw notFound('Department');
      if (input.name !== undefined) await tx.query(`update departments set name = $2 where id = $1`, [id, input.name]);
      if (input.about !== undefined) await tx.query(`update departments set about = $2 where id = $1`, [id, input.about]);
      if (input.subjectIds) {
        // A learning area has one home: putting it here takes it out of the department it was in.
        await tx.query(`delete from department_subjects where department_id = $1 or subject_id = any($2::uuid[])`, [id, input.subjectIds]);
        await tx.query(`insert into department_subjects (institution_id, department_id, subject_id) select $1, $2, s.id from subjects s where s.id = any($3::uuid[])`, [auth.institutionId, id, input.subjectIds]);
      }
      if (input.members) {
        const wanted = new Map(input.members.map((m) => [m.staffId, m.role]));
        await tx.query(`delete from department_members where department_id = $1 and not (staff_id = any($2::uuid[]))`, [id, [...wanted.keys()]]);
        // Their main department moves with them when this was it.
        await tx.query(
          `update staff s set department_id = (select m.department_id from department_members m where m.staff_id = s.id order by m.role = 'head' desc, m.added_at limit 1)
           where s.department_id = $1 and not (s.id = any($2::uuid[]))`,
          [id, [...wanted.keys()]],
        );
        await tx.query(`update department_members set role = 'member' where department_id = $1`, [id]); // frees the one "head" place
        for (const [staffId, role] of [...wanted].sort((a, b) => Number(a[1] === 'head') - Number(b[1] === 'head')))
          await tx.query(
            `insert into department_members (institution_id, department_id, staff_id, role) select $1, $2, s.id, $4 from staff s where s.id = $3 and s.status <> 'exited'
             on conflict (department_id, staff_id) do update set role = excluded.role`,
            [auth.institutionId, id, staffId, role],
          );
        await tx.query(`update staff set department_id = $1 where id = any($2::uuid[]) and department_id is null`, [id, [...wanted.keys()]]);
      }
      await audit(tx, auth, 'department.updated', 'department', id, { fields: Object.keys(input), head: input.members?.find((m) => m.role === 'head')?.staffId });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'There is already a department with that name', { name: ['Already used'] });
    throw e;
  }
  await departmentChanged(auth, id);
  return c.json({ ok: true });
});

departmentRoutes.delete('/departments/:id', async (c) => {
  const auth = manager(c);
  const id = idOf(c);
  await tenant(auth, async (tx) => {
    await open(tx);
    const r = (await tx.query<{ name: string }>(`delete from departments where id = $1 returning name`, [id])).rows[0];
    if (!r) throw notFound('Department');
    await audit(tx, auth, 'department.deleted', 'department', id, { name: r.name });
  });
  return c.json({ ok: true });
});

/** Everyone who can be put in a department. */
departmentRoutes.get('/departments/setup/people', async (c) => {
  const auth = manager(c);
  return c.json(
    await tenant(auth, async (tx) => {
      await open(tx);
      const staff = (await tx.query(`select id, full_name as name, job_title as title, is_teaching as "isTeaching" from staff where status <> 'exited' order by is_teaching desc, full_name`)).rows;
      const subjects = (
        await tx.query(`select s.id, s.name, d.name as department, d.id as "departmentId" from subjects s left join department_subjects ds on ds.subject_id = s.id left join departments d on d.id = ds.department_id order by s.name`)
      ).rows;
      return { staff, subjects, me: await myStaffId(tx, auth) };
    }),
  );
});
