import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, forbidden, zDate, zUuid } from '../../core/lib/http.js';
import { localDate } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import {
  academicRecord, currentPeriod, marksFromAssessments, regrade, requireTertiary, settingsFor, verificationCode, visibleStudent, windowFor, type RegSettings,
} from './service.js';
import { defaultScaleFor, STANDING_LABEL, supplementaryResult } from './grading.js';

export const registrationRoutes = new Hono<Env>();

const registrar = (c: any) => requirePerm(c, 'registration.manage');
const pid = (c: any, name = 'id') => {
  const r = zUuid.safeParse(c.req.param(name));
  if (!r.success) throw new HttpError(404, 'Not found');
  return r.data;
};

/** Run inside the tenant, after checking the institution is higher education. */
function ht<T>(auth: TenantAuth, fn: (tx: Tx, type: string, settings: RegSettings) => Promise<T>) {
  return tenant(auth, async (tx) => {
    const type = await requireTertiary(tx, auth);
    return fn(tx, type, await settingsFor(tx, auth.institutionId, type));
  });
}

async function periodsList(tx: Tx) {
  return (
    await tx.query<any>(
      `select p.id, p.name, p.kind, p.starts_on::text as "startsOn", p.ends_on::text as "endsOn", p.is_current as "isCurrent", y.name as "yearName",
         (select count(*)::int from unit_offerings o where o.period_id = p.id) as offerings
       from academic_periods p join academic_years y on y.id = p.academic_year_id order by p.starts_on desc`,
    )
  ).rows;
}

const offeringCols = `o.id, o.period_id as "periodId", o.subject_id as "subjectId", sub.code, sub.name, o.class_id as "classId", c.name as "className", c.stream as programme,
  o.lecturer_id as "lecturerId", st.full_name as lecturer, o.credit_hours::float8 as credits, o.capacity, o.prerequisite_ids as "prerequisiteIds", o.results_published as published,
  (select count(*)::int from unit_registrations r where r.offering_id = o.id and r.status in ('pending','approved')) as registered,
  (select count(*)::int from unit_registrations r where r.offering_id = o.id and r.status = 'pending') as pending,
  (select count(*)::int from unit_registrations r where r.offering_id = o.id and r.status = 'approved' and r.final_mark is not null) as graded`;
const offeringFrom = `from unit_offerings o join subjects sub on sub.id = o.subject_id left join classes c on c.id = o.class_id left join staff st on st.id = o.lecturer_id`;

async function resolvePeriodId(tx: Tx, periodId?: string) {
  if (periodId) return periodId;
  const p = await currentPeriod(tx);
  if (!p) throw new HttpError(404, 'No current semester or term is set');
  return p.id;
}

// ═════════════ Registrar: overview, offerings, approvals, marks, settings
registrationRoutes.get('/registration/meta', async (c) => {
  const auth = registrar(c);
  return c.json(
    await ht(auth, async (tx, type, settings) => ({
      type,
      settings,
      defaults: { gradeScale: defaultScaleFor(type) },
      periods: await periodsList(tx),
      subjects: (await tx.query(`select id, code, name from subjects where 'tertiary' = any(stages) or kind in ('unit','course') order by code nulls last, name`)).rows,
      classes: (await tx.query(`select c.id, c.name, c.stream as programme, l.name as level from classes c join levels l on l.id = c.level_id order by c.name`)).rows,
      lecturers: (await tx.query(`select id, full_name as name, job_title as "jobTitle" from staff where is_teaching and status <> 'exited' order by full_name`)).rows,
    })),
  );
});

registrationRoutes.get('/registration/overview', async (c) => {
  const auth = registrar(c);
  const q = query(c, z.object({ periodId: zUuid.optional() }));
  return c.json(
    await ht(auth, async (tx, type, settings) => {
      const periodId = await resolvePeriodId(tx, q.periodId);
      const period = (await periodsList(tx)).find((p) => p.id === periodId);
      if (!period) throw new HttpError(404, 'Semester not found');
      const today = localDate();
      const offerings = (await tx.query<any>(`select ${offeringCols} ${offeringFrom} where o.period_id = $1 order by c.name nulls last, sub.code nulls last, sub.name`, [periodId])).rows;
      const students = (
        await tx.query<any>(
          `select s.id, s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.name as "className",
             coalesce((select sum(o.credit_hours)::float8 from unit_registrations r join unit_offerings o on o.id = r.offering_id where r.student_id = s.id and o.period_id = $1 and r.status in ('pending','approved')), 0) as credits,
             (select count(*)::int from unit_registrations r join unit_offerings o on o.id = r.offering_id where r.student_id = s.id and o.period_id = $1 and r.status = 'pending') as pending
           from students s left join classes c on c.id = s.class_id where s.status = 'active' order by c.name, s.last_name, s.first_name`,
          [periodId],
        )
      ).rows;
      // Standing for every active student (probation and supplementary lists).
      const probation: any[] = [], supplementary: any[] = [];
      const scheduled = new Map(
        (
          await tx.query<{ registrationId: string; sittingId: string; sitOn: string; venue: string | null }>(
            `select e.registration_id as "registrationId", ss.id as "sittingId", ss.sits_on::text as "sitOn", ss.venue
             from supplementary_entries e join supplementary_sittings ss on ss.id = e.sitting_id where not ss.results_published`,
          )
        ).rows.map((x) => [x.registrationId, x]),
      );
      for (const s of students) {
        const rec = await academicRecord(tx, s.id, settings);
        s.cgpa = rec.cgpa;
        s.standing = rec.standing;
        if (rec.standing === 'probation') probation.push({ ...s, failed: rec.failed.map((f) => ({ code: f.code, name: f.name, grade: f.grade, period: f.periodName })) });
        if (rec.failed.length)
          supplementary.push(...rec.failed.map((f) => ({
            studentId: s.id, name: s.name, admissionNo: s.admissionNo, className: s.className, registrationId: f.registrationId, subjectId: f.subjectId,
            code: f.code, unit: f.name, grade: f.grade, final: f.final, period: f.periodName, sitting: scheduled.get(f.registrationId) ?? null,
          })));
      }
      return {
        type, settings, period, window: await windowFor(tx, periodId, today), periods: await periodsList(tx),
        stats: {
          students: students.length,
          registered: students.filter((s) => s.credits > 0).length,
          underMin: students.filter((s) => s.credits > 0 && s.credits < settings.minCredits).length,
          notRegistered: students.filter((s) => s.credits === 0).length,
          pending: offerings.reduce((t, o) => t + o.pending, 0),
          offerings: offerings.length,
          full: offerings.filter((o) => o.registered >= o.capacity).length,
        },
        offerings, students, probation, supplementary,
        standingLabels: STANDING_LABEL,
      };
    }),
  );
});

const offeringSchema = z.object({
  periodId: zUuid,
  subjectId: zUuid,
  classId: zUuid.nullish(),
  lecturerId: zUuid.nullish(),
  creditHours: z.number().positive().max(20),
  capacity: z.number().int().min(1).max(2000),
  prerequisiteIds: z.array(zUuid).max(10).default([]),
});

registrationRoutes.post('/registration/offerings', async (c) => {
  const auth = registrar(c);
  const input = await body(c, offeringSchema);
  const out = await ht(auth, async (tx) => {
    try {
      const row = (
        await tx.query<{ id: string }>(
          `insert into unit_offerings (institution_id, period_id, subject_id, class_id, lecturer_id, credit_hours, capacity, prerequisite_ids) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [auth.institutionId, input.periodId, input.subjectId, input.classId ?? null, input.lecturerId ?? null, input.creditHours, input.capacity, input.prerequisiteIds],
        )
      ).rows[0];
      await audit(tx, auth, 'registration.offering_created', 'unit_offering', row.id, { subjectId: input.subjectId, periodId: input.periodId });
      return row;
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, 'This unit is already offered to that cohort this semester');
      if (e?.code === '23503') throw new HttpError(422, 'Choose a valid semester, unit, cohort and lecturer');
      throw e;
    }
  });
  return c.json(out, 201);
});

registrationRoutes.patch('/registration/offerings/:id', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, offeringSchema.pick({ lecturerId: true, creditHours: true, capacity: true, prerequisiteIds: true }).partial());
  await ht(auth, async (tx, _t, settings) => {
    const o = (await tx.query(`select id from unit_offerings where id = $1`, [id])).rows[0];
    if (!o) throw new HttpError(404, 'Unit offering not found');
    if (input.lecturerId !== undefined) await tx.query(`update unit_offerings set lecturer_id = $2 where id = $1`, [id, input.lecturerId]);
    if (input.creditHours !== undefined) await tx.query(`update unit_offerings set credit_hours = $2 where id = $1`, [id, input.creditHours]);
    if (input.capacity !== undefined) await tx.query(`update unit_offerings set capacity = $2 where id = $1`, [id, input.capacity]);
    if (input.prerequisiteIds !== undefined) await tx.query(`update unit_offerings set prerequisite_ids = $2 where id = $1`, [id, input.prerequisiteIds]);
    await regrade(tx, id, settings);
    await audit(tx, auth, 'registration.offering_updated', 'unit_offering', id, input);
  });
  return c.json({ ok: true });
});

registrationRoutes.get('/registration/offerings/:id', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  return c.json(
    await ht(auth, async (tx, _t, settings) => {
      const o = (await tx.query<any>(`select ${offeringCols} ${offeringFrom} where o.id = $1`, [id])).rows[0];
      if (!o) throw new HttpError(404, 'Unit offering not found');
      const roster = (
        await tx.query<any>(
          `select r.id, r.student_id as "studentId", s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", r.status, r.override,
             r.cat_mark::float8 as cat, r.exam_mark::float8 as exam, r.final_mark::float8 as final, r.grade, r.grade_points::float8 as points, r.registered_at as "registeredAt"
           from unit_registrations r join students s on s.id = r.student_id where r.offering_id = $1 order by r.status = 'dropped', s.last_name, s.first_name`,
          [id],
        )
      ).rows;
      return { offering: o, roster, settings };
    }),
  );
});

registrationRoutes.put('/registration/offerings/:id/marks', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, z.object({ marks: z.array(z.object({ registrationId: zUuid, cat: z.number().min(0).max(100).nullable(), exam: z.number().min(0).max(100).nullable() })).max(2000) }));
  const out = await ht(auth, async (tx, _t, settings) => {
    let saved = 0;
    for (const m of input.marks) {
      const r = await tx.query(`update unit_registrations set cat_mark = $3, exam_mark = $4 where id = $1 and offering_id = $2 and status = 'approved'`, [m.registrationId, id, m.cat, m.exam]);
      saved += r.affectedRows ?? 0;
    }
    await regrade(tx, id, settings);
    await audit(tx, auth, 'registration.marks_saved', 'unit_offering', id, { count: saved });
    return { saved };
  });
  return c.json(out);
});

registrationRoutes.post('/registration/offerings/:id/pull-marks', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const out = await ht(auth, async (tx, _t, settings) => {
    const o = (await tx.query<any>(`select class_id as "classId", subject_id as "subjectId", period_id as "periodId" from unit_offerings where id = $1`, [id])).rows[0];
    if (!o) throw new HttpError(404, 'Unit offering not found');
    const marks = await marksFromAssessments(tx, o);
    let updated = 0;
    for (const [studentId, m] of marks) {
      const r = await tx.query(
        `update unit_registrations set cat_mark = coalesce($3, cat_mark), exam_mark = coalesce($4, exam_mark) where offering_id = $1 and student_id = $2 and status = 'approved'`,
        [id, studentId, m.cat, m.exam],
      );
      updated += r.affectedRows ?? 0;
    }
    await regrade(tx, id, settings);
    await audit(tx, auth, 'registration.marks_pulled', 'unit_offering', id, { updated });
    return { updated };
  });
  return c.json(out);
});

registrationRoutes.post('/registration/offerings/:id/publish', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, z.object({ published: z.boolean() }));
  await ht(auth, async (tx) => {
    const r = await tx.query(`update unit_offerings set results_published = $2 where id = $1`, [id, input.published]);
    if (!r.affectedRows) throw new HttpError(404, 'Unit offering not found');
    await audit(tx, auth, input.published ? 'registration.results_published' : 'registration.results_withdrawn', 'unit_offering', id);
  });
  return c.json({ ok: true });
});

registrationRoutes.post('/registration/registrations/:id/decide', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, z.object({ decision: z.enum(['approve', 'reject', 'drop']) }));
  await ht(auth, async (tx) => {
    const r = (await tx.query<{ status: string }>(`select status from unit_registrations where id = $1`, [id])).rows[0];
    if (!r) throw new HttpError(404, 'Registration not found');
    const status = { approve: 'approved', reject: 'rejected', drop: 'dropped' }[input.decision];
    await tx.query(`update unit_registrations set status = $2, decided_by = $3, decided_at = now() where id = $1`, [id, status, auth.user.id]);
    await audit(tx, auth, `registration.${status}`, 'unit_registration', id);
  });
  return c.json({ ok: true });
});

registrationRoutes.post('/registration/approve-pending', async (c) => {
  const auth = registrar(c);
  const input = await body(c, z.object({ periodId: zUuid, offeringId: zUuid.optional() }));
  const out = await ht(auth, async (tx) => {
    const r = await tx.query(
      `update unit_registrations r set status = 'approved', decided_by = $2, decided_at = now() from unit_offerings o
       where o.id = r.offering_id and o.period_id = $1 and r.status = 'pending' and ($3::uuid is null or o.id = $3)`,
      [input.periodId, auth.user.id, input.offeringId ?? null],
    );
    await audit(tx, auth, 'registration.bulk_approved', 'academic_period', input.periodId, { count: r.affectedRows });
    return { approved: r.affectedRows ?? 0 };
  });
  return c.json(out);
});

/** Registrar override: registers a student outside the window, over the credit limit or capacity. */
registrationRoutes.post('/registration/registrations', async (c) => {
  const auth = registrar(c);
  const input = await body(c, z.object({ studentId: zUuid, offeringId: zUuid }));
  const out = await ht(auth, async (tx) => {
    const s = (await tx.query(`select id from students where id = $1`, [input.studentId])).rows[0];
    const o = (await tx.query(`select id from unit_offerings where id = $1`, [input.offeringId])).rows[0];
    if (!s || !o) throw new HttpError(404, 'Student or unit offering not found');
    const row = (
      await tx.query<{ id: string }>(
        `insert into unit_registrations (institution_id, offering_id, student_id, status, override, registered_by, decided_by, decided_at) values ($1,$2,$3,'approved',true,$4,$4,now())
         on conflict (offering_id, student_id) do update set status = 'approved', override = true, decided_by = excluded.decided_by, decided_at = now() returning id`,
        [auth.institutionId, input.offeringId, input.studentId, auth.user.id],
      )
    ).rows[0];
    await audit(tx, auth, 'registration.override', 'unit_registration', row.id, input);
    return row;
  });
  return c.json(out, 201);
});

registrationRoutes.put('/registration/window', async (c) => {
  const auth = registrar(c);
  const input = await body(c, z.object({ periodId: zUuid, opensOn: zDate, closesOn: zDate }));
  if (input.closesOn < input.opensOn) throw new HttpError(422, 'The window must close after it opens', { closesOn: ['Before the opening date'] });
  await ht(auth, async (tx) => {
    await tx.query(
      `insert into registration_windows (institution_id, period_id, opens_on, closes_on) values ($1,$2,$3,$4)
       on conflict (institution_id, period_id) do update set opens_on = excluded.opens_on, closes_on = excluded.closes_on`,
      [auth.institutionId, input.periodId, input.opensOn, input.closesOn],
    );
    await audit(tx, auth, 'registration.window_set', 'academic_period', input.periodId, input);
  });
  return c.json({ ok: true });
});

registrationRoutes.put('/registration/settings', async (c) => {
  const auth = registrar(c);
  const input = await body(
    c,
    z.object({
      catWeight: z.number().min(0).max(100),
      minCredits: z.number().min(0).max(100),
      maxCredits: z.number().min(1).max(100),
      probationBelow: z.number().min(0).max(5),
      gradeScale: z.array(z.object({ letter: z.string().trim().min(1).max(4), label: z.string().trim().min(1).max(40), min: z.number().min(0).max(100), points: z.number().min(0).max(5), pass: z.boolean() })).min(2).max(12),
      supCap: z.number().min(0).max(100).nullish(),
    }),
  );
  if (input.maxCredits < input.minCredits) throw new HttpError(422, 'The maximum must be at least the minimum', { maxCredits: ['Below the minimum'] });
  if (!input.gradeScale.some((g) => g.min === 0)) throw new HttpError(422, 'The lowest grade must start at 0', { gradeScale: ['Add a grade from 0'] });
  if (new Set(input.gradeScale.map((g) => g.letter)).size !== input.gradeScale.length) throw new HttpError(422, 'Each grade needs a different letter', { gradeScale: ['Duplicate letters'] });
  const scale = [...input.gradeScale].sort((a, b) => b.min - a.min);
  const passMark = Math.min(...scale.filter((g) => g.pass).map((g) => g.min), 100);
  if (input.supCap != null && input.supCap < passMark) throw new HttpError(422, `The supplementary cap cannot be below the pass mark (${passMark})`, { supCap: ['Below the pass mark'] });
  await ht(auth, async (tx) => {
    await tx.query(
      `insert into registration_settings (institution_id, cat_weight, exam_weight, min_credits, max_credits, probation_below, grade_scale, sup_cap) values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (institution_id) do update set cat_weight = excluded.cat_weight, exam_weight = excluded.exam_weight, min_credits = excluded.min_credits,
         max_credits = excluded.max_credits, probation_below = excluded.probation_below, grade_scale = excluded.grade_scale, sup_cap = excluded.sup_cap`,
      [auth.institutionId, input.catWeight, 100 - input.catWeight, input.minCredits, input.maxCredits, input.probationBelow, JSON.stringify(scale), input.supCap ?? null],
    );
    const settings = await settingsFor(tx, auth.institutionId, '');
    for (const o of (await tx.query<{ id: string }>(`select id from unit_offerings`)).rows) await regrade(tx, o.id, settings);
    for (const ss of (await tx.query<{ id: string }>(`select id from supplementary_sittings`)).rows) await regradeSups(tx, ss.id, settings);
    await audit(tx, auth, 'registration.settings_updated', 'institution', auth.institutionId, { catWeight: input.catWeight, maxCredits: input.maxCredits });
  });
  return c.json({ ok: true });
});

registrationRoutes.get('/registration/students/:id/record', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  return c.json(
    await ht(auth, async (tx, _t, settings) => {
      const s = await visibleStudent(tx, auth, id);
      if (!s) throw new HttpError(404, 'Student not found');
      return { student: s, ...(await academicRecord(tx, id, settings)) };
    }),
  );
});

// ═════════════ Supplementary examinations: schedule a sitting per unit, enter the listed students, record capped marks
/** Recomputes the capped final mark and grade of every entry in a sitting. */
async function regradeSups(tx: Tx, sittingId: string, settings: RegSettings) {
  const entries = (await tx.query<{ id: string; mark: number | null; absent: boolean }>(`select id, mark::float8 as mark, absent from supplementary_entries where sitting_id = $1`, [sittingId])).rows;
  for (const e of entries) {
    const r = e.absent ? null : supplementaryResult(e.mark, settings.gradeScale, settings.supCap);
    await tx.query(`update supplementary_entries set final_mark = $2, grade = $3, grade_points = $4 where id = $1`, [e.id, r?.final ?? null, r?.grade?.letter ?? null, r?.grade?.points ?? null]);
  }
}

/** Students currently on the supplementary list for a unit: their latest failed, published attempt not yet passed. */
async function failedFor(tx: Tx, settings: RegSettings, subjectId: string) {
  const students = (
    await tx.query<{ id: string }>(
      `select distinct r.student_id as id from unit_registrations r join unit_offerings o on o.id = r.offering_id join students s on s.id = r.student_id
       where o.subject_id = $1 and o.results_published and r.status = 'approved' and s.status = 'active'`,
      [subjectId],
    )
  ).rows;
  const out: { studentId: string; registrationId: string }[] = [];
  for (const s of students) {
    const rec = await academicRecord(tx, s.id, settings);
    const f = rec.failed.find((x) => x.subjectId === subjectId);
    if (f) out.push({ studentId: s.id, registrationId: f.registrationId });
  }
  return out;
}

/** Enters every listed student who is not already waiting for another unpublished sitting of this unit. */
async function enterListed(tx: Tx, auth: TenantAuth, sittingId: string, subjectId: string, settings: RegSettings, only?: string[]) {
  let added = 0;
  for (const f of await failedFor(tx, settings, subjectId)) {
    if (only && !only.includes(f.studentId)) continue;
    const waiting = await tx.query(
      `select 1 from supplementary_entries e join supplementary_sittings ss on ss.id = e.sitting_id where e.registration_id = $1 and not ss.results_published and ss.id <> $2`,
      [f.registrationId, sittingId],
    );
    if (waiting.rows.length) continue;
    const r = await tx.query(
      `insert into supplementary_entries (institution_id, sitting_id, student_id, registration_id) values ($1,$2,$3,$4) on conflict (sitting_id, student_id) do nothing`,
      [auth.institutionId, sittingId, f.studentId, f.registrationId],
    );
    added += r.affectedRows ?? 0;
  }
  return added;
}

const sittingCols = `ss.id, ss.subject_id as "subjectId", sub.code, sub.name, ss.sits_on::text as "sitOn", to_char(ss.starts_at, 'HH24:MI') as "startsAt", ss.venue, ss.notes,
  ss.results_published as published, ss.created_at as "createdAt",
  (select count(*)::int from supplementary_entries e where e.sitting_id = ss.id) as entries,
  (select count(*)::int from supplementary_entries e where e.sitting_id = ss.id and (e.mark is not null or e.absent)) as marked`;
const sittingFrom = `from supplementary_sittings ss join subjects sub on sub.id = ss.subject_id`;

const zTimeOpt = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').nullish().or(z.literal(''));
const sittingSchema = z.object({
  subjectId: zUuid,
  sitOn: zDate,
  startsAt: zTimeOpt,
  venue: z.string().trim().max(120).nullish(),
  notes: z.string().trim().max(500).nullish(),
});
const supCapOf = (s: RegSettings) => Math.max(s.passMark, s.supCap ?? s.passMark);

registrationRoutes.get('/registration/supplementaries', async (c) => {
  const auth = registrar(c);
  return c.json(
    await ht(auth, async (tx, _t, settings) => {
      const sittings = (await tx.query<any>(`select ${sittingCols} ${sittingFrom} order by ss.results_published, ss.sits_on desc`)).rows;
      const passing = new Set(settings.gradeScale.filter((g) => g.pass).map((g) => g.letter));
      const grades = (await tx.query<{ sittingId: string; grade: string | null }>(`select sitting_id as "sittingId", grade from supplementary_entries where not absent and grade is not null`)).rows;
      for (const s of sittings) s.passed = grades.filter((g) => g.sittingId === s.id && passing.has(g.grade!)).length;
      return { sittings, passMark: settings.passMark, cap: supCapOf(settings) };
    }),
  );
});

registrationRoutes.post('/registration/supplementaries', async (c) => {
  const auth = registrar(c);
  const input = await body(c, sittingSchema.extend({ studentIds: z.array(zUuid).max(2000).optional() }));
  const out = await ht(auth, async (tx, _t, settings) => {
    if (!(await tx.query(`select 1 from subjects where id = $1`, [input.subjectId])).rows.length) throw new HttpError(404, 'Unit not found');
    const id = (
      await tx.query<{ id: string }>(
        `insert into supplementary_sittings (institution_id, subject_id, sits_on, starts_at, venue, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
        [auth.institutionId, input.subjectId, input.sitOn, input.startsAt || null, input.venue || null, input.notes || null, auth.user.id],
      )
    ).rows[0].id;
    const registered = await enterListed(tx, auth, id, input.subjectId, settings, input.studentIds);
    await audit(tx, auth, 'registration.sup_scheduled', 'supplementary_sitting', id, { subjectId: input.subjectId, sitOn: input.sitOn, registered });
    return { id, registered };
  });
  return c.json(out, 201);
});

registrationRoutes.get('/registration/supplementaries/:id', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  return c.json(
    await ht(auth, async (tx, _t, settings) => {
      const sitting = (await tx.query<any>(`select ${sittingCols} ${sittingFrom} where ss.id = $1`, [id])).rows[0];
      if (!sitting) throw new HttpError(404, 'Supplementary sitting not found');
      const entries = (
        await tx.query<any>(
          `select e.id, e.student_id as "studentId", s.first_name || ' ' || s.last_name as name, s.admission_no as "admissionNo", c.name as "className",
             r.final_mark::float8 as "originalFinal", r.grade as "originalGrade", p.name as "originalPeriod",
             e.mark::float8 as mark, e.final_mark::float8 as final, e.grade, e.grade_points::float8 as points, e.absent
           from supplementary_entries e join students s on s.id = e.student_id left join classes c on c.id = s.class_id
           join unit_registrations r on r.id = e.registration_id join unit_offerings o on o.id = r.offering_id join academic_periods p on p.id = o.period_id
           where e.sitting_id = $1 order by s.last_name, s.first_name`,
          [id],
        )
      ).rows;
      const passOf = new Map(settings.gradeScale.map((g) => [g.letter, g.pass]));
      for (const e of entries) e.pass = e.grade ? !!passOf.get(e.grade) : null;
      return { sitting, entries, passMark: settings.passMark, cap: supCapOf(settings), scale: settings.gradeScale };
    }),
  );
});

registrationRoutes.patch('/registration/supplementaries/:id', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, sittingSchema.omit({ subjectId: true }).partial());
  await ht(auth, async (tx) => {
    const r = await tx.query(
      `update supplementary_sittings set sits_on = coalesce($2::date, sits_on), starts_at = case when $3::boolean then $4::time else starts_at end,
         venue = case when $5::boolean then $6 else venue end, notes = case when $7::boolean then $8 else notes end where id = $1`,
      [id, input.sitOn ?? null, input.startsAt !== undefined, input.startsAt || null, input.venue !== undefined, input.venue || null, input.notes !== undefined, input.notes || null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'Supplementary sitting not found');
    await audit(tx, auth, 'registration.sup_updated', 'supplementary_sitting', id, { sitOn: input.sitOn ?? null, venue: input.venue ?? null });
  });
  return c.json({ ok: true });
});

/** Adds students who joined the list since the sitting was scheduled. */
registrationRoutes.post('/registration/supplementaries/:id/register', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const out = await ht(auth, async (tx, _t, settings) => {
    const ss = (await tx.query<{ subject_id: string; results_published: boolean }>(`select subject_id, results_published from supplementary_sittings where id = $1`, [id])).rows[0];
    if (!ss) throw new HttpError(404, 'Supplementary sitting not found');
    if (ss.results_published) throw new HttpError(409, 'Results for this sitting are published. Schedule a new sitting.');
    const registered = await enterListed(tx, auth, id, ss.subject_id, settings);
    await audit(tx, auth, 'registration.sup_registered', 'supplementary_sitting', id, { registered });
    return { registered };
  });
  return c.json(out);
});

registrationRoutes.put('/registration/supplementaries/:id/marks', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, z.object({ marks: z.array(z.object({ entryId: zUuid, mark: z.number().min(0).max(100).nullable(), absent: z.boolean().default(false) })).max(2000) }));
  const out = await ht(auth, async (tx, _t, settings) => {
    if (!(await tx.query(`select 1 from supplementary_sittings where id = $1`, [id])).rows.length) throw new HttpError(404, 'Supplementary sitting not found');
    let saved = 0;
    for (const m of input.marks) {
      const r = await tx.query(`update supplementary_entries set mark = $3, absent = $4 where id = $1 and sitting_id = $2`, [m.entryId, id, m.absent ? null : m.mark, m.absent]);
      saved += r.affectedRows ?? 0;
    }
    await regradeSups(tx, id, settings);
    await audit(tx, auth, 'registration.sup_marks_saved', 'supplementary_sitting', id, { count: saved });
    return { saved };
  });
  return c.json(out);
});

registrationRoutes.post('/registration/supplementaries/:id/publish', async (c) => {
  const auth = registrar(c);
  const id = pid(c);
  const input = await body(c, z.object({ published: z.boolean() }));
  await ht(auth, async (tx) => {
    const r = await tx.query(`update supplementary_sittings set results_published = $2 where id = $1`, [id, input.published]);
    if (!r.affectedRows) throw new HttpError(404, 'Supplementary sitting not found');
    await audit(tx, auth, input.published ? 'registration.sup_published' : 'registration.sup_withdrawn', 'supplementary_sitting', id);
  });
  return c.json({ ok: true });
});

// ═════════════ Students and sponsors
async function myStudents(tx: Tx, auth: TenantAuth) {
  const rows: { id: string; name: string; className: string | null }[] = [];
  if (can(auth, 'self.view'))
    rows.push(...(await tx.query<any>(`select s.id, s.first_name || ' ' || s.last_name as name, c.name as "className" from students s left join classes c on c.id = s.class_id where s.user_id = $1`, [auth.user.id])).rows);
  if (can(auth, 'children.view'))
    rows.push(
      ...(
        await tx.query<any>(
          `select s.id, s.first_name || ' ' || s.last_name as name, c.name as "className" from students s left join classes c on c.id = s.class_id
           join student_guardians sg on sg.student_id = s.id join guardians g on g.id = sg.guardian_id where g.user_id = $1 order by s.first_name`,
          [auth.user.id],
        )
      ).rows,
    );
  return rows.filter((r, i) => rows.findIndex((x) => x.id === r.id) === i);
}

registrationRoutes.get('/registration/mine', async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, 'self.view', 'children.view', 'registration.manage')) throw forbidden();
  const q = query(c, z.object({ studentId: zUuid.optional() }));
  return c.json(
    await ht(auth, async (tx, type, settings) => {
      const students = await myStudents(tx, auth);
      const studentId = q.studentId ?? students[0]?.id;
      if (!studentId) return { type, students: [], student: null };
      const student = await visibleStudent(tx, auth, studentId);
      if (!student) throw new HttpError(404, 'Student not found');
      const period = await currentPeriod(tx);
      const today = localDate();
      const window = period ? await windowFor(tx, period.id, today) : { state: 'not_set' as const, opensOn: null, closesOn: null };
      const record = await academicRecord(tx, studentId, settings, { publishedOnly: !can(auth, 'registration.manage') });
      const current = period ? record.periods.find((p) => p.periodId === period.id) ?? null : null;
      const isSelf = student.userId === auth.user.id;
      const available = period
        ? (
            await tx.query<any>(
              `select ${offeringCols}, exists (select 1 from unit_registrations r where r.offering_id = o.id and r.student_id = $2 and r.status in ('pending','approved')) as mine
               ${offeringFrom} where o.period_id = $1 and (o.class_id is null or o.class_id = $3) order by sub.code nulls last, sub.name`,
              [period.id, studentId, student.classId],
            )
          ).rows
        : [];
      // Supplementary sittings this student is entered for and whose results are not out yet.
      const sittings = (
        await tx.query<{ registrationId: string; sitOn: string; startsAt: string | null; venue: string | null }>(
          `select e.registration_id as "registrationId", ss.sits_on::text as "sitOn", to_char(ss.starts_at, 'HH24:MI') as "startsAt", ss.venue
           from supplementary_entries e join supplementary_sittings ss on ss.id = e.sitting_id where e.student_id = $1 and not ss.results_published`,
          [studentId],
        )
      ).rows;
      return {
        type, settings, students, student: { ...student, userId: undefined }, period, window, canRegister: isSelf && window.state === 'open',
        current, available, history: record.periods.filter((p) => p.gpa !== null).map((p) => ({ periodId: p.periodId, name: p.name, yearName: p.yearName, gpa: p.gpa, credits: p.credits })),
        periods: record.periods, cgpa: record.cgpa, standing: record.standing, standingLabel: record.standingLabel, creditsEarned: record.creditsEarned,
        failed: record.failed.map((f) => ({ code: f.code, name: f.name, grade: f.grade, period: f.periodName, sitting: sittings.find((x) => x.registrationId === f.registrationId) ?? null })),
      };
    }),
  );
});

/** A student registers for a unit: inside the window, within the credit limit, capacity and prerequisites. */
registrationRoutes.post('/registration/my/register', async (c) => {
  const auth = requirePerm(c, 'self.view');
  const input = await body(c, z.object({ offeringId: zUuid }));
  const out = await ht(auth, async (tx, _t, settings) => {
    const student = (await tx.query<{ id: string; class_id: string | null }>(`select id, class_id from students where user_id = $1 and status = 'active' limit 1`, [auth.user.id])).rows[0];
    if (!student) throw new HttpError(403, 'Your account is not linked to a student record');
    const o = (await tx.query<any>(`select o.id, o.period_id, o.class_id, o.capacity, o.credit_hours::float8 as credits, o.prerequisite_ids, sub.name from unit_offerings o join subjects sub on sub.id = o.subject_id where o.id = $1 for update of o`, [input.offeringId])).rows[0];
    if (!o) throw new HttpError(404, 'Unit not found');
    if (o.class_id && o.class_id !== student.class_id) throw new HttpError(403, 'This unit is offered to another programme. Ask the registrar.');
    const w = await windowFor(tx, o.period_id, localDate());
    if (w.state !== 'open') throw new HttpError(422, w.state === 'upcoming' ? `Registration opens on ${w.opensOn}` : w.state === 'closed' ? 'Registration has closed for this semester. Ask the registrar for a late registration.' : 'Registration is not open yet');
    const existing = (await tx.query<{ id: string; status: string }>(`select id, status from unit_registrations where offering_id = $1 and student_id = $2`, [o.id, student.id])).rows[0];
    if (existing && ['pending', 'approved'].includes(existing.status)) throw new HttpError(409, `You are already registered for ${o.name}`);
    if (existing?.status === 'rejected') throw new HttpError(422, 'The registrar declined this registration. Contact the Registry.');
    const taken = (await tx.query<{ n: number }>(`select count(*)::int as n from unit_registrations where offering_id = $1 and status in ('pending','approved')`, [o.id])).rows[0].n;
    if (taken >= o.capacity) throw new HttpError(422, `${o.name} is full (${o.capacity} places)`);
    const credits = (
      await tx.query<{ c: number }>(
        `select coalesce(sum(o.credit_hours), 0)::float8 as c from unit_registrations r join unit_offerings o on o.id = r.offering_id where r.student_id = $1 and o.period_id = $2 and r.status in ('pending','approved')`,
        [student.id, o.period_id],
      )
    ).rows[0].c;
    if (credits + o.credits > settings.maxCredits) throw new HttpError(422, `This would take you to ${credits + o.credits} credit hours. The limit is ${settings.maxCredits}.`);
    if (o.prerequisite_ids?.length) {
      const passGrades = settings.gradeScale.filter((g) => g.pass).map((g) => g.letter);
      const passed = (
        await tx.query<{ subject_id: string }>(
          `select distinct o.subject_id from unit_registrations r join unit_offerings o on o.id = r.offering_id where r.student_id = $1 and r.status = 'approved' and o.results_published and r.grade = any($2)`,
          [student.id, passGrades],
        )
      ).rows.map((r) => r.subject_id);
      const missing = o.prerequisite_ids.filter((p: string) => !passed.includes(p));
      if (missing.length) {
        const names = (await tx.query<{ name: string }>(`select coalesce(code || ' ', '') || name as name from subjects where id = any($1)`, [missing])).rows.map((r) => r.name);
        throw new HttpError(422, `Pass ${names.join(' and ')} first`);
      }
    }
    const row = (
      await tx.query<{ id: string }>(
        `insert into unit_registrations (institution_id, offering_id, student_id, status, registered_by) values ($1,$2,$3,'pending',$4)
         on conflict (offering_id, student_id) do update set status = 'pending', registered_by = excluded.registered_by, registered_at = now(), decided_by = null, decided_at = null returning id`,
        [auth.institutionId, o.id, student.id, auth.user.id],
      )
    ).rows[0];
    await audit(tx, auth, 'registration.registered', 'unit_registration', row.id, { offeringId: o.id });
    return { id: row.id, status: 'pending', credits: credits + o.credits };
  });
  return c.json(out, 201);
});

registrationRoutes.post('/registration/my/:id/drop', async (c) => {
  const auth = requirePerm(c, 'self.view');
  const id = pid(c);
  await ht(auth, async (tx) => {
    const r = (
      await tx.query<any>(
        `select r.id, r.status, o.period_id, r.final_mark from unit_registrations r join unit_offerings o on o.id = r.offering_id join students s on s.id = r.student_id where r.id = $1 and s.user_id = $2`,
        [id, auth.user.id],
      )
    ).rows[0];
    if (!r) throw new HttpError(404, 'Registration not found');
    if (!['pending', 'approved'].includes(r.status)) throw new HttpError(422, 'This unit is not active');
    const w = await windowFor(tx, r.period_id, localDate());
    if (w.state !== 'open') throw new HttpError(422, 'The add/drop window has closed. Ask the registrar.');
    if (r.final_mark !== null) throw new HttpError(422, 'This unit already has a final mark');
    await tx.query(`update unit_registrations set status = 'dropped' where id = $1`, [id]);
    await audit(tx, auth, 'registration.dropped', 'unit_registration', id);
  });
  return c.json({ ok: true });
});

// ═════════════ Transcript: registrar/leaders, the student, their sponsor
registrationRoutes.get('/registration/transcripts/:studentId', async (c) => {
  const auth = requireTenant(c);
  if (!can(auth, 'self.view', 'children.view', 'registration.manage')) throw forbidden();
  const studentId = pid(c, 'studentId');
  return c.json(
    await ht(auth, async (tx, type, settings) => {
      const student = await visibleStudent(tx, auth, studentId);
      if (!student) throw new HttpError(404, 'Transcript not found');
      const rec = await academicRecord(tx, studentId, settings, { publishedOnly: true });
      const periods = rec.periods
        .map((p) => ({ ...p, units: p.units.filter((u) => u.status === 'approved' && u.grade) }))
        .filter((p) => p.units.length);
      const inst = (await tx.query<any>(`select name, motto, region, phone, email, logo_url as "logoUrl", primary_color as "primaryColor" from institutions where id = $1`, [auth.institutionId])).rows[0];
      const fingerprint = periods.flatMap((p) => p.units.map((u) => `${u.registrationId}${u.grade}`)).join('|');
      const code = verificationCode(auth.institutionId, studentId, fingerprint);
      await audit(tx, auth, 'registration.transcript_viewed', 'student', studentId);
      return {
        type, institution: inst, issuedOn: localDate(), scale: settings.gradeScale, weights: { cat: settings.catWeight, exam: settings.examWeight },
        student: { id: student.id, name: student.name, admissionNo: student.admissionNo, programme: student.programme ?? student.className, className: student.className, levelName: student.levelName, admittedOn: student.admittedOn, status: student.status },
        periods: periods.map((p) => ({ periodId: p.periodId, name: p.name, yearName: p.yearName, gpa: p.gpa, credits: p.credits, units: p.units.map((u) => ({ code: u.code, name: u.name, credits: u.credits, final: u.final, grade: u.grade, points: u.points, pass: u.pass, supplementary: !!u.supplementary })) })),
        cgpa: rec.cgpa, creditsEarned: rec.creditsEarned, creditsAttempted: rec.creditsAttempted, standing: rec.standing, standingLabel: rec.standingLabel,
        verification: { code, text: `EDUOS-TRANSCRIPT ${inst.name} | ${student.admissionNo} | CGPA ${rec.cgpa ?? '-'} | ${code}` },
      };
    }),
  );
});
