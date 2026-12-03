import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireModule, tenant, audit, can, myStaffId, type Env } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid, isUniqueViolation } from '../../core/lib/http.js';
import { addDays, localDate, localMinutes } from '../../core/lib/time.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import type { Tx } from '../../core/db/client.js';
import {
  WEEKDAYS, applyTimetable, coverDay, defaultLoad, ensurePeriods, generateTimetable, isoWeekday, loadOverrides, weekStart, awayStaff,
} from './engine.js';

export const timetableRoutes = new Hono<Env>();

const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const fmtDay = (date: string) => new Intl.DateTimeFormat('en-KE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));

// ───── Bell schedule
timetableRoutes.get('/timetable/periods', async (c) => {
  const auth = requirePerm(c, 'timetable.view', 'timetable.manage');
  return c.json(await tenant(auth, (tx) => ensurePeriods(tx, auth.institutionId)));
});

timetableRoutes.put('/timetable/periods', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const input = await body(
    c,
    z.object({
      periods: z
        .array(z.object({ id: zUuid.optional(), name: z.string().trim().min(1, 'Name the period').max(40), startsAt: zTime, endsAt: zTime, kind: z.enum(['lesson', 'break', 'lunch', 'assembly', 'games']) }))
        .min(1, 'Add at least one period')
        .max(20),
    }),
  );
  const sorted = [...input.periods].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  for (const [i, p] of sorted.entries()) {
    if (p.endsAt <= p.startsAt) throw new HttpError(422, `${p.name} must end after it starts`);
    if (i && sorted[i - 1].endsAt > p.startsAt) throw new HttpError(422, `${sorted[i - 1].name} overlaps ${p.name}`);
  }
  const periods = await tenant(auth, async (tx) => {
    const existing = new Set((await tx.query<{ id: string }>('select id from bell_periods where institution_id = $1', [auth.institutionId])).rows.map((r) => r.id));
    const keep = new Set(sorted.filter((p) => p.id && existing.has(p.id)).map((p) => p.id!));
    const removed = [...existing].filter((id) => !keep.has(id));
    if (removed.length) await tx.query('delete from bell_periods where id = any($1::uuid[])', [removed]);
    for (const [i, p] of sorted.entries()) {
      if (p.id && keep.has(p.id)) await tx.query('update bell_periods set name=$2, starts_at=$3, ends_at=$4, kind=$5, sort_order=$6 where id=$1', [p.id, p.name, p.startsAt, p.endsAt, p.kind, i + 1]);
      else await tx.query('insert into bell_periods (institution_id, name, starts_at, ends_at, kind, sort_order) values ($1,$2,$3,$4,$5,$6)', [auth.institutionId, p.name, p.startsAt, p.endsAt, p.kind, i + 1]);
    }
    // Lessons can't sit in a period that is now a break.
    await tx.query(`delete from timetable_slots ts using bell_periods p where p.id = ts.period_id and p.kind <> 'lesson' and ts.institution_id = $1`, [auth.institutionId]);
    await audit(tx, auth, 'timetable.bell_schedule_updated', 'institution', auth.institutionId, { periods: sorted.length, removed: removed.length });
    return ensurePeriods(tx, auth.institutionId);
  });
  return c.json(periods);
});

// ───── Weekly lesson loads per learning area
timetableRoutes.get('/timetable/loads', async (c) => {
  const auth = requirePerm(c, 'timetable.view', 'timetable.manage');
  const data = await tenant(auth, async (tx) => {
    const overrides = await loadOverrides(tx, auth.institutionId);
    const rows = (
      await tx.query<any>(
        `select distinct l.stage, s.id as "subjectId", s.name as "subjectName" from classes c join levels l on l.id = c.level_id
         join class_subjects cs on cs.class_id = c.id join subjects s on s.id = cs.subject_id order by l.stage, s.name`,
      )
    ).rows;
    return rows.map((r) => {
      const custom = overrides.get(`${r.stage}|${r.subjectId}`);
      return { ...r, lessonsPerWeek: custom ?? defaultLoad(r.stage, r.subjectName), isDefault: custom === undefined };
    });
  });
  return c.json(data);
});

timetableRoutes.put('/timetable/loads', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const input = await body(c, z.object({ loads: z.array(z.object({ stage: z.string().max(30), subjectId: zUuid, lessonsPerWeek: z.number().int().min(0).max(15) })).min(1).max(200) }));
  await tenant(auth, async (tx) => {
    for (const l of input.loads)
      await tx.query(
        `insert into lesson_loads (institution_id, stage, subject_id, lessons_per_week) values ($1,$2,$3,$4)
         on conflict (institution_id, stage, subject_id) do update set lessons_per_week = excluded.lessons_per_week`,
        [auth.institutionId, l.stage, l.subjectId, l.lessonsPerWeek],
      );
    await audit(tx, auth, 'timetable.loads_updated', 'institution', auth.institutionId, { count: input.loads.length });
  });
  return c.json({ ok: true });
});

// ───── Lookup data for the timetable screens
timetableRoutes.get('/timetable/meta', async (c) => {
  const auth = requirePerm(c, 'timetable.view', 'timetable.manage');
  const data = await tenant(auth, async (tx) => ({
    periods: await ensurePeriods(tx, auth.institutionId),
    classes: (await tx.query(`select c.id, c.name, l.stage, c.room from classes c join levels l on l.id = c.level_id order by l.sort_order, c.name`)).rows,
    teachers: (await tx.query(`select id, full_name as name from staff where status <> 'exited' and is_teaching order by full_name`)).rows,
    classSubjects: (
      await tx.query(
        `select cs.class_id as "classId", cs.subject_id as "subjectId", s.name as "subjectName", cs.teacher_id as "teacherId", t.full_name as "teacherName"
         from class_subjects cs join subjects s on s.id = cs.subject_id left join staff t on t.id = cs.teacher_id order by s.name`,
      )
    ).rows,
    myStaffId: await myStaffId(tx, auth),
    canManage: can(auth, 'timetable.manage'),
    today: localDate(),
    nowMinutes: localMinutes(),
  }));
  return c.json(data);
});

const slotSelect = `select ts.id, ts.class_id as "classId", c.name as "className", ts.weekday, ts.period_id as "periodId", ts.subject_id as "subjectId",
  s.name as "subjectName", ts.teacher_id as "teacherId", t.full_name as "teacherName", ts.room
  from timetable_slots ts join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id left join staff t on t.id = ts.teacher_id`;

/** Weekly timetable for a class, a teacher, or the signed-in teacher ("mine"), with this week's cover. */
timetableRoutes.get('/timetable', async (c) => {
  const auth = requirePerm(c, 'timetable.view', 'timetable.manage');
  const q = query(c, z.object({ classId: zUuid.optional(), teacherId: zUuid.optional(), mine: z.string().optional(), date: zDate.optional() }));
  const data = await tenant(auth, async (tx) => {
    const periods = await ensurePeriods(tx, auth.institutionId);
    const monday = weekStart(q.date ?? localDate());
    const days = WEEKDAYS.map((name, i) => ({ weekday: i + 1, name, date: addDays(monday, i) }));
    const dateOf = (wd: number) => days[wd - 1].date;
    let teacherId = q.teacherId ?? null;
    if (q.mine || (!q.classId && !q.teacherId)) {
      teacherId = await myStaffId(tx, auth);
      if (!teacherId) return { periods, days, today: localDate(), nowMinutes: localMinutes(), view: 'mine', title: 'My timetable', slots: [], hasStaffRecord: false };
    }
    let slots: any[];
    let title: string;
    if (q.classId && !q.mine) {
      const cls = (await tx.query<{ name: string }>('select name from classes where id = $1', [q.classId])).rows[0];
      if (!cls) throw new HttpError(404, 'Class not found');
      title = cls.name;
      slots = (await tx.query(`${slotSelect} where ts.class_id = $1`, [q.classId])).rows;
    } else {
      const t = (await tx.query<{ full_name: string }>('select full_name from staff where id = $1', [teacherId])).rows[0];
      if (!t) throw new HttpError(404, 'Teacher not found');
      title = q.mine || !q.teacherId ? 'My timetable' : t.full_name;
      slots = (await tx.query(`${slotSelect} where ts.teacher_id = $1`, [teacherId])).rows;
    }
    // Cover this week: who covers these slots, and (teacher views) cover duties the teacher has picked up.
    const covers = (
      await tx.query<any>(
        `select lc.id, lc.slot_id, lc.date::text as date, lc.cover_teacher_id, t.full_name as cover_name from lesson_covers lc join staff t on t.id = lc.cover_teacher_id
         where lc.date between $1 and $2 and lc.slot_id = any($3::uuid[])`,
        [days[0].date, days[4].date, slots.map((s) => s.id)],
      )
    ).rows;
    for (const s of slots) {
      const cv = covers.find((x) => x.slot_id === s.id && x.date === dateOf(s.weekday));
      s.cover = cv ? { teacherId: cv.cover_teacher_id, teacherName: cv.cover_name, date: cv.date } : null;
      s.isCover = false;
    }
    if (teacherId && !(q.classId && !q.mine)) {
      const duties = (
        await tx.query<any>(
          `${slotSelect.replace('from timetable_slots ts', ', lc.date::text as "coverDate" from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id')}
           where lc.cover_teacher_id = $1 and lc.date between $2 and $3`,
          [teacherId, days[0].date, days[4].date],
        )
      ).rows;
      for (const d of duties) slots.push({ ...d, id: `${d.id}:${d.coverDate}`, isCover: true, coveringFor: d.teacherName, cover: null, weekday: isoWeekday(d.coverDate) });
    }
    return { periods, days, today: localDate(), nowMinutes: localMinutes(), view: q.classId && !q.mine ? 'class' : 'teacher', title, slots, hasStaffRecord: true };
  });
  return c.json(data);
});

/** The signed-in teacher's lessons today, including cover duties (for dashboards). */
timetableRoutes.get('/timetable/today', async (c) => {
  const auth = requirePerm(c, 'timetable.view', 'timetable.manage');
  const data = await tenant(auth, async (tx) => {
    const today = localDate();
    const weekday = isoWeekday(today);
    const staffId = await myStaffId(tx, auth);
    const base = { date: today, weekday, nowMinutes: localMinutes(), hasTimetable: false, lessons: [] as any[] };
    if (!staffId) return base;
    base.hasTimetable = (await tx.query('select 1 from timetable_slots where teacher_id = $1 limit 1', [staffId])).rows.length > 0;
    if (weekday > 5) return base;
    const cols = `ts.id, c.name as "className", s.name as "subjectName", ts.room, p.name as "periodName", to_char(p.starts_at, 'HH24:MI') as "startsAt", to_char(p.ends_at, 'HH24:MI') as "endsAt", p.sort_order as "sortOrder"`;
    const own = (
      await tx.query<any>(
        `select ${cols}, false as "isCover", null as "coveringFor", ct.full_name as "coveredBy"
         from timetable_slots ts join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id join bell_periods p on p.id = ts.period_id
         left join lesson_covers lc on lc.slot_id = ts.id and lc.date = $3 left join staff ct on ct.id = lc.cover_teacher_id
         where ts.teacher_id = $1 and ts.weekday = $2`,
        [staffId, weekday, today],
      )
    ).rows;
    const duties = (
      await tx.query<any>(
        `select ${cols}, true as "isCover", t.full_name as "coveringFor", null as "coveredBy"
         from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id
         join bell_periods p on p.id = ts.period_id left join staff t on t.id = ts.teacher_id
         where lc.cover_teacher_id = $1 and lc.date = $2`,
        [staffId, today],
      )
    ).rows;
    base.lessons = [...own, ...duties].sort((a, b) => a.sortOrder - b.sortOrder);
    base.hasTimetable ||= duties.length > 0;
    return base;
  });
  return c.json(data);
});

// ───── Editing slots
async function clashMessage(tx: Tx, teacherId: string, weekday: number, periodId: string, exceptClassId: string) {
  const r = (
    await tx.query<{ teacher: string; class_name: string; period: string }>(
      `select t.full_name as teacher, c.name as class_name, p.name as period from timetable_slots ts join staff t on t.id = ts.teacher_id
       join classes c on c.id = ts.class_id join bell_periods p on p.id = ts.period_id
       where ts.teacher_id = $1 and ts.weekday = $2 and ts.period_id = $3 and ts.class_id <> $4`,
      [teacherId, weekday, periodId, exceptClassId],
    )
  ).rows[0];
  return r ? `${r.teacher} already teaches ${r.class_name} on ${WEEKDAYS[weekday - 1]}, ${r.period}. Choose another teacher or period.` : null;
}

timetableRoutes.put('/timetable/slots', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const input = await body(
    c,
    z.object({
      classId: zUuid,
      weekday: z.number().int().min(1).max(5),
      periodId: zUuid,
      subjectId: zUuid.nullable(),
      teacherId: zUuid.nullable().optional(),
      room: z.string().trim().max(40).nullable().optional(),
    }),
  );
  try {
    const result = await tenant(auth, async (tx) => {
      const period = (await tx.query<{ kind: string }>('select kind from bell_periods where id = $1', [input.periodId])).rows[0];
      if (!period) throw new HttpError(404, 'Period not found');
      if (!(await tx.query('select 1 from classes where id = $1', [input.classId])).rows.length) throw new HttpError(404, 'Class not found');
      if (input.subjectId === null) {
        await tx.query('delete from timetable_slots where class_id = $1 and weekday = $2 and period_id = $3', [input.classId, input.weekday, input.periodId]);
        await audit(tx, auth, 'timetable.slot_cleared', 'class', input.classId, { weekday: input.weekday, periodId: input.periodId });
        return { cleared: true };
      }
      if (period.kind !== 'lesson') throw new HttpError(422, 'Lessons can only go in lesson periods, not breaks');
      if (!(await tx.query('select 1 from subjects where id = $1', [input.subjectId])).rows.length) throw new HttpError(404, 'Learning area not found');
      const teacherId = input.teacherId ?? null;
      if (teacherId) {
        if (!(await tx.query(`select 1 from staff where id = $1 and status <> 'exited'`, [teacherId])).rows.length) throw new HttpError(404, 'Teacher not found');
        const clash = await clashMessage(tx, teacherId, input.weekday, input.periodId, input.classId);
        if (clash) throw new HttpError(409, clash, { teacherId: [clash] });
      }
      const row = (
        await tx.query<{ id: string }>(
          `insert into timetable_slots (institution_id, class_id, weekday, period_id, subject_id, teacher_id, room) values ($1,$2,$3,$4,$5,$6,$7)
           on conflict (class_id, weekday, period_id) do update set subject_id = excluded.subject_id, teacher_id = excluded.teacher_id, room = excluded.room
           returning id`,
          [auth.institutionId, input.classId, input.weekday, input.periodId, input.subjectId, teacherId, input.room ?? null],
        )
      ).rows[0];
      await audit(tx, auth, 'timetable.slot_saved', 'timetable_slot', row.id, input);
      return { id: row.id };
    });
    return c.json(result);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'That teacher is already teaching another class in this period');
    throw e;
  }
});

timetableRoutes.delete('/timetable/slots/:id', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const r = await tx.query('delete from timetable_slots where id = $1 returning id', [id]);
    if (!r.rows.length) throw new HttpError(404, 'Lesson not found');
    await audit(tx, auth, 'timetable.slot_cleared', 'timetable_slot', id);
  });
  return c.json({ ok: true });
});

// ───── Auto-generate (preview, then apply)
timetableRoutes.post('/timetable/generate', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  requireModule(auth, 'academics');
  const input = await body(c, z.object({ classId: zUuid.optional(), apply: z.boolean().default(false) }));
  const result = await tenant(auth, async (tx) => {
    if (input.classId && !(await tx.query('select 1 from classes where id = $1', [input.classId])).rows.length) throw new HttpError(404, 'Class not found');
    const plan = await generateTimetable(tx, auth.institutionId, input.classId ? [input.classId] : null);
    if (input.apply) {
      const classIds = input.classId ? [input.classId] : (await tx.query<{ id: string }>('select id from classes')).rows.map((r) => r.id);
      await applyTimetable(tx, auth.institutionId, classIds, plan.slots);
      await audit(tx, auth, 'timetable.generated', input.classId ? 'class' : 'institution', input.classId ?? auth.institutionId, { lessons: plan.lessons, unplaced: plan.unplaced.length });
    }
    return { ...plan, applied: input.apply };
  });
  return c.json(result);
});

// ───── Lesson cover
timetableRoutes.get('/timetable/cover', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const date = query(c, z.object({ date: zDate.optional() })).date ?? localDate();
  return c.json(await tenant(auth, (tx) => coverDay(tx, auth.institutionId, date)));
});

timetableRoutes.post('/timetable/cover', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const input = await body(c, z.object({ slotId: zUuid, date: zDate, teacherId: zUuid, note: z.string().trim().max(200).optional() }));
  const result = await tenant(auth, async (tx) => {
    const slot = (
      await tx.query<any>(
        `select ts.id, ts.weekday, ts.period_id, ts.teacher_id, c.name as class_name, s.name as subject_name, p.name as period_name, to_char(p.starts_at, 'HH24:MI') as starts_at,
           t.full_name as teacher_name, ts.room
         from timetable_slots ts join classes c on c.id = ts.class_id join subjects s on s.id = ts.subject_id join bell_periods p on p.id = ts.period_id
         left join staff t on t.id = ts.teacher_id where ts.id = $1`,
        [input.slotId],
      )
    ).rows[0];
    if (!slot) throw new HttpError(404, 'Lesson not found');
    if (isoWeekday(input.date) !== slot.weekday) throw new HttpError(422, `That lesson is on ${WEEKDAYS[slot.weekday - 1]}s, not on ${fmtDay(input.date)}`);
    if (input.teacherId === slot.teacher_id) throw new HttpError(422, 'Choose a different teacher to cover this lesson');
    const cover = (await tx.query<any>(`select id, full_name, phone, email, user_id from staff where id = $1 and status = 'active'`, [input.teacherId])).rows[0];
    if (!cover) throw new HttpError(404, 'Teacher not found');
    const { away } = await awayStaff(tx, auth.institutionId, input.date);
    if (away.has(input.teacherId)) throw new HttpError(409, `${cover.full_name} is away on ${fmtDay(input.date)}`);
    const busy = (
      await tx.query<{ class_name: string }>(
        `select c.name as class_name from timetable_slots ts join classes c on c.id = ts.class_id where ts.teacher_id = $1 and ts.weekday = $2 and ts.period_id = $3
         union all select c.name from lesson_covers lc join timetable_slots ts on ts.id = lc.slot_id join classes c on c.id = ts.class_id
           where lc.cover_teacher_id = $1 and lc.date = $4 and ts.period_id = $3 and lc.slot_id <> $5`,
        [input.teacherId, slot.weekday, slot.period_id, input.date, slot.id],
      )
    ).rows[0];
    if (busy) throw new HttpError(409, `${cover.full_name} is teaching ${busy.class_name} in ${slot.period_name}`);
    const row = (
      await tx.query<{ id: string }>(
        `insert into lesson_covers (institution_id, slot_id, date, cover_teacher_id, reason, note, assigned_by) values ($1,$2,$3,$4,$5,$6,$7)
         on conflict (slot_id, date) do update set cover_teacher_id = excluded.cover_teacher_id, note = excluded.note, assigned_by = excluded.assigned_by, created_at = now()
         returning id`,
        [auth.institutionId, slot.id, input.date, input.teacherId, away.get(slot.teacher_id)?.label ?? null, input.note ?? null, auth.user.id],
      )
    ).rows[0];
    const text = `Lesson cover: please take ${slot.class_name} ${slot.subject_name}, ${slot.period_name} (${slot.starts_at}) on ${fmtDay(input.date)}${slot.room ? ` in ${slot.room}` : ''}${slot.teacher_name ? ` for ${slot.teacher_name}` : ''}.${input.note ? ` Note: ${input.note}` : ''}`;
    await queueMessage(tx, {
      institutionId: auth.institutionId,
      channel: cover.phone ? 'sms' : 'in_app',
      to: cover.phone ?? cover.email ?? cover.full_name,
      toName: cover.full_name,
      toUserId: cover.user_id,
      template: 'lesson_cover_assigned',
      body: text,
      entity: 'lesson_cover',
      entityId: row.id,
      createdBy: auth.user.id,
    });
    await audit(tx, auth, 'timetable.cover_assigned', 'lesson_cover', row.id, { slotId: slot.id, date: input.date, teacherId: input.teacherId });
    return { id: row.id, teacherName: cover.full_name, notified: true };
  });
  return c.json(result, 201);
});

timetableRoutes.post('/timetable/cover/remove', async (c) => {
  const auth = requirePerm(c, 'timetable.manage');
  const input = await body(c, z.object({ slotId: zUuid, date: zDate }));
  await tenant(auth, async (tx) => {
    const r = await tx.query<{ id: string }>('delete from lesson_covers where slot_id = $1 and date = $2 returning id', [input.slotId, input.date]);
    if (!r.rows.length) throw new HttpError(404, 'No cover is assigned to that lesson');
    await audit(tx, auth, 'timetable.cover_removed', 'lesson_cover', r.rows[0].id, input);
  });
  return c.json({ ok: true });
});

