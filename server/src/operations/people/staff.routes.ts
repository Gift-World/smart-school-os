import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, type Env } from '../../core/identity/context.js';
import { body, HttpError, zPhone, zOptEmail, zUuid } from '../../core/lib/http.js';
import { createInvitation, sendInvitationEmail } from './invite.js';

export const staffRoutes = new Hono<Env>();

staffRoutes.get('/staff', async (c) => {
  const auth = requirePerm(c, 'staff.view', 'classes.manage', 'attendance.staff.view');
  const rows = await tenant(auth, async (tx) =>
    (
      await tx.query(`
      select s.id, s.staff_no as "staffNo", s.full_name as "fullName", s.email, s.phone, s.tsc_no as "tscNo", s.job_title as "jobTitle",
        s.is_teaching as "isTeaching", s.status, s.employment_type as "employmentType", d.name as department,
        s.user_id is not null as "hasAccount",
        exists(select 1 from invitations i where i.staff_id = s.id and i.accepted_at is null and i.expires_at > now()) as "invitePending",
        (select count(*) from classes c where c.class_teacher_id = s.id)::int as "classTeacherOf",
        (select count(*) from class_subjects cs where cs.teacher_id = s.id)::int as "subjectAssignments"
      from staff s left join departments d on d.id = s.department_id
      order by s.full_name`)
    ).rows,
  );
  return c.json(rows);
});

const staffSchema = z.object({
  fullName: z.string().trim().min(3, 'Enter the full name').max(120),
  email: zOptEmail,
  phone: zPhone.optional().or(z.literal('').transform(() => undefined)),
  tscNo: z.string().trim().max(20).optional(),
  jobTitle: z.string().trim().min(2).max(60).default('Teacher'),
  isTeaching: z.boolean().default(true),
  departmentId: zUuid.optional(),
  employmentType: z.enum(['permanent', 'contract', 'bom', 'intern', 'volunteer']).default('permanent'),
  roleKey: z.string().trim().min(2).max(40).regex(/^[a-z0-9_]+$/).default('teacher'),
  invite: z.boolean().default(true),
});

staffRoutes.post('/staff', async (c) => {
  const auth = requirePerm(c, 'staff.manage');
  const input = await body(c, staffSchema);
  if (input.invite && !input.email) throw new HttpError(422, 'An email is needed to send an invitation', { email: ['Required to invite'] });
  if (input.invite && !can(auth, 'users.invite')) throw new HttpError(403, 'You cannot invite users');
  if (['principal', 'deputy'].includes(input.roleKey) && !can(auth, 'roles.manage')) throw new HttpError(403, 'Only the owner or principal can grant leadership roles');

  const result = await tenant(auth, async (tx) => {
    if (input.email && (await tx.query('select 1 from staff where lower(email) = $1', [input.email])).rows.length)
      throw new HttpError(409, 'A staff member with this email already exists', { email: ['Already exists'] });
    const n = (await tx.query<{ n: number }>(`select coalesce(max(nullif(regexp_replace(staff_no, '\\D', '', 'g'), '')::int), 0) + 1 as n from staff`)).rows[0].n;
    const staffNo = `STF-${String(n).padStart(3, '0')}`;
    const s = (
      await tx.query<{ id: string }>(
        `insert into staff (institution_id, staff_no, full_name, email, phone, tsc_no, job_title, is_teaching, department_id, employment_type)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [auth.institutionId, staffNo, input.fullName, input.email ?? null, input.phone ?? null, input.tscNo || null, input.jobTitle, input.isTeaching, input.departmentId ?? null, input.employmentType],
      )
    ).rows[0];
    let inviteUrl: string | null = null;
    let emailed = false;
    if (input.invite && input.email) {
      inviteUrl = await createInvitation(tx, { institutionId: auth.institutionId, invitedBy: auth.user.id, email: input.email, fullName: input.fullName, roleKey: input.roleKey, phone: input.phone ?? null, staffId: s.id });
      emailed = (await sendInvitationEmail(tx, { to: input.email, fullName: input.fullName, url: inviteUrl, roleKey: input.roleKey, invitedBy: auth.user.id })) === 'sent';
    }
    await audit(tx, auth, 'staff.created', 'staff', s.id, { staffNo, roleKey: input.roleKey, invited: !!inviteUrl });
    return { id: s.id, staffNo, inviteUrl, emailed };
  });
  return c.json(result, 201);
});

staffRoutes.post('/staff/:id/invite', async (c) => {
  const auth = requirePerm(c, 'users.invite');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ roleKey: z.string().trim().min(2).max(40).regex(/^[a-z0-9_]+$/).default('teacher') }));
  if (['principal', 'deputy'].includes(input.roleKey) && !can(requirePerm(c, 'users.invite'), 'roles.manage')) throw new HttpError(403, 'Only the owner or principal can grant leadership roles');
  const { inviteUrl, emailed } = await tenant(auth, async (tx) => {
    const s = (await tx.query<any>('select id, full_name, email, phone, user_id from staff where id = $1', [id])).rows[0];
    if (!s) throw new HttpError(404, 'Staff member not found');
    if (!s.email) throw new HttpError(422, 'Add an email address for this staff member first');
    if (s.user_id) throw new HttpError(409, 'This staff member already has an account');
    const url = await createInvitation(tx, { institutionId: auth.institutionId, invitedBy: auth.user.id, email: s.email, fullName: s.full_name, roleKey: input.roleKey, phone: s.phone ?? null, staffId: s.id });
    const sent = await sendInvitationEmail(tx, { to: s.email, fullName: s.full_name, url, roleKey: input.roleKey, invitedBy: auth.user.id });
    await audit(tx, auth, 'staff.invited', 'staff', s.id, { roleKey: input.roleKey });
    return { inviteUrl: url, emailed: sent === 'sent' };
  });
  return c.json({ inviteUrl, emailed });
});

// ───── Staff profile
staffRoutes.get('/staff/:id', async (c) => {
  const auth = requirePerm(c, 'staff.view', 'staff.manage', 'classes.manage', 'attendance.staff.view');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const s = (
      await tx.query<any>(
        `select s.id, s.staff_no as "staffNo", s.full_name as "fullName", s.email, s.phone, s.tsc_no as "tscNo", s.job_title as "jobTitle",
           s.is_teaching as "isTeaching", s.status, s.employment_type as "employmentType", s.created_at as "joinedAt",
           d.id as "departmentId", d.name as department, s.user_id as "userId", u.last_login_at as "lastLoginAt",
           exists(select 1 from invitations i where i.staff_id = s.id and i.accepted_at is null and i.expires_at > now()) as "invitePending"
         from staff s left join departments d on d.id = s.department_id left join users u on u.id = s.user_id where s.id = $1`,
        [id],
      )
    ).rows[0];
    if (!s) throw new HttpError(404, 'Staff member not found');
    const roles = s.userId
      ? (await tx.query(`select r.id, r.key, r.name from memberships m join roles r on r.id = m.role_id where m.user_id = $1 and m.status = 'active' order by r.name`, [s.userId])).rows
      : [];
    const classTeacherOf = (
      await tx.query(
        `select c.id, c.name, (select count(*) from students st where st.class_id = c.id and st.status = 'active')::int as learners
         from classes c join levels l on l.id = c.level_id where c.class_teacher_id = $1 order by l.sort_order, c.name`,
        [id],
      )
    ).rows;
    const teaching = (
      await tx.query(
        `select c.id as "classId", c.name as "className", sub.name as subject
         from class_subjects cs join classes c on c.id = cs.class_id join subjects sub on sub.id = cs.subject_id join levels l on l.id = c.level_id
         where cs.teacher_id = $1 order by l.sort_order, c.name, sub.name`,
        [id],
      )
    ).rows;
    const attendance = (
      await tx.query(
        `select date, clock_in_at as "clockInAt", clock_out_at as "clockOutAt", status, method, early_departure as "earlyDeparture"
         from staff_attendance where staff_id = $1 order by date desc limit 30`,
        [id],
      )
    ).rows;
    const learnersTaught = (
      await tx.query<{ n: number }>(
        `select count(distinct st.id)::int as n from students st where st.status = 'active' and st.class_id in
           (select class_id from class_subjects where teacher_id = $1 union select id from classes where class_teacher_id = $1)`,
        [id],
      )
    ).rows[0].n;
    const leave = (
      await tx.query(
        `select id, kind, starts_on as "startsOn", ends_on as "endsOn", working_days as days, status, reason from leave_requests
         where staff_id = $1 order by starts_on desc limit 8`,
        [id],
      )
    ).rows;
    const leaveUsed = (
      await tx.query(
        `select kind, sum(working_days)::int as days from leave_requests where staff_id = $1 and status = 'approved'
           and extract(year from starts_on) = extract(year from current_date) group by kind order by kind`,
        [id],
      )
    ).rows;
    const lessons = (
      await tx.query<{ n: number }>(`select count(*)::int as n from timetable_slots where teacher_id = $1`, [id])
    ).rows[0].n;
    return { ...s, roles, classTeacherOf, teaching, attendance, learnersTaught, leave, leaveUsed, lessonsPerWeek: lessons, canEdit: can(auth, 'staff.manage') };
  });
  return c.json(data);
});

staffRoutes.patch('/staff/:id', async (c) => {
  const auth = requirePerm(c, 'staff.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(
    c,
    z.object({
      fullName: z.string().trim().min(3, 'Enter the full name').max(120).optional(),
      email: zOptEmail,
      phone: zPhone.optional().or(z.literal('').transform(() => undefined)),
      tscNo: z.string().trim().max(20).optional(),
      jobTitle: z.string().trim().min(2, 'Enter the job title').max(60).optional(),
      isTeaching: z.boolean().optional(),
      employmentType: z.enum(['permanent', 'contract', 'bom', 'intern', 'volunteer']).optional(),
      status: z.enum(['active', 'on_leave', 'exited']).optional(),
    }),
  );
  await tenant(auth, async (tx) => {
    const cols: Record<string, unknown> = {
      full_name: input.fullName,
      email: input.email,
      phone: input.phone,
      tsc_no: input.tscNo === '' ? null : input.tscNo,
      job_title: input.jobTitle,
      is_teaching: input.isTeaching,
      employment_type: input.employmentType,
      status: input.status,
    };
    const sets = Object.entries(cols).filter(([, v]) => v !== undefined);
    if (!sets.length) return;
    const r = await tx.query(`update staff set ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')} where id = $1 returning id`, [id, ...sets.map(([, v]) => v)]);
    if (!r.rows.length) throw new HttpError(404, 'Staff member not found');
    await audit(tx, auth, 'staff.updated', 'staff', id, { fields: sets.map(([k]) => k) });
  });
  return c.json({ ok: true });
});
