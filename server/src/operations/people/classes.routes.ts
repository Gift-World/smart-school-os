import { Hono } from 'hono';
import { attachSubjects, schoolProfile } from '../academics/setup.js';
import { sectionOf } from '../academics/sections.js';
import { subjectsILead } from '../departments/service.js';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, myStaffId, type Env } from '../../core/identity/context.js';
import { body, HttpError, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';

export const classRoutes = new Hono<Env>();

classRoutes.get('/classes', async (c) => {
  const auth = requirePerm(c, 'classes.view', 'classes.manage');
  const today = localDate();
  const rows = await tenant(auth, async (tx) => {
    const { type } = await schoolProfile(tx, auth.institutionId);
    const list = (
      await tx.query<any>(
        `select c.id, c.name, c.stream, c.room, c.capacity, l.id as "levelId", l.name as level, l.stage, to_jsonb(l) ->> 'curriculum' as curriculum,
          c.class_teacher_id as "classTeacherId", t.full_name as "classTeacher",
          (select count(*) from students s where s.class_id = c.id and s.status = 'active')::int as learners,
          (select count(*) from class_subjects cs where cs.class_id = c.id)::int as subjects,
          (select count(*) from class_subjects cs where cs.class_id = c.id and cs.teacher_id is null)::int as "unassignedSubjects",
          exists(select 1 from attendance_records a where a.class_id = c.id and a.date = $1) as "registerTaken"
        from classes c join levels l on l.id = c.level_id left join staff t on t.id = c.class_teacher_id
        order by l.sort_order, c.name`,
        [today],
      )
    ).rows;
    return list.map((r) => ({ ...r, section: sectionOf(r.stage, r.curriculum, type) }));
  });
  return c.json(rows);
});

classRoutes.post('/classes', async (c) => {
  const auth = requirePerm(c, 'classes.manage');
  const input = await body(
    c,
    z.object({
      levelId: zUuid,
      stream: z.string().trim().max(30).optional(),
      name: z.string().trim().max(60).optional(),
      room: z.string().trim().max(30).optional(),
      capacity: z.number().int().min(1).max(500).optional(),
      classTeacherId: zUuid.optional(),
    }),
  );
  try {
    const row = await tenant(auth, async (tx) => {
      const level = (await tx.query<{ name: string; stage: string }>('select name, stage from levels where id = $1', [input.levelId])).rows[0];
      if (!level) throw new HttpError(422, 'Choose a valid level', { levelId: ['Not found'] });
      const year = (await tx.query<{ id: string }>('select id from academic_years where is_current limit 1')).rows[0];
      const name = input.name || [level.name, input.stream].filter(Boolean).join(' ');
      const cls = (
        await tx.query<{ id: string }>(
          `insert into classes (institution_id, level_id, academic_year_id, name, stream, room, capacity, class_teacher_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [auth.institutionId, input.levelId, year?.id ?? null, name, input.stream ?? null, input.room ?? null, input.capacity ?? null, input.classTeacherId ?? null],
        )
      ).rows[0];
      await attachSubjects(tx, auth.institutionId, cls.id);
      await audit(tx, auth, 'class.created', 'class', cls.id, { name });
      return { id: cls.id, name };
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A class with that name already exists', { stream: ['Class name already used'] });
    throw e;
  }
});

classRoutes.get('/classes/:id', async (c) => {
  const auth = requirePerm(c, 'classes.view', 'classes.manage');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const cls = (
      await tx.query<any>(
        `select c.id, c.name, c.stream, c.room, c.capacity, l.name as level, l.stage, c.class_teacher_id as "classTeacherId", t.full_name as "classTeacher"
         from classes c join levels l on l.id = c.level_id left join staff t on t.id = c.class_teacher_id where c.id = $1`,
        [id],
      )
    ).rows[0];
    if (!cls) throw new HttpError(404, 'Class not found');
    const subjects = (
      await tx.query(
        `select cs.subject_id as "subjectId", s.name, s.kind, cs.teacher_id as "teacherId", t.full_name as teacher
         from class_subjects cs join subjects s on s.id = cs.subject_id left join staff t on t.id = cs.teacher_id where cs.class_id = $1 order by s.name`,
        [id],
      )
    ).rows;
    // Learner list respects scope: whole-school viewers, or teachers assigned to this class.
    const staffId = await myStaffId(tx, auth);
    const led = staffId ? await subjectsILead(tx, auth) : [];
    const assigned = staffId && (cls.classTeacherId === staffId || subjects.some((s: any) => s.teacherId === staffId || led.includes(s.subjectId)));
    const students =
      can(auth, 'students.view') || (can(auth, 'students.view.assigned') && assigned)
        ? (
            await tx.query(
              `select id, admission_no as "admissionNo", first_name as "firstName", last_name as "lastName", gender from students where class_id = $1 and status = 'active' order by first_name, last_name`,
              [id],
            )
          ).rows
        : null;
    return { ...cls, subjects, students, isAssigned: !!assigned };
  });
  return c.json(data);
});

classRoutes.patch('/classes/:id', async (c) => {
  const auth = requirePerm(c, 'classes.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ classTeacherId: zUuid.nullable().optional(), room: z.string().trim().max(30).optional(), capacity: z.number().int().min(1).max(500).optional() }));
  await tenant(auth, async (tx) => {
    if (input.classTeacherId && !(await tx.query(`select 1 from staff where id = $1 and status = 'active'`, [input.classTeacherId])).rows.length)
      throw new HttpError(422, 'Choose an active staff member', { classTeacherId: ['Not found'] });
    const r = await tx.query(
      `update classes set class_teacher_id = case when $2 then $3::uuid else class_teacher_id end, room = coalesce($4, room), capacity = coalesce($5, capacity) where id = $1`,
      [id, input.classTeacherId !== undefined, input.classTeacherId ?? null, input.room ?? null, input.capacity ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Class not found');
    await audit(tx, auth, 'class.updated', 'class', id, input);
  });
  return c.json({ ok: true });
});

classRoutes.put('/classes/:id/subjects/:subjectId', async (c) => {
  const auth = requirePerm(c, 'classes.manage');
  const id = zUuid.parse(c.req.param('id'));
  const subjectId = zUuid.parse(c.req.param('subjectId'));
  const input = await body(c, z.object({ teacherId: zUuid.nullable() }));
  await tenant(auth, async (tx) => {
    if (!(await tx.query('select 1 from classes where id = $1', [id])).rows.length) throw new HttpError(404, 'Class not found');
    if (!(await tx.query('select 1 from subjects where id = $1', [subjectId])).rows.length) throw new HttpError(404, 'Learning area not found');
    if (input.teacherId && !(await tx.query(`select 1 from staff where id = $1 and status = 'active'`, [input.teacherId])).rows.length)
      throw new HttpError(422, 'Choose an active staff member', { teacherId: ['Not found'] });
    await tx.query(
      `insert into class_subjects (institution_id, class_id, subject_id, teacher_id) values ($1,$2,$3,$4)
       on conflict (class_id, subject_id) do update set teacher_id = excluded.teacher_id`,
      [auth.institutionId, id, subjectId, input.teacherId],
    );
    await audit(tx, auth, 'class.subject_teacher_assigned', 'class', id, { subjectId, teacherId: input.teacherId });
  });
  return c.json({ ok: true });
});
