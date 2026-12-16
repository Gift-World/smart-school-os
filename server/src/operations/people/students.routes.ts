import { schoolProfile } from '../academics/setup.js';
import { sectionOf } from '../academics/sections.js';
import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zPhone, zOptEmail, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { createInvitation, sendInvitationEmail } from './invite.js';
import { localDate, addDays } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { subjectsILead } from '../departments/service.js';
import { learnerAccess, runsSchool } from './access.js';

export const studentRoutes = new Hono<Env>();

/** SQL fragment + params restricting learners to what the caller may see. */
async function scope(tx: Tx, auth: TenantAuth): Promise<{ where: string; params: unknown[] }> {
  if (can(auth, 'students.view', 'students.manage')) return { where: 'true', params: [] };
  if (can(auth, 'students.view.assigned')) {
    const staffId = await myStaffId(tx, auth);
    const led = await subjectsILead(tx, auth); // heads of department: every class taking their learning areas
    return {
      where: `s.class_id in (select id from classes where class_teacher_id = $SID union select class_id from class_subjects where teacher_id = $SID${led.length ? ` or subject_id in (${led.map((id) => `'${id}'`).join(',')})` : ''})`,
      params: [staffId],
    };
  }
  return { where: 'false', params: [] };
}

studentRoutes.get('/students', async (c) => {
  const auth = requirePerm(c, 'students.view', 'students.view.assigned', 'students.manage');
  const q = query(c, z.object({ classId: zUuid.optional(), section: z.string().max(30).optional(), q: z.string().trim().max(60).optional() }));
  const rows = await tenant(auth, async (tx) => {
    const sc = await scope(tx, auth);
    const params: unknown[] = [...sc.params];
    let where = sc.where.replaceAll('$SID', '$1');
    if (q.classId) {
      params.push(q.classId);
      where += ` and s.class_id = $${params.length}`;
    }
    if (q.section) {
      const { type } = await schoolProfile(tx, auth.institutionId);
      const levels = (await tx.query<any>(`select l.id, l.stage, to_jsonb(l) ->> 'curriculum' as curriculum from levels l`)).rows;
      params.push(levels.filter((l) => sectionOf(l.stage, l.curriculum, type) === q.section).map((l) => l.id));
      where += ` and c.level_id = any($${params.length}::uuid[])`;
    }
    if (q.q) {
      params.push(`%${q.q.toLowerCase()}%`);
      where += ` and (lower(s.first_name || ' ' || s.last_name) like $${params.length} or lower(s.admission_no) like $${params.length})`;
    }
    const from = addDays(localDate(), -28);
    params.push(from);
    // Family contacts and attendance are for the people whose job needs them (see access.ts).
    const contacts = runsSchool(auth) || can(auth, 'students.manage', 'finance.view', 'finance.collect', 'health.manage', 'transport.manage');
    const register = runsSchool(auth) || can(auth, 'students.manage', 'attendance.view');
    const me = contacts && register ? null : await myStaffId(tx, auth);
    const rows = (
      await tx.query<any>(
        `select c.class_teacher_id as "ctId", s.id, s.admission_no as "admissionNo", s.upi, s.first_name as "firstName", s.last_name as "lastName", s.gender,
           s.date_of_birth as "dateOfBirth", s.status, c.id as "classId", c.name as "className",
           g.full_name as "guardianName", g.phone as "guardianPhone",
           (select round(100.0 * count(*) filter (where a.status in ('present','late')) / nullif(count(*),0)) from attendance_records a
              where a.student_id = s.id and a.date >= $${params.length})::int as "attendanceRate"
         from students s left join classes c on c.id = s.class_id
         left join lateral (select g.full_name, g.phone from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = s.id order by sg.is_primary desc limit 1) g on true
         where ${where} and s.status = 'active'
         order by c.name nulls last, s.first_name, s.last_name limit 500`,
        params,
      )
    ).rows;
    return rows.map(({ ctId, ...r }) => {
      const mine = !!me && ctId === me;
      return { ...r, ...(contacts || mine ? {} : { guardianName: null, guardianPhone: null }), ...(register || mine || can(auth, 'students.view.assigned') ? {} : { attendanceRate: null }) };
    });
  });
  return c.json(rows);
});

const studentSchema = z.object({
  firstName: z.string().trim().min(2, 'Enter the first name').max(60),
  lastName: z.string().trim().min(2, 'Enter the last name').max(60),
  otherNames: z.string().trim().max(60).optional(),
  gender: z.enum(['female', 'male']),
  dateOfBirth: zDate.optional().or(z.literal('').transform(() => undefined)),
  classId: zUuid,
  admissionNo: z.string().trim().max(20).optional().or(z.literal('').transform(() => undefined)),
  upi: z.string().trim().max(20).optional(),
  guardian: z.object({
    fullName: z.string().trim().min(3, 'Enter the guardian name').max(120),
    phone: zPhone,
    email: zOptEmail,
    relationship: z.enum(['mother', 'father', 'guardian', 'grandparent', 'sponsor', 'other']).default('guardian'),
  }),
  consents: z
    .object({ core_records: z.literal(true, { errorMap: () => ({ message: 'Guardian consent to keep school records is required' }) }), parent_portal: z.boolean(), sms_notifications: z.boolean(), photos: z.boolean() })
    .strict(),
  inviteGuardian: z.boolean().default(false),
});

studentRoutes.post('/students', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const input = await body(c, studentSchema);
  if (input.inviteGuardian && !input.guardian.email) throw new HttpError(422, 'Add the guardian email to invite them to the parent portal', { 'guardian.email': ['Required to invite'] });
  if (input.inviteGuardian && !input.consents.parent_portal) throw new HttpError(422, 'Parent portal consent is required to invite the guardian');
  try {
    const result = await tenant(auth, async (tx) => {
      if (!(await tx.query('select 1 from classes where id = $1', [input.classId])).rows.length) throw new HttpError(422, 'Choose a class', { classId: ['Not found'] });
      let admissionNo = input.admissionNo;
      if (!admissionNo) {
        const n = (await tx.query<{ n: number }>(`select coalesce(max(nullif(regexp_replace(admission_no, '\\D', '', 'g'), '')::int), 0) + 1 as n from students`)).rows[0].n;
        admissionNo = String(n).padStart(4, '0');
      }
      const s = (
        await tx.query<{ id: string }>(
          `insert into students (institution_id, admission_no, upi, first_name, last_name, other_names, gender, date_of_birth, class_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
          [auth.institutionId, admissionNo, input.upi || null, input.firstName, input.lastName, input.otherNames || null, input.gender, input.dateOfBirth ?? null, input.classId],
        )
      ).rows[0];
      // Re-use a guardian already on file with the same phone (siblings).
      let guardian = (await tx.query<{ id: string }>('select id from guardians where phone = $1 limit 1', [input.guardian.phone])).rows[0];
      if (!guardian)
        guardian = (
          await tx.query<{ id: string }>(`insert into guardians (institution_id, full_name, phone, email, relationship) values ($1,$2,$3,$4,$5) returning id`, [
            auth.institutionId, input.guardian.fullName, input.guardian.phone, input.guardian.email ?? null, input.guardian.relationship,
          ])
        ).rows[0];
      await tx.query(`insert into student_guardians (institution_id, student_id, guardian_id, is_primary) values ($1,$2,$3,true)`, [auth.institutionId, s.id, guardian.id]);
      for (const [purpose, granted] of Object.entries(input.consents))
        await tx.query(`insert into consents (institution_id, student_id, guardian_id, purpose, granted, recorded_by) values ($1,$2,$3,$4,$5,$6)`, [auth.institutionId, s.id, guardian.id, purpose, granted, auth.user.id]);
      let inviteUrl: string | null = null;
      if (input.inviteGuardian && input.guardian.email) {
        const hasUser = (await tx.query<{ user_id: string | null }>('select user_id from guardians where id = $1', [guardian.id])).rows[0].user_id;
        // A guardian who already has an account (a sibling's parent) needs no new invitation.
        if (!hasUser) {
          inviteUrl = await createInvitation(tx, { institutionId: auth.institutionId, invitedBy: auth.user.id, email: input.guardian.email, fullName: input.guardian.fullName, roleKey: 'parent', phone: input.guardian.phone, guardianId: guardian.id });
          await sendInvitationEmail(tx, { to: input.guardian.email, fullName: input.guardian.fullName, url: inviteUrl, roleKey: 'parent', invitedBy: auth.user.id });
        }
      }
      await audit(tx, auth, 'student.registered', 'student', s.id, { admissionNo, classId: input.classId });
      return { id: s.id, admissionNo, inviteUrl };
    });
    return c.json(result, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That admission number is already in use', { admissionNo: ['Already used'] });
    throw e;
  }
});

studentRoutes.get('/students/:id', async (c) => {
  const auth = requirePerm(c, 'students.view', 'students.view.assigned', 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const sc = await scope(tx, auth);
    const s = (
      await tx.query<any>(
        `select s.id, s.admission_no as "admissionNo", s.upi, s.first_name as "firstName", s.last_name as "lastName", s.other_names as "otherNames",
           s.gender, s.date_of_birth as "dateOfBirth", s.status, s.admitted_on as "admittedOn", c.name as "className", c.id as "classId",
           c.room, l.name as "levelName", t.id as "classTeacherId", t.full_name as "classTeacher", t.phone as "classTeacherPhone",
           s.user_id is not null as "hasAccount"
         from students s left join classes c on c.id = s.class_id left join levels l on l.id = c.level_id
         left join staff t on t.id = c.class_teacher_id where s.id = $${sc.params.length + 1} and ${sc.where.replaceAll('$SID', '$1')}`,
        [...sc.params, id],
      )
    ).rows[0];
    if (!s) throw new HttpError(404, 'Learner not found');
    const access = await learnerAccess(tx, auth, { classId: s.classId });
    if (!access) throw new HttpError(404, 'Learner not found');
    const guardians = !access.family ? [] : (
      await tx.query(
        `select g.id, g.full_name as "fullName", g.phone, g.email, g.relationship, sg.is_primary as "isPrimary", g.user_id is not null as "hasPortal",
           sg.can_pickup as "canPickup", sg.receives_notifications as "receivesNotifications"
         from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 order by sg.is_primary desc`,
        [id],
      )
    ).rows;
    const consents = !access.consents ? [] : (await tx.query(`select distinct on (purpose) purpose, granted, recorded_at as "recordedAt" from consents where student_id = $1 order by purpose, recorded_at desc`, [id])).rows;
    const attendance = !access.attendance ? [] : (await tx.query(`select date, status, note from attendance_records where student_id = $1 order by date desc limit 30`, [id])).rows;
    const siblings = !access.family ? [] : (
      await tx.query(
        `select distinct s2.id, s2.first_name || ' ' || s2.last_name as name, c2.name as "className"
         from student_guardians a join student_guardians b on b.guardian_id = a.guardian_id and b.student_id <> a.student_id
         join students s2 on s2.id = b.student_id left join classes c2 on c2.id = s2.class_id
         where a.student_id = $1 and s2.status = 'active'`,
        [id],
      )
    ).rows;
    const term = !access.attendance ? null : (
      await tx.query(
        `select p.name, count(a.id)::int as marked, count(a.id) filter (where a.status in ('present','late'))::int as present,
           count(a.id) filter (where a.status = 'absent')::int as absent, count(a.id) filter (where a.status = 'late')::int as late
         from academic_periods p left join attendance_records a on a.student_id = $1 and a.date between p.starts_on and p.ends_on
         where p.is_current group by p.id`,
        [id],
      )
    ).rows[0] ?? null;
    const personal = access.personal ? {} : { dateOfBirth: null, upi: null, admittedOn: null, gender: null, hasAccount: null };
    return { ...s, ...personal, guardians, consents, attendance, siblings, term, access };
  });
  return c.json(data);
});

// Guardian settings for one learner: who may pick them up, who gets alerts, who is primary.
studentRoutes.patch('/students/:id/guardians/:guardianId', async (c) => {
  const auth = requirePerm(c, 'students.manage');
  const id = zUuid.parse(c.req.param('id'));
  const guardianId = zUuid.parse(c.req.param('guardianId'));
  const input = await body(c, z.object({ canPickup: z.boolean().optional(), receivesNotifications: z.boolean().optional(), isPrimary: z.literal(true).optional() }));
  await tenant(auth, async (tx) => {
    const link = (await tx.query('select 1 from student_guardians where student_id = $1 and guardian_id = $2', [id, guardianId])).rows[0];
    if (!link) throw new HttpError(404, 'Guardian not linked to this learner');
    if (input.isPrimary) await tx.query('update student_guardians set is_primary = (guardian_id = $2) where student_id = $1', [id, guardianId]);
    if (input.canPickup !== undefined || input.receivesNotifications !== undefined)
      await tx.query(
        `update student_guardians set can_pickup = coalesce($3, can_pickup), receives_notifications = coalesce($4, receives_notifications) where student_id = $1 and guardian_id = $2`,
        [id, guardianId, input.canPickup ?? null, input.receivesNotifications ?? null],
      );
    await audit(tx, auth, 'student.guardian_updated', 'student', id, { guardianId, ...input });
  });
  return c.json({ ok: true });
});
