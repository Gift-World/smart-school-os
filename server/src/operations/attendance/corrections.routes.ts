import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';

/**
 * Attendance corrections. Teachers ask for a learner's register mark to be changed (for
 * classes they teach); leaders approve or decline. A leader's own correction applies at once.
 * Every applied change updates attendance_records and writes an audit entry.
 */
export const correctionRoutes = new Hono<Env>();

const zStatus = z.enum(['present', 'absent', 'late', 'excused']);

const cols = `ac.id, ac.student_id as "studentId", st.first_name || ' ' || st.last_name as "studentName", st.admission_no as "admissionNo",
  ac.class_id as "classId", c.name as "className", ac.date::text as date, ac.session, ac.from_status as "fromStatus", ac.to_status as "toStatus",
  ac.reason, ac.status, ru.full_name as "requestedBy", ac.requested_by as "requestedById", du.full_name as "decidedBy", ac.decided_at as "decidedAt",
  ac.decision_note as "decisionNote", ac.created_at as "createdAt"`;
const from = `from attendance_corrections ac join students st on st.id = ac.student_id left join classes c on c.id = ac.class_id
  left join users ru on ru.id = ac.requested_by left join users du on du.id = ac.decided_by`;

async function teaches(tx: Tx, auth: TenantAuth, classId: string) {
  const staffId = await myStaffId(tx, auth);
  if (!staffId) return false;
  return (await tx.query(`select 1 from classes where id = $1 and class_teacher_id = $2 union select 1 from class_subjects where class_id = $1 and teacher_id = $2`, [classId, staffId])).rows.length > 0;
}

/** Applies a correction to the register (upsert) inside the caller's transaction. */
async function applyCorrection(tx: Tx, auth: TenantAuth, c: { id: string; studentId: string; classId: string | null; date: string; session: string; toStatus: string; reason: string }) {
  await tx.query(
    `insert into attendance_records (institution_id, student_id, class_id, date, session, status, note, method, recorded_by)
     values ($1,$2,$3,$4,$5,$6,$7,'manual',$8)
     on conflict (student_id, date, session) do update set status = excluded.status, note = excluded.note, recorded_by = excluded.recorded_by, recorded_at = now()`,
    [auth.institutionId, c.studentId, c.classId, c.date, c.session, c.toStatus, `Corrected: ${c.reason}`.slice(0, 200), auth.user.id],
  );
}

correctionRoutes.get('/attendance/corrections', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any');
  const q = query(c, z.object({ status: z.enum(['pending', 'approved', 'declined', 'all']).default('all') }));
  const canReview = can(auth, 'attendance.record.any');
  const items = await tenant(auth, async (tx) => {
    const params: unknown[] = [];
    const where: string[] = [];
    if (!canReview) {
      params.push(auth.user.id);
      where.push(`ac.requested_by = $${params.length}`);
    }
    if (q.status !== 'all') {
      params.push(q.status);
      where.push(`ac.status = $${params.length}`);
    }
    return (await tx.query(`select ${cols} ${from} ${where.length ? 'where ' + where.join(' and ') : ''} order by (ac.status = 'pending') desc, ac.created_at desc limit 200`, params)).rows;
  });
  return c.json({ canReview, items });
});

/** Classes the caller may raise corrections for. */
correctionRoutes.get('/attendance/corrections/classes', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any');
  const rows = await tenant(auth, async (tx) => {
    if (can(auth, 'attendance.record.any')) return (await tx.query(`select c.id, c.name from classes c join levels l on l.id = c.level_id order by l.sort_order, c.name`)).rows;
    const staffId = await myStaffId(tx, auth);
    if (!staffId) return [];
    return (
      await tx.query(
        `select c.id, c.name from classes c join levels l on l.id = c.level_id
         where c.class_teacher_id = $1 or c.id in (select class_id from class_subjects where teacher_id = $1) order by l.sort_order, c.name`,
        [staffId],
      )
    ).rows;
  });
  return c.json(rows);
});

/** Learners in a class with their mark on a date, for the request form. */
correctionRoutes.get('/attendance/corrections/marks', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any');
  const q = query(c, z.object({ classId: zUuid, date: zDate }));
  const rows = await tenant(auth, async (tx) => {
    if (!can(auth, 'attendance.record.any') && !(await teaches(tx, auth, q.classId))) throw new HttpError(403, 'You are not assigned to this class');
    return (
      await tx.query(
        `select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", a.status,
           exists (select 1 from attendance_corrections x where x.student_id = s.id and x.date = $2 and x.status = 'pending') as "pendingCorrection"
         from students s left join attendance_records a on a.student_id = s.id and a.date = $2 and a.session = 'morning'
         where s.class_id = $1 and s.status = 'active' order by s.first_name, s.last_name`,
        [q.classId, q.date],
      )
    ).rows;
  });
  return c.json(rows);
});

correctionRoutes.post('/attendance/corrections', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any');
  const input = await body(
    c,
    z.object({
      studentId: zUuid,
      date: zDate,
      session: z.enum(['morning', 'afternoon', 'boarding']).default('morning'),
      toStatus: zStatus,
      reason: z.string().trim().min(3, 'Say why the mark should change').max(300),
    }),
  );
  if (input.date > localDate()) throw new HttpError(422, 'You cannot correct a future date', { date: ['Future date'] });
  try {
    const result = await tenant(auth, async (tx) => {
      const st = (await tx.query<{ class_id: string | null; name: string }>(`select class_id, first_name || ' ' || last_name as name from students where id = $1`, [input.studentId])).rows[0];
      if (!st) throw new HttpError(404, 'Learner not found');
      const rec = (await tx.query<{ status: string; class_id: string | null }>(`select status, class_id from attendance_records where student_id = $1 and date = $2 and session = $3`, [input.studentId, input.date, input.session])).rows[0];
      const classId = rec?.class_id ?? st.class_id;
      const leader = can(auth, 'attendance.record.any');
      if (!leader && (!classId || !(await teaches(tx, auth, classId)))) throw new HttpError(403, 'You can only request corrections for classes you teach');
      if (rec?.status === input.toStatus) throw new HttpError(422, `${st.name} is already marked ${input.toStatus} on that day`, { toStatus: ['No change'] });
      const row = (
        await tx.query<{ id: string }>(
          `insert into attendance_corrections (institution_id, student_id, class_id, date, session, from_status, to_status, reason, status, requested_by, decided_by, decided_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
          [auth.institutionId, input.studentId, classId, input.date, input.session, rec?.status ?? null, input.toStatus, input.reason, leader ? 'approved' : 'pending', auth.user.id, leader ? auth.user.id : null, leader ? new Date().toISOString() : null],
        )
      ).rows[0];
      if (leader) {
        await applyCorrection(tx, auth, { id: row.id, studentId: input.studentId, classId, date: input.date, session: input.session, toStatus: input.toStatus, reason: input.reason });
        await audit(tx, auth, 'attendance.corrected', 'student', input.studentId, { correctionId: row.id, date: input.date, from: rec?.status ?? null, to: input.toStatus, reason: input.reason, direct: true });
      } else {
        await audit(tx, auth, 'attendance.correction_requested', 'student', input.studentId, { correctionId: row.id, date: input.date, from: rec?.status ?? null, to: input.toStatus });
      }
      return { id: row.id, status: leader ? 'approved' : 'pending', applied: leader };
    });
    return c.json(result, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A correction for this learner on that day is already waiting for review');
    throw e;
  }
});

correctionRoutes.post('/attendance/corrections/:id/decide', async (c) => {
  const auth = requirePerm(c, 'attendance.record.any');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ decision: z.enum(['approve', 'decline']), note: z.string().trim().max(300).optional() }));
  const result = await tenant(auth, async (tx) => {
    const r = (
      await tx.query<any>(
        `select id, student_id as "studentId", class_id as "classId", date::text as date, session, from_status as "fromStatus", to_status as "toStatus", reason, status
         from attendance_corrections where id = $1`,
        [id],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, 'Correction not found');
    if (r.status !== 'pending') throw new HttpError(409, `This correction has already been ${r.status}`);
    const status = input.decision === 'approve' ? 'approved' : 'declined';
    await tx.query(`update attendance_corrections set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [id, status, auth.user.id, input.note || null]);
    if (status === 'approved') {
      const current = (await tx.query<{ status: string }>(`select status from attendance_records where student_id = $1 and date = $2 and session = $3`, [r.studentId, r.date, r.session])).rows[0];
      await applyCorrection(tx, auth, r);
      await audit(tx, auth, 'attendance.corrected', 'student', r.studentId, { correctionId: id, date: r.date, from: current?.status ?? null, to: r.toStatus, reason: r.reason, note: input.note ?? null });
    } else {
      await audit(tx, auth, 'attendance.correction_declined', 'student', r.studentId, { correctionId: id, note: input.note ?? null });
    }
    return { id, status };
  });
  return c.json(result);
});
