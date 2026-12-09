import { Hono } from 'hono';
import { z } from 'zod';
import { requirePerm, requireTenant, tenant, audit, can, myStaffId, type Env, type TenantAuth } from '../../core/identity/context.js';
import { body, query, HttpError, zDate, zUuid, forbidden, isUniqueViolation } from '../../core/lib/http.js';
import { addDays, localDate, localMinutes, tz } from '../../core/lib/time.js';
import type { Tx } from '../../core/db/client.js';
import { queueMessage } from '../../core/messaging/outbox.js';
import { notifyGuardian } from '../campus/notify.js';

/**
 * Boarding: houses and hostels, beds, boarder allocation, roll call (evening, morning, prep),
 * exeats and leave-outs with gate sign-out to an authorised guardian, visiting days, house
 * points and a light duty roster.
 *
 * Who can do what:
 *  - boarding.manage (principal, deputy, boarding master): everything.
 *  - House parents and matrons (staff named on a house, or on the duty roster for it today):
 *    their own house's boarders, roll call, exeat approvals and sign-in/out.
 *  - gate.operate (security): sees approved and outstanding exeats, signs learners out and in.
 *  - Guardians (children.view): their own boarder only; may request an exeat.
 */
export const boardingRoutes = new Hono<Env>();

const rows = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows;
const one = async <T = any>(tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<T>(sql, params)).rows[0] as T | undefined;
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const zOptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const learnerName = `s.first_name || ' ' || s.last_name`;
const SESSIONS = ['evening', 'morning', 'prep'] as const;
const STATUSES = ['present', 'absent', 'sick_bay', 'exeat'] as const;

const fmtWhen = (d: Date | string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz() }).format(new Date(d));

/** Houses the signed-in staff member looks after: named house parent / assistant, or on today's duty roster. */
async function myHouseIds(tx: Tx, auth: TenantAuth): Promise<string[]> {
  const staffId = await myStaffId(tx, auth);
  if (!staffId) return [];
  const r = await rows<{ id: string }>(
    tx,
    `select id from boarding_houses where active and (house_parent_staff_id = $1 or assistant_staff_id = $1)
     union select house_id from boarding_duties where staff_id = $1 and date = $2 and house_id is not null`,
    [staffId, localDate()],
  );
  return r.map((x) => x.id);
}

/** Scope for staff screens: all houses for managers, own houses for house parents, else 403. */
async function houseScope(tx: Tx, auth: TenantAuth): Promise<{ all: boolean; ids: string[] }> {
  if (can(auth, 'boarding.manage')) return { all: true, ids: [] };
  const ids = await myHouseIds(tx, auth);
  if (!ids.length) throw forbidden(can(auth, 'boarding.house') ? 'You are not named on a house yet. Ask the boarding master to make you its house parent or put you on today’s duty roster.' : undefined);
  return { all: false, ids };
}

async function assertHouse(tx: Tx, auth: TenantAuth, houseId: string) {
  if (can(auth, 'boarding.manage')) return;
  if (!(await myHouseIds(tx, auth)).includes(houseId)) throw forbidden('Only this house’s house parent or the boarding master can do this');
}

/** Guardian of this learner (linked by user account), or the learner, or staff with learner access. */
async function canSeeLearner(tx: Tx, auth: TenantAuth, studentId: string) {
  if (!(await one(tx, `select 1 from students where id = $1`, [studentId]))) return false; // RLS: other schools' learners do not exist here
  if (can(auth, 'boarding.manage', 'students.view', 'students.manage', 'gate.operate')) return true;
  if (can(auth, 'children.view') && (await one(tx, `select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id]))) return true;
  if (can(auth, 'self.view') && (await one(tx, `select 1 from students where id = $1 and user_id = $2`, [studentId, auth.user.id]))) return true;
  const a = await one<{ house_id: string }>(tx, `select house_id from boarding_allocations where student_id = $1`, [studentId]);
  return !!a && (await myHouseIds(tx, auth)).includes(a.house_id);
}

async function isGuardianOf(tx: Tx, auth: TenantAuth, studentId: string) {
  return !!(await one(tx, `select 1 from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and g.user_id = $2`, [studentId, auth.user.id]));
}

async function institutionType(tx: Tx, auth: TenantAuth) {
  return (await one<{ t: string }>(tx, `select institution_type as t from institutions where id = $1`, [auth.institutionId]))?.t ?? 'secondary';
}
const isTertiary = (t: string) => ['tvet', 'college', 'university'].includes(t);

/** Exeat rows with learner, house and collector, newest first. */
async function exeatList(tx: Tx, where: string, params: unknown[], limit = 100) {
  return rows(
    tx,
    `select e.id, e.student_id as "studentId", ${learnerName} as name, c.name as "className", h.id as "houseId", h.name as "houseName",
       e.kind, e.reason, e.status, e.requested_via as "requestedVia", e.depart_at as "departAt", e.return_due_at as "returnDueAt",
       e.decision_note as "decisionNote", e.collector_name as "collectorName", e.signed_out_at as "signedOutAt", e.signed_in_at as "signedInAt",
       e.return_note as "returnNote", e.created_at as "createdAt",
       (e.status = 'out' and e.return_due_at < now()) as overdue
     from boarding_exeats e join students s on s.id = e.student_id left join classes c on c.id = s.class_id
     left join boarding_allocations a on a.student_id = e.student_id left join boarding_houses h on h.id = a.house_id
     where ${where} order by (e.status = 'out' and e.return_due_at < now()) desc, e.depart_at desc limit ${limit}`,
    params,
  );
}

// ═════════════════════════════ Overview
boardingRoutes.get('/boarding', async (c) => {
  const auth = requireTenant(c);
  const data = await tenant(auth, async (tx) => {
    const scope = await houseScope(tx, auth);
    const today = localDate();
    const houses = await rows(
      tx,
      `select h.id, h.name, h.kind, h.gender, h.capacity, h.notes, h.active,
         h.house_parent_staff_id as "houseParentId", hp.full_name as "houseParent", hp.phone as "houseParentPhone",
         h.assistant_staff_id as "assistantId", asst.full_name as "assistant",
         (select count(*)::int from boarding_beds b where b.house_id = h.id) as beds,
         (select count(*)::int from boarding_allocations a where a.house_id = h.id) as boarders,
         (select count(*)::int from boarding_allocations a where a.house_id = h.id and a.bed_id is null) as "withoutBed",
         (select coalesce(sum(p.points), 0)::int from boarding_points p where p.house_id = h.id) as points,
         (select count(*)::int from boarding_exeats e join boarding_allocations a on a.student_id = e.student_id where a.house_id = h.id and e.status = 'out') as away
       from boarding_houses h left join staff hp on hp.id = h.house_parent_staff_id left join staff asst on asst.id = h.assistant_staff_id
       where ($1::boolean or h.id = any($2::uuid[])) order by h.active desc, h.name`,
      [scope.all, scope.ids],
    );
    const ids = houses.map((h) => h.id);
    const rolls = await rows(
      tx,
      `select r.id, r.house_id as "houseId", r.session, r.taken_at as "takenAt",
         count(m.*) filter (where m.status = 'present')::int as present,
         count(m.*) filter (where m.status = 'absent')::int as absent,
         count(m.*) filter (where m.status = 'sick_bay')::int as "sickBay",
         count(m.*) filter (where m.status = 'exeat')::int as exeat
       from boarding_roll_calls r left join boarding_roll_marks m on m.roll_call_id = r.id
       where r.date = $1 and r.house_id = any($2::uuid[]) group by r.id`,
      [today, ids],
    );
    for (const h of houses) h.rolls = Object.fromEntries(rolls.filter((r) => r.houseId === h.id).map((r) => [r.session, r]));
    const missing = await rows(
      tx,
      `select m.student_id as "studentId", ${learnerName} as name, c.name as "className", r.house_id as "houseId", r.session, m.note
       from boarding_roll_marks m join boarding_roll_calls r on r.id = m.roll_call_id join students s on s.id = m.student_id left join classes c on c.id = s.class_id
       where r.date = $1 and m.status = 'absent' and r.house_id = any($2::uuid[]) order by r.session, s.first_name`,
      [today, ids],
    );
    const scoped = `(a.house_id = any($1::uuid[]))`;
    const exeats = await exeatList(tx, `${scoped} and (e.status in ('requested','approved','out') or (e.status = 'returned' and e.signed_in_at >= now() - interval '3 days'))`, [ids]);
    const visitingDays = await rows(
      tx,
      `select id, date::text as date, to_char(starts_at, 'HH24:MI') as "startsAt", to_char(ends_at, 'HH24:MI') as "endsAt", title, notes
       from boarding_visiting_days where date >= $1 order by date limit 6`,
      [today],
    );
    const duties = await rows(
      tx,
      `select d.id, d.date::text as date, d.shift, d.staff_id as "staffId", st.full_name as "staffName", d.house_id as "houseId", h.name as "houseName", d.note
       from boarding_duties d join staff st on st.id = d.staff_id left join boarding_houses h on h.id = d.house_id
       where d.date between $1 and $2 and ($3::boolean or d.house_id = any($4::uuid[])) order by d.date, d.shift, st.full_name`,
      [today, addDays(today, 6), scope.all, ids],
    );
    // Sick bay: boarders in these houses seen by the nurse in the last day (complaint and outcome; treatment notes stay with the nurse).
    const sickBay = await rows(
      tx,
      `select v.id, v.student_id as "studentId", ${learnerName} as name, a.house_id as "houseId", v.visited_at as "visitedAt", v.complaint, v.outcome
       from sickbay_visits v join boarding_allocations a on a.student_id = v.student_id join students s on s.id = v.student_id
       where a.house_id = any($1::uuid[]) and v.visited_at >= now() - interval '24 hours' order by v.visited_at desc limit 30`,
      [ids],
    );
    const points = await rows(
      tx,
      `select p.id, p.house_id as "houseId", h.name as "houseName", p.points, p.reason, p.awarded_at as "awardedAt"
       from boarding_points p join boarding_houses h on h.id = p.house_id where p.house_id = any($1::uuid[]) order by p.awarded_at desc limit 12`,
      [ids],
    );
    // Boarding fees: only a note on whether the fee structures carry a boarding line.
    const fees = scope.all
      ? await rows(
          tx,
          `select fs.name as structure, i.name, i.amount::float as amount from fee_structure_items i join fee_structures fs on fs.id = i.fee_structure_id
           where i.name ilike '%board%' or i.name ilike '%hostel%' or i.name ilike '%accommodation%' or fs.name ilike '%board%' order by fs.created_at desc limit 6`,
        )
      : [];
    const totals = {
      houses: houses.filter((h) => h.active).length,
      capacity: houses.reduce((a, h) => a + (h.active ? h.capacity : 0), 0),
      boarders: houses.reduce((a, h) => a + h.boarders, 0),
      away: exeats.filter((e) => e.status === 'out').length,
      overdue: exeats.filter((e) => e.overdue).length,
      requests: exeats.filter((e) => e.status === 'requested').length,
    };
    return {
      today,
      enabled: houses.length > 0,
      type: await institutionType(tx, auth),
      canManage: scope.all,
      myHouseIds: scope.all ? await myHouseIds(tx, auth) : scope.ids,
      totals,
      houses,
      missing,
      sickBay,
      exeats,
      visitingDays,
      duties,
      points,
      fees: scope.all ? { hasBoardingFee: fees.length > 0, items: fees } : null,
    };
  });
  return c.json(data);
});

// ═════════════════════════════ Houses and beds
const zHouse = z.object({
  name: z.string().trim().min(2, 'Name the house').max(60),
  kind: z.enum(['house', 'dormitory', 'hostel']).default('house'),
  gender: z.enum(['female', 'male', 'mixed']).default('mixed'),
  capacity: z.coerce.number().int().min(0).max(2000),
  houseParentId: zUuid.nullable().optional(),
  assistantId: zUuid.nullable().optional(),
  notes: zOptText(300),
  active: z.boolean().optional(),
});

boardingRoutes.post('/boarding/houses', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const input = await body(c, zHouse);
  try {
    const row = await tenant(auth, async (tx) => {
      const h = await one(
        tx,
        `insert into boarding_houses (institution_id, name, kind, gender, capacity, house_parent_staff_id, assistant_staff_id, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [auth.institutionId, input.name, input.kind, input.gender, input.capacity, input.houseParentId ?? null, input.assistantId ?? null, input.notes],
      );
      await audit(tx, auth, 'boarding.house_added', 'boarding_house', h.id, { name: input.name });
      return h;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'A house with that name already exists', { name: ['Already used'] });
    throw e;
  }
});

boardingRoutes.patch('/boarding/houses/:id', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, zHouse.partial());
  await tenant(auth, async (tx) => {
    const r = await tx.query(
      `update boarding_houses set name = coalesce($2, name), kind = coalesce($3, kind), gender = coalesce($4, gender), capacity = coalesce($5, capacity),
         house_parent_staff_id = case when $6::boolean then $7::uuid else house_parent_staff_id end,
         assistant_staff_id = case when $8::boolean then $9::uuid else assistant_staff_id end,
         notes = case when $10::boolean then $11 else notes end, active = coalesce($12, active) where id = $1`,
      [id, input.name ?? null, input.kind ?? null, input.gender ?? null, input.capacity ?? null, input.houseParentId !== undefined, input.houseParentId ?? null, input.assistantId !== undefined, input.assistantId ?? null, input.notes !== undefined, input.notes ?? null, input.active ?? null],
    );
    if (!r.affectedRows) throw new HttpError(404, 'House not found');
    await audit(tx, auth, 'boarding.house_updated', 'boarding_house', id, input);
  });
  return c.json({ ok: true });
});

boardingRoutes.post('/boarding/houses/:id/beds', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ room: z.string().trim().max(40).default(''), prefix: z.string().trim().max(20).default('Bed'), count: z.coerce.number().int().min(1, 'At least one bed').max(200) }));
  const added = await tenant(auth, async (tx) => {
    if (!(await one(tx, `select 1 from boarding_houses where id = $1`, [id]))) throw new HttpError(404, 'House not found');
    const existing = new Set((await rows<{ label: string }>(tx, `select label from boarding_beds where house_id = $1`, [id])).map((b) => b.label));
    let n = 0;
    for (let i = 1; n < input.count && i < 2000; i++) {
      const label = `${input.room ? input.room + ' · ' : ''}${input.prefix} ${i}`;
      if (existing.has(label)) continue;
      await tx.query(`insert into boarding_beds (institution_id, house_id, room, label) values ($1,$2,$3,$4)`, [auth.institutionId, id, input.room, label]);
      n++;
    }
    await audit(tx, auth, 'boarding.beds_added', 'boarding_house', id, { count: n, room: input.room });
    return n;
  });
  return c.json({ added }, 201);
});

boardingRoutes.get('/boarding/houses/:id', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    await houseScope(tx, auth);
    await assertHouse(tx, auth, id);
    const house = await one(tx, `select h.id, h.name, h.kind, h.gender, h.capacity from boarding_houses h where h.id = $1`, [id]);
    if (!house) throw new HttpError(404, 'House not found');
    const boarders = await rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, s.admission_no as "admissionNo", s.gender, c.name as "className", b.id as "bedId", b.label as bed, b.room,
         (select e.status from boarding_exeats e where e.student_id = s.id and e.status = 'out' limit 1) as "exeatStatus"
       from boarding_allocations a join students s on s.id = a.student_id left join classes c on c.id = s.class_id left join boarding_beds b on b.id = a.bed_id
       where a.house_id = $1 order by b.room nulls last, b.label nulls last, s.first_name`,
      [id],
    );
    const beds = await rows(
      tx,
      `select b.id, b.room, b.label, a.student_id as "studentId" from boarding_beds b left join boarding_allocations a on a.bed_id = b.id where b.house_id = $1 order by b.room, length(b.label), b.label`,
      [id],
    );
    return { house, boarders, beds };
  });
  return c.json(data);
});

/** Learners search for allocation: shows whether each is already a boarder and where. */
boardingRoutes.get('/boarding/candidates', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const q = query(c, z.object({ q: z.string().trim().max(60).optional() }));
  const data = await tenant(auth, (tx) =>
    rows(
      tx,
      `select s.id, ${learnerName} as name, s.admission_no as "admissionNo", s.gender, c.name as "className", h.name as "houseName"
       from students s left join classes c on c.id = s.class_id left join boarding_allocations a on a.student_id = s.id left join boarding_houses h on h.id = a.house_id
       where s.status = 'active' and ($1 = '' or (${learnerName}) ilike '%' || $1 || '%' or s.admission_no ilike $1 || '%')
       order by s.first_name, s.last_name limit 20`,
      [q.q ?? ''],
    ),
  );
  return c.json(data);
});

boardingRoutes.get('/boarding/staff', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const q = query(c, z.object({ q: z.string().trim().max(60).optional() }));
  const data = await tenant(auth, (tx) =>
    rows(tx, `select id, full_name as name, job_title as "jobTitle" from staff where status <> 'exited' and ($1 = '' or full_name ilike '%' || $1 || '%') order by full_name limit 30`, [q.q ?? '']),
  );
  return c.json(data);
});

boardingRoutes.put('/boarding/allocations', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const input = await body(c, z.object({ studentId: zUuid, houseId: zUuid, bedId: zUuid.nullable().optional() }));
  await tenant(auth, async (tx) => {
    const s = await one<{ gender: string | null; name: string }>(tx, `select gender, ${learnerName} as name from students s where id = $1 and status = 'active'`, [input.studentId]);
    if (!s) throw new HttpError(404, 'Learner not found');
    const h = await one<{ gender: string; capacity: number; n: number; name: string }>(
      tx,
      `select gender, capacity, name, (select count(*)::int from boarding_allocations a where a.house_id = h.id and a.student_id <> $2) as n from boarding_houses h where id = $1 and active`,
      [input.houseId, input.studentId],
    );
    if (!h) throw new HttpError(404, 'House not found');
    if (h.gender !== 'mixed' && s.gender && s.gender !== h.gender)
      throw new HttpError(422, `${h.name} is a ${h.gender === 'female' ? 'girls’' : 'boys’'} house`, { houseId: ['Pick a house for this learner'] });
    if (h.capacity && h.n >= h.capacity) throw new HttpError(409, `${h.name} is full (${h.capacity} places)`, { houseId: ['House is full'] });
    if (input.bedId) {
      const bed = await one<{ taken: string | null }>(
        tx,
        `select (select a.student_id from boarding_allocations a where a.bed_id = b.id and a.student_id <> $3) as taken from boarding_beds b where b.id = $1 and b.house_id = $2`,
        [input.bedId, input.houseId, input.studentId],
      );
      if (!bed) throw new HttpError(422, 'That bed is not in this house', { bedId: ['Pick a bed in this house'] });
      if (bed.taken) throw new HttpError(409, 'That bed is already taken', { bedId: ['Already taken'] });
    }
    await tx.query(
      `insert into boarding_allocations (institution_id, student_id, house_id, bed_id, allocated_on, allocated_by) values ($1,$2,$3,$4,$5,$6)
       on conflict (institution_id, student_id) do update set house_id = excluded.house_id, bed_id = excluded.bed_id, allocated_on = excluded.allocated_on, allocated_by = excluded.allocated_by`,
      [auth.institutionId, input.studentId, input.houseId, input.bedId ?? null, localDate(), auth.user.id],
    );
    await audit(tx, auth, 'boarding.allocated', 'student', input.studentId, { houseId: input.houseId, bedId: input.bedId ?? null });
  });
  return c.json({ ok: true });
});

/** Make a boarder a day scholar again. */
boardingRoutes.post('/boarding/allocations/:studentId/remove', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const studentId = zUuid.parse(c.req.param('studentId'));
  await tenant(auth, async (tx) => {
    const r = await tx.query(`delete from boarding_allocations where student_id = $1`, [studentId]);
    if (!r.affectedRows) throw new HttpError(404, 'Not a boarder');
    await audit(tx, auth, 'boarding.day_scholar', 'student', studentId);
  });
  return c.json({ ok: true });
});

// ═════════════════════════════ Roll call
boardingRoutes.get('/boarding/roll-call', async (c) => {
  const auth = requireTenant(c);
  const q = query(c, z.object({ houseId: zUuid, session: z.enum(SESSIONS).default('evening'), date: zDate.optional() }));
  const data = await tenant(auth, async (tx) => {
    await houseScope(tx, auth);
    await assertHouse(tx, auth, q.houseId);
    const date = q.date ?? localDate();
    const house = await one(tx, `select id, name, kind, gender from boarding_houses where id = $1`, [q.houseId]);
    if (!house) throw new HttpError(404, 'House not found');
    const roll = await one(tx, `select r.id, r.taken_at as "takenAt", u.full_name as "takenBy" from boarding_roll_calls r left join users u on u.id = r.taken_by where r.house_id = $1 and r.date = $2 and r.session = $3`, [q.houseId, date, q.session]);
    const boarders = await rows(
      tx,
      `select s.id as "studentId", ${learnerName} as name, c.name as "className", b.label as bed,
         m.status as marked, m.note,
         exists (select 1 from boarding_exeats e where e.student_id = s.id and e.status = 'out') as "onExeat",
         exists (select 1 from sickbay_visits v where v.student_id = s.id and v.outcome = 'resting' and v.visited_at >= ($3::date)::timestamp at time zone $4) as "inSickBay"
       from boarding_allocations a join students s on s.id = a.student_id left join classes c on c.id = s.class_id left join boarding_beds b on b.id = a.bed_id
       left join boarding_roll_marks m on m.student_id = s.id and m.roll_call_id = $2
       where a.house_id = $1 and s.status = 'active' order by b.room nulls last, length(b.label) nulls last, b.label, s.first_name`,
      [q.houseId, roll?.id ?? null, date, tz()],
    );
    for (const b of boarders) b.suggested = b.marked ?? (b.onExeat ? 'exeat' : b.inSickBay ? 'sick_bay' : 'present');
    return { date, session: q.session, house, roll: roll ?? null, boarders };
  });
  return c.json(data);
});

boardingRoutes.post('/boarding/roll-call', async (c) => {
  const auth = requireTenant(c);
  const input = await body(
    c,
    z.object({
      houseId: zUuid,
      session: z.enum(SESSIONS),
      date: zDate.optional(),
      marks: z.array(z.object({ studentId: zUuid, status: z.enum(STATUSES), note: zOptText(200) })).min(1, 'Mark at least one boarder').max(1000),
    }),
  );
  const out = await tenant(auth, async (tx) => {
    await houseScope(tx, auth);
    await assertHouse(tx, auth, input.houseId);
    const date = input.date ?? localDate();
    if (date > localDate()) throw new HttpError(422, 'Roll call cannot be taken for a future date', { date: ['Pick today or earlier'] });
    const house = await one<{ name: string; house_parent_staff_id: string | null; assistant_staff_id: string | null }>(tx, `select name, house_parent_staff_id, assistant_staff_id from boarding_houses where id = $1`, [input.houseId]);
    if (!house) throw new HttpError(404, 'House not found');
    const mine = new Set((await rows<{ student_id: string }>(tx, `select student_id from boarding_allocations where house_id = $1`, [input.houseId])).map((r) => r.student_id));
    const stray = input.marks.find((m) => !mine.has(m.studentId));
    if (stray) throw new HttpError(422, 'Some learners are not boarders in this house', { marks: ['Refresh the list and try again'] });
    const roll = (await one<{ id: string }>(
      tx,
      `insert into boarding_roll_calls (institution_id, house_id, date, session, taken_by) values ($1,$2,$3,$4,$5)
       on conflict (house_id, date, session) do update set taken_by = excluded.taken_by, taken_at = now() returning id`,
      [auth.institutionId, input.houseId, date, input.session, auth.user.id],
    ))!;
    const before = new Set((await rows<{ student_id: string }>(tx, `select student_id from boarding_roll_marks where roll_call_id = $1 and status = 'absent'`, [roll.id])).map((r) => r.student_id));
    for (const m of input.marks)
      await tx.query(
        `insert into boarding_roll_marks (institution_id, roll_call_id, student_id, status, note) values ($1,$2,$3,$4,$5)
         on conflict (roll_call_id, student_id) do update set status = excluded.status, note = excluded.note`,
        [auth.institutionId, roll.id, m.studentId, m.status, m.note],
      );
    const missingIds = input.marks.filter((m) => m.status === 'absent').map((m) => m.studentId);
    const newlyMissing = missingIds.filter((id) => !before.has(id));
    let alerted = 0;
    if (newlyMissing.length && input.session !== 'prep') {
      const names = (await rows<{ name: string }>(tx, `select ${learnerName} as name from students s where id = any($1::uuid[]) order by first_name`, [newlyMissing])).map((r) => r.name);
      const text = `Missing at ${input.session} roll call in ${house.name}: ${names.join(', ')}. Please check now.`;
      // House parent, assistant and every leader who manages boarding get an in-app alert.
      const recipients = await rows<{ user_id: string; name: string; email: string | null }>(
        tx,
        `select distinct on (u.user_id) u.user_id, u.name, u.email from (
           select st.user_id, st.full_name as name, st.email from staff st where st.id = any($1::uuid[]) and st.user_id is not null
           union all
           select m.user_id, coalesce(st.full_name, 'Leader') as name, st.email from memberships m join roles r on r.id = m.role_id left join staff st on st.user_id = m.user_id
           where m.status = 'active' and 'boarding.manage' = any(r.permissions)
         ) u`,
        [[house.house_parent_staff_id, house.assistant_staff_id].filter(Boolean)],
      );
      for (const r of recipients) {
        await queueMessage(tx, {
          institutionId: auth.institutionId,
          channel: 'in_app',
          to: r.email ?? 'in-app',
          toName: r.name,
          toUserId: r.user_id,
          template: 'boarding_missing',
          body: text,
          entity: 'boarding_roll_call',
          entityId: roll.id,
          createdBy: auth.user.id,
        });
        alerted++;
      }
    }
    await audit(tx, auth, 'boarding.roll_call', 'boarding_roll_call', roll.id, { house: house.name, session: input.session, date, missing: missingIds.length });
    const counts = Object.fromEntries(STATUSES.map((s) => [s, input.marks.filter((m) => m.status === s).length]));
    return { id: roll.id, counts, missing: missingIds.length, alerted };
  });
  return c.json(out);
});

// ═════════════════════════════ Exeats and leave-outs
const zExeat = z.object({
  studentId: zUuid,
  kind: z.enum(['exeat', 'leave_out', 'medical', 'half_term', 'other']).default('exeat'),
  reason: z.string().trim().min(3, 'Give a short reason').max(300),
  departDate: zDate,
  departTime: zTime,
  returnDate: zDate,
  returnTime: zTime,
});

boardingRoutes.get('/boarding/exeats', async (c) => {
  const auth = requireTenant(c);
  const q = query(c, z.object({ status: z.enum(['open', 'requested', 'approved', 'out', 'overdue', 'history']).default('open') }));
  const data = await tenant(auth, async (tx) => {
    const gate = can(auth, 'gate.operate');
    const scope = can(auth, 'boarding.manage') || gate ? { all: true, ids: [] as string[] } : await houseScope(tx, auth);
    const filter = {
      open: `e.status in ('requested','approved','out')`,
      requested: `e.status = 'requested'`,
      approved: `e.status = 'approved'`,
      out: `e.status = 'out'`,
      overdue: `e.status = 'out' and e.return_due_at < now()`,
      history: `e.status in ('returned','declined','cancelled')`,
    }[q.status];
    return exeatList(tx, `${filter} and ($1::boolean or a.house_id = any($2::uuid[]))`, [scope.all, scope.ids], q.status === 'history' ? 60 : 200);
  });
  return c.json(data);
});

/** Gate view: who may leave today (approved) and who is out, with overdue first. */
boardingRoutes.get('/boarding/gate', async (c) => {
  const auth = requirePerm(c, 'gate.operate', 'boarding.manage');
  const data = await tenant(auth, async (tx) => {
    const leaving = await exeatList(tx, `e.status = 'approved' and e.depart_at < (($1::date + 1)::timestamp at time zone $2)`, [localDate(), tz()]);
    const out = await exeatList(tx, `e.status = 'out'`, []);
    // Day schools have no houses: the gate screen hides its boarding section.
    const boarding = !!(await one(tx, `select 1 from boarding_houses limit 1`));
    return { boarding, leaving, out, overdue: out.filter((e) => e.overdue).length };
  });
  return c.json(data);
});

boardingRoutes.post('/boarding/exeats', async (c) => {
  const auth = requireTenant(c);
  const input = await body(c, zExeat.extend({ approve: z.boolean().optional() }));
  const out = await tenant(auth, async (tx) => {
    const boarder = await one<{ house_id: string }>(tx, `select house_id from boarding_allocations where student_id = $1`, [input.studentId]);
    const staffSide = can(auth, 'boarding.manage') || (boarder && (await myHouseIds(tx, auth)).includes(boarder.house_id));
    const parentSide = !staffSide && can(auth, 'children.view') && (await isGuardianOf(tx, auth, input.studentId));
    if (!staffSide && !parentSide) throw new HttpError(404, 'Learner not found');
    if (!boarder) throw new HttpError(422, 'Only boarders need an exeat', { studentId: ['This learner is a day scholar'] });
    const times = (await one<{ d: Date; r: Date; ok: boolean; future: boolean }>(
      tx,
      `select ($1::date + $2::time) at time zone $5 as d, ($3::date + $4::time) at time zone $5 as r,
         ($3::date + $4::time) > ($1::date + $2::time) as ok, ($1::date + $2::time) at time zone $5 > now() - interval '1 day' as future`,
      [input.departDate, input.departTime, input.returnDate, input.returnTime, tz()],
    ))!;
    if (!times.ok) throw new HttpError(422, 'The return must be after the departure', { returnDate: ['Return after leaving'] });
    if (!times.future) throw new HttpError(422, 'That departure time has already passed', { departDate: ['Pick a time from today'] });
    const clash = await one(tx, `select 1 from boarding_exeats where student_id = $1 and status in ('requested','approved','out')`, [input.studentId]);
    if (clash) throw new HttpError(409, 'There is already an open exeat for this learner', { studentId: ['Already has an open exeat'] });
    const approved = staffSide && input.approve === true;
    const e = (await one<{ id: string }>(
      tx,
      `insert into boarding_exeats (institution_id, student_id, kind, reason, depart_at, return_due_at, status, requested_via, requested_by, decided_by, decided_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [auth.institutionId, input.studentId, input.kind, input.reason, times.d, times.r, approved ? 'approved' : 'requested', parentSide ? 'portal' : 'staff', auth.user.id, approved ? auth.user.id : null, approved ? new Date() : null],
    ))!;
    await audit(tx, auth, 'boarding.exeat_requested', 'boarding_exeat', e.id, { studentId: input.studentId, via: parentSide ? 'portal' : 'staff', approved });
    return { id: e.id, status: approved ? 'approved' : 'requested' };
  });
  return c.json(out, 201);
});

async function exeatFor(tx: Tx, id: string) {
  const e = await one<{ id: string; student_id: string; status: string; house_id: string | null; requested_by: string | null; return_due_at: Date; depart_at: Date }>(
    tx,
    `select e.id, e.student_id, e.status, a.house_id, e.requested_by, e.return_due_at, e.depart_at from boarding_exeats e left join boarding_allocations a on a.student_id = e.student_id where e.id = $1`,
    [id],
  );
  if (!e) throw new HttpError(404, 'Exeat not found');
  return e;
}

async function assertExeatStaff(tx: Tx, auth: TenantAuth, houseId: string | null, opts: { gate?: boolean } = {}) {
  if (can(auth, 'boarding.manage')) return;
  if (opts.gate && can(auth, 'gate.operate')) return;
  if (houseId && (await myHouseIds(tx, auth)).includes(houseId)) return;
  throw forbidden();
}

boardingRoutes.post('/boarding/exeats/:id/decide', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ approve: z.boolean(), note: zOptText(300) }));
  await tenant(auth, async (tx) => {
    const e = await exeatFor(tx, id);
    await assertExeatStaff(tx, auth, e.house_id);
    if (e.status !== 'requested') throw new HttpError(409, 'This request has already been decided');
    if (!input.approve && !input.note) throw new HttpError(422, 'Say why, so the parent knows', { note: ['Add a short reason'] });
    await tx.query(`update boarding_exeats set status = $2, decided_by = $3, decided_at = now(), decision_note = $4 where id = $1`, [id, input.approve ? 'approved' : 'declined', auth.user.id, input.note]);
    await audit(tx, auth, input.approve ? 'boarding.exeat_approved' : 'boarding.exeat_declined', 'boarding_exeat', id, { note: input.note });
  });
  return c.json({ ok: true });
});

boardingRoutes.post('/boarding/exeats/:id/cancel', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  await tenant(auth, async (tx) => {
    const e = await exeatFor(tx, id);
    const own = e.requested_by === auth.user.id && (await isGuardianOf(tx, auth, e.student_id));
    if (!own) await assertExeatStaff(tx, auth, e.house_id);
    if (!['requested', 'approved'].includes(e.status)) throw new HttpError(409, 'Only a request that has not left can be cancelled');
    await tx.query(`update boarding_exeats set status = 'cancelled' where id = $1`, [id]);
    await audit(tx, auth, 'boarding.exeat_cancelled', 'boarding_exeat', id);
  });
  return c.json({ ok: true });
});

/** Who may collect this learner: authorised pick-up guardians only (phones masked). */
boardingRoutes.get('/boarding/exeats/:id/collectors', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    const e = await exeatFor(tx, id);
    await assertExeatStaff(tx, auth, e.house_id, { gate: true });
    const guardians = await rows(
      tx,
      `select g.id, g.full_name as name, g.relationship, '••• ' || right(g.phone, 3) as phone, sg.can_pickup as "canPickup"
       from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 order by sg.can_pickup desc, sg.is_primary desc, g.full_name`,
      [e.student_id],
    );
    return { guardians, selfAllowed: isTertiary(await institutionType(tx, auth)) };
  });
  return c.json(data);
});

boardingRoutes.post('/boarding/exeats/:id/sign-out', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ guardianId: zUuid.optional(), self: z.boolean().optional() }));
  const out = await tenant(auth, async (tx) => {
    const e = await exeatFor(tx, id);
    await assertExeatStaff(tx, auth, e.house_id, { gate: true });
    if (e.status !== 'approved') throw new HttpError(409, e.status === 'requested' ? 'This exeat has not been approved yet' : 'This exeat is not waiting to leave');
    let collector: string;
    let guardianId: string | null = null;
    if (input.self) {
      // Adult students (university, college, TVET) may sign themselves out.
      if (!isTertiary(await institutionType(tx, auth))) throw new HttpError(403, 'A learner must be collected by an authorised guardian');
      collector = 'Signed out self';
    } else {
      if (!input.guardianId) throw new HttpError(422, 'Choose who is collecting', { guardianId: ['Pick the person collecting'] });
      const g = await one<{ full_name: string; can_pickup: boolean }>(
        tx,
        `select g.full_name, sg.can_pickup from student_guardians sg join guardians g on g.id = sg.guardian_id where sg.student_id = $1 and sg.guardian_id = $2`,
        [e.student_id, input.guardianId],
      );
      if (!g || !g.can_pickup) {
        await audit(tx, auth, 'boarding.exeat_collector_refused', 'boarding_exeat', id, { guardianId: input.guardianId });
        throw new HttpError(403, 'This person is not on the authorised pick-up list. Do not release the learner.');
      }
      collector = g.full_name;
      guardianId = input.guardianId;
    }
    await tx.query(`update boarding_exeats set status = 'out', signed_out_at = now(), signed_out_by = $2, collector_guardian_id = $3, collector_name = $4 where id = $1`, [id, auth.user.id, guardianId, collector]);
    const sms = await notifyGuardian(tx, auth, {
      studentId: e.student_id,
      template: 'boarding_exeat_out',
      entity: 'boarding_exeat_out',
      entityId: id,
      text: `{school}: {learner} left school at ${fmtWhen(new Date())}${guardianId ? ` with ${collector}` : ''}. Due back ${fmtWhen(e.return_due_at)}.`,
    });
    await audit(tx, auth, 'boarding.exeat_out', 'boarding_exeat', id, { collector });
    return { ok: true, collector, sms };
  });
  return c.json(out);
});

boardingRoutes.post('/boarding/exeats/:id/sign-in', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const input = await body(c, z.object({ note: zOptText(300) }));
  const out = await tenant(auth, async (tx) => {
    const e = await exeatFor(tx, id);
    await assertExeatStaff(tx, auth, e.house_id, { gate: true });
    if (e.status !== 'out') throw new HttpError(409, 'This learner is not signed out');
    const late = new Date(e.return_due_at).getTime() < Date.now();
    await tx.query(`update boarding_exeats set status = 'returned', signed_in_at = now(), signed_in_by = $2, return_note = $3 where id = $1`, [id, auth.user.id, input.note]);
    const sms = await notifyGuardian(tx, auth, {
      studentId: e.student_id,
      template: 'boarding_exeat_in',
      entity: 'boarding_exeat_in',
      entityId: id,
      text: `{school}: {learner} is safely back in school (${fmtWhen(new Date())}).`,
    });
    await audit(tx, auth, 'boarding.exeat_in', 'boarding_exeat', id, { late });
    return { ok: true, late, sms };
  });
  return c.json(out);
});

// ═════════════════════════════ Visiting days, points, duty roster
boardingRoutes.post('/boarding/visiting-days', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const input = await body(c, z.object({ date: zDate, startsAt: zTime.nullable().optional(), endsAt: zTime.nullable().optional(), title: z.string().trim().min(2).max(80).default('Visiting day'), notes: zOptText(300) }));
  try {
    const row = await tenant(auth, async (tx) => {
      const v = await one(tx, `insert into boarding_visiting_days (institution_id, date, starts_at, ends_at, title, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id`, [
        auth.institutionId, input.date, input.startsAt ?? null, input.endsAt ?? null, input.title, input.notes, auth.user.id,
      ]);
      await audit(tx, auth, 'boarding.visiting_day', 'boarding_visiting_day', v.id, { date: input.date });
      return v;
    });
    return c.json(row, 201);
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'There is already a visiting day on that date', { date: ['Already planned'] });
    throw e;
  }
});

boardingRoutes.post('/boarding/points', async (c) => {
  const auth = requireTenant(c);
  const input = await body(c, z.object({ houseId: zUuid, points: z.coerce.number().int().min(-100).max(100).refine((n) => n !== 0, 'Not zero'), reason: z.string().trim().min(3, 'Say what for').max(200) }));
  await tenant(auth, async (tx) => {
    await houseScope(tx, auth);
    await assertHouse(tx, auth, input.houseId);
    await tx.query(`insert into boarding_points (institution_id, house_id, points, reason, awarded_by) values ($1,$2,$3,$4,$5)`, [auth.institutionId, input.houseId, input.points, input.reason, auth.user.id]);
    await audit(tx, auth, 'boarding.points', 'boarding_house', input.houseId, { points: input.points, reason: input.reason });
  });
  return c.json({ ok: true }, 201);
});

boardingRoutes.post('/boarding/duties', async (c) => {
  const auth = requirePerm(c, 'boarding.manage');
  const input = await body(c, z.object({ date: zDate, shift: z.enum(['morning', 'evening', 'night', 'weekend']), staffId: zUuid, houseId: zUuid.nullable().optional(), note: zOptText(200) }));
  try {
    await tenant(auth, async (tx) => {
      await tx.query(`insert into boarding_duties (institution_id, date, shift, staff_id, house_id, note) values ($1,$2,$3,$4,$5,$6)`, [auth.institutionId, input.date, input.shift, input.staffId, input.houseId ?? null, input.note]);
      await audit(tx, auth, 'boarding.duty', 'staff', input.staffId, { date: input.date, shift: input.shift });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'Already on duty for that shift', { staffId: ['Already rostered'] });
    throw e;
  }
  return c.json({ ok: true }, 201);
});

// ═════════════════════════════ Dashboard duty card
boardingRoutes.get('/boarding/duty', async (c) => {
  const auth = requireTenant(c);
  const data = await tenant(auth, async (tx) => {
    const leader = can(auth, 'boarding.manage');
    const ids = leader ? (await rows<{ id: string }>(tx, `select id from boarding_houses where active`)).map((r) => r.id) : await myHouseIds(tx, auth);
    if (!ids.length) return { show: false };
    const today = localDate();
    // After 4 pm the evening roll call is the one that matters; before, this morning's.
    const session = localMinutes() >= 16 * 60 ? 'evening' : 'morning';
    const houses = await rows(
      tx,
      `select h.id, h.name, h.kind, (select count(*)::int from boarding_allocations a where a.house_id = h.id) as boarders,
         r.taken_at as "takenAt",
         (select count(*)::int from boarding_roll_marks m where m.roll_call_id = r.id and m.status = 'present') as present,
         (select count(*)::int from boarding_roll_marks m where m.roll_call_id = r.id and m.status = 'absent') as absent
       from boarding_houses h left join boarding_roll_calls r on r.house_id = h.id and r.date = $2 and r.session = $3
       where h.id = any($1::uuid[]) order by h.name`,
      [ids, today, session],
    );
    const out = await exeatList(tx, `e.status = 'out' and a.house_id = any($1::uuid[])`, [ids], 50);
    const requests = (await one<{ n: number }>(tx, `select count(*)::int as n from boarding_exeats e join boarding_allocations a on a.student_id = e.student_id where e.status = 'requested' and a.house_id = any($1::uuid[])`, [ids]))!.n;
    return { show: true, leader, today, session, houses, out: out.slice(0, 6), outCount: out.length, overdue: out.filter((e) => e.overdue), requests };
  });
  return c.json(data);
});

// ═════════════════════════════ A learner's boarding facts (parent portal, learner, staff)
boardingRoutes.get('/boarding/learners/:id', async (c) => {
  const auth = requireTenant(c);
  const id = zUuid.parse(c.req.param('id'));
  const data = await tenant(auth, async (tx) => {
    // Same answer for "not found" and "not yours", so ids can't be probed.
    if (!(await canSeeLearner(tx, auth, id))) throw new HttpError(404, 'Learner not found');
    const a = await one(
      tx,
      `select h.id as "houseId", h.name as house, h.kind, b.label as bed, hp.full_name as "houseParent", hp.phone as "houseParentPhone"
       from boarding_allocations a join boarding_houses h on h.id = a.house_id left join boarding_beds b on b.id = a.bed_id left join staff hp on hp.id = h.house_parent_staff_id
       where a.student_id = $1`,
      [id],
    );
    if (!a) return { boarder: false };
    const lastRoll = await one(
      tx,
      `select r.date::text as date, r.session, r.taken_at as "takenAt", m.status from boarding_roll_marks m join boarding_roll_calls r on r.id = m.roll_call_id
       where m.student_id = $1 and r.session <> 'prep' order by r.date desc, r.taken_at desc limit 1`,
      [id],
    );
    const exeats = await exeatList(tx, `e.student_id = $1 and (e.status in ('requested','approved','out') or e.created_at >= now() - interval '45 days')`, [id], 5);
    const visitingDay = await one(tx, `select date::text as date, to_char(starts_at, 'HH24:MI') as "startsAt", to_char(ends_at, 'HH24:MI') as "endsAt", title from boarding_visiting_days where date >= $1 order by date limit 1`, [localDate()]);
    const canRequest = can(auth, 'children.view') && (await isGuardianOf(tx, auth, id)) && !exeats.some((e) => ['requested', 'approved', 'out'].includes(e.status));
    return { boarder: true, ...a, lastRoll: lastRoll ?? null, exeats, visitingDay: visitingDay ?? null, canRequest };
  });
  return c.json(data);
});
