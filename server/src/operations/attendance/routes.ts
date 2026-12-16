import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid } from '../../core/lib/http.js';
import { clock, localDate, localMinutes, timeToMinutes, lastSchoolDays } from '../../core/lib/time.js';
import { kioskToken, verifyKioskToken, KIOSK_WINDOW_SECONDS } from '../../core/identity/crypto.js';
import { appUrl } from '../people/invite.js';
import type { Tx } from '../../core/db/client.js';
import { queueAbsenceAlerts } from '../../core/messaging/alerts.js';

export const attendanceRoutes = new Hono<Env>();

const policyCols = `school_starts_at as "schoolStartsAt", late_after_minutes as "lateAfterMinutes", register_cutoff_minutes as "registerCutoffMinutes",
  staff_clock_in_by as "staffClockInBy", staff_clock_out_after as "staffClockOutAfter", methods, allow_self_clock_in as "allowSelfClockIn",
  notify_guardians_on_absence as "notifyGuardiansOnAbsence", register_mode as "registerMode", configured`;

export async function getPolicy(tx: Tx) {
  return (await tx.query<any>(`select ${policyCols} from attendance_policies limit 1`)).rows[0];
}

attendanceRoutes.get('/attendance/policy', async (c) => {
  const auth = requirePerm(c, 'attendance.policy.manage', 'attendance.view', 'attendance.record', 'attendance.clock');
  return c.json(await tenant(auth, getPolicy));
});

const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:00)?$/, 'Use HH:MM');
attendanceRoutes.put('/attendance/policy', async (c) => {
  const auth = requirePerm(c, 'attendance.policy.manage');
  const p = await body(
    c,
    z.object({
      schoolStartsAt: zTime,
      lateAfterMinutes: z.number().int().min(0).max(240),
      registerCutoffMinutes: z.number().int().min(0).max(480),
      staffClockInBy: zTime,
      staffClockOutAfter: zTime,
      methods: z.array(z.enum(['manual', 'qr', 'rfid', 'nfc', 'biometric'])).min(1, 'Enable at least one method'),
      allowSelfClockIn: z.boolean(),
      notifyGuardiansOnAbsence: z.boolean(),
      registerMode: z.enum(['daily', 'per_lesson']),
    }),
  );
  await tenant(auth, async (tx) => {
    await tx.query(
      `update attendance_policies set school_starts_at=$1, late_after_minutes=$2, register_cutoff_minutes=$3, staff_clock_in_by=$4, staff_clock_out_after=$5,
        methods=$6, allow_self_clock_in=$7, notify_guardians_on_absence=$8, register_mode=$9, configured=true, updated_at=now()`,
      [p.schoolStartsAt, p.lateAfterMinutes, p.registerCutoffMinutes, p.staffClockInBy, p.staffClockOutAfter, p.methods, p.allowSelfClockIn, p.notifyGuardiansOnAbsence, p.registerMode],
    );
    await audit(tx, auth, 'attendance.policy_updated', 'attendance_policy', auth.institutionId, p);
  });
  return c.json({ ok: true });
});

async function assertCanRecord(tx: Tx, auth: TenantAuth, classId: string) {
  if (can(auth, 'attendance.record.any')) return;
  if (!can(auth, 'attendance.record')) throw new HttpError(403, 'You cannot take registers');
  const staffId = await myStaffId(tx, auth);
  const ok = (await tx.query(`select 1 from classes where id = $1 and class_teacher_id = $2 union select 1 from class_subjects where class_id = $1 and teacher_id = $2`, [classId, staffId])).rows.length;
  if (!ok) throw new HttpError(403, 'You are not assigned to this class');
}

attendanceRoutes.get('/attendance/register', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any', 'attendance.view');
  const q = query(c, z.object({ classId: zUuid, date: zDate.optional() }));
  const date = q.date ?? localDate();
  const data = await tenant(auth, async (tx) => {
    if (!can(auth, 'attendance.view')) await assertCanRecord(tx, auth, q.classId);
    const cls = (await tx.query<any>(`select c.id, c.name, t.full_name as "classTeacher" from classes c left join staff t on t.id = c.class_teacher_id where c.id = $1`, [q.classId])).rows[0];
    if (!cls) throw new HttpError(404, 'Class not found');
    const entries = (
      await tx.query(
        `select s.id as "studentId", s.admission_no as "admissionNo", s.first_name as "firstName", s.last_name as "lastName", s.gender,
           a.status, a.note, a.recorded_at as "recordedAt",
           (select count(*) from attendance_records x where x.student_id = s.id and x.status = 'absent' and x.date between $3 and $2)::int as "recentAbsences"
         from students s left join attendance_records a on a.student_id = s.id and a.date = $2 and a.session = 'morning'
         where s.class_id = $1 and s.status = 'active' order by s.first_name, s.last_name`,
        [q.classId, date, lastSchoolDays(date, 10)[0]],
      )
    ).rows;
    const meta = (await tx.query<any>(`select max(a.recorded_at) as "recordedAt", max(u.full_name) as "recordedBy" from attendance_records a left join users u on u.id = a.recorded_by where a.class_id = $1 and a.date = $2`, [q.classId, date])).rows[0];
    return { class: cls, date, entries, taken: entries.some((e: any) => e.status), ...meta, canEdit: can(auth, 'attendance.record.any') || can(auth, 'attendance.record') };
  });
  return c.json(data);
});

attendanceRoutes.post('/attendance/register', async (c) => {
  const auth = requirePerm(c, 'attendance.record', 'attendance.record.any');
  const input = await body(
    c,
    z.object({
      classId: zUuid,
      date: zDate,
      entries: z
        .array(z.object({ studentId: zUuid, status: z.enum(['present', 'absent', 'late', 'excused']), note: z.string().trim().max(200).optional(), clientRef: z.string().max(80).optional() }))
        .min(1)
        .max(300),
    }),
  );
  const today = localDate();
  if (input.date > today) throw new HttpError(422, 'You cannot take a register for a future date', { date: ['Future date'] });
  const result = await tenant(auth, async (tx) => {
    await assertCanRecord(tx, auth, input.classId);
    const valid = new Set((await tx.query<{ id: string }>(`select id from students where class_id = $1 and status = 'active'`, [input.classId])).rows.map((r) => r.id));
    const stray = input.entries.filter((e) => !valid.has(e.studentId));
    if (stray.length) throw new HttpError(422, `${stray.length} learner(s) are not in this class`);
    let changed = 0;
    for (const e of input.entries) {
      const r = await tx.query(
        `insert into attendance_records (institution_id, student_id, class_id, date, session, status, note, method, recorded_by, client_ref)
         values ($1,$2,$3,$4,'morning',$5,$6,'manual',$7,$8)
         on conflict (student_id, date, session) do update set status = excluded.status, note = excluded.note, recorded_by = excluded.recorded_by,
           recorded_at = now(), client_ref = coalesce(excluded.client_ref, attendance_records.client_ref)
         where attendance_records.status is distinct from excluded.status or attendance_records.note is distinct from excluded.note`,
        [auth.institutionId, e.studentId, input.classId, input.date, e.status, e.note ?? null, auth.user.id, e.clientRef ?? null],
      );
      changed += r.affectedRows ?? 0;
    }
    const absent = input.entries.filter((e) => e.status === 'absent').length;
    const policy = await getPolicy(tx);
    await audit(tx, auth, 'attendance.register_saved', 'class', input.classId, { date: input.date, entries: input.entries.length, changed, absent });
    return {
      saved: input.entries.length,
      changed,
      absent,
      // One SMS per absent learner to the primary guardian (consent respected, never twice per learner and date).
      guardianNotifications: policy.notifyGuardiansOnAbsence
        ? await queueAbsenceAlerts(tx, { institutionId: auth.institutionId, date: input.date, studentIds: input.entries.filter((e) => e.status === 'absent').map((e) => e.studentId), createdBy: auth.user.id, modules: auth.modules })
        : null,
    };
  });
  return c.json(result);
});

attendanceRoutes.get('/attendance/overview', async (c) => {
  const auth = requirePerm(c, 'attendance.view');
  const date = query(c, z.object({ date: zDate.optional() })).date ?? localDate();
  const data = await tenant(auth, async (tx) => ({
    date,
    classes: (
      await tx.query(
        `select c.id, c.name, t.full_name as "classTeacher",
           (select count(*) from students s where s.class_id = c.id and s.status = 'active')::int as learners,
           count(a.id) filter (where a.status = 'present')::int as present,
           count(a.id) filter (where a.status = 'late')::int as late,
           count(a.id) filter (where a.status = 'absent')::int as absent,
           count(a.id) filter (where a.status = 'excused')::int as excused,
           max(a.recorded_at) as "recordedAt"
         from classes c join levels l on l.id = c.level_id left join staff t on t.id = c.class_teacher_id
         left join attendance_records a on a.class_id = c.id and a.date = $1
         group by c.id, t.full_name, l.sort_order order by l.sort_order, c.name`,
        [date],
      )
    ).rows,
    staff: (
      await tx.query(
        `select s.id, s.full_name as "fullName", s.job_title as "jobTitle", sa.clock_in_at as "clockInAt", sa.clock_out_at as "clockOutAt",
           sa.status, sa.method, sa.self_reported as "selfReported", sa.duplicate_scans as "duplicateScans", sa.early_departure as "earlyDeparture"
         from staff s left join staff_attendance sa on sa.staff_id = s.id and sa.date = $1 where s.status = 'active' order by sa.clock_in_at nulls last, s.full_name`,
        [date],
      )
    ).rows,
  }));
  return c.json(data);
});

// ───── Staff clock-in / out
attendanceRoutes.get('/attendance/kiosk', async (c) => {
  const auth = requirePerm(c, 'attendance.kiosk', 'gate.operate');
  const secret = await tenant(auth, async (tx) => (await tx.query<{ kiosk_secret: string }>('select kiosk_secret from institutions where id = $1', [auth.institutionId])).rows[0].kiosk_secret);
  const now = clock.now().getTime();
  const token = kioskToken(secret, now);
  const secondsLeft = KIOSK_WINDOW_SECONDS - (Math.floor(now / 1000) % KIOSK_WINDOW_SECONDS);
  return c.json({ token, url: `${appUrl()}/clock?t=${token}`, secondsLeft });
});

attendanceRoutes.get('/attendance/me', async (c) => {
  const auth = requirePerm(c, 'attendance.clock');
  const data = await tenant(auth, async (tx) => {
    const staffId = await myStaffId(tx, auth);
    const policy = await getPolicy(tx);
    if (!staffId) return { staffId: null, today: null, history: [], policy };
    const today = (await tx.query(`select clock_in_at as "clockInAt", clock_out_at as "clockOutAt", status, method, self_reported as "selfReported" from staff_attendance where staff_id = $1 and date = $2`, [staffId, localDate()])).rows[0] ?? null;
    const history = (await tx.query(`select date, clock_in_at as "clockInAt", clock_out_at as "clockOutAt", status from staff_attendance where staff_id = $1 order by date desc limit 10`, [staffId])).rows;
    return { staffId, today, history, policy };
  });
  return c.json(data);
});

attendanceRoutes.post('/attendance/clock', async (c) => {
  const auth = requirePerm(c, 'attendance.clock');
  const input = await body(c, z.object({ action: z.enum(['in', 'out']), token: z.string().max(64).optional() }));
  const result = await tenant(auth, async (tx) => {
    const staffId = await myStaffId(tx, auth);
    if (!staffId) throw new HttpError(422, 'Your account is not linked to a staff record');
    const policy = await getPolicy(tx);
    const now = clock.now();
    let method: 'qr' | 'manual';
    if (input.token) {
      const secret = (await tx.query<{ kiosk_secret: string }>('select kiosk_secret from institutions where id = $1', [auth.institutionId])).rows[0].kiosk_secret;
      if (!verifyKioskToken(secret, input.token, now.getTime())) throw new HttpError(422, 'This QR code has expired. Scan the code on the screen again.');
      method = 'qr';
    } else {
      if (!policy.allowSelfClockIn) throw new HttpError(403, 'Scan the QR code at the school gate to clock in.');
      method = 'manual';
    }
    const date = localDate(now);
    const mins = localMinutes(now);
    const existing = (await tx.query<any>('select id, clock_in_at, clock_out_at from staff_attendance where staff_id = $1 and date = $2', [staffId, date])).rows[0];

    if (input.action === 'in') {
      if (existing?.clock_in_at) {
        await tx.query('update staff_attendance set duplicate_scans = duplicate_scans + 1 where id = $1', [existing.id]);
        return { status: 'already_clocked_in', clockInAt: existing.clock_in_at };
      }
      const late = mins > timeToMinutes(policy.staffClockInBy);
      await tx.query(
        `insert into staff_attendance (institution_id, staff_id, date, clock_in_at, method, status, self_reported, device_info) values ($1,$2,$3,$4,$5,$6,$7,$8)
         on conflict (staff_id, date) do update set clock_in_at = excluded.clock_in_at, method = excluded.method, status = excluded.status, self_reported = excluded.self_reported`,
        [auth.institutionId, staffId, date, now.toISOString(), method, late ? 'late' : 'on_time', method === 'manual', c.req.header('user-agent')?.slice(0, 120) ?? null],
      );
      await audit(tx, auth, 'attendance.clock_in', 'staff', staffId, { method, late });
      return { status: 'clocked_in', late, method, clockInAt: now.toISOString() };
    }
    if (!existing?.clock_in_at) throw new HttpError(422, 'You have not clocked in today');
    if (existing.clock_out_at) {
      await tx.query('update staff_attendance set duplicate_scans = duplicate_scans + 1 where id = $1', [existing.id]);
      return { status: 'already_clocked_out', clockOutAt: existing.clock_out_at };
    }
    const early = mins < timeToMinutes(policy.staffClockOutAfter);
    await tx.query('update staff_attendance set clock_out_at = $2, early_departure = $3 where id = $1', [existing.id, now.toISOString(), early]);
    await audit(tx, auth, 'attendance.clock_out', 'staff', staffId, { method, early });
    return { status: 'clocked_out', earlyDeparture: early, clockOutAt: now.toISOString() };
  });
  return c.json(result);
});
